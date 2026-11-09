/// <summary>
/// Shared "where is this entity right now, mid-move" shape and math, used by both player and NPC
/// movement so the interpolation/travel-time formulas aren't re-derived per entity kind.
/// </summary>
public class MovementState
{
    public Position Pos { get; set; }
    public bool IsMoving { get; set; }

    /// <summary>The current move is a forced flight (a timed knockback, a dash), not the actor's own walk/flee: death does not cancel it (see <see cref="MovementController.HaltWalkOnDeath"/>).</summary>
    public bool IsDisplacement { get; set; }

    // Fields populated while IsMoving == true
    public Position StartPos { get; set; }
    public Position DestPos { get; set; }
    public long StartTimeMs { get; set; }
    public long ArrivalTimeMs { get; set; }
    public Guid? ScheduledId { get; set; }

    /// <summary>The current move's own arrival callback — stashed here (not just carried in the scheduled
    /// closure) so <see cref="MovementController.RecalculateSpeed"/> can re-schedule the SAME follow-up
    /// against a freshly-computed arrival time when something affecting travel speed changes mid-flight,
    /// instead of losing it (e.g. a skill's hit/knockback sequence waiting on this move's real arrival).</summary>
    public Action<IActor> OnArrived { get; set; }
}
