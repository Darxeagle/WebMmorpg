/// <summary>
/// What the away messages are decided from, for one hero that has an away log: the hero's facts as they were when the contact was looked at (name, level, the saved
/// <see cref="AwayLog"/>, the live "fighting right now" check) and what the bot already said about this away period. Immutable, so <see cref="EngagementPolicy.Evaluate"/> and
/// <see cref="EngagementPolicy.SlotsFor"/> see one and the same snapshot. What was already said is not stored anywhere of its own: it is read back from the contact's
/// <see cref="BotEventKinds.Reserved"/> events since the hero left (<see cref="EngagementPolicy.ReservedDetail"/>), so there is one source of truth.
/// </summary>
/// <param name="FromLevel">Where the next level-up message starts: the level at departure, or the level the last level-up message of this period covered up to, whichever is higher.</param>
/// <param name="Skills">The names of the skills unlocked by the levels in (<paramref name="FromLevel"/>, <paramref name="Level"/>]; empty when no level was gained since.</param>
/// <param name="SentKinds">The kinds reserved for this contact since the hero left.</param>
public sealed record AwayCase(string HeroName, int Level, AwayLog Log, bool FightingNow, int FromLevel, IReadOnlyList<string> Skills, IReadOnlySet<string> SentKinds)
{
    /// <summary>An event message (killed, stopped, level-up) was already sent in this away period: it replaces the period's story.</summary>
    public bool EventSent => SentKinds.Any(EngagementPolicy.IsEvent);

    /// <summary>
    /// The case of the hero behind <paramref name="facts"/>, or null when it has no away log. <paramref name="reservedDetails"/> are the <c>Detail</c> texts of the contact's
    /// <see cref="BotEventKinds.Reserved"/> events since <see cref="AwayLog.SinceUtc"/>; <paramref name="skillsBetween"/> names the skills a level range unlocks
    /// (the names of <see cref="SkillBookController.SkillsUnlockedBetween"/>).
    /// </summary>
    public static AwayCase? From(AwayFacts facts, IEnumerable<string?> reservedDetails, Func<int, int, IReadOnlyList<string>> skillsBetween)
    {
        if (facts.Log is not { } log)
            return null;

        var sent = new HashSet<string>();
        int covered = log.StartLevel;
        foreach (var detail in reservedDetails)
        {
            var (kind, coveredLevel) = EngagementPolicy.ParseReservedDetail(detail);
            if (kind == null)
                continue;
            sent.Add(kind);
            if (kind == EngagementPolicy.LevelUp && coveredLevel > covered)
                covered = coveredLevel.Value;
        }

        var skills = facts.Level > covered ? skillsBetween(covered, facts.Level) : Array.Empty<string>();
        return new AwayCase(facts.HeroName, facts.Level, log, facts.FightingNow, covered, skills, sent);
    }
}
