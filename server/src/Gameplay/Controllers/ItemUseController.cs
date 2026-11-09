using System;
using System.Linq;

/// <summary>
/// Gameplay-owned "use an item from the bag" rule — the consumable counterpart of <see cref="InventoryController.EquipItem"/>:
/// pure mutation of the player plus domain events, no DB or network access, tick thread only (reached through
/// <see cref="Services.InventoryService.UseItemAsync"/>'s <see cref="GameLoop"/> enqueue). What an item does is its
/// <see cref="ItemTemplate.Params"/> (<see cref="ItemParams"/>): today a flat and/or percentage heal plus an optional shared
/// cooldown group. A use consumes exactly one unit of the stack (<see cref="InventoryController.RemoveItem"/>, which also
/// triggers the inventory resend and save). It does not interrupt an attack, cast or gather, and has no combat restriction.
/// </summary>
public class ItemUseController
{
    /// <summary>Reasons carried by <see cref="ItemUseRejected"/> (the wire strings).</summary>
    public const string ReasonCooldown = "cooldown";
    public const string ReasonDead = "dead";
    public const string ReasonNotUsable = "notUsable";
    public const string ReasonFullHp = "fullHp";

    private readonly GameEventBus _events;
    private readonly InventoryController _inventory;
    private readonly TickClock _clock;

    public ItemUseController(GameEventBus events, InventoryController inventory, TickClock clock)
    {
        _events = events;
        _inventory = inventory;
        _clock = clock;
    }

    /// <summary>
    /// Uses one unit of <paramref name="itemInstanceId"/>. Returns true if it was used. An id that is not in the bag returns
    /// false silently (nothing published, like an unknown skill); an equipped item, an item with no <see cref="ItemTemplate.Params"/>,
    /// a dead player, a group still on cooldown, or a heal at full HP return false after publishing <see cref="ItemUseRejected"/>
    /// (nothing is consumed and no cooldown starts). On success: HP rises by the heal (clamped at max HP), one unit is removed,
    /// the group cooldown starts, then <see cref="ItemUsed"/> and <see cref="ActorHealed"/> are published.
    /// </summary>
    public bool TryUse(PlayerActor player, int itemInstanceId)
    {
        var item = player.Inventory.Items.FirstOrDefault(i => i.Id == itemInstanceId);
        if (item == null) return false;

        var template = GameData.GetItem(item.TemplateId);
        if (item.Slot != null || template?.Params == null) return Reject(player, itemInstanceId, ReasonNotUsable);
        var use = template.Params;

        if (player.Destroyed || player.IsDead()) return Reject(player, itemInstanceId, ReasonDead);

        var group = CooldownGroupOf(use);
        if (group != null && player.ItemCooldownEndTick.TryGetValue(group, out var readyTick) && readyTick > _clock.CurrentTick)
            return Reject(player, itemInstanceId, ReasonCooldown);

        var health = player.Health;
        var heal = HealAmount(use, health.MaxHp);
        if (heal > 0 && health.Hp >= health.MaxHp) return Reject(player, itemInstanceId, ReasonFullHp);

        var gained = Math.Min(Math.Max(0, heal), health.MaxHp - health.Hp);
        health.Hp += gained;

        if (group != null) player.ItemCooldownEndTick[group] = _clock.CurrentTick + TickMath.ToTicks(use.CooldownMs, _clock.TickLengthMs);

        // ItemUsed / ActorHealed go out before the removal so the owner hears "used" ahead of the refreshed Inventory the removal triggers.
        _events.Publish(new ItemUsed(player, itemInstanceId, template, use.CooldownMs, group, gained));
        if (gained > 0) _events.Publish(new ActorHealed(player, gained, health.Hp, health.MaxHp));
        _inventory.RemoveItem(player, itemInstanceId, 1);
        return true;
    }

    /// <summary>HP one use of <paramref name="use"/> restores for a user with <paramref name="maxHp"/>: the flat <see cref="ItemParams.HealHp"/> plus <see cref="ItemParams.HealPct"/> of max HP (rounded down), before the clamp at max HP.</summary>
    public static int HealAmount(ItemParams use, int maxHp) => use.HealHp + (int)Math.Floor(use.HealPct * maxHp);

    /// <summary>The cooldown group this use starts, or null when it has no cooldown (CooldownMs 0, or no group named).</summary>
    private static string CooldownGroupOf(ItemParams use) =>
        use.CooldownMs > 0 && !string.IsNullOrWhiteSpace(use.CooldownGroup) ? use.CooldownGroup : null;

    private bool Reject(PlayerActor player, int itemInstanceId, string reason)
    {
        _events.Publish(new ItemUseRejected(player, itemInstanceId, reason));
        return false;
    }
}
