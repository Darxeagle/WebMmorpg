/// <summary>
/// An item lying on the ground, pending pickup or despawn. Stationary — <see cref="Position"/> is a
/// plain field, never interpolated the way <see cref="ActorBase.Position"/> is (ground items never
/// move). Lives purely in <see cref="EntityRegistry"/>/the spatial grid; <see cref="LootController"/>
/// owns its lifecycle end to end. Implements <see cref="IGatherable"/> so a player can auto-approach it
/// via <see cref="InteractMovementController"/> — <see cref="LootController.TryStartPickup"/> — instead of
/// a too-far click silently no-oping.
/// </summary>
public class ItemEntity : IEntity, IGatherable
{
    public int Id { get; set; }
    public EntityType Type => EntityType.item;
    public bool Destroyed { get; set; }
    public Position Position { get; set; }
    public string MapId { get; set; }
    public int TemplateId { get; init; }
    public int Count { get; init; }

    // IGatherable — same InteractRange LootConfig.PickupRange already defaults to. DurationMs 0: picking
    // up a ground item has no channel, just an approach. CanInteract doesn't need to detect "already
    // picked up" itself (Destroyed is never actually set on removal, same as ResourceNodeEntity leaves
    // Available as the real signal) — TryPickup/TryPickupForNpc already re-fetch by id from
    // EntityRegistry and no-op safely if it's gone, so this is just interface-shape compliance.
    public double InteractRange => 60.0;
    public long DurationMs => 0;
    public bool CanInteract => !Destroyed;
}
