public class CharacterQuest
{
    public int Id { get; set; }
    public int CharacterId { get; set; }
    public int QuestId { get; set; }
    /// <summary>Mirrors <see cref="QuestState"/> as a plain int, the same "no enum column type" convention <see cref="CharacterItem.Slot"/> already follows for <see cref="EquipSlot"/>.</summary>
    public int State { get; set; }
    /// <summary>Kill-objective counter — meaningless (left at 0) for a Collect-objective quest, whose progress is derived live from inventory instead. See <see cref="QuestObjectiveKind"/>.</summary>
    public int Progress { get; set; }
    /// <summary>UTC day index (days since the Unix epoch, see <see cref="QuestController.DayIndex"/>) the quest was last turned in on; 0 = never. Only a repeatable quest (<see cref="QuestTemplate.Repeat"/>) reads it.</summary>
    public int CompletedDay { get; set; }
    /// <summary>How many times the quest has been turned in (every quest counts, not only repeatable ones).</summary>
    public int TimesCompleted { get; set; }

    /// <summary>The row for one persisted quest slot - with <see cref="ToProgress"/> the single <see cref="QuestProgress"/> &lt;-&gt; row mapping (PlayerService persists and loads through it).</summary>
    public static CharacterQuest FromProgress(int characterId, int questId, QuestProgress progress) => new()
    {
        CharacterId = characterId,
        QuestId = questId,
        State = (int)progress.State,
        Progress = progress.Progress,
        CompletedDay = progress.CompletedDay,
        TimesCompleted = progress.TimesCompleted,
    };

    /// <summary>The live progress this row stores. <see cref="QuestProgress.InteractedNpcIds"/> is not persisted (a known gap, see the skipped test in PlayerServiceQuestPersistenceTests), so it starts empty.</summary>
    public QuestProgress ToProgress() => new() { State = (QuestState)State, Progress = Progress, CompletedDay = CompletedDay, TimesCompleted = TimesCompleted };
}
