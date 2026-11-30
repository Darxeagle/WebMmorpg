using System.Linq.Expressions;
using Microsoft.EntityFrameworkCore;

/// <summary>
/// What the server knows about whether the bot can write to a player: <see cref="Reachable"/> (<see cref="BotContactService.IsReachable"/>) and <see cref="Blocked"/> (the player
/// blocked the bot, so a banner that asks them to let it write is due at once, not after the first-launch wait). Blocked implies not reachable.
/// </summary>
public sealed record BotReachState(bool Reachable, bool Blocked);

/// <summary>What the WebSocket handshake tells the client about the bot (<c>AuthResult.botReachable</c> / <c>botBlocked</c> / <c>botStartUrl</c>); see <see cref="BotContactService.GetAuthFieldsAsync"/>.</summary>
public sealed record BotAuthFields(bool? BotReachable, string? BotStartUrl, bool BotBlocked = false);

/// <summary>The answer to the bot's "started" report. <paramref name="CanCreate"/>: the server would answer this contact's "create for me" (<see cref="EngagementPolicy.IsEnabledFor"/>), so the bot knows whether to offer the button.</summary>
public sealed record BotStartedResult(bool Reachable, bool FirstStart, bool CanCreate);

/// <summary>
/// One message the bot is to send, as <c>GET /internal/bot/due</c> hands it out; the property order is the JSON order of the bot's fixture <c>due.sample.json</c>. <see cref="Id"/> is the id of
/// its <see cref="BotEventKinds.Reserved"/> event (what the bot reports <c>sent</c> against); <see cref="Slots"/> are the values the kind's text needs and <see cref="Group"/> says which of the
/// kind's text lists applies (<see cref="EngagementPolicy.SlotsFor"/>, <see cref="EngagementPolicy.GroupFor"/>, both from the facts the message was decided on). The bot picks
/// <c>messages[kind][group][variant % length]</c> (the default <c>texts</c> when the group is missing) and fills the slots (none for a nudge). <see cref="Buttons"/> are added by
/// <see cref="EngagementService.GetDueAsync"/>, which knows the bot's buttons.
/// </summary>
public sealed record DueMessage(long Id, long TelegramId, string Kind, long Variant, IReadOnlyDictionary<string, object> Slots, string Group)
{
    public IReadOnlyList<string> Buttons { get; init; } = Array.Empty<string>();
}

public sealed record BotStats(string GeneratedAtUtc, BotStatsNow Now, IReadOnlyList<BotStatsDay> Days);

public sealed record BotStatsNow(int Contacts, int Reachable, int ReachableByAllow, int ReachableByStart, int NotReachable, int Blocked, int Muted);

public sealed record BotStatsDay(
    string Date,
    int Logins,
    int LoginsWithoutWriteAccess,
    int FirstLoginsWithoutWriteAccess,
    int CohortReachableNow,
    int CohortStillNot,
    int BecameReachable,
    int BecameReachableByAllow,
    int BecameReachableByStart,
    int Blocked);

/// <summary>
/// The one owner of the per-Telegram-user contact state (<see cref="TelegramContact"/>, <see cref="BotEvent"/>): whether the bot may write to a player first
/// and how it came to be able to. It records the Telegram login, the bot's Start and block reports and the client's write-access report, answers "is this player
/// reachable" (<see cref="IsReachable"/>, the one definition everything uses), the daily numbers (<see cref="GetStatsAsync"/>) and, for the first-contact messages,
/// who is due (<see cref="ReserveDueAsync"/> applies <see cref="EngagementPolicy"/> to the stored rows and reserves before anything is handed out) and whether the player
/// reacted to the last message (every login, Start, tap and mute goes through <see cref="ApplyReaction"/>). It sends nothing. Same shape as
/// <see cref="TelegramLoginService"/>: a singleton that opens a DbContext scope per call.
/// </summary>
public sealed class BotContactService
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly BotOptions _bot;
    private readonly EngagementOptions _engagement;
    private readonly EngagementData _data;
    private readonly ILogger<BotContactService> _log;

    /// <summary>How many contacts one <see cref="ReserveDueAsync"/> call looks at at most (online players and a lost reservation race are skipped, so it may look at more than it returns).</summary>
    public const int DueScanLimit = 200;

    /// <summary>Telegram's error code for "the user blocked the bot"; the bot reports it with a failed send.</summary>
    public const int BotBlockedErrorCode = 403;

    private const int MaxWriteAttempts = 3;

    public BotContactService(IServiceScopeFactory scopeFactory, BotOptions bot, EngagementOptions engagement, EngagementData data, ILogger<BotContactService> log)
    {
        _scopeFactory = scopeFactory;
        _bot = bot;
        _engagement = engagement;
        _data = data;
        _log = log;
    }

    /// <summary>
    /// True when the bot may write to this player first: not blocked, and either they pressed Start or (when <see cref="EngagementOptions.AllowSuffices"/>) they
    /// allowed writes in Telegram's own prompt. The single definition: the handshake field, the stats and who is due all call this.
    /// </summary>
    public static bool IsReachable(TelegramContact contact, EngagementOptions options) =>
        (options.AllowSuffices ? ReachableByStartOrAllow : ReachableByStart)(contact);

    private static readonly Func<TelegramContact, bool> ReachableByStartOrAllow = ReachableWhen(allowSuffices: true).Compile();
    private static readonly Func<TelegramContact, bool> ReachableByStart = ReachableWhen(allowSuffices: false).Compile();

    /// <summary>
    /// The definition of <see cref="IsReachable"/> as an expression, so that the database can apply the very same rule when it looks for who is due
    /// (<see cref="EngagementPolicy.StoredGates"/>): not blocked, and either pressed Start or (when <paramref name="allowSuffices"/>) allowed writes in Telegram's prompt.
    /// </summary>
    public static Expression<Func<TelegramContact, bool>> ReachableWhen(bool allowSuffices) =>
        c => c.BlockedAtUtc == null && (c.StartedAtUtc != null || (allowSuffices && c.AllowedAtUtc != null));

    /// <summary>When the player first became reachable: the earlier of their first Start and (when <see cref="EngagementOptions.AllowSuffices"/>) their first allow; null if neither happened. A block is not looked at here.</summary>
    public static DateTime? ReachableSince(TelegramContact contact, EngagementOptions options)
    {
        var allowed = options.AllowSuffices ? contact.AllowedAtUtc : null;
        if (contact.StartedAtUtc == null) return allowed;
        if (allowed == null) return contact.StartedAtUtc;
        return contact.StartedAtUtc < allowed ? contact.StartedAtUtc : allowed;
    }

    // --- writes -----------------------------------------------------------------------------------------------------

    /// <summary>
    /// A verified Telegram login: creates the contact (first login time and whether it carried write access) or updates it, links the account, remembers a signed
    /// <c>allows_write_to_pm = true</c> as the moment the player allowed writes, and logs a <see cref="BotEventKinds.Login"/> event.
    /// </summary>
    public Task RecordLoginAsync(TelegramUser user, int accountId, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        bool writeAccess = user.AllowsWriteToPm == true;
        return MutateAsync(user.Id, at, (db, contact) =>
        {
            contact.AccountId = accountId;
            contact.Username = user.Username;
            if (contact.FirstLoginUtc == null)
            {
                contact.FirstLoginUtc = at;
                contact.FirstLoginWriteAccess = writeAccess;
            }
            contact.LastLoginUtc = at;
            if (writeAccess && contact.AllowedAtUtc == null)
                contact.AllowedAtUtc = at;
            ApplyReaction(contact, at);
            AddEvent(db, contact, BotEventKinds.Login, at, writeAccess);
        });
    }

    /// <summary>The bot saw a Start from this user: sets the first-start time, clears a block, remembers the username, counts as a reaction. Events only for what changed.</summary>
    public Task<BotStartedResult> MarkStartedAsync(long telegramId, string? username, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        return MutateAsync(telegramId, at, (db, contact) =>
        {
            bool first = contact.StartedAtUtc == null;
            contact.Username = username;
            ApplyReaction(contact, at);
            if (first)
            {
                contact.StartedAtUtc = at;
                AddEvent(db, contact, BotEventKinds.Started, at);
            }
            SetBlocked(db, contact, false, at);
            return new BotStartedResult(IsReachable(contact, _engagement), first, EngagementPolicy.IsEnabledFor(telegramId, _engagement));
        });
    }

    /// <summary>The bot learned the user blocked it (or unblocked it). An event only when the state changes; creates the contact if it is missing.</summary>
    public Task SetBlockedAsync(long telegramId, bool blocked, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        return MutateAsync(telegramId, at, (db, contact) => SetBlocked(db, contact, blocked, at));
    }

    /// <summary>
    /// The client's answer to Telegram's write-access prompt. <paramref name="allowed"/> sets the allowed time once (event <see cref="BotEventKinds.AllowReported"/>);
    /// a refusal only logs <see cref="BotEventKinds.AllowDeclined"/>. Returns whether the player is reachable now, or null when the account is not a Telegram one.
    /// </summary>
    public async Task<bool?> ReportWriteAccessAsync(int accountId, bool allowed, DateTimeOffset now) =>
        (await ReportWriteAccessStateAsync(accountId, allowed, now))?.Reachable;

    /// <summary><see cref="ReportWriteAccessAsync"/> with the whole <see cref="BotReachState"/> (what the client's BotReachability answer carries); null for a non-Telegram account.</summary>
    public async Task<BotReachState?> ReportWriteAccessStateAsync(int accountId, bool allowed, DateTimeOffset now)
    {
        var telegramId = await FindTelegramIdAsync(accountId);
        if (telegramId == null)
            return null;
        var at = now.UtcDateTime;
        return await MutateAsync<BotReachState?>(telegramId.Value, at, (db, contact) =>
        {
            contact.AccountId ??= accountId;
            if (!allowed)
                AddEvent(db, contact, BotEventKinds.AllowDeclined, at);
            else if (contact.AllowedAtUtc == null)
            {
                contact.AllowedAtUtc = at;
                AddEvent(db, contact, BotEventKinds.AllowReported, at);
            }
            return StateOf(contact);
        });
    }

    private BotReachState StateOf(TelegramContact contact) => new(IsReachable(contact, _engagement), contact.BlockedAtUtc != null);

    /// <summary>
    /// The player muted (<paramref name="muted"/> true) or unmuted the bot's messages. An event only when the state changes; creates the contact if it is missing;
    /// counts as a reaction either way.
    /// </summary>
    public Task SetMutedAsync(long telegramId, bool muted, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        return MutateAsync(telegramId, at, (db, contact) =>
        {
            ApplyReaction(contact, at);
            if (muted && contact.MutedAtUtc == null)
            {
                contact.MutedAtUtc = at;
                AddEvent(db, contact, BotEventKinds.Muted, at);
            }
            else if (!muted && contact.MutedAtUtc != null)
            {
                contact.MutedAtUtc = null;
                AddEvent(db, contact, BotEventKinds.Unmuted, at);
            }
        });
    }

    /// <summary>
    /// The bot's report on a reserved message (<paramref name="reservedEventId"/> is the id it was handed with): a delivery logs <see cref="BotEventKinds.Sent"/>; a failure
    /// logs <see cref="BotEventKinds.SendFailed"/> with the Telegram error code, and code 403 (the user blocked the bot) also blocks the contact. The reservation stays
    /// either way: a message is never sent twice. False when no such reservation exists.
    /// </summary>
    public async Task<bool> RecordSentAsync(long reservedEventId, bool ok, int? errorCode, DateTimeOffset now)
    {
        var reserved = await FindReservationAsync(reservedEventId);
        if (reserved == null)
            return false;
        var at = now.UtcDateTime;
        await MutateAsync(reserved.TelegramId, at, (db, contact) =>
        {
            if (ok)
            {
                AddEvent(db, contact, BotEventKinds.Sent, at, detail: reserved.Detail);
                return;
            }
            AddEvent(db, contact, BotEventKinds.SendFailed, at, detail: errorCode?.ToString() ?? "unknown");
            if (errorCode == BotBlockedErrorCode)
                SetBlocked(db, contact, true, at);
        });
        return true;
    }

    /// <summary>
    /// "Create for me" was tapped and the player now has a hero (<paramref name="created"/> says whether this tap made it; a repeated tap finds the old one): links the contact to
    /// the account, remembers the username, counts as a reaction and, for a new hero, logs <see cref="BotEventKinds.HeroCreated"/> with its name.
    /// </summary>
    public Task RecordHeroAsync(long telegramId, int accountId, string? username, string heroName, bool created, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        return MutateAsync(telegramId, at, (db, contact) =>
        {
            contact.AccountId ??= accountId;
            if (username != null) contact.Username = username;
            ApplyReaction(contact, at);
            if (created)
                AddEvent(db, contact, BotEventKinds.HeroCreated, at, detail: heroName);
        });
    }

    /// <summary>The player tapped something in the bot's chat that changes nothing else (asked for name options): counts as a reaction, no event; creates the contact if it is missing.</summary>
    public Task RecordReactionAsync(long telegramId, DateTimeOffset now)
    {
        var at = now.UtcDateTime;
        return MutateAsync(telegramId, at, (_, contact) => ApplyReaction(contact, at));
    }

    /// <summary>
    /// The account connected or dropped a game connection: remembers the time for the nudge's "away for N hours". Only a Telegram account has a contact row, so for any
    /// other account this is one cheap lookup, and a contact is never created here. Never throws: a hiccup here must not cost a player their connection.
    /// </summary>
    public async Task TouchLastSeenAsync(int accountId, DateTimeOffset now)
    {
        try
        {
            var telegramId = await FindTelegramIdAsync(accountId);
            if (telegramId == null)
                return;
            var at = now.UtcDateTime;
            await MutateAsync(telegramId.Value, at, (_, contact) => { contact.LastSeenUtc = at; }, createIfMissing: false);
        }
        catch (Exception e)
        {
            _log.LogWarning(e, "Could not record when the account was last seen");
        }
    }

    // --- who is due -------------------------------------------------------------------------------------------------

    /// <summary>
    /// Finds up to <paramref name="limit"/> contacts that are due for a message right now (<see cref="EngagementPolicy.Evaluate"/>) and reserves each one before returning it:
    /// the contact's last-message time, the nudge time and a <see cref="BotEventKinds.Reserved"/> event are saved in one go, so a message is never handed out twice, not
    /// even to two parallel calls (the row's concurrency token refuses the second save and that contact is skipped). Nothing is due outside the send window or with
    /// <see cref="EngagementMode.Off"/>. <paramref name="isAccountOnline"/> says whether an account has a live game connection (such a player is not messaged);
    /// <paramref name="awayFactsOf"/> reads the facts of the account's hero that has an away log, live (<see cref="PlayerService.GetAwayFactsOfAccountAsync"/>); without it no
    /// away message is ever due. A cheap query keeps most contacts from being loaded (<see cref="FindDueCandidatesAsync"/>); the policy then decides on the freshly loaded row, after
    /// <see cref="EngagementPolicy.Resolve"/> has brought its ignored streak up to date.
    /// </summary>
    public async Task<IReadOnlyList<DueMessage>> ReserveDueAsync(int limit, DateTimeOffset now, EngagementRules rules, Func<int, bool> isAccountOnline, Func<int, Task<AwayFacts?>>? awayFactsOf = null)
    {
        var due = new List<DueMessage>();
        if (_engagement.Mode == EngagementMode.Off || !EngagementPolicy.InSendWindow(now, rules.SendWindow))
            return due;

        foreach (var telegramId in await FindDueCandidatesAsync(now.UtcDateTime, rules))
        {
            if (due.Count >= limit)
                break;
            var message = await TryReserveAsync(telegramId, now, rules, isAccountOnline, awayFactsOf);
            if (message != null)
                due.Add(message);
        }
        return due;
    }

    /// <summary>
    /// The cheap, database-side half of "who is due": a superset of what <see cref="EngagementPolicy.Evaluate"/> accepts, oldest contacts first. It holds the gates every kind
    /// shares that are plain facts of the contact row (<see cref="EngagementPolicy.StoredGates"/>, the same expression <c>Evaluate</c> applies) and "there is something that could
    /// be due": a player who could still get the nudge (never nudged, no hero) or whose account has a hero with an away log. Which kind, and the audiences and thresholds of
    /// each (the nudge delay, the away hours, the drop age), are left to the pure function: a kind added later widens only the second part.
    /// </summary>
    public async Task<List<long>> FindDueCandidatesAsync(DateTime at, EngagementRules rules)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

        return await db.TelegramContacts.AsNoTracking()
            .Where(EngagementPolicy.StoredGates(at, rules, _engagement))
            .Where(c => (c.NudgeSentUtc == null && (c.AccountId == null || !db.Characters.Any(ch => ch.AccountId == c.AccountId)))
                        || (c.AccountId != null && db.Characters.Where(Character.HasAwayLog).Any(ch => ch.AccountId == c.AccountId)))
            .OrderBy(c => c.CreatedUtc).ThenBy(c => c.TelegramId)
            .Select(c => c.TelegramId)
            .Take(DueScanLimit)
            .ToListAsync();
    }

    private async Task<DueMessage?> TryReserveAsync(long telegramId, DateTimeOffset now, EngagementRules rules, Func<int, bool> isAccountOnline, Func<int, Task<AwayFacts?>>? awayFactsOf)
    {
        var at = now.UtcDateTime;
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var contact = await db.TelegramContacts.SingleOrDefaultAsync(c => c.TelegramId == telegramId);
        if (contact == null)
            return null;

        int? accountId = contact.AccountId;
        bool online = accountId != null && isAccountOnline(accountId.Value);
        var away = await LoadAwayCaseAsync(db, telegramId, accountId, awayFactsOf);
        bool hasHero = away != null || (accountId != null && await db.Characters.AnyAsync(c => c.AccountId == accountId));
        EngagementPolicy.Resolve(contact, at, rules);
        var kind = EngagementPolicy.Evaluate(contact, hasHero, online, now, rules, _engagement, away);

        BotEvent? reserved = null;
        if (kind != null)
        {
            if (kind == EngagementPolicy.Nudge)
                contact.NudgeSentUtc = at;
            contact.LastBotMessageUtc = at;
            contact.LastBotMessageReactedUtc = null;
            contact.LastBotMessageResolved = false;
            reserved = AddEvent(db, contact, BotEventKinds.Reserved, at, detail: EngagementPolicy.ReservedDetail(kind, away));
        }

        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateConcurrencyException)
        {
            return null; // another call reserved or changed this contact between our read and our save
        }
        return reserved == null ? null : new DueMessage(reserved.Id, telegramId, kind!, Variant: telegramId, EngagementPolicy.SlotsFor(kind!, away, at), EngagementPolicy.GroupFor(kind!, away));
    }

    /// <summary>The account's hero that has an away log, as the policy sees it with what the bot already sent about the period; null when there is none (or no way to ask).</summary>
    private static async Task<AwayCase?> LoadAwayCaseAsync(GameDbContext db, long telegramId, int? accountId, Func<int, Task<AwayFacts?>>? awayFactsOf)
    {
        if (accountId == null || awayFactsOf == null || await awayFactsOf(accountId.Value) is not { Log: { } log } facts)
            return null;

        var reserved = await db.BotEvents.AsNoTracking()
            .Where(e => e.TelegramId == telegramId && e.Kind == BotEventKinds.Reserved && e.AtUtc >= log.SinceUtc)
            .Select(e => e.Detail)
            .ToListAsync();
        return AwayCase.From(facts, reserved, (lo, hi) => SkillBookController.SkillsUnlockedBetween(lo, hi).Select(skill => skill.Name).ToList());
    }

    private async Task<BotEvent?> FindReservationAsync(long eventId)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.BotEvents.AsNoTracking().FirstOrDefaultAsync(e => e.Id == eventId && e.Kind == BotEventKinds.Reserved);
    }

    // --- reads ------------------------------------------------------------------------------------------------------

    /// <summary>Whether the account's Telegram user is reachable (false when there is no contact row yet); null when the account has no Telegram id.</summary>
    public async Task<bool?> GetReachableAsync(int accountId) => (await GetStateAsync(accountId))?.Reachable;

    /// <summary><see cref="GetReachableAsync"/> with the whole <see cref="BotReachState"/> (a player without a contact row is neither reachable nor blocked); null when the account has no Telegram id.</summary>
    public async Task<BotReachState?> GetStateAsync(int accountId)
    {
        var (isTelegram, contact) = await LookupContactAsync(accountId);
        if (!isTelegram)
            return null;
        return contact == null ? new BotReachState(false, false) : StateOf(contact);
    }

    /// <summary>
    /// The two extra <c>AuthResult</c> fields. <c>BotReachable</c> is null (the client never shows its banner) when the banner is switched off, the account has
    /// no Telegram id or the player has muted the bot, false when there is a Telegram id but no contact row, else <see cref="IsReachable"/>; a failing lookup also
    /// answers null, because a hiccup here must never cost a player the connection. <c>BotStartUrl</c> is null without a configured bot username. <c>BotBlocked</c> is true only
    /// next to a false <c>BotReachable</c>: the player blocked the bot, so the client shows its banner at once.
    /// </summary>
    public async Task<BotAuthFields> GetAuthFieldsAsync(int accountId)
    {
        bool? reachable = null;
        bool blocked = false;
        if (_engagement.BannerEnabled)
        {
            try
            {
                var (isTelegram, contact) = await LookupContactAsync(accountId);
                if (isTelegram && contact?.MutedAtUtc == null)
                {
                    var state = contact == null ? new BotReachState(false, false) : StateOf(contact);
                    reachable = state.Reachable;
                    blocked = state.Blocked;
                }
            }
            catch (Exception e) { _log.LogWarning(e, "Bot reachability lookup for the handshake failed; sending no banner state"); }
        }
        return new BotAuthFields(reachable, _bot.StartUrl, blocked);
    }

    /// <summary>
    /// The daily numbers of the bot report: the contacts as they are now, and for each of the last <paramref name="days"/> UTC days (oldest first, ending with the
    /// day of <paramref name="now"/>) the logins, the "first login without write access" cohort and how much of it is reachable today, who became reachable and
    /// how, and the blocks. Logins and blocks come from <see cref="BotEvent"/>, the rest from the contacts' own timestamps.
    /// </summary>
    public async Task<BotStats> GetStatsAsync(int days, DateTimeOffset now)
    {
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        var firstDay = today.AddDays(-(days - 1));
        var from = firstDay.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);
        var to = today.AddDays(1).ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc);

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var contacts = await db.TelegramContacts.AsNoTracking().ToListAsync();
        var events = await db.BotEvents.AsNoTracking()
            .Where(e => e.AtUtc >= from && e.AtUtc < to && (e.Kind == BotEventKinds.Login || e.Kind == BotEventKinds.Blocked))
            .Select(e => new { e.AtUtc, e.TelegramId, e.Kind, e.WriteAccess })
            .ToListAsync();

        int reachable = 0, reachableByStart = 0, blocked = 0, muted = 0;
        foreach (var c in contacts)
        {
            if (IsReachable(c, _engagement))
            {
                reachable++;
                if (c.StartedAtUtc != null) reachableByStart++;
            }
            if (c.BlockedAtUtc != null) blocked++;
            if (c.MutedAtUtc != null) muted++;
        }
        var nowStats = new BotStatsNow(contacts.Count, reachable, reachable - reachableByStart, reachableByStart, contacts.Count - reachable, blocked, muted);

        static DateOnly Day(DateTime t) => DateOnly.FromDateTime(t);
        var loginsByDay = events.Where(e => e.Kind == BotEventKinds.Login).ToLookup(e => Day(e.AtUtc));
        var blocksByDay = events.Where(e => e.Kind == BotEventKinds.Blocked).ToLookup(e => Day(e.AtUtc));
        var cohortByDay = contacts.Where(c => c.FirstLoginUtc != null && c.FirstLoginWriteAccess == false).ToLookup(c => Day(c.FirstLoginUtc!.Value));
        var allowedByDay = contacts.Where(c => c.AllowedAtUtc != null).ToLookup(c => Day(c.AllowedAtUtc!.Value));
        var startedByDay = contacts.Where(c => c.StartedAtUtc != null).ToLookup(c => Day(c.StartedAtUtc!.Value));
        var becameByDay = contacts.Select(c => ReachableSince(c, _engagement)).Where(t => t != null).ToLookup(t => Day(t!.Value));

        var result = new List<BotStatsDay>(days);
        for (int i = 0; i < days; i++)
        {
            var day = firstDay.AddDays(i);
            var logins = loginsByDay[day].ToList();
            var cohort = cohortByDay[day].ToList();
            int cohortReachable = cohort.Count(c => IsReachable(c, _engagement));
            result.Add(new BotStatsDay(
                Date: day.ToString("yyyy-MM-dd"),
                Logins: logins.Select(e => e.TelegramId).Distinct().Count(),
                LoginsWithoutWriteAccess: logins.Where(e => e.WriteAccess != true).Select(e => e.TelegramId).Distinct().Count(),
                FirstLoginsWithoutWriteAccess: cohort.Count,
                CohortReachableNow: cohortReachable,
                CohortStillNot: cohort.Count - cohortReachable,
                BecameReachable: becameByDay[day].Count(),
                BecameReachableByAllow: allowedByDay[day].Count(),
                BecameReachableByStart: startedByDay[day].Count(),
                Blocked: blocksByDay[day].Count()));
        }
        return new BotStats(now.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'"), nowStats, result);
    }

    // --- plumbing ---------------------------------------------------------------------------------------------------

    private static BotEvent AddEvent(GameDbContext db, TelegramContact contact, string kind, DateTime at, bool? writeAccess = null, string? detail = null)
    {
        var botEvent = new BotEvent { AtUtc = at, TelegramId = contact.TelegramId, Kind = kind, WriteAccess = writeAccess, Detail = detail };
        db.BotEvents.Add(botEvent);
        return botEvent;
    }

    /// <summary>
    /// The player did something that shows they are around: judges the last bot message and counts the action as a reaction to it (<see cref="EngagementPolicy.Resolve"/>,
    /// <see cref="EngagementPolicy.Reaction"/>, in that order, so a return after a long silence ends the ignored streak instead of extending it). Without usable
    /// engagement data there are no messages to judge, so only the streak is cleared.
    /// </summary>
    private void ApplyReaction(TelegramContact contact, DateTime at)
    {
        if (_data.Rules is not { } rules)
        {
            contact.IgnoredStreak = 0;
            return;
        }
        EngagementPolicy.Resolve(contact, at, rules);
        EngagementPolicy.Reaction(contact, at, rules);
    }

    private static Task<long?> FindTelegramIdOf(GameDbContext db, int accountId) =>
        db.Accounts.AsNoTracking().Where(a => a.Id == accountId).Select(a => a.TelegramId).FirstOrDefaultAsync();

    /// <summary>Whether the account has a Telegram id, and its contact row if one exists.</summary>
    private async Task<(bool IsTelegram, TelegramContact? Contact)> LookupContactAsync(int accountId)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var telegramId = await FindTelegramIdOf(db, accountId);
        if (telegramId == null)
            return (false, null);
        return (true, await db.TelegramContacts.AsNoTracking().SingleOrDefaultAsync(c => c.TelegramId == telegramId));
    }

    private async Task<long?> FindTelegramIdAsync(int accountId)
    {
        using var scope = _scopeFactory.CreateScope();
        return await FindTelegramIdOf(scope.ServiceProvider.GetRequiredService<GameDbContext>(), accountId);
    }

    /// <summary>The one Blocked / Unblocked transition: sets or clears <see cref="TelegramContact.BlockedAtUtc"/> and logs the event, only when the state actually changes.</summary>
    private static void SetBlocked(GameDbContext db, TelegramContact contact, bool blocked, DateTime at)
    {
        if (blocked == (contact.BlockedAtUtc != null))
            return;
        contact.BlockedAtUtc = blocked ? at : null;
        AddEvent(db, contact, blocked ? BotEventKinds.Blocked : BotEventKinds.Unblocked, at);
    }

    private Task MutateAsync(long telegramId, DateTime at, Action<GameDbContext, TelegramContact> apply, bool createIfMissing = true) =>
        MutateAsync<object?>(telegramId, at, (db, contact) => { apply(db, contact); return null; }, createIfMissing);

    /// <summary>
    /// Loads the contact of <paramref name="telegramId"/> (a new one when there is none, unless <paramref name="createIfMissing"/> is false: then nothing is applied or saved and
    /// the result is the default), lets <paramref name="apply"/> change it and add its events, and saves all of
    /// it in one go. A retry for the clash of two writers on the same row, as in <see cref="TelegramLoginService.FindOrCreateAccountAsync"/>: a login and a bot Start can
    /// create the same row at the same moment (the primary key refuses the second), and a write can meet a reservation made since it read the row (the concurrency
    /// token refuses it); the next look finds the winner's row.
    /// </summary>
    private async Task<T> MutateAsync<T>(long telegramId, DateTime at, Func<GameDbContext, TelegramContact, T> apply, bool createIfMissing = true)
    {
        for (int attempt = 0; ; attempt++)
        {
            using var scope = _scopeFactory.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var contact = await db.TelegramContacts.SingleOrDefaultAsync(c => c.TelegramId == telegramId);
            if (contact == null)
            {
                if (!createIfMissing)
                    return default!;
                contact = new TelegramContact { TelegramId = telegramId, CreatedUtc = at };
                db.TelegramContacts.Add(contact);
            }
            var result = apply(db, contact);
            try
            {
                await db.SaveChangesAsync();
                return result;
            }
            catch (DbUpdateException) when (attempt < MaxWriteAttempts - 1)
            {
            }
        }
    }
}
