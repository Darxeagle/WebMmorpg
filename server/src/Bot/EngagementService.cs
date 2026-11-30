public sealed record DueBatch(IReadOnlyList<DueMessage> Messages, int PollAfterSeconds);

/// <summary>The outcome of <see cref="EngagementService.CreateHeroAsync"/>: a hero (<see cref="Created"/> false = the player already had one) or a <see cref="Reason"/> it could not be made.</summary>
public sealed record CreateHeroResult(bool Ok, bool Created = false, string? HeroName = null, string? Reason = null)
{
    public static CreateHeroResult Fail(string reason) => new(false, Reason: reason);
}

/// <summary>The outcome of <see cref="EngagementService.ProposeNamesAsync"/>: three free <see cref="Names"/>, or the player's existing hero (<see cref="HeroName"/>, nothing is proposed), or a <see cref="Reason"/> nothing could be proposed.</summary>
public sealed record NameOptionsResult(bool Ok, IReadOnlyList<string>? Names = null, string? HeroName = null, string? Reason = null)
{
    public static NameOptionsResult Fail(string reason) => new(false, Reason: reason);
}

/// <summary>
/// What the bot's first-contact messages need from the running game, on top of the contact bookkeeping in <see cref="BotContactService"/>: who is due right now
/// (<see cref="GetDueAsync"/>: the contact service reserves, this adds who is online, the hero's away facts and the message's buttons), the three free names offered to a player who taps
/// "create for me" (<see cref="ProposeNamesAsync"/>) and the hero made for the name they pick or type (<see cref="CreateHeroAsync"/>: a character at a safe start in the hero zone, with
/// Auto-battle on and no connection, i.e. an orphan that is already fighting).
/// It creates and starts characters only through <see cref="CharacterService"/> and <see cref="AutoBattleService"/>, and sends nothing itself.
/// </summary>
public sealed class EngagementService
{
    public const int PollAfterSecondsActive = 60;
    public const int PollAfterSecondsDormant = 300;

    /// <summary>The buttons of every bot-started message, in order; the nudge also offers "create for me" first. No "mute" is offered any more; the endpoint and the contact's muted state stay for the buttons of old messages.</summary>
    private static readonly string[] CommonButtons = { "enter" };

    /// <summary>How many random points of the hero zone are tried for a start when no live animal there is safe to start next to.</summary>
    private const int FallbackStartSamples = 20;

    public const string DisabledReason = "disabled";
    public const string DataUnavailableReason = "data_unavailable";
    public const string UnavailableReason = "unavailable";
    public const string NameFailedReason = "name_failed";
    public const string NameTakenReason = "name_taken";
    public const string NameInvalidReason = "name_invalid";

    /// <summary>How many names a player is offered: their own, a second variant of it, a heroic one.</summary>
    public const int OfferedNames = 3;
    private const int OfferedFromOwnName = 2;

    private readonly EngagementOptions _options;
    private readonly EngagementData _data;
    private readonly BotContactService _contacts;
    private readonly ConnectionManager _connections;
    private readonly CharacterService _characters;
    private readonly AutoBattleService _autoBattle;
    private readonly TelegramLoginService _telegram;
    private readonly EntityRegistry _entities;
    private readonly PlayerService _players;
    private readonly AutoBattleConfig _autoBattleConfig;
    private readonly ILogger<EngagementService> _log;

    /// <summary>Hero creation is rare and slow-ish (database, world); one at a time makes "two taps at once" one hero and keeps two generated names from clashing.</summary>
    private readonly SemaphoreSlim _heroGate = new(1, 1);

    public EngagementService(
        EngagementOptions options, EngagementData data, BotContactService contacts, ConnectionManager connections, CharacterService characters,
        AutoBattleService autoBattle, TelegramLoginService telegram, EntityRegistry entities, PlayerService players, AutoBattleConfig autoBattleConfig, ILogger<EngagementService> log)
    {
        _options = options;
        _data = data;
        _contacts = contacts;
        _connections = connections;
        _characters = characters;
        _autoBattle = autoBattle;
        _telegram = telegram;
        _entities = entities;
        _players = players;
        _autoBattleConfig = autoBattleConfig;
        _log = log;
    }

    /// <summary>
    /// The messages due now, each reserved before it is returned (<see cref="BotContactService.ReserveDueAsync"/>). With <see cref="EngagementMode.Off"/> the answer is empty
    /// and the bot is told to look again later; null when the mode is on but the engagement data could not be loaded.
    /// </summary>
    public async Task<DueBatch?> GetDueAsync(int limit, DateTimeOffset now)
    {
        if (_options.Mode == EngagementMode.Off)
            return new DueBatch(Array.Empty<DueMessage>(), PollAfterSecondsDormant);
        if (_data.Rules is not { } rules)
            return null;

        var due = await _contacts.ReserveDueAsync(limit, now, rules, _connections.IsAccountConnected, _players.GetAwayFactsOfAccountAsync);
        var messages = due.Select(d => d with { Buttons = ButtonsFor(d.Kind) }).ToList();
        return new DueBatch(messages, PollAfterSecondsActive);
    }

    /// <summary>
    /// The player tapped "create for me" (<paramref name="name"/> null: the bot offered no choice, the name is generated) or picked or typed <paramref name="name"/>. Finds or makes their
    /// account; when it already has a character that one is the answer, whatever the name (<c>Created</c> false, so a second tap is harmless). Otherwise a chosen name is trimmed and
    /// must be a valid character name (<see cref="NameInvalidReason"/>) and free (<see cref="NameTakenReason"/>, also when another creation took it a moment ago); the stoplist is for
    /// the names the server offers, not for a chosen one. Then it makes a hero with that name, or a generated one, at a safe start in <see cref="EngagementOptions.HeroZone"/>,
    /// brings it into the world, switches its Auto-battle on (basic attack only, as measured) and lets go of it, so it fights on as an orphan. Disabled unless <see cref="EngagementPolicy.IsEnabledFor"/>.
    /// </summary>
    public async Task<CreateHeroResult> CreateHeroAsync(long telegramId, string? username, string? name, DateTimeOffset now)
    {
        if (!EngagementPolicy.IsEnabledFor(telegramId, _options))
            return CreateHeroResult.Fail(DisabledReason);
        if (_data.Names is not { } names)
            return CreateHeroResult.Fail(DataUnavailableReason);

        await _heroGate.WaitAsync();
        try
        {
            var (accountId, existing) = await FindAccountAndHeroAsync(telegramId, username);
            if (existing != null)
            {
                await _contacts.RecordHeroAsync(telegramId, accountId, username, existing.Name, created: false, now);
                return new CreateHeroResult(true, Created: false, HeroName: existing.Name);
            }

            var chosen = name?.Trim();
            if (chosen != null && !CharacterService.IsValidName(chosen))
                return CreateHeroResult.Fail(NameInvalidReason);

            var created = await CreateAutoHeroAsync(accountId, names, chosen);
            if (created.Hero == null)
                return CreateHeroResult.Fail(created.Failure!);

            await _contacts.RecordHeroAsync(telegramId, accountId, username, created.Hero.Name, created: true, now);
            return new CreateHeroResult(true, Created: true, HeroName: created.Hero.Name);
        }
        finally
        {
            _heroGate.Release();
        }
    }

    /// <summary>
    /// The player asked which name to give the hero. Three names that are free right now, in the order the buttons show them: the first two built from the player's own Telegram
    /// name (<see cref="HeroNameGenerator.OwnNameCandidates"/>: the name itself, or the first free change of it, then the next free one), the last a heroic one
    /// (<see cref="HeroNameGenerator.Candidates"/>) that differs from both; a player whose name gives nothing usable is offered heroic names throughout. A player who already has a hero
    /// gets that hero (nothing is proposed). Makes the account like <see cref="CreateHeroAsync"/> and counts as a reaction; no event is logged. The names are only advice:
    /// <see cref="CreateHeroAsync"/> decides, so a name taken in between is refused there.
    /// </summary>
    public async Task<NameOptionsResult> ProposeNamesAsync(long telegramId, string? firstName, string? username, DateTimeOffset now)
    {
        if (!EngagementPolicy.IsEnabledFor(telegramId, _options))
            return NameOptionsResult.Fail(DisabledReason);
        if (_data.Names is not { } names)
            return NameOptionsResult.Fail(DataUnavailableReason);

        var (_, existing) = await FindAccountAndHeroAsync(telegramId, username);
        await _contacts.RecordReactionAsync(telegramId, now);
        if (existing != null)
            return new NameOptionsResult(true, HeroName: existing.Name);

        var offered = new List<string>();
        foreach (var name in HeroNameGenerator.OwnNameCandidates(firstName, username, names))
        {
            if (!await _characters.IsNameTakenAsync(name))
                offered.Add(name);
            if (offered.Count == OfferedFromOwnName)
                break;
        }
        foreach (var name in HeroNameGenerator.Candidates(names, Random.Shared))
        {
            if (offered.Contains(name, StringComparer.OrdinalIgnoreCase) || await _characters.IsNameTakenAsync(name))
                continue;
            offered.Add(name);
            if (offered.Count == OfferedNames)
                break;
        }
        return offered.Count == OfferedNames ? new NameOptionsResult(true, offered) : NameOptionsResult.Fail(NameFailedReason);
    }

    private async Task<(int AccountId, CharacterSummary? Hero)> FindAccountAndHeroAsync(long telegramId, string? username)
    {
        var account = await _telegram.FindOrCreateAccountAsync(new TelegramUser(telegramId, null, null, username, null));
        return (account.Id, (await _characters.ListCharactersAsync(account.Id)).FirstOrDefault());
    }

    /// <summary>
    /// Makes the account's first character at a safe start with <paramref name="chosenName"/> (a valid one), or with a generated name when that is null, puts it in the world with
    /// Auto-battle on and detaches it (an actor with Auto-battle on and no connection is kept as an orphan and keeps hunting). Everything goes through the existing paths:
    /// <see cref="CharacterService.CreateCharacterAsync"/>, <see cref="CharacterService.AttachOrCreateAsync"/>, <see cref="AutoBattleService.SetAutoBattleAsync"/> and
    /// <see cref="CharacterService.DetachPlayer"/>; the commands queue on the game loop in that order, so the detach finds Auto-battle already on.
    /// </summary>
    private async Task<(CharacterSummary? Hero, string? Failure)> CreateAutoHeroAsync(int accountId, HeroNameRules names, string? chosenName)
    {
        var start = ChooseStart();
        if (start == null)
        {
            _log.LogWarning("No safe start for a new hero in zone '{Zone}'", _options.HeroZone);
            return (null, UnavailableReason);
        }

        CharacterSummary? hero = null;
        foreach (var name in chosenName != null ? new[] { chosenName } : HeroNameGenerator.Candidates(names, Random.Shared))
        {
            if (await _characters.IsNameTakenAsync(name))
                continue;
            var result = await _characters.CreateCharacterAsync(accountId, name, start);
            if (result.Success) // a refusal here is another creation taking the name since the check above: try the next one
            {
                hero = result.Character;
                break;
            }
        }
        if (hero == null) // for a chosen name: taken (now or a moment ago), or refused for another reason
            return (null, chosenName != null && await _characters.IsNameTakenAsync(chosenName) ? NameTakenReason : NameFailedReason);

        await _characters.AttachOrCreateAsync(hero.Id);
        await _autoBattle.SetAutoBattleAsync(hero.Id, true, Array.Empty<int>());
        _characters.DetachPlayer(hero.Id);
        return (hero, null);
    }

    /// <summary>
    /// Where a new hero starts: the position of the living animal of the hero zone with the most animals around it (<see cref="HeroStart.Pick"/>), never within the hunt
    /// radius of a dangerous monster and never near the town square; when no animal there qualifies, a random walkable point of the zone under the same two rules. Null when
    /// the zone does not exist or nothing qualifies.
    /// </summary>
    private Position? ChooseStart()
    {
        var mapId = WorldConfig.DefaultMap;
        var zone = MapData.GetZoneByName(mapId, _options.HeroZone);
        if (zone == null)
            return null;

        var radius = _autoBattleConfig.SeekRadius;
        var townSquare = MapData.GetSpawnPosition(mapId, PlayerController.DefaultSpawnPos);
        bool IsAllowed(Position pos) => zone.Contains(pos) && CombatController.Distance(pos, townSquare) > radius;

        var monsters = _entities.Npcs
            .Where(n => n.MapId == mapId && n.Template.Params.Kind == NpcKind.Monster && n.Life == NpcLife.Alive && !n.Destroyed && !n.IsDead())
            .Select(n => new MonsterSighting(n.Position, n.Level, n.Template.Params.CanAggro))
            .ToList();

        var start = HeroStart.Pick(monsters, CharacterService.StartLevel, _options.HeroLevelAllowance, radius, IsAllowed);
        if (start != null)
            return start;

        var dangerous = monsters.Where(m => HeroStart.IsDangerous(m, CharacterService.StartLevel, _options.HeroLevelAllowance)).ToList();
        for (int i = 0; i < FallbackStartSamples; i++)
        {
            var sample = MapData.RandomPointInZone(mapId, zone.Name);
            if (sample != null && IsAllowed(sample) && HeroStart.IsSafe(sample, dangerous, radius))
                return sample;
        }
        return null;
    }

    private static IReadOnlyList<string> ButtonsFor(string kind) =>
        kind == EngagementPolicy.Nudge ? new[] { "create" }.Concat(CommonButtons).ToArray() : CommonButtons;
}
