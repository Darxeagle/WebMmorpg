/// <summary>Tunable knob for <see cref="AutoQuestOfferSweep"/>, the same Config/Controller shape as <see cref="ManaRegenConfig"/>.</summary>
public class AutoQuestConfig
{
    /// <summary>How often every player's auto-quest offer is re-checked, in real milliseconds: the "minutes since the hero was created" trigger moves with the clock, not with an event, so only a sweep sees it.</summary>
    public long SweepIntervalMs { get; init; } = 10_000;
}

/// <summary>
/// The slow tick of the auto quests: every <see cref="AutoQuestConfig.SweepIntervalMs"/> each live player's offer is re-evaluated (<see cref="QuestController.RefreshAutoOffers"/>), which announces a quest whose
/// time trigger has just come true. Everything else that changes an offer (a kill, a level-up, a quest change) re-checks it on its own event. The shared sweep idiom of <see cref="PlayerSweepController"/>.
/// </summary>
public class AutoQuestOfferSweep : PlayerSweepController
{
    private readonly QuestController _quests;

    public AutoQuestOfferSweep(TickScheduler scheduler, TickClock clock, EntityRegistry actors, QuestController quests, AutoQuestConfig config)
        : base(scheduler, clock, actors, config.SweepIntervalMs)
    {
        _quests = quests;
    }

    protected override void SweepPlayer(PlayerActor player) => _quests.RefreshAutoOffers(player);
}
