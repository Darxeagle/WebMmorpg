using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>Shared set-up of the bot-contact tests: an in-memory database, a service over it and a fixed clock.</summary>
public static class BotTestKit
{
    public static readonly DateTimeOffset T0 = new(2026, 11, 5, 12, 0, 0, TimeSpan.Zero);
    public const string BotName = "WebRpgTestBot";
    public const string Secret = "0123456789abcdef0123456789abcdef"; // 32 chars, made up for the tests

    public static IServiceProvider Provider()
    {
        var dbName = Guid.NewGuid().ToString(); // captured once: every scope must see the same in-memory database
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        return services.BuildServiceProvider();
    }

    public static BotContactService Service(IServiceProvider provider, EngagementOptions? engagement = null, BotOptions? bot = null, EngagementData? data = null) =>
        new(provider.GetRequiredService<IServiceScopeFactory>(), bot ?? new BotOptions { Username = BotName }, engagement ?? new EngagementOptions(), data ?? EngagementTestKit.Data, NullLogger<BotContactService>.Instance);

    public static TelegramUser User(long id, bool? writeAccess = null, string? username = "tester") => new(id, "Tester", null, username, "en", writeAccess);

    public static async Task<Account> AddAccountAsync(IServiceProvider provider, long? telegramId)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var account = new Account { Email = $"acc-{Guid.NewGuid():N}@test.local", PasswordHash = "x", CreatedAt = DateTime.UtcNow, TelegramId = telegramId };
        db.Accounts.Add(account);
        await db.SaveChangesAsync();
        return account;
    }

    public static async Task<TelegramContact?> ContactAsync(IServiceProvider provider, long telegramId)
    {
        using var scope = provider.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.AsNoTracking().SingleOrDefaultAsync(c => c.TelegramId == telegramId);
    }

    public static async Task<List<BotEvent>> EventsAsync(IServiceProvider provider, long? telegramId = null)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var events = await db.BotEvents.AsNoTracking().Where(e => telegramId == null || e.TelegramId == telegramId).ToListAsync();
        return events.OrderBy(e => e.Id).ToList();
    }
}

/// <summary>The bot contact state: the reachable definition, the Telegram-login upsert, the bot's and the client's reports, the handshake fields and the daily stats.</summary>
public class BotContactServiceTests
{
    private static readonly DateTimeOffset T0 = BotTestKit.T0;

    // --- the one reachable function -------------------------------------------------------------------------------

    [Theory]
    //   started allowed blocked suffices  reachable
    [InlineData(false, false, false, true, false)] // nothing happened yet
    [InlineData(false, true, false, true, true)]   // allowed in Telegram's own prompt, and that suffices
    [InlineData(false, true, false, false, false)] // ... but the owner switched "allow suffices" off
    [InlineData(true, false, false, true, true)]   // pressed Start
    [InlineData(true, false, false, false, true)]  // Start always suffices
    [InlineData(true, true, false, false, true)]
    [InlineData(true, false, true, true, false)]   // blocked after Start
    [InlineData(false, true, true, true, false)]   // blocked after allowing
    public void IsReachable_is_the_one_definition(bool started, bool allowed, bool blocked, bool suffices, bool expected)
    {
        var contact = new TelegramContact
        {
            TelegramId = 1,
            StartedAtUtc = started ? T0.UtcDateTime : null,
            AllowedAtUtc = allowed ? T0.UtcDateTime : null,
            BlockedAtUtc = blocked ? T0.UtcDateTime : null,
        };
        Assert.Equal(expected, BotContactService.IsReachable(contact, new EngagementOptions { AllowSuffices = suffices }));
    }

    [Fact]
    public void ReachableSince_is_the_earlier_way_in_and_ignores_an_allow_that_does_not_suffice()
    {
        var early = T0.UtcDateTime;
        var late = early.AddHours(5);
        var contact = new TelegramContact { TelegramId = 1, AllowedAtUtc = early, StartedAtUtc = late };
        Assert.Equal(early, BotContactService.ReachableSince(contact, new EngagementOptions()));
        Assert.Equal(late, BotContactService.ReachableSince(contact, new EngagementOptions { AllowSuffices = false }));
        Assert.Null(BotContactService.ReachableSince(new TelegramContact { TelegramId = 2, AllowedAtUtc = early }, new EngagementOptions { AllowSuffices = false }));
        Assert.Null(BotContactService.ReachableSince(new TelegramContact { TelegramId = 3 }, new EngagementOptions()));
    }

    // --- the login upsert -----------------------------------------------------------------------------------------

    [Fact]
    public async Task A_first_login_without_write_access_creates_the_contact()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        await service.RecordLoginAsync(BotTestKit.User(1001), accountId: 7, T0);

        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Equal(7, contact.AccountId);
        Assert.Equal("tester", contact.Username);
        Assert.Equal(T0.UtcDateTime, contact.FirstLoginUtc);
        Assert.False(contact.FirstLoginWriteAccess);
        Assert.Equal(T0.UtcDateTime, contact.LastLoginUtc);
        Assert.Equal(T0.UtcDateTime, contact.CreatedUtc);
        Assert.Null(contact.AllowedAtUtc);
        Assert.Null(contact.StartedAtUtc);
        Assert.Null(contact.BlockedAtUtc);
        var login = Assert.Single(await BotTestKit.EventsAsync(provider));
        Assert.Equal((BotEventKinds.Login, 1001L, false), (login.Kind, login.TelegramId, login.WriteAccess));
        Assert.False(BotContactService.IsReachable(contact, new EngagementOptions()));
    }

    [Fact]
    public async Task A_first_login_with_write_access_remembers_when_the_player_allowed()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        await service.RecordLoginAsync(BotTestKit.User(1001, writeAccess: true), 7, T0);

        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.True(contact.FirstLoginWriteAccess);
        Assert.Equal(T0.UtcDateTime, contact.AllowedAtUtc);
        Assert.True(BotContactService.IsReachable(contact, new EngagementOptions()));
        Assert.True(Assert.Single(await BotTestKit.EventsAsync(provider)).WriteAccess);
    }

    [Fact]
    public async Task A_second_login_keeps_the_first_login_facts_and_a_later_allow_is_noted_once()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        await service.RecordLoginAsync(BotTestKit.User(1001, username: "old"), 7, T0);
        await service.RecordLoginAsync(BotTestKit.User(1001, username: "new"), 7, T0.AddHours(1));
        await service.RecordLoginAsync(BotTestKit.User(1001, writeAccess: true, username: "new"), 7, T0.AddHours(2)); // allowed in between
        await service.RecordLoginAsync(BotTestKit.User(1001, writeAccess: true, username: "new"), 7, T0.AddHours(3));

        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Equal(T0.UtcDateTime, contact.FirstLoginUtc);
        Assert.False(contact.FirstLoginWriteAccess); // the very first login had none
        Assert.Equal(T0.AddHours(3).UtcDateTime, contact.LastLoginUtc);
        Assert.Equal(T0.AddHours(2).UtcDateTime, contact.AllowedAtUtc); // the first time the signed data said true, not the last
        Assert.Equal("new", contact.Username);
        var events = await BotTestKit.EventsAsync(provider);
        Assert.Equal(new bool?[] { false, false, true, true }, events.Select(e => e.WriteAccess));
        Assert.All(events, e => Assert.Equal(BotEventKinds.Login, e.Kind));
    }

    [Fact]
    public async Task A_row_made_by_a_Start_before_the_first_login_is_completed_not_duplicated()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        await service.MarkStartedAsync(1001, "from_bot", T0);

        await service.RecordLoginAsync(BotTestKit.User(1001, username: "from_game"), 7, T0.AddDays(1));

        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Equal(7, contact.AccountId);
        Assert.Equal(T0.UtcDateTime, contact.StartedAtUtc); // the Start survives
        Assert.Equal(T0.UtcDateTime, contact.CreatedUtc);   // the row is the Start's
        Assert.Equal(T0.AddDays(1).UtcDateTime, contact.FirstLoginUtc);
        Assert.False(contact.FirstLoginWriteAccess);
        Assert.Equal(new[] { BotEventKinds.Started, BotEventKinds.Login }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
        using var scope = provider.CreateScope();
        Assert.Equal(1, await scope.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.CountAsync());
    }

    /// <summary>
    /// Plays the losing side of a race on a new contact: right before the first save, "the bot's Start" inserts the same contact from another context and the save fails
    /// the way Postgres fails a duplicate key (a <see cref="DbUpdateException"/>; the in-memory provider would throw a bare ArgumentException instead).
    /// </summary>
    private sealed class StartWinsTheRace : SaveChangesInterceptor
    {
        private readonly string _dbName;
        private int _fired;
        public StartWinsTheRace(string dbName) { _dbName = dbName; }
        public int Fired => _fired;

        public override async ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result, CancellationToken cancellationToken = default)
        {
            var db = eventData.Context!;
            var adding = db.ChangeTracker.Entries<TelegramContact>().FirstOrDefault(e => e.State == EntityState.Added);
            if (adding != null && Interlocked.Exchange(ref _fired, 1) == 0)
            {
                using var other = new GameDbContext(new DbContextOptionsBuilder<GameDbContext>().UseInMemoryDatabase(_dbName).Options);
                other.TelegramContacts.Add(new TelegramContact { TelegramId = adding.Entity.TelegramId, StartedAtUtc = BotTestKit.T0.UtcDateTime, CreatedUtc = BotTestKit.T0.UtcDateTime });
                await other.SaveChangesAsync(cancellationToken);
                throw new DbUpdateException("simulated unique violation: the Start created this contact first");
            }
            return result;
        }
    }

    [Fact]
    public async Task A_login_racing_a_Start_that_creates_the_same_row_retries_and_ends_with_one_complete_row()
    {
        var dbName = Guid.NewGuid().ToString();
        var race = new StartWinsTheRace(dbName);
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName).AddInterceptors(race));
        var provider = services.BuildServiceProvider();
        var service = BotTestKit.Service(provider);

        await service.RecordLoginAsync(BotTestKit.User(1001), 7, T0.AddMinutes(1));

        Assert.Equal(1, race.Fired); // the collision really happened
        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Equal(7, contact.AccountId);                          // the login's part
        Assert.Equal(T0.UtcDateTime, contact.StartedAtUtc);          // the Start's part
        Assert.Equal(T0.AddMinutes(1).UtcDateTime, contact.FirstLoginUtc);
        Assert.Equal(BotEventKinds.Login, Assert.Single(await BotTestKit.EventsAsync(provider)).Kind);
    }

    // --- the bot's reports ----------------------------------------------------------------------------------------

    [Fact]
    public async Task Started_is_idempotent_and_logs_only_the_first_start()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        var first = await service.MarkStartedAsync(1001, "tester", T0);
        var second = await service.MarkStartedAsync(1001, "tester", T0.AddHours(1));

        Assert.Equal(new BotStartedResult(Reachable: true, FirstStart: true, CanCreate: false), first);
        Assert.Equal(new BotStartedResult(Reachable: true, FirstStart: false, CanCreate: false), second);
        var contact = Assert.IsType<TelegramContact>(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Equal(T0.UtcDateTime, contact.StartedAtUtc); // the first one
        Assert.Equal("tester", contact.Username);
        Assert.Null(contact.AccountId); // a Start alone makes no account link
        Assert.Equal(BotEventKinds.Started, Assert.Single(await BotTestKit.EventsAsync(provider)).Kind);
    }

    [Theory]
    [InlineData(EngagementMode.Off, 1001, false)]
    [InlineData(EngagementMode.Allowlist, 1001, true)]
    [InlineData(EngagementMode.Allowlist, 2002, false)]
    [InlineData(EngagementMode.On, 1001, true)]
    public async Task A_Start_says_whether_the_mode_lets_the_contact_create_a_hero(EngagementMode mode, long telegramId, bool canCreate)
    {
        var provider = BotTestKit.Provider();
        var options = new EngagementOptions { Mode = mode, AllowlistTelegramIds = new HashSet<long> { 1001 } };
        var service = BotTestKit.Service(provider, options);

        var started = await service.MarkStartedAsync(telegramId, null, T0);

        Assert.Equal(canCreate, started.CanCreate);
        Assert.Equal(EngagementPolicy.IsEnabledFor(telegramId, options), started.CanCreate); // the rule name-options and create-hero apply
    }

    [Fact]
    public async Task A_Start_clears_a_block_and_says_so()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        await service.MarkStartedAsync(1001, null, T0);
        await service.SetBlockedAsync(1001, true, T0.AddHours(1));

        var again = await service.MarkStartedAsync(1001, null, T0.AddHours(2));

        Assert.Equal(new BotStartedResult(Reachable: true, FirstStart: false, CanCreate: false), again);
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
        Assert.Equal(new[] { BotEventKinds.Started, BotEventKinds.Blocked, BotEventKinds.Unblocked }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    [Fact]
    public async Task Blocked_is_idempotent_creates_a_missing_row_and_unblocking_reverses_it()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        await service.SetBlockedAsync(1001, false, T0);                // nothing to clear: a row, no event
        Assert.NotNull(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Empty(await BotTestKit.EventsAsync(provider));

        await service.SetBlockedAsync(1001, true, T0.AddHours(1));
        await service.SetBlockedAsync(1001, true, T0.AddHours(2));     // already blocked: nothing changes
        var blocked = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(T0.AddHours(1).UtcDateTime, blocked.BlockedAtUtc);
        Assert.Equal(BotEventKinds.Blocked, Assert.Single(await BotTestKit.EventsAsync(provider)).Kind);

        await service.SetBlockedAsync(1001, false, T0.AddHours(3));
        await service.SetBlockedAsync(1001, false, T0.AddHours(4));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
        Assert.Equal(new[] { BotEventKinds.Blocked, BotEventKinds.Unblocked }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    // --- the client's write-access report -------------------------------------------------------------------------

    [Fact]
    public async Task ReportWriteAccess_true_sets_the_allowed_time_once_and_is_idempotent()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, T0);

        Assert.True(await service.ReportWriteAccessAsync(account.Id, true, T0.AddMinutes(5)));
        Assert.True(await service.ReportWriteAccessAsync(account.Id, true, T0.AddMinutes(9)));

        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(T0.AddMinutes(5).UtcDateTime, contact.AllowedAtUtc);
        Assert.Equal(new[] { BotEventKinds.Login, BotEventKinds.AllowReported }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    [Fact]
    public async Task ReportWriteAccess_false_only_logs_a_decline_and_never_takes_an_allow_back()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, T0);

        Assert.False(await service.ReportWriteAccessAsync(account.Id, false, T0.AddMinutes(1)));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.AllowedAtUtc);

        await service.ReportWriteAccessAsync(account.Id, true, T0.AddMinutes(2));
        Assert.True(await service.ReportWriteAccessAsync(account.Id, false, T0.AddMinutes(3))); // a later "no" does not undo the allow
        Assert.Equal(T0.AddMinutes(2).UtcDateTime, (await BotTestKit.ContactAsync(provider, 1001))!.AllowedAtUtc);
        Assert.Equal(new[] { BotEventKinds.Login, BotEventKinds.AllowDeclined, BotEventKinds.AllowReported, BotEventKinds.AllowDeclined },
            (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    [Fact]
    public async Task ReportWriteAccess_with_AllowSuffices_off_records_the_allow_but_the_player_stays_unreachable()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider, new EngagementOptions { AllowSuffices = false });
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        Assert.False(await service.ReportWriteAccessAsync(account.Id, true, T0));
        Assert.NotNull((await BotTestKit.ContactAsync(provider, 1001))!.AllowedAtUtc);
        Assert.Equal(account.Id, (await BotTestKit.ContactAsync(provider, 1001))!.AccountId); // no contact row existed: it is made and linked
    }

    [Fact]
    public async Task ReportWriteAccess_from_an_account_without_a_telegram_id_changes_nothing_and_answers_null()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: null);

        Assert.Null(await service.ReportWriteAccessAsync(account.Id, true, T0));
        Assert.Null(await service.ReportWriteAccessAsync(9999, true, T0)); // no such account either
        Assert.Empty(await BotTestKit.EventsAsync(provider));
        using var scope = provider.CreateScope();
        Assert.Equal(0, await scope.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.CountAsync());
    }

    // --- what the handshake says ----------------------------------------------------------------------------------

    [Fact]
    public async Task Auth_fields_for_a_telegram_account_without_a_contact_row_say_false_with_the_start_link()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var fields = await BotTestKit.Service(provider).GetAuthFieldsAsync(account.Id);

        Assert.Equal(new BotAuthFields(false, "https://t.me/WebRpgTestBot"), fields);
    }

    [Fact]
    public async Task Auth_fields_follow_the_contact_start_allow_and_block()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, T0);
        Assert.False((await service.GetAuthFieldsAsync(account.Id)).BotReachable);

        await service.MarkStartedAsync(1001, null, T0.AddMinutes(1));
        Assert.True((await service.GetAuthFieldsAsync(account.Id)).BotReachable);

        await service.SetBlockedAsync(1001, true, T0.AddMinutes(2));
        Assert.False((await service.GetAuthFieldsAsync(account.Id)).BotReachable);
    }

    [Fact]
    public async Task Auth_fields_for_an_account_without_a_telegram_id_or_with_the_banner_off_say_null()
    {
        var provider = BotTestKit.Provider();
        var plain = await BotTestKit.AddAccountAsync(provider, telegramId: null);
        var telegram = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        Assert.Null((await BotTestKit.Service(provider).GetAuthFieldsAsync(plain.Id)).BotReachable);
        var bannerOff = BotTestKit.Service(provider, new EngagementOptions { BannerEnabled = false });
        Assert.Equal(new BotAuthFields(null, "https://t.me/WebRpgTestBot"), await bannerOff.GetAuthFieldsAsync(telegram.Id));
    }

    [Fact]
    public async Task Auth_fields_without_a_bot_username_have_no_start_link()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var fields = await BotTestKit.Service(provider, bot: new BotOptions()).GetAuthFieldsAsync(account.Id);

        Assert.Equal(new BotAuthFields(false, null), fields);
    }

    [Fact]
    public async Task A_broken_lookup_costs_the_player_no_connection_only_the_banner()
    {
        var emptyProvider = new ServiceCollection().BuildServiceProvider(); // no GameDbContext at all: every lookup throws
        var service = BotTestKit.Service(emptyProvider);

        var fields = await service.GetAuthFieldsAsync(1);

        Assert.Equal(new BotAuthFields(null, "https://t.me/WebRpgTestBot"), fields);
    }

    // --- the daily numbers ----------------------------------------------------------------------------------------

    private static DateTimeOffset At(int day, int hour) => new(2026, 11, day, hour, 0, 0, TimeSpan.Zero);

    /// <summary>
    /// Six players over 4-6 November: A first login 5th (no write access), logs in again, Starts on the 6th. B first login 5th, never reachable, muted. C first login
    /// 5th WITH write access. D first login 6th, allows on the 6th. E only Starts (5th) and blocks (6th). F first login on the 4th (outside the window), Starts on the 5th.
    /// </summary>
    private static async Task<(IServiceProvider Provider, BotContactService Service)> BuildStatsWorldAsync(EngagementOptions? options = null)
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider, options);
        var d = await BotTestKit.AddAccountAsync(provider, telegramId: 1004);

        await service.RecordLoginAsync(BotTestKit.User(1006), 106, At(4, 23));
        await service.RecordLoginAsync(BotTestKit.User(1001), 101, At(5, 9));
        await service.RecordLoginAsync(BotTestKit.User(1002), 102, At(5, 10));
        await service.RecordLoginAsync(BotTestKit.User(1003, writeAccess: true), 103, At(5, 11));
        await service.RecordLoginAsync(BotTestKit.User(1001), 101, At(5, 15));
        await service.MarkStartedAsync(1005, "e", At(5, 12));
        await service.MarkStartedAsync(1006, "f", At(5, 13));
        await service.RecordLoginAsync(BotTestKit.User(1004), d.Id, At(6, 7));
        await service.ReportWriteAccessAsync(d.Id, true, At(6, 8));
        await service.RecordLoginAsync(BotTestKit.User(1001), 101, At(6, 8));
        await service.MarkStartedAsync(1001, "a", At(6, 9));
        await service.RecordLoginAsync(BotTestKit.User(1002), 102, At(6, 9));
        await service.SetBlockedAsync(1005, true, At(6, 9));

        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        (await db.TelegramContacts.SingleAsync(c => c.TelegramId == 1002)).MutedAtUtc = At(6, 5).UtcDateTime; // round 2 will write this; the stats only count it
        await db.SaveChangesAsync();
        return (provider, service);
    }

    [Fact]
    public async Task Stats_count_a_fixed_set_of_events_over_two_days_with_the_cohort()
    {
        var (_, service) = await BuildStatsWorldAsync();

        var stats = await service.GetStatsAsync(2, At(6, 10));

        Assert.Equal("2026-11-06T10:00:00Z", stats.GeneratedAtUtc);
        Assert.Equal(new BotStatsNow(Contacts: 6, Reachable: 4, ReachableByAllow: 2, ReachableByStart: 2, NotReachable: 2, Blocked: 1, Muted: 1), stats.Now);
        Assert.Equal(2, stats.Days.Count);
        Assert.Equal(new BotStatsDay("2026-11-05", Logins: 3, LoginsWithoutWriteAccess: 2, FirstLoginsWithoutWriteAccess: 2, CohortReachableNow: 1, CohortStillNot: 1,
            BecameReachable: 3, BecameReachableByAllow: 1, BecameReachableByStart: 2, Blocked: 0), stats.Days[0]);
        Assert.Equal(new BotStatsDay("2026-11-06", Logins: 3, LoginsWithoutWriteAccess: 3, FirstLoginsWithoutWriteAccess: 1, CohortReachableNow: 1, CohortStillNot: 0,
            BecameReachable: 2, BecameReachableByAllow: 1, BecameReachableByStart: 1, Blocked: 1), stats.Days[1]);
    }

    [Fact]
    public async Task Stats_with_AllowSuffices_off_do_not_call_an_allow_a_way_in()
    {
        var (_, service) = await BuildStatsWorldAsync(new EngagementOptions { AllowSuffices = false });

        var stats = await service.GetStatsAsync(2, At(6, 10));

        Assert.Equal(new BotStatsNow(Contacts: 6, Reachable: 2, ReachableByAllow: 0, ReachableByStart: 2, NotReachable: 4, Blocked: 1, Muted: 1), stats.Now);
        Assert.Equal(new[] { 2, 1 }, stats.Days.Select(d => d.BecameReachable));          // starts only: E and F on the 5th, A on the 6th
        Assert.Equal(new[] { 1, 1 }, stats.Days.Select(d => d.BecameReachableByAllow));   // the raw first-allow facts are still reported
        Assert.Equal(new[] { 1, 0 }, stats.Days.Select(d => d.CohortReachableNow));       // D (allowed only) is no longer reachable
    }

    [Fact]
    public async Task Stats_days_run_oldest_first_and_an_empty_database_gives_zeros()
    {
        var provider = BotTestKit.Provider();

        var stats = await BotTestKit.Service(provider).GetStatsAsync(3, At(6, 23));

        Assert.Equal(new[] { "2026-11-04", "2026-11-05", "2026-11-06" }, stats.Days.Select(d => d.Date));
        Assert.Equal(new BotStatsNow(0, 0, 0, 0, 0, 0, 0), stats.Now);
        Assert.All(stats.Days, d => Assert.Equal(new BotStatsDay(d.Date, 0, 0, 0, 0, 0, 0, 0, 0, 0), d));
    }

    [Fact]
    public async Task Stats_serialize_to_exactly_the_documented_json_keys()
    {
        var (_, service) = await BuildStatsWorldAsync();
        var stats = await service.GetStatsAsync(1, At(6, 10));

        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(stats, new JsonSerializerOptions(JsonSerializerDefaults.Web)));
        var root = doc.RootElement;

        Assert.Equal(new[] { "generatedAtUtc", "now", "days" }, root.EnumerateObject().Select(p => p.Name));
        Assert.Equal(new[] { "contacts", "reachable", "reachableByAllow", "reachableByStart", "notReachable", "blocked", "muted" },
            root.GetProperty("now").EnumerateObject().Select(p => p.Name));
        Assert.Equal(new[] { "date", "logins", "loginsWithoutWriteAccess", "firstLoginsWithoutWriteAccess", "cohortReachableNow", "cohortStillNot",
                "becameReachable", "becameReachableByAllow", "becameReachableByStart", "blocked" },
            root.GetProperty("days")[0].EnumerateObject().Select(p => p.Name));
        Assert.Equal("2026-11-06", root.GetProperty("days")[0].GetProperty("date").GetString());
    }

    // --- options --------------------------------------------------------------------------------------------------

    private static IConfiguration Config(params (string Key, string? Value)[] values) =>
        new ConfigurationBuilder().AddInMemoryCollection(values.Select(v => new KeyValuePair<string, string?>(v.Key, v.Value))).Build();

    [Fact]
    public void Bot_options_read_the_secret_and_a_clean_username()
    {
        var options = BotOptions.From(Config(("Bot:InternalSecret", " " + BotTestKit.Secret + " "), ("Bot:Username", "@WebRpgTestBot")));
        Assert.True(options.InternalConfigured);
        Assert.Equal(BotTestKit.Secret, options.InternalSecret);
        Assert.Equal("WebRpgTestBot", options.Username);
        Assert.Equal("https://t.me/WebRpgTestBot", options.StartUrl);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("0123456789abcdef0123456789abcde")] // 31 characters
    public void A_missing_or_short_secret_is_not_configured(string? secret)
    {
        var options = BotOptions.From(Config(("Bot:InternalSecret", secret)));
        Assert.False(options.InternalConfigured);
    }

    [Theory]
    [InlineData("web rpg bot")]
    [InlineData("bot?start=x")]
    [InlineData("a/b")]
    [InlineData("")]
    public void An_implausible_username_is_no_username(string name)
    {
        var options = BotOptions.From(Config(("Bot:Username", name)));
        Assert.Null(options.Username);
        Assert.Null(options.StartUrl);
    }

    [Fact]
    public void Bot_options_never_print_the_secret()
    {
        var options = BotOptions.From(Config(("Bot:InternalSecret", BotTestKit.Secret), ("Bot:Username", "WebRpgTestBot")));
        Assert.DoesNotContain(BotTestKit.Secret, options.ToString());
        Assert.DoesNotContain("0123456789abcdef", options.ToString());
    }

    [Theory]
    [InlineData(null, EngagementMode.Off)]
    [InlineData("", EngagementMode.Off)]
    [InlineData("off", EngagementMode.Off)]
    [InlineData("allowlist", EngagementMode.Allowlist)]
    [InlineData(" AllowList ", EngagementMode.Allowlist)]
    [InlineData("on", EngagementMode.On)]
    [InlineData("ON", EngagementMode.On)]
    [InlineData("yes", EngagementMode.Off)]  // unknown = off
    [InlineData("1", EngagementMode.Off)]    // a number is not a mode name
    [InlineData("everyone", EngagementMode.Off)]
    public void Engagement_mode_parses_and_an_unknown_value_is_off(string? text, EngagementMode expected)
    {
        Assert.Equal(expected, EngagementOptions.From(Config(("Engagement:Mode", text))).Mode);
    }

    [Fact]
    public void Engagement_defaults_are_off_banner_on_allow_suffices()
    {
        var options = EngagementOptions.From(Config());
        Assert.Equal(EngagementMode.Off, options.Mode);
        Assert.Empty(options.AllowlistTelegramIds);
        Assert.True(options.BannerEnabled);
        Assert.True(options.AllowSuffices);
    }

    [Fact]
    public void Engagement_switches_and_the_allowlist_are_read_and_junk_falls_back()
    {
        var options = EngagementOptions.From(Config(
            ("Engagement:AllowlistTelegramIds", "123, 456 ,abc,-5,0,,789"),
            ("Engagement:BannerEnabled", "false"),
            ("Engagement:AllowSuffices", "maybe")));
        Assert.Equal(new long[] { 123, 456, 789 }, options.AllowlistTelegramIds.OrderBy(i => i));
        Assert.False(options.BannerEnabled);
        Assert.True(options.AllowSuffices); // not a boolean: the default
    }
}
