using System;

/// <summary>
/// PvP flag/karma state for a player — see <see cref="PlayerActor.Flag"/>. Plain mutable POCO, the same
/// convention as <see cref="HealthState"/>/<see cref="MovementState"/>; only <see cref="PlayerActor"/>
/// carries this — NPCs never flag or become PK (see <see cref="FlagController"/>'s own doc comment, and
/// <see cref="CombatService"/>'s player-target attackability overload, which is the only thing that
/// actually reads <see cref="IsFlagged"/>/<see cref="IsPk"/>). In-memory/session-only, same lifecycle as
/// every other <c>*State</c> sibling here — reset on reconnect, no DB column (this pass doesn't persist PK
/// reputation across logins; see <see cref="FlagController"/>'s own doc comment for why that's a deliberate
/// scope cut, not an oversight).
/// </summary>
public class FlagState
{
    /// <summary>
    /// Currently attackable by anyone without needing <c>force</c> — set by <see cref="FlagController.Flag"/>
    /// whenever this player LANDS a hit on another player (whether that hit was only possible via force, or
    /// because the target was already Flagged/PK — see that method's own doc comment for why landing a hit
    /// always (re)Flags the one who landed it, not the one who got hit). Cleared once
    /// <see cref="FlagExpiresAtMs"/> passes with no further flag-triggering hit refreshing it first.
    /// </summary>
    public bool IsFlagged { get; set; }

    /// <summary>
    /// Absolute clock-ms deadline (<see cref="System.DateTimeOffset.UtcNow"/>-based, the same
    /// self-expiring-timestamp idiom every wire packet in this codebase already uses) this player's current
    /// Flagged window lapses at — meaningless while <see cref="IsFlagged"/> is false. Each new flag-triggering
    /// hit against/by this player pushes this further out (refreshes, not stacks) rather than starting a
    /// second independent timer — same "each new application resets the clock" idiom this game's buff system
    /// already uses for a re-applied buff's duration.
    /// </summary>
    public long FlagExpiresAtMs { get; set; }

    /// <summary>
    /// The scheduled tick-callback that will clear <see cref="IsFlagged"/> once <see cref="FlagExpiresAtMs"/>
    /// passes — stashed here (not just carried in the scheduled closure) so a later flag-refresh can cancel
    /// and reschedule the SAME follow-up against the new, later deadline instead of letting the stale one fire
    /// early, the same reasoning <see cref="MovementState.ScheduledId"/>'s own doc comment gives for an
    /// in-flight move's arrival callback.
    /// </summary>
    public Guid? UnflagScheduleId { get; set; }

    /// <summary>
    /// Permanently true once this player has landed a killing blow on a player who was NOT Flagged at the
    /// moment of death (see <see cref="FlagController"/>'s own doc comment for the exact rule) — no
    /// expiry/decay/redemption mechanic in this pass, so this only ever flips false→true, never back. Like
    /// <see cref="IsFlagged"/>, also makes this player freely attackable by anyone without force (a PK
    /// reputation is just as much "fair game" as a fresh Flag) — but grants no special privilege on this
    /// player's OWN outgoing attacks: attacking someone else still follows the ordinary force/Flagged/PK gate
    /// on THAT target, same as any other player.
    /// </summary>
    public bool IsPk { get; set; }

    /// <summary>
    /// The one shared "is this player a legal target right now" rule — <paramref name="force"/> (an
    /// explicit force-attack/force-cast gesture), OR already <see cref="IsFlagged"/>, OR already
    /// <see cref="IsPk"/>. Originally lived only as <see cref="CombatService"/>'s private
    /// <c>IsAttackable(PlayerActor, bool)</c> predicate for the regular-attack path; pulled onto this class
    /// so <see cref="SkillsController"/>'s skill-cast path (both the initial cast-target validity check and
    /// a traveling skillshot's own per-tick hit predicate) can share the exact same rule instead of
    /// re-deriving it a second/third time — see that controller's own doc comments for where this gets
    /// called from.
    /// </summary>
    public bool AttackableWithForce(bool force) => force || IsFlagged || IsPk;
}
