using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the two transactions <see cref="MerchantController"/> owns: a Hunter delivering found loot (via
/// <see cref="HuntJobBehavior"/>'s carry-then-sell flow) and a player buying from/selling to a merchant's
/// stock. Merchants have no gold and no finite stock — see <see cref="MerchantController.TryBuy"/>/
/// <see cref="MerchantController.TrySell"/> — so every scenario below is really about item flow and the
/// player's own gold. Local synthetic NPC templates, same rationale <see cref="CivilianNpcTests"/> and
/// <see cref="LootServiceTests"/> document for their own — the Health Potion is left as
/// the real shipped item though, since its Price (synced from the "WebrpgConfig" sheet) is what makes
/// the sale-price math below deterministic.
/// </summary>
public class MerchantTests
{
    private static readonly int PotionId = HearthData.Item("Health Potion").TemplateId; // Price 5
    private static readonly int SwordId = HearthData.Item("Short Sword").TemplateId; // Price 15

    private static readonly Position Home = new(0, 0, 0);
    private static readonly Position Work = new(100, 0, 0);
    private static readonly Position MerchantPos = new(50, -50, 0);

    // MinDamage/MaxDamage: 10/10, not CombatConfig's own default range — CombatController.ResolveDamage
    // reads an NPC ATTACKER's own NpcTemplate.Stats for its damage roll, never an injected CombatConfig
    // (that override only ever applies to a PLAYER attacker) — see CivilianNpcTests.HunterTemplate's own
    // doc comment and LESSONS.md for the full story (this template used to carry 1/1, needing ~10 hits to
    // kill the 10-HP KillableMonsterTemplate below, which most of these tests' tick budgets never afforded).
    private static NpcTemplate HunterTemplate(int workCyclesPerShift = 1) => new(
        TemplateId: 301, Name: "TestHunter",
        Stats: new Stats { Health = 100, AttackDamage = 10, MovementSpeed = 1000 },
        Params: new NpcParams(
            Wander: new WanderParams(Radius: 0, PauseMinMs: 100, PauseMaxMs: 100),
            Kind: NpcKind.Civilian,
            Job: new JobParams(Type: JobType.Hunter, WorkRadius: 300, ScanMs: 50, CyclesPerShift: workCyclesPerShift,
                RestMinMs: 60000, RestMaxMs: 60000)));

    private static readonly NpcTemplate MerchantTemplate = new(
        TemplateId: 302, Name: "TestMerchant",
        Stats: new Stats { Health = 200, AttackDamage = 0 },
        Params: new NpcParams(Kind: NpcKind.Merchant));

    // The Health Potion (Price 5) gated behind completing quest id 9001 — a synthetic id that doesn't
    // need to exist in GameData, since MerchantController.IsPurchasable only ever reads the buyer's own
    // player.Quests dictionary, never GameData.GetQuest.
    private static readonly NpcTemplate GatedMerchantTemplate = new(
        TemplateId: 305, Name: "TestGatedMerchant",
        Stats: new Stats { Health = 200, AttackDamage = 0 },
        MerchantStock: new[] { new MerchantStockEntry(NpcTemplateId: 305, ItemTemplateId: PotionId, Stock: 5, RequiresQuestId: 9001) },
        Params: new NpcParams(Kind: NpcKind.Merchant));

    // Dies in one hit to HunterTemplate's flat 10 damage, with a guaranteed drop of a Health Potion (
    // Price 5 in the production Items sheet, so the sale math below is fixed).
    private static readonly NpcTemplate KillableMonsterTemplate = new(
        TemplateId: 303, Name: "TestKillableMonster",
        Stats: new Stats { Health = 10, AttackDamage = 1 },
        Loot: new[] { new LootEntry(TemplateId: PotionId, Chance: 1.0, MinCount: 2, MaxCount: 2) });

    // Same as above but with no loot table at all — used to confirm a kill with nothing to collect
    // still finishes the shift and heads straight home (no merchant detour) as before this feature.
    private static readonly NpcTemplate NoDropMonsterTemplate = new(
        TemplateId: 304, Name: "TestNoDropMonster",
        Stats: new Stats { Health = 10, AttackDamage = 1 });

    [Fact]
    public void HunterCivilian_CollectsKillLoot_AndSellsItToMerchantAfterShift()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos);

        var monster = bundle.Npcs.Spawn(KillableMonsterTemplate, Work);
        bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 1), Home, Work);

        bundle.Loop.AdvanceTicks(100); // travel to work, scan, approach, cast(s) resolve, monster dies, loot drops
        Assert.Equal(0, monster.Health.Hp);

        bundle.Loop.AdvanceTicks(50); // picks up the drop, shift ends, walks to the merchant, delivers

        Assert.Empty(bundle.Entities.GroundItems); // picked up, not left for a player
        Assert.Equal(2, merchant.ItemStock[PotionId]);
    }

    [Fact]
    public void HunterCivilian_KillWithNoDrop_SkipsMerchantAndGoesStraightHome()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos);

        bundle.Npcs.Spawn(NoDropMonsterTemplate, Work);
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 1), Home, Work);

        bundle.Loop.AdvanceTicks(150); // travel to work, kill (no drop), shift ends -> straight home (RestMinMs/MaxMs is long, so it stays put)

        Assert.Empty(merchant.ItemStock);
        Assert.Equal(Home, hunter.Position);
    }

    private const string KnownCrossMapWorkerSaleBug =
        "BUG: HuntJobBehavior.SellToMerchant (and MineJobBehavior.SellToBlacksmith/BlacksmithJobBehavior.SellToMerchant) " +
        "resolve their buyer via _ctx.Actors.Npcs.FirstOrDefault(...) with no MapId filter, so a worker with no matching " +
        "buyer on its OWN map still 'sells' to whichever matching NPC happens to exist anywhere in the world. See BUGS.md.";

    /// <summary>
    /// A Hunter with no Merchant anywhere on its own map should behave exactly like the "no merchant in
    /// the whole game" case <see cref="HuntJobBehavior"/>'s own SellToMerchant doc comment already handles
    /// (drop the haul, go straight home) — a merchant that exists only on a completely different, unreachable map is no
    /// more real to this hunter than no merchant at all. It doesn't: <see cref="HuntJobBehavior.SellToMerchant"/>
    /// (server/src/Gameplay/Behaviors/HuntJobBehavior.cs) resolves the buyer via
    /// <c>_ctx.Actors.Npcs.FirstOrDefault(n => !n.Destroyed &amp;&amp; n.Template.Params.Kind == NpcKind.Merchant)</c> —
    /// <see cref="EntityRegistry.Npcs"/> is the flat, all-maps NPC list and nothing here filters by
    /// <see cref="ActorBase.MapId"/> (contrast <see cref="HuntJobBehavior.Scan"/> a few lines up in the same
    /// file, which correctly scopes its own monster search via <c>_ctx.Grid.GetNearby(_ctx.Npc.MapId, ...)</c>).
    /// So the hunter "delivers" to the map_b merchant anyway — walking to its raw X/Y as if that were a point
    /// on its own map_a, then crediting that merchant's <see cref="NpcActor.ItemStock"/> for a sale that, from
    /// any player's perspective actually standing at either NPC, never happened at all.
    /// </summary>
    [Fact(Skip = KnownCrossMapWorkerSaleBug)]
    public void HunterCivilian_WithNoMerchantOnItsOwnMap_DropsTheHaul_InsteadOfSellingToAMerchantOnAnotherMap()
    {
        using var bundle = TestServices.Build();
        const string hunterMapId = "test_cross_map_hunter";
        const string otherMapId = "test_cross_map_other";

        // The only Merchant NPC anywhere in the world is on a different, unrelated map.
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos, mapId: otherMapId);

        var monster = bundle.Npcs.Spawn(KillableMonsterTemplate, Work, mapId: hunterMapId);
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 1), Home, Work, mapId: hunterMapId);

        bundle.Loop.AdvanceTicks(100); // travel to work, scan, approach, cast(s) resolve, monster dies, loot drops
        Assert.Equal(0, monster.Health.Hp);

        bundle.Loop.AdvanceTicks(200); // shift ends -> should find no merchant on hunterMapId -> drop haul, go home

        Assert.Empty(merchant.ItemStock); // the off-map merchant must never be credited with this sale
        Assert.Equal(Home, hunter.Position); // dropped the haul and went straight home, same as the no-drop-anywhere case above
    }

    /// <summary>
    /// OpenShop now auto-approaches an out-of-range merchant instead of silently no-oping — see
    /// <see cref="MerchantController.OpenShop"/>/<see cref="InteractMovementController"/>, the same
    /// mechanism <see cref="GatherTests.TryStartGather_OutOfRange_ApproachesFirst_ThenChannelsAndGathers"/>
    /// proves for resource nodes. Opening has no channel (0 duration), so it resolves the instant the walk
    /// finishes, same tick — no extra AdvanceTicks needed once in range.
    /// </summary>
    [Fact]
    public async Task OpenShop_OutOfRange_ApproachesFirst_ThenOpensThePanel()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, new Position(500, 500, 0));
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at DefaultSpawnPos, far from the merchant
        var buyer = bundle.Entities.GetPlayer(1);

        MerchantOpened opened = null;
        bundle.Events.Subscribe<MerchantOpened>(e => opened = e);

        await bundle.Merchant.OpenShopAsync(1, merchant.Id);
        Assert.True(buyer.Movement.IsMoving); // approach kicked off, not an immediate no-op
        Assert.Null(opened);

        bundle.Loop.AdvanceTicks(80); // plenty of time to close the distance

        Assert.NotNull(opened);
        Assert.Equal(merchant.Id, opened.Merchant.Id);
    }

    [Fact]
    public async Task Buy_Success_StockStaysUnlimited_ItemAddedAndGoldPaid()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        merchant.ItemStock[PotionId] = 5;

        await bundle.Characters.AttachOrCreateAsync(1); // spawns at DefaultSpawnPos, in range of the merchant
        var buyer = bundle.Entities.GetPlayer(1);
        buyer.Gold = 100;

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 2);

        Assert.Equal(5, merchant.ItemStock[PotionId]); // never depletes
        Assert.Equal(90, buyer.Gold); // price 5 * 2
        var stack = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(PotionId, stack.TemplateId);
        Assert.Equal(2, stack.Count);
    }

    [Fact]
    public async Task Buy_InsufficientGold_NoOp()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        merchant.ItemStock[PotionId] = 5;

        await bundle.Characters.AttachOrCreateAsync(1);
        var buyer = bundle.Entities.GetPlayer(1);
        buyer.Gold = 1; // price is 5 — can't afford even one

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);

        Assert.Equal(5, merchant.ItemStock[PotionId]);
        Assert.Equal(1, buyer.Gold);
        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    /// <summary>Buying a template the merchant never listed in its <see cref="NpcActor.ItemStock"/> catalog fails outright — unlimited stock still means "only what's on the list", not "sells everything".</summary>
    [Fact]
    public async Task Buy_ItemNotOnMerchantsList_NoOp()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);

        await bundle.Characters.AttachOrCreateAsync(1);
        var buyer = bundle.Entities.GetPlayer(1);
        buyer.Gold = 1000;

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);

        Assert.Equal(1000, buyer.Gold);
        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    /// <summary>A quest-gated <see cref="MerchantStockEntry"/> can't be bought before the required quest is completed, and becomes purchasable the instant it is — no purchase attempted in between.</summary>
    [Fact]
    public async Task Buy_QuestGatedStock_BlockedUntilTheQuestIsCompleted_ThenSucceeds()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(GatedMerchantTemplate, PlayerController.DefaultSpawnPos);
        merchant.ItemStock[PotionId] = 5;

        await bundle.Characters.AttachOrCreateAsync(1);
        var buyer = bundle.Entities.GetPlayer(1);
        buyer.Gold = 100;

        Assert.False(MerchantController.IsPurchasable(buyer, merchant, templateId: PotionId));
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);
        Assert.Equal(100, buyer.Gold); // blocked — nothing changed
        Assert.Equal(5, merchant.ItemStock[PotionId]);

        buyer.Quests[9001] = new QuestProgress { State = QuestState.Completed };
        Assert.True(MerchantController.IsPurchasable(buyer, merchant, templateId: PotionId));

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);
        Assert.Equal(95, buyer.Gold); // price 5
        Assert.Equal(5, merchant.ItemStock[PotionId]); // still unlimited, no depletion
    }

    [Fact]
    public async Task Buy_OutOfRange_NoOp()
    {
        using var bundle = TestServices.Build();
        var farPos = PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 1000 };
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, farPos);
        merchant.ItemStock[PotionId] = 5;

        await bundle.Characters.AttachOrCreateAsync(1); // spawns far away from the merchant
        var buyer = bundle.Entities.GetPlayer(1);
        buyer.Gold = 1000;

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);

        Assert.Equal(5, merchant.ItemStock[PotionId]);
        Assert.Equal(1000, buyer.Gold);
        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    [Fact]
    public async Task Sell_Success_MovesItemToMerchantStockAndPaysHalfPrice()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);

        await bundle.Characters.AttachOrCreateAsync(1);
        var seller = bundle.Entities.GetPlayer(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: PotionId, count: 3); // Health Potion, price 5
        var stack = bundle.Inventory.GetItems(1)[0];

        await bundle.Merchant.SellItemAsync(1, merchant.Id, stack.Id, count: 2);

        Assert.Equal(4, seller.Gold); // max(1, 5/2) * 2
        Assert.Equal(2, merchant.ItemStock[PotionId]);
        var remaining = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(1, remaining.Count); // 3 - 2 sold
    }

    [Fact]
    public async Task Sell_EquippedItem_NoOp()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);

        await bundle.Characters.AttachOrCreateAsync(1);
        var seller = bundle.Entities.GetPlayer(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: SwordId, count: 1); // Short Sword, price 15
        var sword = bundle.Inventory.GetItems(1)[0];
        await bundle.Inventory.EquipItemAsync(1, sword.Id);

        await bundle.Merchant.SellItemAsync(1, merchant.Id, sword.Id, count: 1);

        Assert.Equal(0, seller.Gold);
        Assert.Empty(merchant.ItemStock);
        var stillHeld = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.NotNull(stillHeld.Slot); // never left the player's equipped slot
    }

    [Fact]
    public async Task Sell_OutOfRange_NoOp()
    {
        using var bundle = TestServices.Build();
        var farPos = PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 1000 };
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, farPos);

        await bundle.Characters.AttachOrCreateAsync(1);
        var seller = bundle.Entities.GetPlayer(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: PotionId, count: 2);
        var stack = bundle.Inventory.GetItems(1)[0];

        await bundle.Merchant.SellItemAsync(1, merchant.Id, stack.Id, count: 2);

        Assert.Equal(0, seller.Gold);
        Assert.Empty(merchant.ItemStock);
        var stillHeld = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(2, stillHeld.Count);
    }

    // ---- ItemSold / ItemBought (consumed by Sell / Buy quest objectives) ----------------------------------------------

    [Fact]
    public async Task Sell_Success_PublishesItemSold_OnlyOnSuccess()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Inventory.GiveItemAsync(1, templateId: PotionId, count: 3);
        var stack = bundle.Inventory.GetItems(1)[0];
        var sold = new System.Collections.Generic.List<ItemSold>();
        bundle.Events.Subscribe<ItemSold>(sold.Add);

        await bundle.Merchant.SellItemAsync(1, merchant.Id, stack.Id, count: 99); // more than held: rejected
        Assert.Empty(sold);

        await bundle.Merchant.SellItemAsync(1, merchant.Id, stack.Id, count: 2);
        var e = Assert.Single(sold);
        Assert.Equal((1, merchant.Id, PotionId, 2), (e.Seller.Id, e.Merchant.Id, e.TemplateId, e.Count));
    }

    [Fact]
    public async Task Buy_Success_PublishesItemBought_OnlyOnSuccess()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        merchant.ItemStock[PotionId] = 5;
        await bundle.Characters.AttachOrCreateAsync(1);
        var buyer = bundle.Entities.GetPlayer(1);
        var bought = new System.Collections.Generic.List<ItemBought>();
        bundle.Events.Subscribe<ItemBought>(bought.Add);

        buyer.Gold = 1; // cannot afford
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 1);
        Assert.Empty(bought);

        buyer.Gold = 100;
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, templateId: PotionId, count: 3);
        var e = Assert.Single(bought);
        Assert.Equal((1, merchant.Id, PotionId, 3), (e.Buyer.Id, e.Merchant.Id, e.TemplateId, e.Count));
    }

    [Fact]
    public void SellFromWorker_DoesNotPublishItemSold()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos);
        var worker = bundle.Npcs.Spawn(HunterTemplate(), Home);
        var sold = new System.Collections.Generic.List<ItemSold>();
        bundle.Events.Subscribe<ItemSold>(sold.Add);

        new MerchantController(bundle.Events, new InventoryController(bundle.Events), interact: null).SellFromWorker(worker, merchant, PotionId, 2);

        Assert.Empty(sold);
        Assert.Equal(2, merchant.ItemStock[PotionId]);
    }
}
