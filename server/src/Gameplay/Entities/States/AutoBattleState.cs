using System;
using System.Collections.Generic;

/// <summary>
/// A player's Auto-battle driver state — see <see cref="PlayerActor.AutoBattle"/> and
/// <see cref="AutoBattleController"/>, which owns every write to it (nothing else should mutate it; the
/// fields are public so tests and the network layer's packet builders can read them). Plain mutable POCO
/// with the same convention and lifecycle as <see cref="FlagState"/>: session-only, in-memory, no DB column.
/// Everything time-related is in TICKS (<see cref="TickClock.CurrentTick"/>), never wall-clock — a test's
/// manual game loop advances ticks without any real time passing (see <see cref="SkillsController"/>'s own
/// tick-based cooldown ledger for the same reasoning).
/// Keyed by plain ids (NPC id → tick / count), never by <see cref="IActor"/> reference: BUGS.md warns about
/// actor-keyed dictionaries going stale across respawn.
/// </summary>
public class AutoBattleState
{
    /// <summary>Whether the driver is running for this player. False = every other field below is meaningless (except <see cref="SkillIds"/>, which survives an off/on cycle so a toggle that omits the list keeps the previous one).</summary>
    public bool Enabled { get; set; }

    /// <summary>The accepted rotation, in the client's slot order: template ids of known skills, deduplicated — see <see cref="AutoBattleController.Enable"/>. Empty = basic attack only.</summary>
    public List<int> SkillIds { get; set; } = new();

    /// <summary>The point the seek radius and the leash are measured from: the position when Auto-battle was enabled, and again each time the driver leaves a pause (the player walked, fought or interacted by hand — wherever they ended up is the new "home" for the hunt).</summary>
    public Position Anchor { get; set; }

    /// <summary>The NPC currently being fought ("sticky" — kept until it dies, leaves, is blacklisted or breaches the leash, so the driver doesn't flip between two equidistant monsters), or null while seeking.</summary>
    public int? TargetId { get; set; }

    /// <summary>
    /// True while the active cast in <see cref="SkillsController"/> is one this driver started. Distinguishes the
    /// driver's own swing from a fight the player started by hand (<c>AttackStart</c>/<c>CastSkillStart</c>): the
    /// driver ADOPTS the latter (stays out of the way, never overrides it) and, on disabling, cancels only a cast
    /// it owns. Cleared whenever no cast is active and whenever a manual action hands the slot back to the player.
    /// </summary>
    public bool OwnsCast { get; set; }

    /// <summary>The driver stays paused until the clock reaches this tick: set by <see cref="AutoBattleController.NoteManualAction"/> from the network layer's pre-dispatch hook (movement packets hold it 1.5 s past the LAST such packet, other manual actions a quarter second).</summary>
    public long ResumeAtTick { get; set; }

    /// <summary>The pause reason the hold currently stands for: "moving" for a movement hold, null for the short post-action hold (which stays silent — the real reason, if any, shows up as soon as the action's effect is visible).</summary>
    public string? HoldReason { get; set; }

    /// <summary>NPC id → tick until which the NPC is not a valid target (3 s after pulling out of the leash, 5 s after a failed engage). Expired entries are pruned lazily.</summary>
    public Dictionary<int, long> Blacklist { get; } = new();

    /// <summary>NPC id → consecutive auto-attack engages against it that ended without the player landing a hit; reset by the player's next hit on it. See <see cref="AutoBattleConfig.MaxEngageFailures"/>.</summary>
    public Dictionary<int, int> EngageFailures { get; } = new();

    /// <summary>True from the moment the driver starts an auto-attack on <see cref="TargetId"/> until a hit lands (or the driver deliberately swaps it for a skill): if the cast is gone while this is still set and the target lives, the engage failed (no line of sight, ...) — one strike toward the blacklist.</summary>
    public bool AutoEngaged { get; set; }

    /// <summary>The no-hit watchdog's deadline (see <see cref="AutoBattleConfig.NoHitTimeoutMs"/>): the tick at which a target the player has landed no hit on is given up. 0 = not armed — it is armed by the first tick that works on a target and re-armed by every hit the player lands on it; a pause, a released target and a driver restart disarm it.</summary>
    public long NoHitDeadlineTick { get; set; }

    /// <summary>True while the driver is paused (hold, foreign cast, interaction); the next tick that finds nothing holding it back re-takes <see cref="Anchor"/> and clears this.</summary>
    public bool WasPaused { get; set; }

    /// <summary>Earliest tick at which the "nothing to hit" seek scan may run again (a 500 ms back-off so an empty field isn't re-scanned every tick).</summary>
    public long NextScanTick { get; set; }

    /// <summary>The scheduled next driver tick (null = none scheduled), so disabling can cancel it and a kill can pull it forward.</summary>
    public Guid? TickId { get; set; }

    /// <summary>The tick <see cref="TickId"/> is due at.</summary>
    public long NextTickAt { get; set; }

    // Last status published to the owner (see AutoBattleChanged) — a new publish happens only when the tuple differs.
    public bool PublishedEnabled { get; set; }
    public string PublishedStatus { get; set; } = AutoBattleController.StatusStopped;
    public string PublishedReason { get; set; } = "";
    public int? PublishedTargetId { get; set; }

    /// <summary>
    /// Clears everything the driver accumulates while running — target, owned cast, holds, blacklist, failure counts, flags and
    /// the scheduled-tick handle — but keeps <see cref="Enabled"/>, the rotation (<see cref="SkillIds"/>) and the published-status
    /// memory. Only forgets the tick's id: cancelling the scheduled callback itself is the controller's job (it owns the scheduler)
    /// and must happen first.
    /// </summary>
    public void ResetRuntime()
    {
        TickId = null;
        TargetId = null;
        OwnsCast = false;
        ResumeAtTick = 0;
        HoldReason = null;
        Blacklist.Clear();
        EngageFailures.Clear();
        AutoEngaged = false;
        WasPaused = false;
        NoHitDeadlineTick = 0;
        NextScanTick = 0;
    }

    /// <summary>Forgets the last status published to the owner (back to "stopped", no reason, no target) — a silent stop publishes nothing, and the next real status must not be suppressed as "unchanged".</summary>
    public void ResetPublished()
    {
        PublishedEnabled = false;
        PublishedStatus = AutoBattleController.StatusStopped;
        PublishedReason = "";
        PublishedTargetId = null;
    }
}
