using System.Linq;

/// <summary>
/// Gameplay-owned inventory mechanics, the same role <see cref="CombatController"/> plays for combat:
/// pure mutation of <see cref="PlayerActor.Inventory"/> plus publishing the domain events that report
/// it, no DB or network access. Only ever called from the tick thread (via <see cref="Services.InventoryService"/>'s
/// <see cref="GameLoop"/> enqueue), so it doesn't need to guard against concurrent callers — same
/// assumption every other Controller in this namespace makes.
/// </summary>
public class InventoryController
{
    private readonly GameEventBus _events;

    public InventoryController(GameEventBus events)
    {
        _events = events;
    }

    /// <summary>Stacks onto an existing unequipped stack of the same template if it's stackable, otherwise creates a new stack. Returns null for an unknown template.</summary>
    public ItemInstance AddItem(PlayerActor actor, int templateId, int count)
    {
        var template = GameData.GetItem(templateId);
        if (template == null) return null;

        if (template.Stackable)
        {
            var existing = actor.Inventory.Items.FirstOrDefault(i => i.TemplateId == templateId && i.Slot == null);
            if (existing != null)
            {
                existing.Count += count;
                _events.Publish(new ItemAdded(actor, existing));
                return existing;
            }
        }

        var item = new ItemInstance { Id = NextInstanceId(actor), TemplateId = templateId, Count = count };
        actor.Inventory.Items.Add(item);
        _events.Publish(new ItemAdded(actor, item));
        return item;
    }

    /// <summary>Removes up to <paramref name="count"/> units of the given stack, dropping it entirely if it hits zero. False if the item doesn't exist or doesn't have enough.</summary>
    public bool RemoveItem(PlayerActor actor, int itemInstanceId, int count)
    {
        var item = actor.Inventory.Items.FirstOrDefault(i => i.Id == itemInstanceId);
        if (item == null || item.Count < count) return false;

        item.Count -= count;
        if (item.Count == 0) actor.Inventory.Items.Remove(item);

        _events.Publish(new ItemRemoved(actor, itemInstanceId, item.TemplateId, count));
        return true;
    }

    /// <summary>How many units of <paramref name="templateId"/> the actor holds in the bag (unequipped stacks only — worn gear is never spare material).</summary>
    public static int CountUnequipped(PlayerActor actor, int templateId) =>
        actor.Inventory.Items.Where(i => i.TemplateId == templateId && i.Slot == null).Sum(i => i.Count);

    /// <summary>
    /// Takes <paramref name="count"/> units of <paramref name="templateId"/> out of the actor's unequipped stacks (spread over several stacks if needed;
    /// equipped items are never touched). All or nothing: false with the bag unchanged when fewer than <paramref name="count"/> are held or
    /// <paramref name="count"/> is not positive. Each removal publishes the usual <see cref="ItemRemoved"/>. The one consume path for quest
    /// turn-ins (<see cref="QuestController"/>) and crafting (<see cref="CraftingController"/>).
    /// </summary>
    public bool TryConsume(PlayerActor actor, int templateId, int count)
    {
        if (count <= 0 || CountUnequipped(actor, templateId) < count) return false;

        var remaining = count;
        foreach (var item in actor.Inventory.Items.Where(i => i.TemplateId == templateId && i.Slot == null).ToList())
        {
            if (remaining <= 0) break;
            var take = System.Math.Min(remaining, item.Count);
            RemoveItem(actor, item.Id, take);
            remaining -= take;
        }
        return true;
    }

    /// <summary>Equips an unequipped item, bumping whatever already occupied its slot back into the bag first. False if the item doesn't exist, is already equipped, or its template isn't equippable.</summary>
    public bool EquipItem(PlayerActor actor, int itemInstanceId)
    {
        var item = actor.Inventory.Items.FirstOrDefault(i => i.Id == itemInstanceId);
        if (item == null || item.Slot != null) return false;

        var template = GameData.GetItem(item.TemplateId);
        if (template?.EquipSlot == null) return false;

        var slot = template.EquipSlot.Value;
        var current = actor.Inventory.Items.FirstOrDefault(i => i.Slot == slot);
        if (current != null)
        {
            current.Slot = null;
            _events.Publish(new ItemUnequipped(actor, current));
        }

        item.Slot = slot;
        _events.Publish(new ItemEquipped(actor, item));
        return true;
    }

    /// <summary>Reads an item's <see cref="ItemTemplate.InspectText"/> without touching inventory state — publishes <see cref="ItemInspected"/> and returns true only if the item exists in <paramref name="actor"/>'s bag and resolves to a template with inspect text authored (every real item template has one; this still guards against an unknown/stale template id).</summary>
    public bool TryInspect(PlayerActor actor, int itemInstanceId)
    {
        var item = actor.Inventory.Items.FirstOrDefault(i => i.Id == itemInstanceId);
        if (item == null) return false;

        var template = GameData.GetItem(item.TemplateId);
        if (template?.InspectText == null) return false;

        _events.Publish(new ItemInspected(actor, template.Name, template.InspectText));
        return true;
    }

    /// <summary>Moves whatever occupies the given slot back into the bag. False if nothing is equipped there.</summary>
    public bool UnequipItem(PlayerActor actor, EquipSlot slot)
    {
        var item = actor.Inventory.Items.FirstOrDefault(i => i.Slot == slot);
        if (item == null) return false;

        item.Slot = null;
        _events.Publish(new ItemUnequipped(actor, item));
        return true;
    }

    /// <summary>Ids only need to be unique within one actor's own bag (packets always address an item in the context of "my inventory"), so this is scoped per-actor rather than drawn from a global counter.</summary>
    private static int NextInstanceId(PlayerActor actor) =>
        actor.Inventory.Items.Count == 0 ? 1 : actor.Inventory.Items.Max(i => i.Id) + 1;
}
