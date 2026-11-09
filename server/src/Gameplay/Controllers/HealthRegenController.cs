using System;

/// <summary>Tunable knobs for <see cref="HealthRegenController"/> — same Config/Controller DI shape as <see cref="ManaRegenConfig"/>/<see cref="SkillConfig"/>; tests set it through the <c>TestServices.Build</c> parameter.</summary>
public class HealthRegenConfig
{
    /// <summary>How often the sweep runs, in real milliseconds. The amount per sweep scales with it, so changing this never changes the per-second rate.</summary>
    public long SweepIntervalMs { get; init; } = 1000;

    /// <summary>A player must have neither taken nor dealt damage for this long before regeneration starts (owner decision: 8 seconds).</summary>
    public long QuietBeforeRegenMs { get; init; } = 8000;

    /// <summary>Fraction of max HP regenerated per second once the quiet spell has passed (owner decision: 2%).</summary>
    public double RegenFractionPerSecond { get; init; } = 0.02;

    /// <summary>Clients hear about regeneration (<see cref="ActorHealed"/>) at most this often; HP gained in between is added up and sent together.</summary>
    public long BroadcastIntervalMs { get; init; } = 1000;
}

/// <summary>
/// Weak passive HP regeneration (owner decision "free death + weak out-of-combat regen"): a living player who has neither
/// taken nor dealt damage for <see cref="HealthRegenConfig.QuietBeforeRegenMs"/> regenerates
/// <see cref="HealthRegenConfig.RegenFractionPerSecond"/> of max HP per second until full. Any <see cref="ActorDamaged"/>
/// with the player on either side (attacker or target, including damage-over-time and hazards) restarts the quiet spell.
/// No regeneration while dead or already at full HP. Each regenerating sweep publishes <see cref="ActorHealed"/>, batched
/// to at most one per <see cref="HealthRegenConfig.BroadcastIntervalMs"/> (the final top-up to full is always sent).
/// The sweep itself is <see cref="PlayerSweepController"/>'s, shared with <see cref="ManaRegenController"/>.
/// </summary>
public class HealthRegenController : PlayerSweepController
{
    private readonly GameEventBus _events;
    private readonly HealthRegenConfig _config;

    public HealthRegenController(TickScheduler scheduler, TickClock clock, EntityRegistry actors, GameEventBus events, HealthRegenConfig config)
        : base(scheduler, clock, actors, config.SweepIntervalMs)
    {
        _events = events;
        _config = config;
        events.Subscribe<ActorDamaged>(OnActorDamaged);
    }

    private void OnActorDamaged(ActorDamaged e)
    {
        if (e.Target is PlayerActor target) MarkInCombat(target);
        if (e.Attacker is PlayerActor attacker) MarkInCombat(attacker);
    }

    /// <summary>Restarts the quiet spell and drops the half-finished batch — the damage packet already carried the authoritative HP.</summary>
    private void MarkInCombat(PlayerActor player)
    {
        player.Regen.LastCombatTick = Clock.CurrentTick;
        player.Regen.Carry = 0;
        player.Regen.PendingBroadcast = 0;
    }

    protected override void SweepPlayer(PlayerActor player)
    {
        var health = player.Health;
        var state = player.Regen;
        if (health.Hp <= 0) return; // dead: nothing to regenerate (the respawn heals fully)
        if (health.Hp >= health.MaxHp)
        {
            state.Carry = 0;
            state.PendingBroadcast = 0;
            return;
        }

        var quietTicks = TickMath.ToTicks(_config.QuietBeforeRegenMs, Clock.TickLengthMs);
        if (state.LastCombatTick is { } last && Clock.CurrentTick - last < quietTicks) return;

        state.Carry += health.MaxHp * _config.RegenFractionPerSecond * (_config.SweepIntervalMs / 1000.0);
        var whole = (int)Math.Floor(state.Carry + 1e-9);
        if (whole <= 0) return;

        whole = Math.Min(whole, health.MaxHp - health.Hp);
        state.Carry = Math.Max(0, state.Carry - whole);
        health.Hp += whole;
        state.PendingBroadcast += whole;

        var broadcastTicks = TickMath.ToTicks(_config.BroadcastIntervalMs, Clock.TickLengthMs);
        var due = health.Hp >= health.MaxHp || state.LastBroadcastTick is not { } sent || Clock.CurrentTick - sent >= broadcastTicks;
        if (!due) return;

        _events.Publish(new ActorHealed(player, state.PendingBroadcast, health.Hp, health.MaxHp));
        state.PendingBroadcast = 0;
        state.LastBroadcastTick = Clock.CurrentTick;
    }
}
