using System.Collections.Generic;

/// <summary>Tunable knobs for <see cref="BuffTickController"/> — thin, single-constant config, following the same Config/Controller DI-consistency pattern as <see cref="CombatConfig"/>/<see cref="SkillsController"/>'s own <c>SkillConfig</c>.</summary>
public class BuffTickConfig
{
    /// <summary>
    /// How often the sweep fires, in real milliseconds. Does NOT need to line up with any buff's own
    /// <c>Definition.TickIntervalSeconds</c> — each <see cref="ActiveBuff.TimeSinceLastTickSeconds"/>
    /// accumulates real elapsed seconds independently and only fires its own OnTick once THAT crosses ITS
    /// OWN interval (see <see cref="UnitModel.FireDueTicks"/>), so this constant only trades off
    /// tick-timing precision (how close to a buff's true tick moment a real sweep actually lands) against
    /// sweep overhead — never correctness. 250ms mirrors <see cref="TriggerController.SweepIntervalMs"/>
    /// (this codebase's only other periodic full-registry sweep): coarse enough to be cheap, fine enough
    /// that even the fastest buff (1s TickIntervalSeconds — <see cref="Buff.TickIntervalSeconds"/>'s own
    /// documented default, "one old turn ~= one second") never drifts by more than a quarter of its own
    /// interval.
    /// </summary>
    public long SweepIntervalMs { get; init; } = 250;
}

/// <summary>
/// The missing piece <see cref="UnitModel.FireDueTicks"/>'s own doc comment describes: buffs apply
/// correctly today (via <see cref="EffectsController.ApplyResolvedEffect"/>/<see cref="UnitModel.ApplyEffectSingle"/>)
/// but nothing previously drove <see cref="UnitModel.BuffDurationsStep"/> or fired a buff's OnTick trigger
/// for a live actor — so every buff persisted forever and a DoT like <c>arcane_mark</c> never actually
/// ticked. This is that driver: a periodic sweep over every live actor with at least one active buff,
/// following the exact same self-rescheduling <see cref="TickScheduler"/> idiom
/// <see cref="TriggerController"/> (this codebase's other periodic full-registry sweep) already
/// established, rather than a <see cref="System.Threading.Timer"/> or a per-tick <see cref="GameLoop"/>
/// hook — <see cref="GameLoop"/> deliberately has no bulk "iterate all entities" step of its own.
///
/// For each swept actor: fires due OnTick triggers (<see cref="UnitModel.FireDueTicks"/>) and applies
/// every resulting effect against that actor's real HP via <see cref="EffectsController.ApplyTickEffect"/>
/// — same "engine produces effects, caller applies them" split
/// <see cref="EffectsController.ResolveAndApply"/>/<see cref="EffectsController.ApplyResolvedEffect"/>
/// already establishes for a skill's own effects — then publishes <see cref="BuffExpired"/> for whichever
/// buffs <see cref="UnitModel.BuffDurationsStep"/> (called inside <c>FireDueTicks</c>) actually removed
/// this sweep, detected by diffing <c>ActiveBuffs</c>' keys before/after.
///
/// Each buff ticks on its own independent schedule, starting from the moment IT was applied — this
/// class's sweep cadence (<see cref="BuffTickConfig.SweepIntervalMs"/>) is only how often it CHECKS every
/// buff, never a shared clock every buff resets onto; <see cref="ActiveBuff.TimeSinceLastTickSeconds"/> is
/// what actually guarantees that (see <see cref="UnitModel.FireDueTicks"/>'s own doc comment).
/// </summary>
public class BuffTickController
{
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly EntityRegistry _actors;
    private readonly GameEventBus _events;
    private readonly EffectsController _effects;
    private readonly BuffTickConfig _config;
    private readonly MovementController _movement;

    public BuffTickController(TickScheduler scheduler, TickClock clock, EntityRegistry actors, GameEventBus events, EffectsController effects, BuffTickConfig config, MovementController movement)
    {
        _scheduler = scheduler;
        _clock = clock;
        _actors = actors;
        _events = events;
        _effects = effects;
        _config = config;
        _movement = movement;
    }

    /// <summary>Starts the recurring sweep. Call once at startup, after <see cref="GameData.Load"/>/<see cref="BattleSystemDeserializer.LoadIntoContext"/> — same "call once" convention <see cref="TriggerController.Start"/> documents.</summary>
    public void Start() => ScheduleSweep();

    private void ScheduleSweep()
    {
        var nextTick = _clock.CurrentTick + TickMath.ToTicks(_config.SweepIntervalMs, _clock.TickLengthMs);
        _scheduler.Schedule(nextTick, Sweep);
    }

    private void Sweep()
    {
        var deltaSeconds = _config.SweepIntervalMs / 1000f;
        foreach (var actor in _actors.Actors)
        {
            if (actor.Destroyed || actor.Battle.ActiveBuffs.Count == 0) continue;
            SweepActor(actor, deltaSeconds);
        }

        ScheduleSweep();
    }

    /// <summary>One actor's worth of the sweep — public so tests can drive it directly without waiting on the real sweep cadence, same testability convention <see cref="TriggerController.SweepTrigger"/> already established.</summary>
    public void SweepActor(IActor actor, float deltaSeconds)
    {
        var buffsBefore = new HashSet<string>(actor.Battle.ActiveBuffs.Keys);
        var speedBefore = MovementController.EffectiveSpeed(actor);

        var fired = actor.Battle.FireDueTicks(deltaSeconds);
        foreach (var (caster, effect) in fired) _effects.ApplyTickEffect(actor, caster as IActor, effect);

        foreach (var buffId in buffsBefore)
            if (!actor.Battle.ActiveBuffs.ContainsKey(buffId))
                _events.Publish(new BuffExpired(actor, buffId));

        // A naturally-expired Slow/MoveSpeedBonus-carrying buff needs the same in-flight recalculation an
        // explicit apply/remove already gets — see MovementController.RecalculateSpeed's own doc comment.
        if (Math.Abs(MovementController.EffectiveSpeed(actor) - speedBefore) >= 0.0001) _movement.RecalculateSpeed(actor);
    }
}
