using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Gameplay-owned policy for the money-moving transactions a <see cref="NpcKind.Merchant"/> NPC takes
/// part in — the same role <see cref="LootController"/> plays for ground items: pure mutation plus
/// publishing the domain events that report it, no network access. A worker NPC (e.g. a Hunter delivering
/// loot credited straight to it via <see cref="LootController.SpawnDrop"/>'s kill-time hand-off) sells to
/// the merchant via <see cref="SellFromWorker"/>; a player buys from it via <see cref="TryBuy"/> and sells
/// to it via <see cref="TrySell"/>, both reached through <see cref="Services.MerchantService"/>.
/// </summary>
public class MerchantController
{
    /// <summary>How close a player needs to be to open/buy from a merchant — same order of magnitude as <see cref="LootConfig.PickupRange"/>'s default.</summary>
    public const double InteractRange = 80.0;

    private readonly GameEventBus _events;
    private readonly InventoryController _inventory;
    private readonly InteractMovementController _interact;

    public MerchantController(GameEventBus events, InventoryController inventory, InteractMovementController interact)
    {
        _events = events;
        _inventory = inventory;
        _interact = interact;
    }

    /// <summary>
    /// Whether <paramref name="buyer"/> may currently buy <paramref name="templateId"/> from
    /// <paramref name="merchant"/> — true for anything not tied to a per-NPC <see cref="MerchantStockEntry"/>
    /// (every item seeded from <see cref="ItemTemplate.MerchantStock"/>'s global assortment has no gate),
    /// otherwise only once <paramref name="buyer"/> has completed that entry's <see cref="MerchantStockEntry.RequiresQuestId"/>
    /// (0 = ungated). Doesn't check range/stock/gold — <see cref="TryBuy"/> layers those on top. Public so
    /// tests (and <see cref="TryBuy"/> itself) can ask the same question <see cref="PurchasableStock"/>
    /// already answers in bulk for a shop panel.
    /// </summary>
    public static bool IsPurchasable(PlayerActor buyer, NpcActor merchant, int templateId)
    {
        var requiresQuestId = merchant.Template.MerchantStock?.FirstOrDefault(e => e.ItemTemplateId == templateId)?.RequiresQuestId ?? 0;
        if (requiresQuestId == 0) return true;
        return buyer.Quests.TryGetValue(requiresQuestId, out var progress) && progress.State == QuestState.Completed;
    }

    /// <summary><paramref name="merchant"/>'s stock filtered down to what <paramref name="viewer"/> may currently buy (see <see cref="IsPurchasable"/>) — computed here, at the source of the gameplay rule, so it's carried on <see cref="MerchantOpened"/> already-decided rather than the network layer (PacketFactory/GameEventBroadcaster) making the call itself. Internal (not private) so <see cref="NpcInteractionController"/> can compute a Merchant's purchasable stock for its single-interaction fast path without re-approaching via <see cref="OpenShop"/> (which would nest a second <see cref="InteractMovementController.Start"/> call).</summary>
    internal static IReadOnlyDictionary<int, int> PurchasableStock(PlayerActor viewer, NpcActor merchant) =>
        merchant.ItemStock.Where(kv => IsPurchasable(viewer, merchant, kv.Key)).ToDictionary(kv => kv.Key, kv => kv.Value);

    /// <summary>Auto-approaches <paramref name="merchant"/> (walking into range first if needed, same as gathering a resource node — see <see cref="InteractMovementController"/>) then publishes its current (purchasable-filtered) stock/the viewer's gold for the client to render as a shop panel.</summary>
    public void OpenShop(PlayerActor viewer, NpcActor merchant) =>
        _interact.Start(viewer, merchant, (actor, target) =>
        {
            var v = (PlayerActor)actor;
            var m = (NpcActor)target;
            _events.Publish(new MerchantOpened(v, m, PurchasableStock(v, m)));
        });

    /// <summary>Buys <paramref name="count"/> of <paramref name="templateId"/> from <paramref name="merchant"/>'s stock — unlimited, like any WoW-style vendor, as long as the item is on the merchant's sell list at all (<paramref name="templateId"/> present as an <see cref="NpcActor.ItemStock"/> key). False (no state changed) if out of range, the merchant doesn't sell that item, the buyer can't afford it, or the stock entry is quest-gated and the buyer hasn't completed it (see <see cref="IsPurchasable"/>).</summary>
    public bool TryBuy(PlayerActor buyer, NpcActor merchant, int templateId, int count)
    {
        if (count <= 0) return false;
        if (!CombatController.InRange(buyer.Position, merchant.Position, InteractRange)) return false;
        if (!IsPurchasable(buyer, merchant, templateId)) return false;

        var template = GameData.GetItem(templateId);
        if (template == null || template.Price <= 0) return false;
        if (!merchant.ItemStock.ContainsKey(templateId)) return false;

        var price = template.Price * count;
        if (buyer.Gold < price) return false;

        buyer.Gold -= price;
        _inventory.AddItem(buyer, templateId, count);

        _events.Publish(new GoldChanged(buyer, buyer.Gold));
        _events.Publish(new MerchantOpened(buyer, merchant, PurchasableStock(buyer, merchant))); // refresh the buyer's open panel with the new gold
        _events.Publish(new ItemBought(buyer, merchant, templateId, count));
        return true;
    }

    /// <summary>
    /// Sells <paramref name="count"/> units of <paramref name="seller"/>'s own inventory stack
    /// <paramref name="itemInstanceId"/> to <paramref name="merchant"/>, at half price (minimum 1 per
    /// unit) — a WoW-style vendor always buys, no till to run dry. False (no state changed) if out of
    /// range, the stack doesn't exist/isn't held in that quantity, it's currently equipped (sell it from
    /// the bag, not off your back), or its template isn't sellable (<see cref="ItemTemplate.Price"/> is 0).
    /// The sold stock is added to <paramref name="merchant"/>'s <see cref="NpcActor.ItemStock"/>, so it can
    /// be resold to another player later via <see cref="TryBuy"/>.
    /// </summary>
    public bool TrySell(PlayerActor seller, NpcActor merchant, int itemInstanceId, int count)
    {
        if (count <= 0) return false;
        if (!CombatController.InRange(seller.Position, merchant.Position, InteractRange)) return false;

        var item = seller.Inventory.Items.FirstOrDefault(i => i.Id == itemInstanceId);
        if (item == null || item.Slot != null || item.Count < count) return false;

        var template = GameData.GetItem(item.TemplateId);
        if (template == null || template.Price <= 0) return false;

        var offer = Math.Max(1, template.Price / 2) * count;

        var templateId = item.TemplateId;
        if (!_inventory.RemoveItem(seller, itemInstanceId, count)) return false;

        merchant.ItemStock.TryGetValue(templateId, out var have);
        merchant.ItemStock[templateId] = have + count;
        seller.Gold += offer;

        _events.Publish(new GoldChanged(seller, seller.Gold));
        _events.Publish(new MerchantOpened(seller, merchant, PurchasableStock(seller, merchant))); // refresh the seller's open panel with the new stock/gold
        _events.Publish(new ItemSold(seller, merchant, templateId, count));
        return true;
    }

    /// <summary>
    /// One NPC sells to another: <paramref name="buyer"/>'s <see cref="NpcActor.ItemStock"/> gains
    /// <paramref name="count"/> of <paramref name="templateId"/>. Fully generic — not specifically "the
    /// Merchant": a Hunter selling found loot to the Merchant, a Miner selling ore/coal to a Blacksmith,
    /// and a Blacksmith selling a crafted item to the Merchant are all just calls to this same method with
    /// different NPCs in each role. A no-op for an unpriced/unknown template or a non-positive count.
    /// </summary>
    public void SellFromWorker(NpcActor seller, NpcActor buyer, int templateId, int count)
    {
        var template = GameData.GetItem(templateId);
        if (template == null || template.Price <= 0 || count <= 0) return;

        buyer.ItemStock.TryGetValue(templateId, out var have);
        buyer.ItemStock[templateId] = have + count;
    }
}
