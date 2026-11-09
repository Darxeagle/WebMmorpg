/// <summary>
/// An entity a player (or, in principle, an NPC) can channel a timed interaction against — approached
/// automatically if out of range, then held in place for <see cref="DurationMs"/> before the interaction
/// resolves. See <see cref="InteractMovementController"/>, the same approach-then-act state machine
/// <see cref="SkillsController"/> already runs for every skill cast (auto-attack included), generalized to
/// any entity implementing this rather than hardcoded to combat semantics. <see cref="ResourceNodeEntity"/> is the
/// first implementer (player-facing gathering); a future long, non-combat quest interaction with an NPC or
/// world object can implement it the same way.
/// </summary>
public interface IGatherable : IEntity
{
    /// <summary>How close the actor needs to be — same order of magnitude as every other player-world InteractRange (Merchant/Quest both use 80).</summary>
    double InteractRange { get; }

    /// <summary>How long the channel takes once in range, before <see cref="InteractMovementController"/> resolves it.</summary>
    long DurationMs { get; }

    /// <summary>Whether this entity can currently be interacted with (e.g. a resource node mid-respawn). Re-checked both when starting and when the channel resolves — it may have changed (someone else finished it first) while this one was channeling.</summary>
    bool CanInteract { get; }
}
