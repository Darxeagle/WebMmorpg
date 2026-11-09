using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="LootController"/>, the same role <see cref="CombatService"/>
/// plays for combat: resolves the live actor for a character id via <see cref="EntityRegistry"/> and issues
/// the pickup command against it. One-way: enqueues onto <see cref="GameLoop"/> and returns immediately —
/// the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast (<c>Inventory</c>
/// on success via <see cref="InventoryController"/>, <c>LootDespawn</c> either way), not a synchronous reply.
/// </summary>
public class LootService
{
    private readonly LootController _loot;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public LootService(LootController loot, EntityRegistry entities, GameLoop loop)
    {
        _loot = loot;
        _entities = entities;
        _loop = loop;
    }

    public Task PickupItemAsync(int characterId, int groundItemId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var item = _entities.GetGroundItem(groundItemId);
            if (player != null && item != null) _loot.TryStartPickup(player, item);
        });
        return Task.CompletedTask;
    }
}
