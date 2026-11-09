using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the separate quest finisher (<see cref="QuestTemplate.TurnInNpcTemplateId"/>): who may hand a quest in, the
/// "!"/"?" indicators on the giver and on the finisher in every quest state, the gossip/dialogue split between the two,
/// the extra <c>NpcDialogue</c>/<c>QuestLog</c> fields, and the <see cref="NpcDialogueClosed"/> event that replaces the
/// old republished dialogue after a successful accept / turn-in. Same "real <see cref="PlayerActor"/> via
/// <see cref="CharacterService.AttachOrCreateAsync"/>, NPCs placed right on top of the player" convention as
/// <see cref="QuestTests"/>.
/// </summary>
/// <remarks>
/// Own NPC templates and quest ids on purpose: <see cref="QuestDataOverlay"/> quests are process-wide and xunit runs test
/// classes in parallel, so this class hangs its synthetic quests on synthetic NPC templates (ids 7101-7103, quests
/// 9501-9599) that no other class touches. The synthetic templates are not in <see cref="GameData"/>, so the one test that
/// asserts a finisher's NAME uses a real shipped merchant that no other class takes (merchant slot 1).
/// </remarks>
[Collection("GameData overlay tests")]
public class QuestFinisherTests
{
    private static readonly NpcTemplate GiverT = new(TemplateId: 7101, Name: "TestQuestGiver", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate FinisherT = new(TemplateId: 7102, Name: "TestQuestFinisher", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate BystanderT = new(TemplateId: 7103, Name: "TestQuestBystander", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));

    private static int RatId => HearthData.Npc("Field Rat").TemplateId; // a monster template: a safe Kill target
    private static NpcTemplate RealMerchant => HearthData.Npc("Quartermaster Dorn"); // a real merchant that offers no quest and no other class uses (real name for turnInNpcName); it is Q27's shipped finisher, which these tests never accept
    private static int RewardItemId => HearthData.Item("Short Sword").TemplateId;
    private static readonly QuestTemplate CollectShape = HearthData.Quest(q => q.ObjectiveKind == QuestObjectiveKind.Collect, "Collect quest");

    private static Position Here => PlayerController.DefaultSpawnPos;

    private static QuestTemplate KillQuest(int id, int giver, int turnIn, int minLevel = 0, string completionText = null, int count = 1) =>
        new(Id: id, Name: "Quest" + id, Description: "pitch", GiverNpcTemplateId: giver, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: RatId, ObjectiveCount: count,
            RewardGold: 25, RewardItemTemplateId: RewardItemId, RewardItemCount: 1, RewardExp: 40, MinLevel: minLevel,
            TurnInNpcTemplateId: turnIn, CompletionText: completionText);

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        return (bundle, bundle.Entities.GetPlayer(1));
    }

    private static void KillRats(TestServiceBundle bundle, PlayerActor player, int count)
    {
        for (var i = 0; i < count; i++)
        {
            var rat = bundle.Npcs.Spawn(GameData.GetNpc(RatId), Here);
            CombatController.ApplyDamage(bundle.Events, rat, player, rat.Health.MaxHp, onDamaged: rat.Behavior.NotifyDamaged);
        }
    }

    private static JsonElement Payload(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement.GetProperty("payload");
    private static JsonElement ByQuestId(JsonElement array, int questId) => array.EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == questId);

    // ---- who may hand in -------------------------------------------------------------------------------------------

    [Fact]
    public async Task TurnIn_OnlyTheFinisherCanTakeASwitchedQuest_NotTheGiverNorABystander()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9501, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var bystander = bundle.Npcs.Spawn(BystanderT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9501));
        KillRats(bundle, player, 1);
        Assert.True(QuestController.IsReadyToTurnIn(player, GameData.GetQuest(9501)));

        Assert.False(bundle.Quests.TryTurnIn(player, giver, 9501)); // the giver is no longer the hand-in point
        Assert.False(bundle.Quests.TryTurnIn(player, bystander, 9501));
        Assert.Equal(QuestState.Active, player.Quests[9501].State);

        var goldBefore = player.Gold;
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9501));
        Assert.Equal(QuestState.Completed, player.Quests[9501].State);
        Assert.Equal(goldBefore + 25, player.Gold);
        Assert.Contains(player.Inventory.Items, i => i.TemplateId == RewardItemId);
    }

    [Fact]
    public async Task TurnIn_AtTheFinisher_StillNeedsRangeAndAMetObjective()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9502, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var farFinisher = bundle.Npcs.Spawn(FinisherT, new Position(Here.X + 5000, Here.Y, 0));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9502));

        Assert.False(bundle.Quests.TryTurnIn(player, farFinisher, 9502)); // objective not met (and out of range)
        KillRats(bundle, player, 1);
        Assert.False(bundle.Quests.TryTurnIn(player, farFinisher, 9502)); // objective met, finisher out of range
        Assert.Equal(QuestState.Active, player.Quests[9502].State);
    }

    [Fact]
    public async Task Accept_IsStillGiverOnly_TheFinisherCannotHandOutTheQuest()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9503, GiverT.TemplateId, FinisherT.TemplateId));
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);

        Assert.False(bundle.Quests.TryAcceptQuest(player, finisher, 9503));
        Assert.False(player.Quests.ContainsKey(9503));
    }

    [Fact]
    public async Task TurnIn_WithoutASeparateFinisher_BehavesExactlyAsBefore_TheGiverTakesItBack()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = KillQuest(9504, GiverT.TemplateId, turnIn: 0);
        using var overlay = new QuestDataOverlay(quest);
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var other = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.Equal(GiverT.TemplateId, QuestController.TurnInNpcId(GameData.GetQuest(9504))); // 0 means "the giver"
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9504));
        KillRats(bundle, player, 1);

        Assert.False(bundle.Quests.TryTurnIn(player, other, 9504));
        Assert.True(bundle.Quests.TryTurnIn(player, giver, 9504));
        Assert.Equal(QuestState.Completed, player.Quests[9504].State);
    }

    [Fact]
    public async Task ServiceEntryPoints_HonourTheFinisher_ThroughTheNpcIdOfTheClickedNpc()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9505, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);

        await bundle.QuestSvc.AcceptQuestAsync(1, finisher.Id, 9505); // wrong NPC for an accept
        Assert.False(player.Quests.ContainsKey(9505));
        await bundle.QuestSvc.AcceptQuestAsync(1, giver.Id, 9505);
        Assert.Equal(QuestState.Active, player.Quests[9505].State);
        KillRats(bundle, player, 1);
        await bundle.QuestSvc.TurnInQuestAsync(1, giver.Id, 9505); // wrong NPC for a turn-in
        Assert.Equal(QuestState.Active, player.Quests[9505].State);
        await bundle.QuestSvc.TurnInQuestAsync(1, finisher.Id, 9505);
        Assert.Equal(QuestState.Completed, player.Quests[9505].State);
    }

    [Fact]
    public async Task Helpers_TurnInNpcId_QuestsFinishedBy_DialogueQuestsFor_SplitTheTwoRoles()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9506, GiverT.TemplateId, FinisherT.TemplateId), KillQuest(9507, GiverT.TemplateId, turnIn: 0));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);

        Assert.Equal(FinisherT.TemplateId, QuestController.TurnInNpcId(GameData.GetQuest(9506)));
        Assert.Equal(new[] { 9506, 9507 }, QuestController.QuestsGivenBy(giver).Select(q => q.Id).OrderBy(i => i));
        Assert.Equal(new[] { 9507 }, QuestController.QuestsFinishedBy(giver).Select(q => q.Id)); // only the quest without a separate finisher
        Assert.Equal(new[] { 9506 }, QuestController.QuestsFinishedBy(finisher).Select(q => q.Id));

        // Fresh player: the giver lists both as offerable, the finisher lists nothing (nothing accepted yet).
        Assert.Equal(new[] { 9506, 9507 }, QuestController.DialogueQuestsFor(player, giver).Select(q => q.Id).OrderBy(i => i));
        Assert.Empty(QuestController.DialogueQuestsFor(player, finisher));

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9506));
        Assert.Equal(new[] { 9507 }, QuestController.DialogueQuestsFor(player, giver).Select(q => q.Id)); // 9506 now belongs to the finisher
        Assert.Equal(new[] { 9506 }, QuestController.DialogueQuestsFor(player, finisher).Select(q => q.Id));
    }

    // ---- indicators ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Indicators_GiverAndFinisher_InEveryQuestState()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = KillQuest(9510, GiverT.TemplateId, FinisherT.TemplateId, minLevel: 3);
        using var overlay = new QuestDataOverlay(quest);
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var q = GameData.GetQuest(9510);

        // Below MinLevel: the giver shows a grey "!"; the finisher has nothing to say yet.
        Assert.Equal(QuestIndicator.GrayExclamation, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));

        // Offerable: gold "!" on the giver only.
        player.Level = 3;
        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.IndicatorFor(player, giver, q));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));
        Assert.Equal(QuestIndicator.None, QuestController.IndicatorFor(player, finisher, q)); // a finisher's gossip row has no "!" for a quest it does not give

        // Accepted, in progress: the giver goes quiet, the finisher shows a grey "?".
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9510));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.None, QuestController.IndicatorFor(player, giver, q));
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.GetIndicatorFor(player, finisher));
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.IndicatorFor(player, finisher, q));

        // Objective met: the finisher turns gold "?", the giver still shows nothing.
        KillRats(bundle, player, 1);
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, finisher));
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.IndicatorFor(player, finisher, q));

        // Handed in: both quiet.
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9510));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));
    }

    [Fact]
    public async Task Indicators_WithoutASeparateFinisher_KeepTheOldGiverBehaviour()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9511, GiverT.TemplateId, turnIn: 0));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var q = GameData.GetQuest(9511);

        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, giver));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9511));
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.GetIndicatorFor(player, giver)); // the same NPC finishes it, so it keeps the grey "?"
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.IndicatorFor(player, giver, q));
        KillRats(bundle, player, 1);
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, giver));
    }

    [Fact]
    public async Task IndicatorPushes_ReachBothTheGiverAndTheFinisher_OnAcceptAndOnTheObjectiveBeingMet()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9512, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9512));
        Assert.Contains(fired, e => e.Npc.Id == giver.Id && e.Indicator == QuestIndicator.None); // "!" cleared on the giver
        Assert.Contains(fired, e => e.Npc.Id == finisher.Id && e.Indicator == QuestIndicator.GrayQuestion); // the finisher is swept too, not just givers

        fired.Clear();
        KillRats(bundle, player, 1);
        Assert.Contains(fired, e => e.Npc.Id == finisher.Id && e.Indicator == QuestIndicator.GoldQuestion);
    }

    [Fact]
    public async Task CollectQuest_FinisherIndicatorFollowsTheInventory_NotJustQuestEvents()
    {
        var (bundle, player) = await BuildWithPlayer();
        var collect = new QuestTemplate(Id: 9513, Name: "Gather them", Description: "d", GiverNpcTemplateId: GiverT.TemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Collect, ObjectiveTemplateId: CollectShape.ObjectiveTemplateId, ObjectiveCount: 3, RewardGold: 5,
            TurnInNpcTemplateId: FinisherT.TemplateId);
        using var overlay = new QuestDataOverlay(collect);
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        // No Collect quest active yet: an inventory change must not trigger an indicator sweep at all.
        await bundle.Inventory.GiveItemAsync(1, collect.ObjectiveTemplateId, 1);
        Assert.Empty(fired);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9513));
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.GetIndicatorFor(player, finisher)); // 1 of 3 held
        fired.Clear();

        await bundle.Inventory.GiveItemAsync(1, collect.ObjectiveTemplateId, 2); // now 3 of 3
        Assert.Equal(QuestIndicator.GoldQuestion, fired.Last(e => e.Npc.Id == finisher.Id).Indicator); // the push that followed the pickup

        fired.Clear();
        var held = player.Inventory.Items.First(i => i.TemplateId == collect.ObjectiveTemplateId);
        Assert.True(bundle.InventoryCtl.RemoveItem(player, held.Id, 1)); // drop one: back under the count
        Assert.Equal(QuestIndicator.GrayQuestion, fired.Last(e => e.Npc.Id == finisher.Id).Indicator);
    }

    // ---- NpcDialogue / QuestLog packets -----------------------------------------------------------------------------

    [Fact]
    public async Task DialoguePacket_FinisherListsTheAcceptedQuestWithCompletionTextRewardAndName_GiverListsNothingForIt()
    {
        var (bundle, player) = await BuildWithPlayer();
        var realFinisher = RealMerchant;
        using var overlay = new QuestDataOverlay(
            KillQuest(9520, GiverT.TemplateId, realFinisher.TemplateId, completionText: "Well done, hero."),
            KillQuest(9521, GiverT.TemplateId, realFinisher.TemplateId)); // no completion text
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(GameData.GetNpc(realFinisher.TemplateId), Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9520));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9521));
        KillRats(bundle, player, 1); // both kill the same rat template: both ready

        var atFinisher = Payload(PacketFactory.BuildDialoguePacket(finisher, player));
        Assert.Equal(0, atFinisher.GetProperty("offerable").GetArrayLength());
        var withText = ByQuestId(atFinisher.GetProperty("active"), 9520);
        Assert.True(withText.GetProperty("readyToTurnIn").GetBoolean());
        Assert.Equal("Well done, hero.", withText.GetProperty("completionText").GetString());
        Assert.Equal(40, withText.GetProperty("rewardExp").GetInt32());
        Assert.Equal(25, withText.GetProperty("rewardGold").GetInt32());
        Assert.Equal(realFinisher.Name, withText.GetProperty("turnInNpcName").GetString());
        Assert.Equal(1, withText.GetProperty("progress").GetInt32());
        Assert.Equal(1, withText.GetProperty("target").GetInt32());
        var withoutText = ByQuestId(atFinisher.GetProperty("active"), 9521);
        Assert.Equal(JsonValueKind.Null, withoutText.GetProperty("completionText").ValueKind);

        // The giver of an accepted quest that finishes elsewhere lists nothing for it.
        var atGiver = Payload(PacketFactory.BuildDialoguePacket(giver, player));
        Assert.Equal(0, atGiver.GetProperty("offerable").GetArrayLength());
        Assert.Equal(0, atGiver.GetProperty("active").GetArrayLength());
    }

    [Fact]
    public async Task DialoguePacket_OfferableAtTheGiver_KeepsItsShapeAndFocusNarrowsTheFinisherToo()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9522, GiverT.TemplateId, FinisherT.TemplateId), KillQuest(9523, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);

        var offer = ByQuestId(Payload(PacketFactory.BuildDialoguePacket(giver, player)).GetProperty("offerable"), 9522);
        Assert.Equal(40, offer.GetProperty("rewardExp").GetInt32()); // naming the active entries follow
        Assert.Equal("pitch", offer.GetProperty("description").GetString());

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9522));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9523));
        var focused = Payload(PacketFactory.BuildDialoguePacket(finisher, player, focusQuestId: 9523)).GetProperty("active");
        Assert.Equal(1, focused.GetArrayLength());
        Assert.Equal(9523, focused[0].GetProperty("questId").GetInt32());
    }

    [Fact]
    public async Task QuestLogPacket_CarriesTheTurnInNpcNameAndTheReadyFlag()
    {
        var (bundle, player) = await BuildWithPlayer();
        var realFinisher = RealMerchant;
        using var overlay = new QuestDataOverlay(
            KillQuest(9524, GiverT.TemplateId, realFinisher.TemplateId, count: 2), // stays in progress
            KillQuest(9525, GiverT.TemplateId, realFinisher.TemplateId),            // gets ready
            KillQuest(9526, GiverT.TemplateId, realFinisher.TemplateId));           // gets completed
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(GameData.GetNpc(realFinisher.TemplateId), Here);
        foreach (var id in new[] { 9524, 9525, 9526 }) Assert.True(bundle.Quests.TryAcceptQuest(player, giver, id));
        KillRats(bundle, player, 1);
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9526));

        var quests = Payload(PacketFactory.BuildQuestLogPacket(player)).GetProperty("quests");
        var inProgress = ByQuestId(quests, 9524);
        Assert.False(inProgress.GetProperty("readyToTurnIn").GetBoolean());
        Assert.Equal(realFinisher.Name, inProgress.GetProperty("turnInNpcName").GetString());
        Assert.True(ByQuestId(quests, 9525).GetProperty("readyToTurnIn").GetBoolean());
        var done = ByQuestId(quests, 9526);
        Assert.Equal("Completed", done.GetProperty("state").GetString());
        Assert.False(done.GetProperty("readyToTurnIn").GetBoolean()); // only an Active quest can be ready
    }

    [Fact]
    public async Task QuestLogPacket_WithoutASeparateFinisher_NamesTheGiver()
    {
        var (bundle, player) = await BuildWithPlayer();
        var realGiver = RealMerchant;
        using var overlay = new QuestDataOverlay(KillQuest(9527, realGiver.TemplateId, turnIn: 0));
        var giver = bundle.Npcs.Spawn(GameData.GetNpc(realGiver.TemplateId), Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9527));

        var entry = ByQuestId(Payload(PacketFactory.BuildQuestLogPacket(player)).GetProperty("quests"), 9527);
        Assert.Equal(realGiver.Name, entry.GetProperty("turnInNpcName").GetString());

        // and the dialogue entry says the same
        var active = ByQuestId(Payload(PacketFactory.BuildDialoguePacket(giver, player)).GetProperty("active"), 9527);
        Assert.Equal(realGiver.Name, active.GetProperty("turnInNpcName").GetString());
    }

    [Fact]
    public void DialogueClosePacket_HasTheTypeAndTheNpcId()
    {
        var packet = PacketFactory.BuildDialogueClosePacket(42);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(packet));
        Assert.Equal("NpcDialogueClose", doc.RootElement.GetProperty("type").GetString());
        Assert.Equal(42, doc.RootElement.GetProperty("payload").GetProperty("npcId").GetInt32());
    }

    // ---- NpcDialogueClose / republish removal -----------------------------------------------------------------------

    [Fact]
    public async Task Accept_Success_SendsDialogueClose_NotARepublishedDialogue_AndStillSendsTheLogAndIndicators()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9530, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        bundle.Npcs.Spawn(FinisherT, Here);
        var closed = new List<NpcDialogueClosed>();
        var opened = new List<NpcDialogueOpened>();
        var logChanges = 0;
        var indicators = 0;
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed.Add(e));
        bundle.Events.Subscribe<NpcDialogueOpened>(e => opened.Add(e));
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logChanges++);
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => indicators++);

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9530));

        var c = Assert.Single(closed);
        Assert.Equal(giver.Id, c.Npc.Id);
        Assert.Same(player, c.Viewer);
        Assert.Empty(opened);
        Assert.True(logChanges >= 1);
        Assert.True(indicators >= 1);
    }

    [Fact]
    public async Task Accept_Failure_SendsNothingNew_TheWindowStaysUp()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9531, GiverT.TemplateId, FinisherT.TemplateId, minLevel: 9));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var wrongNpc = bundle.Npcs.Spawn(BystanderT, Here);
        var farGiver = bundle.Npcs.Spawn(GiverT, new Position(Here.X + 5000, Here.Y, 0));
        var closed = 0;
        var opened = 0;
        var logChanges = 0;
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed++);
        bundle.Events.Subscribe<NpcDialogueOpened>(e => opened++);
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logChanges++);

        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, 9531));     // level too low
        Assert.False(bundle.Quests.TryAcceptQuest(player, wrongNpc, 9531));  // not the giver
        player.Level = 9;
        Assert.False(bundle.Quests.TryAcceptQuest(player, farGiver, 9531));  // out of range
        Assert.False(bundle.Quests.TryAcceptQuest(player, giver, 123456789)); // unknown quest

        Assert.Equal(0, closed);
        Assert.Equal(0, opened);
        Assert.Equal(0, logChanges);
    }

    [Fact]
    public async Task TurnIn_Success_SendsDialogueCloseAtTheFinisher_AndTheRewardPacketsStillGoOut()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9532, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9532));
        KillRats(bundle, player, 1);
        var closed = new List<NpcDialogueClosed>();
        var opened = 0;
        GoldChanged gold = null;
        var expEvents = 0;
        var itemsAdded = new List<ItemAdded>();
        var logChanges = 0;
        var indicators = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed.Add(e));
        bundle.Events.Subscribe<NpcDialogueOpened>(e => opened++);
        bundle.Events.Subscribe<GoldChanged>(e => gold = e);
        bundle.Events.Subscribe<PlayerExpChanged>(e => expEvents++);
        bundle.Events.Subscribe<ItemAdded>(e => itemsAdded.Add(e));
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logChanges++);
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => indicators.Add(e));

        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9532));

        var c = Assert.Single(closed);
        Assert.Equal(finisher.Id, c.Npc.Id);
        Assert.Equal(0, opened);
        Assert.NotNull(gold);
        Assert.True(expEvents >= 1);
        Assert.Contains(itemsAdded, e => e.Item.TemplateId == RewardItemId);
        Assert.True(logChanges >= 1);
        Assert.Contains(indicators, e => e.Npc.Id == finisher.Id && e.Indicator == QuestIndicator.None);
    }

    [Fact]
    public async Task TurnIn_Failure_SendsNothingNew_TheWindowStaysUp()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9533, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9533));
        var closed = 0;
        var logChanges = 0;
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed++);
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logChanges++);

        Assert.False(bundle.Quests.TryTurnIn(player, finisher, 9533)); // objective not met
        KillRats(bundle, player, 1);
        logChanges = 0;
        Assert.False(bundle.Quests.TryTurnIn(player, giver, 9533));    // wrong NPC

        Assert.Equal(0, closed);
        Assert.Equal(0, logChanges);
    }

    // ---- the click (NpcInteractionController) ----------------------------------------------------------------------

    [Fact]
    public async Task Interact_AtTheGiverOfAnAcceptedSwitchedQuest_OpensEmptyGossip_AtTheFinisherTheQuestDialogue()
    {
        var (bundle, player) = await BuildWithPlayer();
        using var overlay = new QuestDataOverlay(KillQuest(9540, GiverT.TemplateId, FinisherT.TemplateId));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9540));
        NpcGossipOpened gossip = null;
        NpcDialogueOpened dialogue = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);
        bundle.Events.Subscribe<NpcDialogueOpened>(e => dialogue = e);

        await bundle.InteractionSvc.InteractAsync(1, giver.Id);
        Assert.NotNull(gossip);
        Assert.Empty(gossip.Options); // nothing left to do at the giver
        Assert.Null(dialogue);

        gossip = null;
        await bundle.InteractionSvc.InteractAsync(1, finisher.Id);
        Assert.Null(gossip);
        Assert.NotNull(dialogue);
        Assert.Equal(finisher.Id, dialogue.Npc.Id);
        Assert.Equal(9540, dialogue.FocusQuestId);
    }

    [Fact]
    public async Task Interact_GossipRows_CarryTheIndicatorOfTheNpcBeingTalkedTo()
    {
        var (bundle, player) = await BuildWithPlayer();
        // The finisher also GIVES its own quest, so it lists one row it gives ("!") and one it finishes ("?").
        using var overlay = new QuestDataOverlay(
            KillQuest(9541, GiverT.TemplateId, FinisherT.TemplateId),
            KillQuest(9542, FinisherT.TemplateId, turnIn: 0));
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9541));
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, finisher.Id);

        Assert.NotNull(gossip);
        Assert.Equal(2, gossip.Options.Count);
        Assert.Equal(QuestIndicator.GrayQuestion, gossip.Options.Single(o => o.QuestId == 9541).Indicator);
        Assert.Equal(QuestIndicator.GoldExclamation, gossip.Options.Single(o => o.QuestId == 9542).Indicator);
    }

    [Fact]
    public async Task Interact_TalkTargetThatIsAlsoTheFinisher_CreditsAndOpensTheCompletionInTheSameClick()
    {
        var (bundle, player) = await BuildWithPlayer();
        var relay = new QuestTemplate(Id: 9543, Name: "Relay", Description: "d", GiverNpcTemplateId: GiverT.TemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Talk, ObjectiveTemplateId: FinisherT.TemplateId, ObjectiveCount: 1, RewardGold: 10,
            TurnInNpcTemplateId: FinisherT.TemplateId, CompletionText: "You delivered it.");
        using var overlay = new QuestDataOverlay(relay);
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9543));
        Assert.False(QuestController.IsReadyToTurnIn(player, relay));
        bool? readyWhenDialogueOpened = null;
        bundle.Events.Subscribe<NpcDialogueOpened>(e => readyWhenDialogueOpened = QuestController.IsReadyToTurnIn(e.Viewer, relay));

        await bundle.InteractionSvc.InteractAsync(1, finisher.Id);

        Assert.True(readyWhenDialogueOpened); // the credit landed before the dialogue was built
        var active = ByQuestId(Payload(PacketFactory.BuildDialoguePacket(finisher, player, focusQuestId: 9543)).GetProperty("active"), 9543);
        Assert.True(active.GetProperty("readyToTurnIn").GetBoolean());
        Assert.Equal("You delivered it.", active.GetProperty("completionText").GetString());
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9543));
    }

    [Fact]
    public async Task TalkObjective_WithADifferentFinisher_NeedsBothTheTalkAndTheHandIn()
    {
        var (bundle, player) = await BuildWithPlayer();
        var relay = new QuestTemplate(Id: 9544, Name: "Relay2", Description: "d", GiverNpcTemplateId: GiverT.TemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Talk, ObjectiveTemplateId: BystanderT.TemplateId, ObjectiveCount: 1, RewardGold: 10,
            TurnInNpcTemplateId: FinisherT.TemplateId);
        using var overlay = new QuestDataOverlay(relay);
        var giver = bundle.Npcs.Spawn(GiverT, Here);
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var bystander = bundle.Npcs.Spawn(BystanderT, Here);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9544));

        Assert.False(bundle.Quests.TryTurnIn(player, finisher, 9544)); // nobody talked to the target yet
        await bundle.InteractionSvc.InteractAsync(1, bystander.Id);    // the Talk credit
        Assert.True(QuestController.IsReadyToTurnIn(player, relay));
        Assert.False(bundle.Quests.TryTurnIn(player, bystander, 9544)); // the talk target is not the finisher
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9544));
    }
}
