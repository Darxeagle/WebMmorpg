using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the objective-less quest (<see cref="QuestObjectiveKind.None"/>, "go and hand this to X"): ready to turn in the
/// moment it is accepted, finished only at its other NPC, indicators and wire shape, and immune to every credit path
/// (kill / gather / talk / inventory). The LocationSync validation of the shape lives in <c>LocationSyncBuildTests</c>.
/// </summary>
/// <remarks>
/// Own synthetic NPC templates (ids 7201-7203, not in <see cref="GameData"/>) and quest ids 9601-9699:
/// <see cref="QuestDataOverlay"/> quests are process-wide and xunit runs classes in parallel, so no other class may hang
/// quests on these NPCs. (Hearthfield has only two questless civilians and other classes already own both slots.) The one
/// test that asserts a finisher's NAME uses the shipped merchant that is only ever a finisher of an unaccepted shipped quest.
/// </remarks>
[Collection("GameData overlay tests")]
public class QuestNoObjectiveTests
{
    private static readonly NpcTemplate GiverT = new(TemplateId: 7201, Name: "NoneQuestGiver", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate FinisherT = new(TemplateId: 7202, Name: "NoneQuestFinisher", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate BystanderT = new(TemplateId: 7203, Name: "NoneQuestBystander", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static NpcTemplate RealMerchant => HearthData.Npc("Quartermaster Dorn"); // shipped, real name; only ever the finisher of a shipped quest nobody accepts
    private static int RatId => HearthData.Npc("Field Rat").TemplateId;
    private static int RewardItemId => HearthData.Item("Short Sword").TemplateId;
    private static Position Here => PlayerController.DefaultSpawnPos;

    private static QuestTemplate NoneQuest(int id, int turnIn, int objectiveCount = 0, int objectiveTemplateId = 0, string completionText = null) =>
        new(Id: id, Name: "Relay" + id, Description: "carry this over there", GiverNpcTemplateId: GiverT.TemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.None, ObjectiveTemplateId: objectiveTemplateId, ObjectiveCount: objectiveCount,
            RewardGold: 25, RewardItemTemplateId: RewardItemId, RewardItemCount: 1, RewardExp: 40,
            TurnInNpcTemplateId: turnIn, CompletionText: completionText);

    private static async Task<(TestServiceBundle bundle, PlayerActor player, NpcActor giver, NpcActor finisher)> Setup(NpcTemplate finisherTemplate = null)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        return (bundle, player, bundle.Npcs.Spawn(GiverT, Here), bundle.Npcs.Spawn(finisherTemplate ?? FinisherT, Here));
    }

    private static JsonElement Payload(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement.GetProperty("payload");
    private static JsonElement ByQuestId(JsonElement array, int questId) => array.EnumerateArray().Single(q => q.GetProperty("questId").GetInt32() == questId);

    [Fact]
    public async Task Accept_MakesTheQuestReadyAtOnce_WithNothingToDo()
    {
        var (bundle, player, giver, _) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9601, FinisherT.TemplateId));
        var quest = GameData.GetQuest(9601);
        Assert.False(QuestController.IsReadyToTurnIn(player, quest)); // not accepted yet

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9601));

        Assert.Equal(QuestState.Active, player.Quests[9601].State);
        Assert.True(QuestController.IsReadyToTurnIn(player, quest));
        Assert.Equal(0, QuestController.ProgressValue(player, quest, player.Quests[9601]));
    }

    [Fact]
    public async Task Indicators_FinisherTurnsGoldQuestionRightAfterAccept_GiverGoesQuiet_AndPushesAreSent()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9602, FinisherT.TemplateId));
        var q = GameData.GetQuest(9602);
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9602));

        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, finisher)); // gold at once, never grey
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.IndicatorFor(player, finisher, q));
        Assert.Equal(QuestIndicator.None, QuestController.IndicatorFor(player, giver, q));
        Assert.Contains(fired, e => e.Npc.Id == finisher.Id && e.Indicator == QuestIndicator.GoldQuestion); // pushed to the client, not just computable
        Assert.Contains(fired, e => e.Npc.Id == giver.Id && e.Indicator == QuestIndicator.None);
        Assert.DoesNotContain(fired, e => e.Npc.Id == finisher.Id && e.Indicator == QuestIndicator.GrayQuestion);

        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9602));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, giver));
        Assert.Equal(QuestIndicator.None, fired.Last(e => e.Npc.Id == finisher.Id).Indicator);
    }

    [Fact]
    public async Task TurnIn_AtTheFinisher_PaysTheRewardImmediately_AndOnlyOnce()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9603, FinisherT.TemplateId));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9603));
        var goldBefore = player.Gold;
        var closed = new List<NpcDialogueClosed>();
        bundle.Events.Subscribe<NpcDialogueClosed>(e => closed.Add(e));

        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9603)); // no kill, no pickup, no talk in between

        Assert.Equal(QuestState.Completed, player.Quests[9603].State);
        Assert.Equal(goldBefore + 25, player.Gold);
        Assert.Contains(player.Inventory.Items, i => i.TemplateId == RewardItemId);
        Assert.Equal(finisher.Id, Assert.Single(closed).Npc.Id);
        Assert.False(bundle.Quests.TryTurnIn(player, finisher, 9603)); // already completed
        Assert.Equal(goldBefore + 25, player.Gold);
    }

    [Fact]
    public async Task TurnIn_AtTheGiverABystanderOrOutOfRange_IsRefused()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9604, FinisherT.TemplateId));
        var bystander = bundle.Npcs.Spawn(BystanderT, Here);
        var farFinisher = bundle.Npcs.Spawn(FinisherT, new Position(Here.X + 5000, Here.Y, 0));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9604));
        var goldBefore = player.Gold;

        Assert.False(bundle.Quests.TryTurnIn(player, giver, 9604));      // the giver is not the hand-in point
        Assert.False(bundle.Quests.TryTurnIn(player, bystander, 9604));
        Assert.False(bundle.Quests.TryTurnIn(player, farFinisher, 9604)); // right NPC, out of range
        Assert.Equal(QuestState.Active, player.Quests[9604].State);
        Assert.Equal(goldBefore, player.Gold);
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9604));
    }

    [Fact]
    public async Task ServiceEntryPoints_AcceptAtTheGiver_TurnInAtTheFinisher()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9605, FinisherT.TemplateId));

        await bundle.QuestSvc.AcceptQuestAsync(1, finisher.Id, 9605); // the finisher does not hand the quest out
        Assert.False(player.Quests.ContainsKey(9605));
        await bundle.QuestSvc.AcceptQuestAsync(1, giver.Id, 9605);
        Assert.Equal(QuestState.Active, player.Quests[9605].State);
        await bundle.QuestSvc.TurnInQuestAsync(1, giver.Id, 9605);
        Assert.Equal(QuestState.Active, player.Quests[9605].State);
        await bundle.QuestSvc.TurnInQuestAsync(1, finisher.Id, 9605);
        Assert.Equal(QuestState.Completed, player.Quests[9605].State);
    }

    [Fact]
    public async Task OtherCreditPaths_NeverTouchANoneQuest_AndDoNotCrashOnObjectiveId0()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9606, FinisherT.TemplateId));
        var quest = GameData.GetQuest(9606);
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9606));
        var logChanges = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logChanges++);

        // kills (a monster template id is never 0, a None quest's objective id is)
        for (var i = 0; i < 3; i++)
        {
            var rat = bundle.Npcs.Spawn(GameData.GetNpc(RatId), Here);
            CombatController.ApplyDamage(bundle.Events, rat, player, rat.Health.MaxHp, onDamaged: rat.Behavior.NotifyDamaged);
        }
        // a completed gather of a node whose template id is 0 == the quest's objective id
        var node = bundle.Resources.Place(new ResourceNodeTemplate(TemplateId: 0, Name: "ZeroNode", GatherMs: 300, RespawnMs: 5000,
            YieldItemTemplateId: RewardItemId, YieldMinCount: 1, YieldMaxCount: 1), new Position(Here.X + 20, Here.Y, 0));
        bundle.Events.Publish(new GatherCompleted(player, node, RewardItemId, 1));
        // talking to NPCs (the finisher included) and holding items
        await bundle.InteractionSvc.InteractAsync(1, finisher.Id);
        await bundle.InteractionSvc.InteractAsync(1, giver.Id);
        await bundle.Inventory.GiveItemAsync(1, RewardItemId, 2);

        var progress = player.Quests[9606];
        Assert.Equal(QuestState.Active, progress.State);
        Assert.Equal(0, progress.Progress);
        Assert.Empty(progress.InteractedNpcIds);
        Assert.Equal(0, QuestController.ProgressValue(player, quest, progress));
        Assert.True(QuestController.IsReadyToTurnIn(player, quest));
        Assert.Equal(0, logChanges); // none of the credit paths found anything to change
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9606));
        Assert.Equal(3, player.Inventory.Items.Where(i => i.TemplateId == RewardItemId).Sum(i => i.Count)); // 2 held + 1 reward: a None turn-in consumes nothing
    }

    [Fact]
    public async Task BadData_ObjectiveCountOnANoneQuest_StillReadyAndSentAsZeroOverZero()
    {
        // LocationSync rejects this shape, but hand-edited config must not strand a player with an unfinishable quest.
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9607, FinisherT.TemplateId, objectiveCount: 5, objectiveTemplateId: RatId));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9607));

        Assert.True(QuestController.IsReadyToTurnIn(player, GameData.GetQuest(9607)));
        var entry = ByQuestId(Payload(PacketFactory.BuildQuestLogPacket(player)).GetProperty("quests"), 9607);
        Assert.Equal(0, entry.GetProperty("target").GetInt32());
        Assert.Equal(0, entry.GetProperty("progress").GetInt32());
        Assert.Equal(JsonValueKind.Null, entry.GetProperty("objectiveTargetName").ValueKind);
        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9607));
    }

    [Fact]
    public async Task Packets_NpcDialogueAtTheFinisher_AndQuestLog_CarryTheNoneShapeAndReadyFlag()
    {
        var (bundle, player, giver, finisher) = await Setup(RealMerchant);
        using var overlay = new QuestDataOverlay(NoneQuest(9608, RealMerchant.TemplateId, completionText: "Thank you for bringing it."));

        // before accept: the giver offers it with the None kind and no target name
        var offer = ByQuestId(Payload(PacketFactory.BuildDialoguePacket(giver, player)).GetProperty("offerable"), 9608);
        Assert.Equal("None", offer.GetProperty("objectiveKind").GetString());
        Assert.Equal(JsonValueKind.Null, offer.GetProperty("objectiveTargetName").ValueKind);
        Assert.Equal(0, Payload(PacketFactory.BuildDialoguePacket(finisher, player)).GetProperty("active").GetArrayLength());

        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9608));

        var atFinisher = Payload(PacketFactory.BuildDialoguePacket(finisher, player));
        Assert.Equal(0, atFinisher.GetProperty("offerable").GetArrayLength());
        var active = ByQuestId(atFinisher.GetProperty("active"), 9608);
        Assert.Equal("None", active.GetProperty("objectiveKind").GetString());
        Assert.Equal(JsonValueKind.Null, active.GetProperty("objectiveTargetName").ValueKind);
        Assert.Equal(0, active.GetProperty("progress").GetInt32());
        Assert.Equal(0, active.GetProperty("target").GetInt32());
        Assert.True(active.GetProperty("readyToTurnIn").GetBoolean());
        Assert.Equal("Thank you for bringing it.", active.GetProperty("completionText").GetString());
        Assert.Equal(40, active.GetProperty("rewardExp").GetInt32());
        Assert.Equal(finisher.Template.Name, active.GetProperty("turnInNpcName").GetString());

        var atGiver = Payload(PacketFactory.BuildDialoguePacket(giver, player));
        Assert.Equal(0, atGiver.GetProperty("offerable").GetArrayLength());
        Assert.Equal(0, atGiver.GetProperty("active").GetArrayLength()); // the giver lists nothing once it is accepted

        var log = ByQuestId(Payload(PacketFactory.BuildQuestLogPacket(player)).GetProperty("quests"), 9608);
        Assert.Equal("Active", log.GetProperty("state").GetString());
        Assert.Equal("None", log.GetProperty("objectiveKind").GetString());
        Assert.Equal(JsonValueKind.Null, log.GetProperty("objectiveTargetName").ValueKind);
        Assert.Equal(0, log.GetProperty("progress").GetInt32());
        Assert.Equal(0, log.GetProperty("target").GetInt32());
        Assert.True(log.GetProperty("readyToTurnIn").GetBoolean());
        Assert.Equal(finisher.Template.Name, log.GetProperty("turnInNpcName").GetString());
    }

    [Fact]
    public async Task Interact_AfterAccept_GiverHasNothingLeft_FinisherOpensTheCompletionDialogue()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9609, FinisherT.TemplateId));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9609));
        NpcGossipOpened gossip = null;
        NpcDialogueOpened dialogue = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);
        bundle.Events.Subscribe<NpcDialogueOpened>(e => dialogue = e);

        await bundle.InteractionSvc.InteractAsync(1, giver.Id);
        Assert.NotNull(gossip);
        Assert.Empty(gossip.Options);
        Assert.Null(dialogue);

        gossip = null;
        await bundle.InteractionSvc.InteractAsync(1, finisher.Id);
        Assert.Null(gossip);
        Assert.NotNull(dialogue);
        Assert.Equal(9609, dialogue.FocusQuestId);
    }

    [Fact]
    public async Task Cancel_RemovesTheQuest_AndTheGiverOffersItAgain()
    {
        var (bundle, player, giver, finisher) = await Setup();
        using var overlay = new QuestDataOverlay(NoneQuest(9610, FinisherT.TemplateId));
        Assert.True(bundle.Quests.TryAcceptQuest(player, giver, 9610));
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, finisher));

        Assert.True(bundle.Quests.TryCancelQuest(player, 9610));

        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));
        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, giver));
    }
}
