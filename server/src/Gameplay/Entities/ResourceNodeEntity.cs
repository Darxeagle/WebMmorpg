/// <summary>
/// A gatherable world object (e.g. one tree) growing at a fixed position within its zone.
/// <see cref="Available"/> flips false the instant it's gathered — the visible "depleted stump" window
/// (see <c>CanvasView</c>'s client-side rendering) — and once its template's respawn timer elapses this
/// instance is removed from <see cref="EntityRegistry"/>/the spatial grid for good (mirrors
/// <see cref="NpcController.HandleDeath"/>'s grid removal), replaced by a fresh instance at a new random
/// point in its zone rather than reset in place the way <see cref="NpcController.Respawn"/> resets an NPC
/// — a node carries no identity worth preserving across gathers. A first-class <see cref="IEntity"/> (not
/// just server-side placement data) so it participates in the same storage/visibility machinery every
/// other world object does — <see cref="ResourceNodeController"/> owns its lifecycle end to end.
/// Implements <see cref="IGatherable"/> so a player can channel-gather it via
/// <see cref="InteractMovementController"/>/<see cref="GatherController"/>, the same generic
/// approach-then-act mechanism combat uses.
/// </summary>
public class ResourceNodeEntity : IEntity, IGatherable
{
    public int Id { get; set; }
    public EntityType Type => EntityType.resourceNode;
    public bool Destroyed { get; set; }
    public Position Position { get; set; }
    public string MapId { get; set; }
    public ResourceNodeTemplate Template { get; init; }
    public bool Available { get; set; } = true;

    public double InteractRange => 80.0; // same as every other player-world InteractRange (Merchant/Quest)
    public long DurationMs => Template.GatherMs;
    public bool CanInteract => Available && !Destroyed;
}
