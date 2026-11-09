using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// The objective kinds appended after None (<see cref="QuestObjectiveKind.Equip"/>, UseSkill, Sell, Buy, Craft, EnterZone) and
/// the quest-granted starting kit (<see cref="QuestTemplate.GrantItemTemplateIds"/>). Quests are synthetic
/// (<see cref="QuestDataOverlay"/>) so no shipped content is needed; the counter kinds are driven by the same domain events the
/// real controllers publish (CastResolved, ItemSold/ItemBought via a real merchant transaction, ItemCrafted, TriggerEntered), and
/// Equip through the real inventory service. Giver and finisher are the same local civilian (TurnInNpcTemplateId 0).
/// </summary>
[Collection("GameData overlay tests")]
public class QuestObjectiveEventsTests
{
    private const int GiverTemplateId = 7401;
    private const int MerchantTemplateId = 7402;
    private const int QuestBase = 9850; // 9851.. synthetic ids, one per test quest

    private static readonly NpcTemplate GiverT = new(TemplateId: GiverTemplateId, Name: "ObjGiver", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate MerchantT = new(TemplateId: MerchantTemplateId, Name: "ObjMerchant", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Merchant));

    private static readonly int PotionId = HearthData.Item("Health Potion").TemplateId; // Price 5, stackable
    private static readonly int SwordId = HearthData.Item("Short Sword").TemplateId;    // weapon slot
    private static readonly int ArmorId = HearthData.Item("Leather Armor").TemplateId;  // a different slot

    private const int HeroicStrike = 1, Execute = 5, AutoAttackMelee = 20;

    private static QuestTemplate Quest(int n, QuestObjectiveKind kind, int objectiveId, int count, int[] kit = null, int minLevel = 0) =>
        new(Id: QuestBase + n, Name: "Obj" + n, Description: "d", GiverNpcTemplateId: GiverTemplateId, RequiresQuestId: 0,
            ObjectiveKind: kind, ObjectiveTemplateId: objectiveId, ObjectiveCount: count, RewardGold: 7, MinLevel: minLevel, GrantItemTemplateIds: kit);

    private static async Task<(TestServiceBundle bundle, PlayerActor player, NpcActor giver)> Setup()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var giver = bundle.Npcs.Spawn(GiverT, PlayerController.DefaultSpawnPos);
        return (bundle, player, giver);
    }

    private static int Progress(PlayerActor player, int n) => QuestController.ProgressValue(player, GameData.GetQuest(QuestBase + n), player.Quests[QuestBase + n]);
    private static bool Ready(PlayerActor player, int n) => QuestController.IsReadyToTurnIn(player, GameData.GetQuest(QuestBase + n));

    private static SkillCastTemplate Skill(int id) => GameData.GetSkillCast(id);

    // ---- UseSkill -----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task UseSkill_CreditsOncePerResolvedCast_NotAutoAttacks_NotOtherSkills_NotMonsters_AndCapsAtTheTarget()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.UseSkill, Execute, 2), Quest(2, QuestObjectiveKind.UseSkill, 0, 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 2));
        var changed = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(_ => changed++);

        bundle.Events.Publish(new CastResolved(player, Skill(AutoAttackMelee)));   // a swing: never counts, not even for "any skill"
        Assert.Equal((0, 0), (Progress(player, 1), Progress(player, 2)));
        Assert.Equal(0, changed);

        bundle.Events.Publish(new CastResolved(giver, Skill(Execute)));            // an NPC caster is not a player
        Assert.Equal(0, Progress(player, 1));

        bundle.Events.Publish(new CastResolved(player, Skill(HeroicStrike)));      // a different skill: only the "any skill" quest moves
        Assert.Equal((0, 1), (Progress(player, 1), Progress(player, 2)));
        Assert.Equal(1, changed);                                                  // one QuestLog refresh per event
        Assert.False(Ready(player, 1));
        Assert.True(Ready(player, 2));                                             // 1/1: ready to turn in

        bundle.Events.Publish(new CastResolved(player, Skill(Execute)));
        Assert.Equal((1, 1), (Progress(player, 1), Progress(player, 2)));
        bundle.Events.Publish(new CastResolved(player, Skill(Execute)));
        Assert.Equal(2, Progress(player, 1));
        Assert.True(Ready(player, 1));

        changed = 0;
        bundle.Events.Publish(new CastResolved(player, Skill(Execute)));           // already complete: capped, nothing published
        Assert.Equal(2, Progress(player, 1));
        Assert.Equal(0, changed);
    }

    // ---- Sell / Buy (real merchant transactions) ----------------------------------------------------------------------

    [Fact]
    public async Task Sell_CreditsTheCountSold_NotAWrongItem_AndCapsAtTheTarget()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Sell, PotionId, 3), Quest(2, QuestObjectiveKind.Sell, 0, 1));
        var merchant = bundle.Npcs.Spawn(MerchantT, PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 2));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        await bundle.Inventory.GiveItemAsync(1, PotionId, 6);
        var sword = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == SwordId);
        var potions = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == PotionId);

        await bundle.Merchant.SellItemAsync(1, merchant.Id, sword.Id, 1);          // wrong template for quest 1; "any item" quest 2 takes it
        Assert.Equal((0, 1), (Progress(player, 1), Progress(player, 2)));

        await bundle.Merchant.SellItemAsync(1, merchant.Id, potions.Id, 2);        // credited by the count sold
        Assert.Equal(2, Progress(player, 1));
        Assert.False(Ready(player, 1));

        await bundle.Merchant.SellItemAsync(1, merchant.Id, potions.Id, 4);        // 2 + 4 > 3: capped
        Assert.Equal(3, Progress(player, 1));
        Assert.True(Ready(player, 1));
    }

    [Fact]
    public async Task Sell_AFailedTransaction_CreditsNothing()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Sell, PotionId, 1));
        var merchant = bundle.Npcs.Spawn(MerchantT, PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        await bundle.Inventory.GiveItemAsync(1, PotionId, 1);
        var potion = bundle.Inventory.GetItems(1).Single();

        await bundle.Merchant.SellItemAsync(1, merchant.Id, potion.Id, 5);         // more than held
        Assert.Equal(0, Progress(player, 1));
    }

    [Fact]
    public async Task Buy_CreditsTheCountBought_NotAWrongItem_NotAFailedPurchase_AndCapsAtTheTarget()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Buy, PotionId, 3));
        var merchant = bundle.Npcs.Spawn(MerchantT, PlayerController.DefaultSpawnPos);
        merchant.ItemStock[PotionId] = 5;
        merchant.ItemStock[SwordId] = 5;
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));

        player.Gold = 1;
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, PotionId, 1);           // cannot afford
        Assert.Equal(0, Progress(player, 1));

        player.Gold = 1000;
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, SwordId, 1);            // wrong item
        Assert.Equal(0, Progress(player, 1));

        await bundle.Merchant.BuyItemAsync(1, merchant.Id, PotionId, 2);
        Assert.Equal(2, Progress(player, 1));
        Assert.False(Ready(player, 1));
        await bundle.Merchant.BuyItemAsync(1, merchant.Id, PotionId, 5);
        Assert.Equal(3, Progress(player, 1));
        Assert.True(Ready(player, 1));
    }

    // ---- Craft (ItemCrafted is published by the round-2 crafting controller; here published by hand) ------------------

    [Fact]
    public async Task Craft_CreditsTheResultItem_NotAWrongOne_AnyWhenZero_AndCapsAtTheTarget()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Craft, SwordId, 2), Quest(2, QuestObjectiveKind.Craft, 0, 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 2));

        bundle.Events.Publish(new ItemCrafted(player, RecipeId: 1, ResultTemplateId: ArmorId, Count: 1));
        Assert.Equal((0, 1), (Progress(player, 1), Progress(player, 2)));

        bundle.Events.Publish(new ItemCrafted(player, 1, SwordId, 1));
        Assert.Equal(1, Progress(player, 1));
        Assert.False(Ready(player, 1));

        bundle.Events.Publish(new ItemCrafted(player, 1, SwordId, 5));             // a batch overshoots: capped
        Assert.Equal(2, Progress(player, 1));
        Assert.True(Ready(player, 1));
    }

    // ---- EnterZone ------------------------------------------------------------------------------------------------------

    private static TriggerTemplate ZoneRow(int id, TriggerSubType sub = TriggerSubType.ZoneEnter) =>
        new(id, "Zone" + id, sub == TriggerSubType.DamageOverTime ? TriggerType.Hazard : TriggerType.Trigger, sub, "test_map", "Zone" + id);

    [Fact]
    public async Task EnterZone_CreditsOncePerEntry_ForZoneAndPointRows_NotForAnotherRow_NotForAHazardRow_AndCaps()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.EnterZone, 901, 2), Quest(2, QuestObjectiveKind.EnterZone, 902, 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 2));

        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(903)));                                  // a different row
        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(901, TriggerSubType.DamageOverTime)));   // same id but a hazard row: not a zone entry
        Assert.Equal((0, 0), (Progress(player, 1), Progress(player, 2)));

        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(901)));
        Assert.Equal((1, 0), (Progress(player, 1), Progress(player, 2)));
        Assert.False(Ready(player, 1));

        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(902, TriggerSubType.PointEnter)));
        Assert.True(Ready(player, 2));

        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(901)));
        bundle.Events.Publish(new TriggerEntered(player, ZoneRow(901)));                                  // beyond the target: capped
        Assert.Equal(2, Progress(player, 1));
        Assert.True(Ready(player, 1));
    }

    // ---- Equip (live, like Collect) -----------------------------------------------------------------------------------

    [Fact]
    public async Task Equip_IsLive_CarryingDoesNotCount_WearingDoes_AndTakingItOffTakesItBack()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, SwordId, 1));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        var sword = bundle.Inventory.GetItems(1).Single();
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));

        Assert.Equal(0, Progress(player, 1));                                       // in the bag: the Collect-style fallback must not count it
        Assert.False(Ready(player, 1));

        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        Assert.Equal(1, Progress(player, 1));
        Assert.True(Ready(player, 1));

        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);
        Assert.Equal(0, Progress(player, 1));
        Assert.False(Ready(player, 1));
    }

    [Fact]
    public async Task Equip_AlreadyWornAtAccept_CountsImmediately_AndTurnInKeepsTheItem()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, SwordId, 1));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        await bundle.Inventory.EquipItemAsync(1, bundle.Inventory.GetItems(1).Single().Id);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.Equal(1, Progress(player, 1));
        Assert.True(Ready(player, 1));

        Assert.True(bundle.Quests.TryTurnIn(player, giver, QuestBase + 1));
        Assert.Equal(QuestState.Completed, player.Quests[QuestBase + 1].State);
        Assert.NotNull(bundle.Inventory.GetItems(1).Single().Slot);                 // worn items are not consumed (only Collect consumes)
    }

    [Fact]
    public async Task Equip_AnyItemWhenZero_CountsDistinctWornItems_ClampedToTheTarget()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, 0, 2));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        await bundle.Inventory.GiveItemAsync(1, ArmorId, 1);

        await bundle.Inventory.EquipItemAsync(1, bundle.Inventory.GetItems(1).Single(i => i.TemplateId == SwordId).Id);
        Assert.Equal(1, Progress(player, 1));
        Assert.False(Ready(player, 1));
        await bundle.Inventory.EquipItemAsync(1, bundle.Inventory.GetItems(1).Single(i => i.TemplateId == ArmorId).Id);
        Assert.Equal(2, Progress(player, 1));
        Assert.True(Ready(player, 1));

        // a third worn item cannot push the displayed progress past the target
        var quest = GameData.GetQuest(QuestBase + 1);
        player.Inventory.Items.Add(new ItemInstance { Id = 99, TemplateId = PotionId, Count = 1, Slot = EquipSlot.Armor });
        Assert.Equal(2, QuestController.ProgressValue(player, quest, player.Quests[QuestBase + 1]));
    }

    [Fact]
    public async Task Equip_RefreshesTheQuestLogAndTheIndicator_OnlyForARelevantItem()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, SwordId, 1));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        await bundle.Inventory.GiveItemAsync(1, ArmorId, 1);
        var sword = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == SwordId);
        var armor = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == ArmorId);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        var logRefreshes = 0;
        var indicators = new List<QuestIndicator>();
        bundle.Events.Subscribe<PlayerQuestsChanged>(_ => logRefreshes++);
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => { if (e.Npc.Id == giver.Id) indicators.Add(e.Indicator); });

        await bundle.Inventory.EquipItemAsync(1, armor.Id);                         // not the quest's item: nothing to refresh
        Assert.Equal(0, logRefreshes);

        await bundle.Inventory.EquipItemAsync(1, sword.Id);
        Assert.Equal(1, logRefreshes);
        Assert.Equal(QuestIndicator.GoldQuestion, indicators.Last());               // the giver is also the finisher: '?' turns gold

        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);
        Assert.Equal(2, logRefreshes);
        Assert.Equal(QuestIndicator.GrayQuestion, indicators.Last());
    }

    [Fact]
    public async Task Equip_NoQuestRefreshForAPlayerWithoutAnActiveEquipQuest()
    {
        var (bundle, player, _) = await Setup();
        using var sb = bundle;
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        var logRefreshes = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(_ => logRefreshes++);

        await bundle.Inventory.EquipItemAsync(1, bundle.Inventory.GetItems(1).Single().Id);
        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);
        Assert.Equal(0, logRefreshes);
    }

    [Fact]
    public async Task Collect_RefreshesTheQuestLogAndTheIndicator_WhenItsItemIsEquippedOrUnequipped_ButNotForAnotherItem()
    {
        // A Collect quest counts only UNEQUIPPED copies (InventoryController.CountUnequipped), so wearing or taking off its item moves its progress
        // with no ItemAdded/ItemRemoved: the equip handler must refresh the QuestLog and the indicator for Collect too.
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Collect, SwordId, 1));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);
        await bundle.Inventory.GiveItemAsync(1, ArmorId, 1);
        var sword = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == SwordId);
        var armor = bundle.Inventory.GetItems(1).Single(i => i.TemplateId == ArmorId);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.True(Ready(player, 1));                                              // the sword sits in the bag
        var logRefreshes = 0;
        var indicators = new List<QuestIndicator>();
        bundle.Events.Subscribe<PlayerQuestsChanged>(_ => logRefreshes++);
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => { if (e.Npc.Id == giver.Id) indicators.Add(e.Indicator); });

        await bundle.Inventory.EquipItemAsync(1, armor.Id);                         // not the quest's item: nothing to refresh
        Assert.Equal(0, logRefreshes);

        await bundle.Inventory.EquipItemAsync(1, sword.Id);                         // worn copies do not count any more
        Assert.Equal(1, logRefreshes);
        Assert.Equal(0, Progress(player, 1));
        Assert.False(Ready(player, 1));
        Assert.Equal(QuestIndicator.GrayQuestion, indicators.Last());

        await bundle.Inventory.UnequipItemAsync(1, EquipSlot.Weapon);               // back in the bag: counts again
        Assert.Equal(2, logRefreshes);
        Assert.Equal(1, Progress(player, 1));
        Assert.True(Ready(player, 1));
        Assert.Equal(QuestIndicator.GoldQuestion, indicators.Last());
    }

    // ---- Objective target names -----------------------------------------------------------------------------------------

    [Fact]
    public void ObjectiveTargetName_NamesTheTarget_AndIsNullForAny()
    {
        var zone = TestConfig.ReadList<TriggerTemplate>(System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config"), "triggers.json").First();
        using var overlay = new QuestDataOverlay(
            Quest(1, QuestObjectiveKind.Equip, SwordId, 1), Quest(2, QuestObjectiveKind.Sell, PotionId, 1), Quest(3, QuestObjectiveKind.Buy, PotionId, 1),
            Quest(4, QuestObjectiveKind.Craft, SwordId, 1), Quest(5, QuestObjectiveKind.UseSkill, Execute, 1), Quest(6, QuestObjectiveKind.EnterZone, zone.TemplateId, 1),
            Quest(7, QuestObjectiveKind.Equip, 0, 1), Quest(8, QuestObjectiveKind.UseSkill, 0, 1), Quest(9, QuestObjectiveKind.Sell, 0, 1));
        string Name(int n) => QuestController.ObjectiveTargetName(GameData.GetQuest(QuestBase + n));

        Assert.Equal("Short Sword", Name(1));
        Assert.Equal("Health Potion", Name(2));
        Assert.Equal("Health Potion", Name(3));
        Assert.Equal("Short Sword", Name(4));
        Assert.Equal(GameData.GetSkillCast(Execute).Name, Name(5));
        Assert.Equal(zone.Name, Name(6));
        Assert.Null(Name(7));
        Assert.Null(Name(8));
        Assert.Null(Name(9));
    }

    // ---- Kit ------------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Kit_IsGrantedOnAccept_OneOfEach_AndAnInventoryPacketTriggerFires()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, SwordId, 1, kit: new[] { SwordId, ArmorId }));
        var added = new List<int>();
        bundle.Events.Subscribe<ItemAdded>(e => added.Add(e.Item.TemplateId));

        Assert.Empty(bundle.Inventory.GetItems(1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));

        Assert.Equal(new[] { SwordId, ArmorId }.OrderBy(x => x), bundle.Inventory.GetItems(1).Select(i => i.TemplateId).OrderBy(x => x));
        Assert.All(bundle.Inventory.GetItems(1), i => Assert.Equal(1, i.Count));
        Assert.Equal(new[] { SwordId, ArmorId }, added);
    }

    [Fact]
    public async Task Kit_SkipsWhatIsAlreadyOwned_InTheBagOrWorn()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, 0, 1, kit: new[] { SwordId, ArmorId }));
        await bundle.Inventory.GiveItemAsync(1, SwordId, 1);                        // sword in the bag
        await bundle.Inventory.GiveItemAsync(1, ArmorId, 1);
        await bundle.Inventory.EquipItemAsync(1, bundle.Inventory.GetItems(1).Single(i => i.TemplateId == ArmorId).Id); // armor worn

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));

        Assert.Equal(2, bundle.Inventory.GetItems(1).Count);                        // nothing duplicated
        Assert.Single(bundle.Inventory.GetItems(1), i => i.TemplateId == SwordId);
        Assert.Single(bundle.Inventory.GetItems(1), i => i.TemplateId == ArmorId);
    }

    [Fact]
    public async Task Kit_CancelAndReAccept_DoesNotDuplicate_AndARefusedAcceptGrantsNothing()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(
            Quest(1, QuestObjectiveKind.Equip, SwordId, 1, kit: new[] { SwordId, ArmorId }),
            Quest(2, QuestObjectiveKind.Equip, SwordId, 1, kit: new[] { PotionId }, minLevel: 50));

        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 2));  // level gate: no kit
        Assert.Empty(bundle.Inventory.GetItems(1));

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.Equal(2, bundle.Inventory.GetItems(1).Count);
        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));  // already active: no second kit
        Assert.Equal(2, bundle.Inventory.GetItems(1).Count);

        Assert.True(bundle.Quests.TryCancelQuest(player, QuestBase + 1));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.Equal(2, bundle.Inventory.GetItems(1).Count);                        // cancel + re-accept: still one of each
    }

    [Fact]
    public async Task Kit_AnUnknownItemId_IsIgnored_WithoutBlockingTheAccept()
    {
        var (bundle, player, giver) = await Setup();
        using var sb = bundle;
        using var overlay = new QuestDataOverlay(Quest(1, QuestObjectiveKind.Equip, SwordId, 1, kit: new[] { 987654321, SwordId }));

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, QuestBase + 1));
        Assert.Equal(SwordId, Assert.Single(bundle.Inventory.GetItems(1)).TemplateId);
    }

    [Fact]
    public void Enum_NumbersAreAppendOnly()
    {
        Assert.Equal(5, (int)QuestObjectiveKind.None);
        Assert.Equal(new[] { 6, 7, 8, 9, 10, 11 },
            new[] { QuestObjectiveKind.Equip, QuestObjectiveKind.UseSkill, QuestObjectiveKind.Sell, QuestObjectiveKind.Buy, QuestObjectiveKind.Craft, QuestObjectiveKind.EnterZone }.Select(k => (int)k).ToArray());
    }
}
