using Xunit;

/// <summary>
/// Covers the second worker chain: a Miner gathering ore/coal and selling it to a Blacksmith (same
/// buyer/seller mechanic <see cref="MerchantTests"/> covers for Hunter→Merchant, just a different pair of
/// NPCs), and a Blacksmith crafting a <see cref="RecipeTemplate"/> from what it's been sold and selling
/// the result on to a Merchant. Local synthetic NPC/resource-node templates for the same reason
/// <see cref="CivilianNpcTests"/>/<see cref="MerchantTests"/> use them, but the recipes come from the shared test fixture <see cref="TestConfig"/> (the shipped Hearthfield content has no
/// Blacksmith and an empty recipes table, and <see cref="GameData.GetRecipes"/> has no per-test override point) - Iron Sword
/// (result: the real Iron Sword item) is the cheapest at 3 ore + 1 coal, which is what makes the craft tests below deterministic.
/// </summary>
public class MinerBlacksmithTests
{
    private static readonly int OreId = HearthData.Item("Iron Ore").TemplateId;
    private static readonly int CoalId = HearthData.Item("Coal").TemplateId;
    // BlacksmithJobBehavior hardcodes its input items as TemplateId 15 (ore) / 16 (coal) - the pre-Hearthfield ids. In the shipped
    // content those ids are no items at all (Iron Ore/Coal are 2000015/2000016), so the Blacksmith tests must stock the hardcoded ids.
    // See bugs/server-blacksmith-hardcoded-ore-coal-ids.md.
    private const int BlacksmithOreId = 15, BlacksmithCoalId = 16;
    private static readonly int IronSwordId = HearthData.Item("Iron Sword").TemplateId;

    private static readonly Position Home = new(0, 0, 0);
    private static readonly Position Work = new(100, 0, 0);
    private static readonly Position BlacksmithPos = new(50, -50, 0);
    private static readonly Position BlacksmithHome = new(0, 0, 0);
    private static readonly Position MerchantPos = new(30, 0, 0);

    private static NpcTemplate MinerTemplate(int workCyclesPerShift = 2) => new(
        TemplateId: 401, Name: "TestMiner",
        Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 1000 },
        Params: new NpcParams(
            Wander: new WanderParams(Radius: 0, PauseMinMs: 100, PauseMaxMs: 100),
            Kind: NpcKind.Civilian,
            Job: new JobParams(Type: JobType.Miner, WorkRadius: 300, ScanMs: 50, CyclesPerShift: workCyclesPerShift,
                RestMinMs: 60000, RestMaxMs: 60000)));

    private static readonly NpcTemplate BlacksmithTemplate = new(
        TemplateId: 402, Name: "TestBlacksmith",
        Stats: new Stats { Health = 100, AttackDamage = 0, MovementSpeed = 60 },
        Params: new NpcParams(Kind: NpcKind.Civilian, Job: new JobParams(Type: JobType.Blacksmith, CyclesPerShift: 3)));

    private static readonly NpcTemplate MerchantTemplate = new(
        TemplateId: 403, Name: "TestMerchant2",
        Stats: new Stats { Health = 200, AttackDamage = 0 },
        Params: new NpcParams(Kind: NpcKind.Merchant));

    private static readonly ResourceNodeTemplate IronVeinTemplate = new(
        TemplateId: 404, Name: "TestIronVein", GatherMs: 100, RespawnMs: 500,
        YieldItemTemplateId: OreId, YieldMinCount: 1, YieldMaxCount: 1);

    private static readonly ResourceNodeTemplate CoalVeinTemplate = new(
        TemplateId: 405, Name: "TestCoalVein", GatherMs: 100, RespawnMs: 500,
        YieldItemTemplateId: CoalId, YieldMinCount: 1, YieldMaxCount: 1);

    [Fact]
    public void MinerCivilian_GathersOreAndCoal_AndSellsBothToBlacksmithAfterShift()
    {
        using var bundle = TestServices.Build();
        var blacksmith = bundle.Npcs.Spawn(BlacksmithTemplate, BlacksmithPos); // plain Spawn: isolate this test from the Blacksmith's own crafting behavior

        // One of each species, both close to Work — the first gather empties whichever node is nearer,
        // leaving it unavailable (500ms respawn) so the second TryFindNode deterministically lands on the
        // other one instead of re-rolling the same node.
        bundle.Resources.Place(IronVeinTemplate, Work);
        bundle.Resources.Place(CoalVeinTemplate, Work with { X = Work.X + 5 });
        bundle.Npcs.SpawnCivilian(MinerTemplate(workCyclesPerShift: 2), Home, Work);

        bundle.Loop.AdvanceTicks(100); // travel to work, both gathers resolve, walk to the blacksmith, deliver

        Assert.Equal(1, blacksmith.ItemStock[OreId]); // 1 ore
        Assert.Equal(1, blacksmith.ItemStock[CoalId]); // 1 coal
    }

    [Fact]
    public void BlacksmithCivilian_CraftsAffordableRecipe_AndSellsResultToMerchant()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos);

        var blacksmith = bundle.Npcs.SpawnCivilian(BlacksmithTemplate, BlacksmithHome, BlacksmithHome);
        // Exactly enough for the cheapest recipe (Iron Sword: 3 ore + 1 coal) — set before the first
        // scheduler tick runs, so BlacksmithJobBehavior.Enter sees it on its very first check.
        blacksmith.ItemStock[BlacksmithOreId] = 3;
        blacksmith.ItemStock[BlacksmithCoalId] = 1;

        bundle.Loop.AdvanceTicks(200); // GoToWork (zero-distance, already home) -> craft (3000ms) -> walk to merchant -> deliver

        Assert.Empty(blacksmith.ItemStock); // ore/coal fully consumed
        Assert.Equal(1, merchant.ItemStock[IronSwordId]); // Iron Sword handed off to the merchant
    }

    /// <summary>
    /// BUG repro: <see cref="BlacksmithJobBehavior.SellToMerchant"/> (and the analogous
    /// <see cref="MineJobBehavior.SellToBlacksmith"/>) picks the delivery target via
    /// <c>_ctx.Actors.Npcs.FirstOrDefault(n => ... Kind == NpcKind.Merchant)</c> — <see cref="EntityRegistry.Npcs"/>
    /// is a flat, global, map-unaware collection (confirmed: no <c>MapId</c> filter anywhere in either method),
    /// so "no merchant on the map" (that method's own doc comment's stated trigger for its safe null-fallback)
    /// is never actually checked — only "no merchant anywhere on the whole running server" is. With 16 real
    /// Merchant NPCs live simultaneously across 16 different location maps in production (every location gets
    /// its own, per <c>server/src/Data/config/npcs.json</c>), a worker whose own map genuinely has no merchant
    /// doesn't get the documented "drop the haul" fallback — it instead walks to and "delivers" at whatever
    /// raw X/Y coordinate a same-loop merchant on a completely unrelated map happens to occupy.
    /// </summary>
    [Fact(Skip = "BUG: SellToMerchant/SellToBlacksmith pick a buyer NPC globally with no MapId filter — see BUGS.md")]
    public void BlacksmithCivilian_NoMerchantOnItsOwnMap_StillDeliversToAMerchantOnACompletelyDifferentMap()
    {
        using var bundle = TestServices.Build();

        const string blacksmithMapId = "test_blacksmith_map_a";
        const string otherMapId = "test_blacksmith_map_b";

        // The only Merchant anywhere in this test lives on a totally different, unrelated map — the
        // blacksmith's own map (blacksmithMapId) has none at all.
        var farAwayMerchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos, mapId: otherMapId);

        var blacksmith = bundle.Npcs.SpawnCivilian(BlacksmithTemplate, BlacksmithHome, BlacksmithHome, mapId: blacksmithMapId);
        blacksmith.ItemStock[BlacksmithOreId] = 3;
        blacksmith.ItemStock[BlacksmithCoalId] = 1;

        bundle.Loop.AdvanceTicks(200); // GoToWork (zero-distance) -> craft (3000ms) -> walk toward the "merchant" -> deliver

        // Expected, per SellToMerchant's own doc comment ("No merchant on the map ... drop the haul rather
        // than get stuck trying to reach somewhere that doesn't exist"): the blacksmith's own map has no
        // merchant, so nothing should ever reach farAwayMerchant and the blacksmith should never leave its
        // own map's coordinate space chasing a cross-map NPC.
        Assert.Empty(farAwayMerchant.ItemStock);
        Assert.Equal(blacksmithMapId, blacksmith.MapId);
    }

    [Fact]
    public void BlacksmithCivilian_InsufficientMaterials_CraftsNothingAndStaysHome()
    {
        using var bundle = TestServices.Build();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, MerchantPos);

        var blacksmith = bundle.Npcs.SpawnCivilian(BlacksmithTemplate, BlacksmithHome, BlacksmithHome);
        blacksmith.ItemStock[BlacksmithOreId] = 1; // short of every recipe's ore cost (cheapest needs 3)

        bundle.Loop.AdvanceTicks(150);

        Assert.Equal(1, blacksmith.ItemStock[BlacksmithOreId]); // untouched
        Assert.Empty(merchant.ItemStock); // nothing crafted, nothing delivered
        Assert.Equal(BlacksmithHome, blacksmith.Position); // never left home
    }
}
