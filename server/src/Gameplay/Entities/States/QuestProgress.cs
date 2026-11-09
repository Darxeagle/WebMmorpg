public enum QuestState
{
    Active = 0,
    Completed = 1
}

/// <summary>One quest's live progress slot for a <see cref="PlayerActor"/> — the same per-actor runtime-state role <see cref="HealthState"/>/<see cref="MovementState"/> play. <see cref="Progress"/> only means anything for a <see cref="QuestObjectiveKind.Kill"/> quest; a <see cref="QuestObjectiveKind.Collect"/> quest's progress is derived live from inventory instead (see QuestController.ProgressValue) and leaves this at 0. <see cref="InteractedNpcIds"/> is the equivalent persisted-progress slot for a <see cref="QuestObjectiveKind.Talk"/> quest — a set rather than a counter so re-talking to the same NPC instance doesn't inflate progress.</summary>
public class QuestProgress
{
    public QuestState State { get; set; }
    public int Progress { get; set; }
    /// <summary>UTC day index (days since the Unix epoch, see QuestController.DayIndex) of the last turn-in; 0 = never. A repeatable quest is offered again only on a later day.</summary>
    public int CompletedDay { get; set; }
    /// <summary>How many times this quest has been turned in; survives a repeatable quest's re-accept.</summary>
    public int TimesCompleted { get; set; }
    public System.Collections.Generic.HashSet<int> InteractedNpcIds { get; set; } = new();

    /// <summary>A private deep copy (the NPC set copied too), safe to hand to another thread - the one place that lists every field, so a new field is added HERE and in <see cref="BeginAttempt"/>/<see cref="Restore"/> only.</summary>
    public QuestProgress Clone() => new()
    {
        State = State,
        Progress = Progress,
        CompletedDay = CompletedDay,
        TimesCompleted = TimesCompleted,
        InteractedNpcIds = new System.Collections.Generic.HashSet<int>(InteractedNpcIds),
    };

    /// <summary>Starts (or restarts, for a repeatable quest) an attempt: Active with no objective progress, keeping the history (<see cref="CompletedDay"/>, <see cref="TimesCompleted"/>). The accept transition; <see cref="Restore"/> is its inverse.</summary>
    public void BeginAttempt()
    {
        State = QuestState.Active;
        ResetAttempt();
    }

    /// <summary>Abandons the running attempt of a quest that was completed before: back to Completed with the attempt's progress dropped (the history is kept). The cancel transition, inverse of <see cref="BeginAttempt"/>.</summary>
    public void Restore()
    {
        State = QuestState.Completed;
        ResetAttempt();
    }

    private void ResetAttempt()
    {
        Progress = 0;
        InteractedNpcIds.Clear();
    }
}
