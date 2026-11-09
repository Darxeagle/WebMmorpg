/// <summary>
/// The self-rescheduling "visit every live player once per interval" sweep that <see cref="ManaRegenController"/> and
/// <see cref="HealthRegenController"/> share — the same <see cref="TickScheduler"/> sweep idiom
/// <see cref="BuffTickController"/>/<see cref="TriggerController"/> establish, rather than a
/// <see cref="System.Threading.Timer"/> or a per-tick <see cref="GameLoop"/> hook. Players only: NPCs have no mana pool and
/// no regeneration rule, so this walks <see cref="EntityRegistry.Players"/>, not <see cref="EntityRegistry.Actors"/>.
/// Subclasses implement <see cref="SweepPlayer"/> and may read <see cref="Clock"/> for the current tick.
/// </summary>
public abstract class PlayerSweepController
{
    private readonly TickScheduler _scheduler;
    private readonly EntityRegistry _actors;
    private readonly long _sweepIntervalMs;

    protected TickClock Clock { get; }

    protected PlayerSweepController(TickScheduler scheduler, TickClock clock, EntityRegistry actors, long sweepIntervalMs)
    {
        _scheduler = scheduler;
        Clock = clock;
        _actors = actors;
        _sweepIntervalMs = sweepIntervalMs;
    }

    /// <summary>Starts the recurring sweep. Call once at startup, next to the other <c>.Start()</c> calls.</summary>
    public void Start() => ScheduleSweep();

    private void ScheduleSweep()
    {
        var nextTick = Clock.CurrentTick + TickMath.ToTicks(_sweepIntervalMs, Clock.TickLengthMs);
        _scheduler.Schedule(nextTick, Sweep);
    }

    private void Sweep()
    {
        foreach (var player in _actors.Players)
        {
            if (player.Destroyed) continue;
            SweepPlayer(player);
        }

        ScheduleSweep();
    }

    /// <summary>One live player's share of a sweep.</summary>
    protected abstract void SweepPlayer(PlayerActor player);
}
