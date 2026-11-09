using System;

/// <summary>Tunable knobs for <see cref="ManaRegenController"/> — thin, two-constant config, same Config/Controller DI-consistency pattern as <see cref="BuffTickConfig"/>/<see cref="SkillConfig"/>.</summary>
public class ManaRegenConfig
{
    /// <summary>How often the sweep fires, in real milliseconds. Mirrors <see cref="BuffTickConfig.SweepIntervalMs"/>'s role, but this one IS load-bearing for the regen math: it's deliberately exactly 1000ms so <see cref="RegenPerSecond"/> can be a flat per-sweep delta (see that property's own doc comment) instead of needing a fractional accumulator.</summary>
    public long SweepIntervalMs { get; init; } = 1000;

    /// <summary>
    /// Mana restored per sweep. NOT a per-second rate requiring a <see cref="BuffTickConfig"/>-style
    /// fractional accumulator (contrast <see cref="ActiveBuff.TimeSinceLastTickSeconds"/>, which exists
    /// because a buff's own tick interval rarely lines up with the sweep cadence checking it) — here
    /// <see cref="SweepIntervalMs"/> is pinned to exactly 1000ms and <see cref="ManaState.Mp"/> is already
    /// an int, so this value simply IS the whole-number amount added once per sweep, with zero rounding
    /// error to accumulate. If <see cref="SweepIntervalMs"/> is ever changed to something other than a
    /// clean 1000ms multiple, this field's meaning changes with it (it stops being a literal "per second"
    /// rate) — same tradeoff <see cref="BuffTickConfig.SweepIntervalMs"/>'s own doc comment describes for
    /// its sweep, just without that class's need for independent per-holder accumulation.
    /// </summary>
    public int RegenPerSecond { get; init; } = 2;
}

/// <summary>
/// Passive mana regeneration — the gap <see cref="ManaState"/>'s own doc comment used to flag ("no passive
/// regen"). Players only: NPCs default to Mp=0/MaxMp=0 and never cast skills (see <see cref="ActorBase.Mana"/>'s
/// own doc comment), so this sweeps <see cref="EntityRegistry.Players"/>, not <see cref="EntityRegistry.Actors"/>.
/// Same self-rescheduling <see cref="TickScheduler"/> sweep idiom <see cref="BuffTickController"/>/
/// <see cref="TriggerController"/> already establish, rather than a <see cref="System.Threading.Timer"/> or a
/// per-tick <see cref="GameLoop"/> hook (which deliberately has no bulk "iterate all entities" step of its own) —
/// that shared sweep lives in <see cref="PlayerSweepController"/> (its sibling is <see cref="HealthRegenController"/>).
/// Unlike <see cref="BuffTickController.Start"/>, <c>Start()</c> needs no <see cref="BattleContext"/>/<see cref="GameData"/> preconditions.
/// </summary>
public class ManaRegenController : PlayerSweepController
{
    private readonly GameEventBus _events;
    private readonly ManaRegenConfig _config;

    public ManaRegenController(TickScheduler scheduler, TickClock clock, EntityRegistry actors, GameEventBus events, ManaRegenConfig config)
        : base(scheduler, clock, actors, config.SweepIntervalMs)
    {
        _events = events;
        _config = config;
    }

    protected override void SweepPlayer(PlayerActor player)
    {
        if (player.Mana.Mp >= player.Mana.MaxMp) return;

        var newMp = Math.Min(player.Mana.MaxMp, player.Mana.Mp + _config.RegenPerSecond);
        if (newMp != player.Mana.Mp)
        {
            player.Mana.Mp = newMp;
            _events.Publish(new ManaChanged(player, player.Mana.Mp, player.Mana.MaxMp));
        }
    }
}
