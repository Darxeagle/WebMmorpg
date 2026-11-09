using System.Collections.Generic;
using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="InventoryController"/>, the same role
/// <see cref="CombatService"/> plays for combat: resolves the live actor for a character id via
/// <see cref="EntityRegistry"/> and issues inventory commands against it.
///
/// Mutating commands are one-way: they enqueue onto <see cref="GameLoop"/> and return immediately —
/// the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast
/// (<c>ItemAdded</c>/<c>ItemRemoved</c>/<c>ItemEquipped</c>/<c>ItemUnequipped</c>), not a synchronous
/// reply. <see cref="GiveItemAsync"/> is server/gameplay-triggered (loot, quest rewards) rather than
/// client-triggered — no network message maps to it today.
/// </summary>
public class InventoryService
{
    private readonly InventoryController _inventory;
    private readonly ItemUseController _itemUse;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public InventoryService(InventoryController inventory, ItemUseController itemUse, EntityRegistry entities, GameLoop loop)
    {
        _inventory = inventory;
        _itemUse = itemUse;
        _entities = entities;
        _loop = loop;
    }

    public Task GiveItemAsync(int characterId, int templateId, int count)
    {
        _loop.Enqueue(() =>
        {
            var actor = _entities.GetPlayer(characterId);
            if (actor != null) _inventory.AddItem(actor, templateId, count);
        });
        return Task.CompletedTask;
    }

    public Task EquipItemAsync(int characterId, int itemInstanceId)
    {
        _loop.Enqueue(() =>
        {
            var actor = _entities.GetPlayer(characterId);
            if (actor != null) _inventory.EquipItem(actor, itemInstanceId);
        });
        return Task.CompletedTask;
    }

    /// <summary>Uses one unit of a consumable from the bag (<see cref="ItemUseController.TryUse"/>) — one-way like equip: the outcome reaches the client as <c>ItemUsed</c>/<c>ItemUseRejected</c>/<c>ActorHealed</c>/<c>Inventory</c> packets. Does not pause Auto-battle.</summary>
    public Task UseItemAsync(int characterId, int itemInstanceId)
    {
        _loop.Enqueue(() =>
        {
            var actor = _entities.GetPlayer(characterId);
            if (actor != null) _itemUse.TryUse(actor, itemInstanceId);
        });
        return Task.CompletedTask;
    }

    public Task InspectItemAsync(int characterId, int itemInstanceId)
    {
        _loop.Enqueue(() =>
        {
            var actor = _entities.GetPlayer(characterId);
            if (actor != null) _inventory.TryInspect(actor, itemInstanceId);
        });
        return Task.CompletedTask;
    }

    public Task UnequipItemAsync(int characterId, EquipSlot slot)
    {
        _loop.Enqueue(() =>
        {
            var actor = _entities.GetPlayer(characterId);
            if (actor != null) _inventory.UnequipItem(actor, slot);
        });
        return Task.CompletedTask;
    }

    public IReadOnlyList<ItemInstance> GetItems(int characterId) => _entities.GetPlayer(characterId)?.Inventory.Items;
}
