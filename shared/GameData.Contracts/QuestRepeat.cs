/// <summary>
/// Whether a <see cref="QuestTemplate"/> can be taken again after it is turned in (the bounty-board mechanism). Authored in the
/// Quests tab's column W (<c>Repeat</c>, blank = <see cref="None"/>). A repeatable quest must never be anyone's prerequisite
/// (<see cref="QuestTemplate.RequiresQuestId"/> / <see cref="QuestTemplate.ExtraRequiresQuestIds"/>) nor a vendor's shop gate:
/// re-accepting it flips its state off Completed, which would re-lock whatever read that state (LocationSync validation enforces it).
/// </summary>
public enum QuestRepeat
{
    /// <summary>An ordinary one-shot quest.</summary>
    None = 0,
    /// <summary>Offered again once per UTC day: from the day after its last turn-in.</summary>
    Daily = 1,
    /// <summary>Like <see cref="Daily"/>, but only on the days it is in the board's slate: 3 consecutive quests of the pool "every Rotating quest of the same giver NPC", advancing by 3 per UTC day (see BountyBoard). Never offered outside the slate, the first time included.</summary>
    Rotating = 2
}
