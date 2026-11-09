using System.Linq.Expressions;

/// <summary>
/// The rules of the bot's own messages as pure functions of a contact row, the hero's away period, the clock and the designer's numbers (<see cref="EngagementRules"/>): who is
/// due for which message (<see cref="Evaluate"/>), what the message says (<see cref="SlotsFor"/>, <see cref="GroupFor"/>) and whether the player reacted to the last one
/// (<see cref="Resolve"/>, <see cref="Reaction"/>). Nothing here reads the database or the world; <see cref="BotContactService"/> loads a row and the hero's <see cref="AwayCase"/>,
/// calls these and saves the outcome. Kinds, highest priority first: the events <see cref="Killed"/>, <see cref="Stopped"/>, <see cref="Found"/>, <see cref="LevelUp"/>, then <see cref="Story"/> (all five
/// need a hero with an away log), then <see cref="Nudge"/> (a player with no hero); all share the common gates.
/// </summary>
public static class EngagementPolicy
{
    /// <summary>The one-time "your hero can fight while you are away" message to a player who has no hero.</summary>
    public const string Nudge = "nudge";

    /// <summary>The hero fought on while the player was away and died.</summary>
    public const string Killed = "killed";

    /// <summary>The hero's Auto-battle ended for another reason (the 7-day orphan limit, an error).</summary>
    public const string Stopped = "stopped";

    /// <summary>The hero's Auto-battle ended because it found an item whose data says a find ends the fight (<see cref="ItemTemplate.StopsAutoBattle"/>).</summary>
    public const string Found = "found";

    /// <summary>The hero gained a level that unlocked a skill while away.</summary>
    public const string LevelUp = "levelUp";

    /// <summary>What the hero did while away (kills, levels), once per away period when nothing more specific was sent.</summary>
    public const string Story = "story";

    /// <summary>The text lists of a kind in <c>messages.json</c>: the default one, and the two that are only valid when the server checked the hero's state at send time (a story).</summary>
    public const string TextsGroup = "texts", LiveTextsGroup = "liveTexts", IdleTextsGroup = "idleTexts";

    private static readonly string[] EventKinds = { Killed, Stopped, Found, LevelUp };

    /// <summary><c>on</c> = everyone, <c>allowlist</c> = only <see cref="EngagementOptions.AllowlistTelegramIds"/>, <c>off</c> = nobody. Gates both the bot's messages and "create for me".</summary>
    public static bool IsEnabledFor(long telegramId, EngagementOptions options)
    {
        var (everyone, ids) = EnabledIds(options);
        return everyone || ids.Contains(telegramId);
    }

    /// <summary>The one reading of <see cref="EngagementOptions.Mode"/>: every id (<c>on</c>), or exactly these ids (the allowlist, or none at all with the mode off).</summary>
    private static (bool Everyone, long[] Ids) EnabledIds(EngagementOptions options) => options.Mode switch
    {
        EngagementMode.On => (true, Array.Empty<long>()),
        EngagementMode.Allowlist => (false, options.AllowlistTelegramIds.ToArray()),
        _ => (false, Array.Empty<long>()),
    };

    /// <summary>Whether the local hour (UTC plus the window's offset) is in [from, to).</summary>
    public static bool InSendWindow(DateTimeOffset now, SendWindowRules window)
    {
        var hour = now.UtcDateTime.AddMinutes(window.UtcOffsetMinutes).Hour;
        return hour >= window.FromHour && hour < window.ToHour;
    }

    /// <summary>
    /// The gates of every kind that are plain facts of the contact row: engagement enabled for the id, the player reachable (<see cref="BotContactService.ReachableWhen"/>) and not
    /// muted, fewer than <see cref="EngagementRules.IgnoredQuietAfter"/> ignored messages in a row, at least the daily cap since the last bot message and, after one ignored message,
    /// at least the back-off. Written once as an expression: the database applies it to find the candidates (<see cref="BotContactService.FindDueCandidatesAsync"/>) and
    /// <see cref="Evaluate"/> applies the very same expression to the loaded row, so the two can never disagree.
    /// </summary>
    public static Expression<Func<TelegramContact, bool>> StoredGates(DateTime at, EngagementRules rules, EngagementOptions options)
    {
        var (everyone, ids) = EnabledIds(options);
        var capEdge = at - TimeSpan.FromHours(rules.DailyCapHours);
        var backoffEdge = at - TimeSpan.FromHours(rules.IgnoredBackoffHours);
        var quietAfter = rules.IgnoredQuietAfter;

        Expression<Func<TelegramContact, bool>> own = c =>
            (everyone || ids.Contains(c.TelegramId))
            && c.MutedAtUtc == null
            && c.IgnoredStreak < quietAfter
            && (c.LastBotMessageUtc == null || (c.LastBotMessageUtc <= capEdge && (c.IgnoredStreak < 1 || c.LastBotMessageUtc <= backoffEdge)));
        return AndAlso(BotContactService.ReachableWhen(options.AllowSuffices), own);
    }

    /// <summary>
    /// The kind of message this contact is due for right now, or null. The common gates come first: <see cref="StoredGates"/>, not online, inside the send window. After
    /// them, in priority order and only for a hero with an away log (<paramref name="away"/>): <see cref="Killed"/> (the Auto-battle ended in death), <see cref="Found"/> (it ended
    /// on a find) and <see cref="Stopped"/> (it ended otherwise), each once per away period and only while the stop is at most <see cref="EngagementRules.EventDropAfterHours"/> old; <see cref="LevelUp"/> (levels
    /// gained since the hero left, or since the last level-up message, that unlocked a skill; only while the last level-up is at most that old); <see cref="Story"/> (away at
    /// least <see cref="EngagementRules.StoryMinAwayHours"/> with enough kills, a level gained or a recorded stop; once per away period and not when an event message was
    /// already sent in it). Last the <see cref="Nudge"/>: never nudged, no hero, and either no account yet (audience A: the Start was at least the nudge delay ago) or an account
    /// with no character (audience B: last seen in the game at least that long ago). <paramref name="hasHero"/> is "the account has at least one character";
    /// <paramref name="online"/> is "the account has a live game connection". Call <see cref="Resolve"/> on the contact first so the ignored streak is current.
    /// </summary>
    public static string? Evaluate(TelegramContact contact, bool hasHero, bool online, DateTimeOffset now, EngagementRules rules, EngagementOptions options, AwayCase? away = null)
    {
        var at = now.UtcDateTime;
        if (!StoredGates(at, rules, options).Compile()(contact)) return null;
        if (online || !InSendWindow(now, rules.SendWindow)) return null;

        if (away != null && (EventKind(away, at, rules) ?? (StoryDue(away, at, rules) ? Story : null)) is { } kind)
            return kind;

        if (contact.NudgeSentUtc == null && !hasHero)
        {
            var delay = TimeSpan.FromHours(rules.NudgeAfterHours);
            var since = contact.AccountId == null ? contact.StartedAtUtc : contact.LastSeenUtc ?? contact.LastLoginUtc;
            if (since is { } s && at - s >= delay)
                return Nudge;
        }
        return null;
    }

    /// <summary>The event message due for this away period, if any: how the Auto-battle ended, else a level-up that unlocked a skill. Events are news only for a while.</summary>
    private static string? EventKind(AwayCase away, DateTime at, EngagementRules rules)
    {
        var drop = TimeSpan.FromHours(rules.EventDropAfterHours);
        var log = away.Log;

        string? stop = log.StopReason switch
        {
            AutoBattleController.ReasonDied => Killed,
            AutoBattleController.ReasonTimeout or AutoBattleController.ReasonError => Stopped,
            AutoBattleController.ReasonFound => Found,
            _ => null,
        };
        if (stop != null && log.StoppedUtc is { } stopped && at - stopped <= drop && !away.SentKinds.Contains(stop))
            return stop;

        if (away.Level > away.FromLevel && away.Skills.Count > 0 && log.LastLevelUpUtc is { } up && at - up <= drop)
            return LevelUp;
        return null;
    }

    private static bool StoryDue(AwayCase away, DateTime at, EngagementRules rules) =>
        !away.EventSent && !away.SentKinds.Contains(Story)
        && at - away.Log.SinceUtc >= TimeSpan.FromHours(rules.StoryMinAwayHours)
        && (away.Log.Kills >= rules.StoryMinKills || away.Level > away.Log.StartLevel || away.Log.StopReason != null);

    /// <summary>
    /// The slot values of a message of <paramref name="kind"/> (the registry of <c>messages.json</c>; only the slots the kind lists there). Every value is a fact from the away log or
    /// the hero's row: <c>hero</c>, and for a story <c>kills</c> (counted by the server while the hero fought, not computed from the time away), <c>level</c> (now) and <c>hours</c> (whole
    /// hours since the hero left); for a find <c>kills</c> and <c>level</c> likewise (with <c>hero</c>); for a level-up <c>fromLevel</c>, <c>toLevel</c> (now) and <c>skill</c> (the unlocked skill names, joined with ", "). A nudge has none.
    /// </summary>
    public static IReadOnlyDictionary<string, object> SlotsFor(string kind, AwayCase? away, DateTime at)
    {
        if (away == null)
            return new Dictionary<string, object>();
        return kind switch
        {
            Story => new Dictionary<string, object>
            {
                ["hero"] = away.HeroName,
                ["kills"] = away.Log.Kills,
                ["level"] = away.Level,
                ["hours"] = (int)Math.Floor((at - away.Log.SinceUtc).TotalHours),
            },
            LevelUp => new Dictionary<string, object>
            {
                ["hero"] = away.HeroName,
                ["fromLevel"] = away.FromLevel,
                ["toLevel"] = away.Level,
                ["skill"] = string.Join(", ", away.Skills),
            },
            Found => new Dictionary<string, object>
            {
                ["hero"] = away.HeroName,
                ["level"] = away.Level,
                ["kills"] = away.Log.Kills,
            },
            Killed or Stopped => new Dictionary<string, object> { ["hero"] = away.HeroName },
            _ => new Dictionary<string, object>(),
        };
    }

    /// <summary>
    /// Which text list of a kind applies. A story is checked against the live world when the contact was looked at: the hero fighting right now (an orphan with Auto-battle on) allows
    /// <see cref="LiveTextsGroup"/>; Auto-battle off with no recorded stop (a restart took the orphan) allows <see cref="IdleTextsGroup"/>; a recorded stop gets the default
    /// <see cref="TextsGroup"/>, which claims nothing about the hero's state. Every other kind uses <see cref="TextsGroup"/>.
    /// </summary>
    public static string GroupFor(string kind, AwayCase? away) =>
        kind != Story || away == null ? TextsGroup
        : away.FightingNow ? LiveTextsGroup
        : away.Log.StopReason == null ? IdleTextsGroup
        : TextsGroup;

    /// <summary>
    /// What the <see cref="BotEventKinds.Reserved"/> event of a message says in its <c>Detail</c>: the kind, and for a level-up also the level it covered up to
    /// (<c>levelUp:7</c>), so the next level-up message of the same away period starts from there. <see cref="ParseReservedDetail"/> reads it back.
    /// </summary>
    public static string ReservedDetail(string kind, AwayCase? away) => kind == LevelUp && away != null ? $"{LevelUp}:{away.Level}" : kind;

    /// <summary>The kind (and, for a level-up, the level covered) a <see cref="ReservedDetail"/> text names; the kind is null for a text that is none of ours.</summary>
    public static (string? Kind, int? CoveredLevel) ParseReservedDetail(string? detail)
    {
        if (detail == null) return (null, null);
        var colon = detail.IndexOf(':');
        if (colon < 0) return (detail, null);
        return int.TryParse(detail.AsSpan(colon + 1), out var level) ? (detail[..colon], level) : (detail[..colon], null);
    }

    /// <summary>The kinds that are events (they replace a period's story).</summary>
    public static bool IsEvent(string kind) => EventKinds.Contains(kind);

    /// <summary>
    /// Judges the last bot message once its time has come: a message the player reacted to is resolved; one with no reaction that is older than the reaction window is
    /// resolved as ignored and adds one to <see cref="TelegramContact.IgnoredStreak"/>. Lazy, no timer: run it whenever the contact is touched, before <see cref="Reaction"/>.
    /// </summary>
    public static void Resolve(TelegramContact contact, DateTime now, EngagementRules rules)
    {
        if (contact.LastBotMessageUtc is not { } last || contact.LastBotMessageResolved) return;
        if (contact.LastBotMessageReactedUtc != null)
            contact.LastBotMessageResolved = true;
        else if (now - last > TimeSpan.FromHours(rules.ReactionWindowHours))
        {
            contact.IgnoredStreak++;
            contact.LastBotMessageResolved = true;
        }
    }

    /// <summary>
    /// The player did something that shows they are around (a Telegram login, a Start, a button tap, a mute / unmute): if the last message is still unjudged and
    /// within the reaction window it counts as reacted to, and the ignored streak starts again from 0 either way.
    /// </summary>
    public static void Reaction(TelegramContact contact, DateTime now, EngagementRules rules)
    {
        if (contact.LastBotMessageUtc is { } last && !contact.LastBotMessageResolved && now - last <= TimeSpan.FromHours(rules.ReactionWindowHours))
            contact.LastBotMessageReactedUtc = now;
        contact.IgnoredStreak = 0;
    }

    private static Expression<Func<T, bool>> AndAlso<T>(Expression<Func<T, bool>> first, Expression<Func<T, bool>> second)
    {
        var parameter = first.Parameters[0];
        var secondBody = new ParameterReplacer(second.Parameters[0], parameter).Visit(second.Body);
        return Expression.Lambda<Func<T, bool>>(Expression.AndAlso(first.Body, secondBody), parameter);
    }

    private sealed class ParameterReplacer(ParameterExpression from, ParameterExpression to) : ExpressionVisitor
    {
        protected override Expression VisitParameter(ParameterExpression node) => node == from ? to : base.VisitParameter(node);
    }
}
