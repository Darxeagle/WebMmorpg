using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Player crafting (<see cref="CraftingController"/>, <see cref="CraftingService"/>), the shared <see cref="InventoryController.TryConsume"/>, the
/// <c>CraftOpen</c> wire shape and the gossip "Craft" row. Recipes are the TEST fixtures of <see cref="TestConfig"/> (synthetic station templates,
/// real items by name), so the shipped Hearthfield recipes can be rebalanced without touching these tests. Same "real player via
/// AttachOrCreateAsync, NPC placed on top of it" convention as <see cref="MerchantTests"/>/<see cref="NpcInteractionTests"/>.
/// </summary>
[Collection("GameData overlay tests")]
public class CraftingTests
{
    private static readonly int WoodLog = HearthData.Item("Wood Log").TemplateId;
    private static readonly int IronOre = HearthData.Item("Iron Ore").TemplateId;
    private static readonly int Coal = HearthData.Item("Coal").TemplateId;
    private static readonly int Shield = HearthData.Item("Wooden Shield").TemplateId;
    private static readonly int Helmet = HearthData.Item("Iron Helmet").TemplateId;
    private static readonly int Dagger = HearthData.Item("Rusty Dagger").TemplateId;
    private static readonly int Sword = HearthData.Item("Short Sword").TemplateId; // non-stackable, equippable

    private static readonly NpcTemplate Station = new(TemplateId: TestConfig.StationTemplateId, Name: "TestForge",
        Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate OtherNpc = new(TemplateId: 9200009, Name: "TestBystander",
        Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate MerchantStation = new(TemplateId: TestConfig.MerchantStationTemplateId, Name: "TestSmithMerchant",
        Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Merchant));

    private static readonly Position Far = new(PlayerController.DefaultSpawnPos.X + 600, PlayerController.DefaultSpawnPos.Y, 0);

    private static async Task<(TestServiceBundle bundle, PlayerActor player, NpcActor station)> Setup(int level = 1)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.Level = level;
        var station = bundle.Npcs.Spawn(Station, PlayerController.DefaultSpawnPos);
        return (bundle, player, station);
    }

    private static ItemInstance Give(TestServiceBundle bundle, PlayerActor player, int templateId, int count) => bundle.InventoryCtl.AddItem(player, templateId, count);

    private static int CountOf(PlayerActor player, int templateId) => player.Inventory.Items.Where(i => i.TemplateId == templateId).Sum(i => i.Count);

    private static string Snapshot(PlayerActor player) =>
        string.Join(";", player.Inventory.Items.OrderBy(i => i.Id).Select(i => $"{i.Id}:{i.TemplateId}x{i.Count}:{i.Slot}"));

    private static JsonElement Payload(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement.GetProperty("payload");

    // ---- success ------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task TryCraft_ConsumesTheIngredientsGivesTheResultAndPublishesItemCraftedThenARefresh()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        Give(bundle, player, WoodLog, 6);
        Give(bundle, player, IronOre, 1);
        var crafted = new List<ItemCrafted>();
        var order = new List<string>();
        bundle.Events.Subscribe<ItemCrafted>(e => { crafted.Add(e); order.Add("crafted"); });
        bundle.Events.Subscribe<CraftOpened>(e => order.Add("open"));

        Assert.True(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeBasic));

        Assert.Equal(2, CountOf(player, WoodLog));  // 6 - 4
        Assert.Equal(0, CountOf(player, IronOre));  // the stack is gone
        Assert.Equal(1, CountOf(player, Shield));
        var e = Assert.Single(crafted);
        Assert.Equal((TestConfig.RecipeBasic, Shield, 1), (e.RecipeId, e.ResultTemplateId, e.Count));
        Assert.Equal(new[] { "crafted", "open" }, order);
    }

    [Fact]
    public async Task CraftItemService_RunsOnTheLoop_AndCraftsAtTheNpcId()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        Give(bundle, player, WoodLog, 4);
        Give(bundle, player, IronOre, 1);

        await bundle.Crafting.CraftItemAsync(1, station.Id, TestConfig.RecipeBasic);
        bundle.Loop.AdvanceTicks(2);

        Assert.Equal(1, CountOf(player, Shield));
    }

    [Fact]
    public async Task TryCraft_ARecipeWithoutAStation_WorksAnywhereEvenWithNoNpc()
    {
        var (bundle, player, _) = await Setup();
        using var _b = bundle;
        Give(bundle, player, WoodLog, 2);

        Assert.True(bundle.CraftingCtl.TryCraft(player, null, TestConfig.RecipeAnywhere));

        Assert.Equal(1, CountOf(player, Dagger));
        Assert.Equal(0, CountOf(player, WoodLog));
    }

    // ---- rejections: nothing changes, nothing is published --------------------------------------------------------------

    [Fact]
    public async Task TryCraft_Rejections_LeaveTheBagUntouchedAndPublishNothing()
    {
        var (bundle, player, station) = await Setup(level: 1);
        using var _ = bundle;
        Give(bundle, player, WoodLog, 6);
        Give(bundle, player, IronOre, 5);
        Give(bundle, player, Coal, 1); // Helm needs 4 ore + 2 coal: short of coal, and level 5
        var before = Snapshot(player);
        var published = 0;
        bundle.Events.Subscribe<ItemCrafted>(_ => published++);
        bundle.Events.Subscribe<CraftOpened>(_ => published++);
        bundle.Events.Subscribe<ItemAdded>(_ => published++);
        bundle.Events.Subscribe<ItemRemoved>(_ => published++);

        var bystander = bundle.Npcs.Spawn(OtherNpc, PlayerController.DefaultSpawnPos);
        var farStation = bundle.Npcs.Spawn(Station, Far);

        Assert.False(bundle.CraftingCtl.TryCraft(player, station, 123456));                          // unknown recipe
        Assert.False(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeIronSword));      // the Blacksmith's ore/coal recipe is not a player recipe
        Assert.False(bundle.CraftingCtl.TryCraft(player, bystander, TestConfig.RecipeBasic));        // wrong station
        Assert.False(bundle.CraftingCtl.TryCraft(player, null, TestConfig.RecipeBasic));             // a station recipe needs a station
        Assert.False(bundle.CraftingCtl.TryCraft(player, farStation, TestConfig.RecipeBasic));       // out of range
        Assert.False(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeHelm));          // level 1 < 5 (and short of coal)

        player.Level = 5;
        Assert.False(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeHelm));           // level ok now, still one coal short

        Assert.Equal(before, Snapshot(player));
        Assert.Equal(0, published);
    }

    [Fact]
    public async Task TryCraft_AtTheLevelGate_WorksOnceTheLevelIsReached()
    {
        var (bundle, player, station) = await Setup(level: 4);
        using var _ = bundle;
        Give(bundle, player, IronOre, 4);
        Give(bundle, player, Coal, 2);

        Assert.False(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeHelm));
        player.Level = 5;
        Assert.True(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeHelm));
        Assert.Equal(1, CountOf(player, Helmet));
    }

    [Fact]
    public async Task TryCraft_DoesNotCountOrConsumeEquippedItems()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        // Wood Log / Iron Ore are not equippable, so mark one worn stack by hand to prove worn stacks are not material.
        Give(bundle, player, WoodLog, 4);
        var ore = Give(bundle, player, IronOre, 1);
        ore.Slot = EquipSlot.Weapon;
        var before = Snapshot(player);

        Assert.False(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeBasic));

        Assert.Equal(before, Snapshot(player));
    }

    // ---- quest credit --------------------------------------------------------------------------------------------------

    [Fact]
    public async Task ACraftQuestIsCreditedByARealCraft_AndNotByACraftOfAnotherItem()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        var giver = bundle.Npcs.Spawn(OtherNpc, PlayerController.DefaultSpawnPos);
        using var overlay = new QuestDataOverlay(
            new QuestTemplate(Id: 9871, Name: "Craft a shield", Description: "d", GiverNpcTemplateId: OtherNpc.TemplateId, RequiresQuestId: 0,
                ObjectiveKind: QuestObjectiveKind.Craft, ObjectiveTemplateId: Shield, ObjectiveCount: 1, RewardGold: 3));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9871));
        Give(bundle, player, WoodLog, 6);
        Give(bundle, player, IronOre, 1);

        Assert.True(bundle.CraftingCtl.TryCraft(player, null, TestConfig.RecipeAnywhere)); // a dagger: wrong result
        Assert.False(QuestController.IsObjectiveComplete(player, GameData.GetQuest(9871), player.Quests[9871]));

        Assert.True(bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeBasic));  // the shield
        Assert.True(QuestController.IsObjectiveComplete(player, GameData.GetQuest(9871), player.Quests[9871]));
    }

    // ---- InventoryController.TryConsume --------------------------------------------------------------------------------

    [Fact]
    public async Task TryConsume_SpansStacksAllOrNothing_SkipsEquipped_AndPublishesItemRemovedPerStack()
    {
        var (bundle, player, _) = await Setup();
        using var _b = bundle;
        var first = Give(bundle, player, Sword, 1);
        var second = Give(bundle, player, Sword, 1);   // non-stackable: two separate stacks
        var third = Give(bundle, player, Sword, 1);
        third.Slot = EquipSlot.Weapon;                 // worn: never material
        var removed = new List<ItemRemoved>();
        bundle.Events.Subscribe<ItemRemoved>(removed.Add);

        Assert.Equal(2, InventoryController.CountUnequipped(player, Sword));
        Assert.False(bundle.InventoryCtl.TryConsume(player, Sword, 3));   // only 2 spare: nothing is taken
        Assert.False(bundle.InventoryCtl.TryConsume(player, Sword, 0));
        Assert.Equal(3, CountOf(player, Sword));
        Assert.Empty(removed);

        Assert.True(bundle.InventoryCtl.TryConsume(player, Sword, 2));
        Assert.Equal(new[] { first.Id, second.Id }, removed.Select(r => r.ItemInstanceId).ToArray());
        Assert.Equal(new[] { third.Id }, player.Inventory.Items.Select(i => i.Id).ToArray()); // only the worn one is left
    }

    [Fact]
    public async Task TryConsume_PartOfAStackLeavesTheRest()
    {
        var (bundle, player, _) = await Setup();
        using var _b = bundle;
        var logs = Give(bundle, player, WoodLog, 5);

        Assert.True(bundle.InventoryCtl.TryConsume(player, WoodLog, 3));

        Assert.Equal(2, logs.Count);
        Assert.Contains(logs, player.Inventory.Items);
    }

    // ---- gossip ---------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Interact_AStationOnlyNpc_OpensTheCraftPanelDirectly()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        CraftOpened opened = null;
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<CraftOpened>(e => opened = e);
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, station.Id);

        Assert.Null(gossip);
        Assert.NotNull(opened);
        Assert.Equal(new[] { TestConfig.RecipeBasic, TestConfig.RecipeHelm }, opened.Recipes.Select(r => r.TemplateId).ToArray()); // by MinLevel
    }

    [Fact]
    public async Task Interact_AMerchantThatIsAlsoAStation_ShowsGossipWithBothRows()
    {
        var (bundle, player, _) = await Setup();
        using var _b = bundle;
        var smith = bundle.Npcs.Spawn(MerchantStation, PlayerController.DefaultSpawnPos);
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, smith.Id);

        Assert.NotNull(gossip);
        Assert.Equal(new[] { GossipOptionKind.Merchant, GossipOptionKind.Craft }, gossip.Options.Select(o => o.Kind).ToArray());
        var packet = Payload(PacketFactory.BuildNpcGossipPacket(smith, player, gossip.Options, null));
        Assert.Equal(new[] { "Merchant", "Craft" }, packet.GetProperty("options").EnumerateArray().Select(o => o.GetProperty("kind").GetString()).ToArray());
    }

    [Fact]
    public async Task OpenCraft_OpensThePanelForAStation_AndIgnoresANonStation()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        var bystander = bundle.Npcs.Spawn(OtherNpc, PlayerController.DefaultSpawnPos);
        var opened = new List<CraftOpened>();
        bundle.Events.Subscribe<CraftOpened>(opened.Add);

        await bundle.Crafting.OpenCraftAsync(1, bystander.Id);
        bundle.Loop.AdvanceTicks(2);
        Assert.Empty(opened);

        await bundle.Crafting.OpenCraftAsync(1, station.Id);
        bundle.Loop.AdvanceTicks(2);
        Assert.Single(opened);
    }

    [Fact]
    public async Task ShippedHearthfield_TorvaldIsAMerchantAndAStation_AndEveryShippedRecipeCanBeCraftedFromItsOwnIngredients()
    {
        var (bundle, player, _) = await Setup();
        using var _b = bundle;
        var torvaldTemplate = HearthData.Npc("Smith Torvald");
        var torvald = bundle.Npcs.Spawn(torvaldTemplate, PlayerController.DefaultSpawnPos);
        var shipped = CraftingController.RecipesAt(torvald);
        Assert.NotEmpty(shipped);

        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);
        await bundle.InteractionSvc.InteractAsync(1, torvald.Id);
        Assert.Contains(gossip.Options, o => o.Kind == GossipOptionKind.Merchant);
        Assert.Contains(gossip.Options, o => o.Kind == GossipOptionKind.Craft);

        player.Level = 15;
        foreach (var recipe in shipped)
        {
            foreach (var ingredient in recipe.GetIngredients()) Give(bundle, player, ingredient.ItemTemplateId, ingredient.Count);
            var before = CountOf(player, recipe.ResultItemTemplateId);
            Assert.True(CraftingController.CanCraft(player, recipe), recipe.Name);
            Assert.True(bundle.CraftingCtl.TryCraft(player, torvald, recipe.TemplateId), recipe.Name);
            Assert.Equal(before + 1, CountOf(player, recipe.ResultItemTemplateId));
        }
    }

    // ---- wire shape -----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task CraftOpenPacket_CarriesRecipesWithNeedHaveAndTheCanCraftFlags()
    {
        var (bundle, player, station) = await Setup(level: 1);
        using var _ = bundle;
        Give(bundle, player, WoodLog, 6);
        Give(bundle, player, IronOre, 1);
        Give(bundle, player, Coal, 2);

        var json = JsonSerializer.Serialize(PacketFactory.BuildCraftPacket(station, player, CraftingController.RecipesAt(station)));
        var root = JsonDocument.Parse(json).RootElement;
        Assert.Equal("CraftOpen", root.GetProperty("type").GetString());
        var payload = root.GetProperty("payload");
        Assert.Equal(station.Id, payload.GetProperty("npcId").GetInt32());
        Assert.Equal("TestForge", payload.GetProperty("npcName").GetString());

        var recipes = payload.GetProperty("recipes").EnumerateArray().ToList();
        Assert.Equal(2, recipes.Count);

        var basic = recipes[0];
        Assert.Equal(TestConfig.RecipeBasic, basic.GetProperty("recipeId").GetInt32());
        Assert.Equal("Craft Shield", basic.GetProperty("name").GetString());
        Assert.Equal(Shield, basic.GetProperty("resultTemplateId").GetInt32());
        Assert.Equal("Wooden Shield", basic.GetProperty("resultItemName").GetString());
        Assert.Equal(0, basic.GetProperty("minLevel").GetInt32());
        Assert.True(basic.GetProperty("meetsLevel").GetBoolean());
        Assert.True(basic.GetProperty("canCraft").GetBoolean());
        var ing = basic.GetProperty("ingredients").EnumerateArray().ToList();
        Assert.Equal((WoodLog, "Wood Log", 4, 6), (ing[0].GetProperty("templateId").GetInt32(), ing[0].GetProperty("name").GetString(), ing[0].GetProperty("need").GetInt32(), ing[0].GetProperty("have").GetInt32()));
        Assert.Equal((IronOre, "Iron Ore", 1, 1), (ing[1].GetProperty("templateId").GetInt32(), ing[1].GetProperty("name").GetString(), ing[1].GetProperty("need").GetInt32(), ing[1].GetProperty("have").GetInt32()));

        var helm = recipes[1];
        Assert.Equal(5, helm.GetProperty("minLevel").GetInt32());
        Assert.False(helm.GetProperty("meetsLevel").GetBoolean());
        Assert.False(helm.GetProperty("canCraft").GetBoolean());
        Assert.Equal(1, helm.GetProperty("ingredients")[0].GetProperty("have").GetInt32()); // 1 ore of the 4 needed
    }

    [Fact]
    public async Task ACraftSendsCraftOpenAfterTheInventory_ThroughTheRealBroadcaster()
    {
        var (bundle, player, station) = await Setup();
        using var _ = bundle;
        Give(bundle, player, WoodLog, 4);
        Give(bundle, player, IronOre, 1);
        var socket = new RecordingWebSocket();
        var ci = new ConnectionInfo { Socket = socket, AccountId = 1, SessionId = "crafter" };
        bundle.Connections.Register(ci);
        bundle.Connections.SetActiveCharacter(ci, 1);
        var broadcaster = new GameEventBroadcaster(bundle.Events, bundle.Connections, bundle.Grid);
        System.GC.KeepAlive(broadcaster);

        bundle.CraftingCtl.TryCraft(player, station, TestConfig.RecipeBasic);
        for (var i = 0; i < 60 && !Types(socket).Contains("CraftOpen"); i++) await Task.Delay(50);

        var types = Types(socket);
        Assert.Contains("Inventory", types);
        Assert.Equal("CraftOpen", types.Last());
        var last = JsonDocument.Parse(socket.Sent.Last()).RootElement.GetProperty("payload");
        Assert.False(last.GetProperty("recipes")[0].GetProperty("canCraft").GetBoolean()); // the materials are spent
        Assert.Equal(0, last.GetProperty("recipes")[0].GetProperty("ingredients")[0].GetProperty("have").GetInt32());
    }

    private static List<string> Types(RecordingWebSocket socket)
    {
        lock (socket.Sent) return socket.Sent.Select(s => JsonDocument.Parse(s).RootElement.GetProperty("type").GetString()).ToList();
    }
}
