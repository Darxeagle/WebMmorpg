using System;

/// <summary>Tunable loot numbers, injected the same way <see cref="CombatConfig"/> is.</summary>
public class LootConfig
{
    public double PickupRange { get; init; } = 60.0;
    public long DespawnMs { get; init; } = 60000;
}

/// <summary>
/// Gameplay-owned policy for a killed NPC's loot table: rolls it on death (<see cref="SpawnDrop"/>) and
/// credits every entry straight to the killer — a <see cref="PlayerActor"/> killer's <see cref="InventoryController"/>
/// bag, or an <see cref="NpcActor"/> killer's own carrying behavior (<see cref="INpcBehavior.OnLootReceived"/>,
/// e.g. <see cref="HuntJobBehavior"/>'s <c>_carriedLoot</c>) — rather than dropping a pickup-able
/// <see cref="ItemEntity"/> on the ground. Ground items still exist as the fallback for the one case with no
/// one to credit (<see cref="ActorDamaged.Attacker"/> already gone, e.g. disconnected between the killing
/// hit and this running) via <see cref="SpawnItem"/>, which places the item in the world via
/// <see cref="EntityRegistry"/> (same storage/placement pattern <see cref="NpcController"/> uses for
/// monsters) and resolves pickup (<see cref="TryPickup"/>) by handing it to the picker's
/// <see cref="InventoryController"/>. Unpicked drops despawn on their own via <see cref="TickScheduler"/>,
/// the same self-scheduling style NPC respawn uses.
/// </summary>
public class LootController
{
    private readonly EntityRegistry _entities;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly InventoryController _inventory;
    private readonly LootConfig _config;
    private readonly GameEventBus _events;
    private readonly InteractMovementController _interact;
    private readonly Random _rng = new();

    public LootController(EntityRegistry entities, TickScheduler scheduler, TickClock clock, InventoryController inventory, LootConfig config, GameEventBus events, InteractMovementController interact)
    {
        _entities = entities;
        _scheduler = scheduler;
        _clock = clock;
        _inventory = inventory;
        _config = config;
        _events = events;
        _interact = interact;
    }

    /// <summary>Rolls every entry in the template's loot table independently and credits whatever hits to <paramref name="killer"/> — see <see cref="GiveOrDrop"/> for how the destination is resolved.</summary>
    public void SpawnDrop(NpcTemplate template, Position pos, string mapId, IActor? killer)
    {
        foreach (var entry in template.Loot ?? Array.Empty<LootEntry>())
        {
            if (_rng.NextDouble() >= entry.Chance) continue;
            var count = entry.MinCount == entry.MaxCount ? entry.MinCount : _rng.Next(entry.MinCount, entry.MaxCount + 1);
            GiveOrDrop(entry.TemplateId, count, pos, mapId, killer);
        }
    }

    /// <summary>Hands one loot roll straight to <paramref name="recipient"/> — a player's bag, or an NPC's own carrying behavior — instead of the ground, falling back to an ordinary <see cref="SpawnItem"/> ground drop only if there's no live actor to credit.</summary>
    private void GiveOrDrop(int templateId, int count, Position pos, string mapId, IActor? recipient)
    {
        switch (recipient)
        {
            case PlayerActor player:
                _inventory.AddItem(player, templateId, count);
                break;
            case NpcActor npc:
                npc.Behavior.NotifyLoot(templateId, count);
                break;
            default:
                SpawnItem(templateId, count, pos, mapId);
                break;
        }
    }

    /// <summary>Drops a ground item at <paramref name="pos"/> with the usual despawn timer — public so other drop sources (e.g. <see cref="ResourceNodeController"/>'s gather yield) can reuse the same ground-item lifecycle instead of duplicating it.</summary>
    public void SpawnItem(int templateId, int count, Position pos, string mapId)
    {
        var item = new ItemEntity { TemplateId = templateId, Count = count, Position = pos, MapId = mapId };
        _entities.AddGroundItem(item);

        var despawnTick = _clock.CurrentTick + TickMath.ToTicks(_config.DespawnMs, _clock.TickLengthMs);
        _scheduler.Schedule(despawnTick, () => Despawn(item.Id));
    }

    private void Despawn(int itemId)
    {
        var item = _entities.RemoveGroundItem(itemId);
        if (item == null) return; // already picked up
        _events.Publish(new LootRemoved(item, item.Position));
    }

    /// <summary>Auto-approaches <paramref name="item"/> (walking into <see cref="LootConfig.PickupRange"/> first if needed, same as gathering a resource node — see <see cref="InteractMovementController"/>) then picks it up via <see cref="TryPickup"/>. This is what a player's "PickupItem" command actually goes through now; <see cref="TryPickup"/> itself stays a plain instant/range-checked primitive other callers (tests, this method's own resolved callback) can still use directly.</summary>
    public void TryStartPickup(PlayerActor player, ItemEntity item) =>
        _interact.Start(player, item, (actor, target) => TryPickup((PlayerActor)actor, target.Id));

    /// <summary>Moves a ground item into the picker's bag if it's still there and they're close enough. False if it's already gone (picked up/despawned) or out of range.</summary>
    public bool TryPickup(PlayerActor picker, int groundItemId)
    {
        var item = _entities.GetGroundItem(groundItemId);
        if (item == null) return false;
        if (!CombatController.InRange(picker.Position, item.Position, _config.PickupRange)) return false;

        _entities.RemoveGroundItem(groundItemId);
        _events.Publish(new LootRemoved(item, item.Position));
        _inventory.AddItem(picker, item.TemplateId, item.Count);
        return true;
    }

    /// <summary>
    /// Same range-checked removal as <see cref="TryPickup"/>, but for an NPC instead of a player — there's
    /// no <see cref="InventoryController"/>-backed bag for an <see cref="NpcActor"/>, so this just hands the
    /// removed <see cref="ItemEntity"/> back for the caller to carry itself. A worker's own kill/gather loot
    /// no longer flows through here (see <see cref="SpawnDrop"/>/<see cref="GiveOrDrop"/> — it's credited
    /// directly, no ground item ever exists for its own drops); this remains for an NPC opportunistically
    /// picking up someone else's leftover ground item (e.g. the no-live-killer fallback drop). Null if the
    /// item is already gone (picked up/despawned) or out of range.
    /// </summary>
    public ItemEntity TryPickupForNpc(NpcActor picker, int groundItemId)
    {
        var item = _entities.GetGroundItem(groundItemId);
        if (item == null) return null;
        if (!CombatController.InRange(picker.Position, item.Position, _config.PickupRange)) return null;

        _entities.RemoveGroundItem(groundItemId);
        _events.Publish(new LootRemoved(item, item.Position));
        return item;
    }
}
