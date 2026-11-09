using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="NpcInteractionController.Interact"/> — the single server-side decision behind clicking
/// any peaceful NPC (see that class's own doc comment for the full "exactly one -> skip straight to it,
/// more than one -> gossip menu, zero -> gossip menu with an empty list" rule) — plus the
/// <see cref="PacketFactory.BuildDialoguePacket"/> <c>focusQuestId</c> narrowing and
/// <see cref="NpcParams.GreetingText"/> gossip-only surfacing that ride along with it. Same "real
/// <see cref="PlayerActor"/> via <see cref="CharacterService.AttachOrCreateAsync"/>, NPCs placed right
/// on top of the player" convention <see cref="QuestIndicatorTests"/> establishes, reusing its own Terrified
/// Farmhand (giver 39, real template with no offerable-by-default real quest for a fresh player — see that
/// file's own doc comment) as the "quest giver with a controlled, synthetic-only offer list" NPC, plus local
/// a synthetic Merchant template (own TemplateId range, same rationale <see cref="MerchantTests"/>
/// documents for its own) for the Merchant-specific cases.
/// </summary>
[Collection("GameData overlay tests")]
public class NpcInteractionTests
{
    private static int KeltirTemplateId => HearthData.Npc("Field Rat").TemplateId; // real monster template, never a quest giver — safe as a generic Kill-objective target
    private static int TerrifiedFarmhandTemplateId => HearthData.NpcWithoutQuests(slot: 1).TemplateId; // real Civilian giver with no offerable-by-default real quest for a fresh player — see QuestIndicatorTests' own doc comment

    private static readonly NpcTemplate MerchantTemplate = new(
        TemplateId: 701, Name: "TestGossipMerchant",
        Stats: new Stats { Health = 200, AttackDamage = 0 },
        Params: new NpcParams(Kind: NpcKind.Merchant));

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        return (bundle, bundle.Entities.GetPlayer(1));
    }

    private static void Kill(TestServiceBundle bundle, NpcActor target, IActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    private static void KillKeltirs(TestServiceBundle bundle, PlayerActor player, int count)
    {
        for (var i = 0; i < count; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KeltirTemplateId), PlayerController.DefaultSpawnPos), player);
    }

    [Fact]
    public async Task Interact_WithNoQuestsAndNotMerchant_OpensGossipWithAnEmptyOptionList()
    {
        var (bundle, player) = await BuildWithPlayer();
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        NpcGossipOpened gossip = null;
        NpcDialogueOpened dialogue = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);
        bundle.Events.Subscribe<NpcDialogueOpened>(e => dialogue = e);

        await bundle.InteractionSvc.InteractAsync(1, farmhand.Id);

        Assert.NotNull(gossip); // zero available interactions still opens the gossip branch — never a silent no-op
        Assert.Empty(gossip.Options);
        Assert.Null(dialogue);
    }

    [Fact]
    public async Task Interact_WithExactlyOneOfferableQuest_SkipsStraightToDialogue_FocusedOnThatQuest()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = new QuestTemplate(Id: 9301, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(quest);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        NpcDialogueOpened dialogue = null;
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcDialogueOpened>(e => dialogue = e);
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, farmhand.Id);

        Assert.NotNull(dialogue);
        Assert.Equal(9301, dialogue.FocusQuestId);
        Assert.Null(gossip); // no intermediate menu for the single-option case
    }

    [Fact]
    public async Task Interact_WithAMerchantAndNoQuests_OpensShopDirectly_NoGossip()
    {
        var (bundle, player) = await BuildWithPlayer();
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        MerchantOpened opened = null;
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<MerchantOpened>(e => opened = e);
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, merchant.Id);

        Assert.NotNull(opened);
        Assert.Null(gossip);
    }

    /// <summary>
    /// The bug-fix regression test. Before <see cref="NpcInteractionController"/> existed, the CLIENT decided
    /// purely off NpcKind which of "TalkToNpc"/"OpenShop" to send (see AppController.js's old
    /// click handler) — a Merchant-kind NPC always got "OpenShop" and NEVER "TalkToNpc", so a quest authored
    /// on a Merchant template (always legal data-wise — nothing on <see cref="QuestTemplate.GiverNpcTemplateId"/>
    /// ever required a non-Merchant giver) could never be reached by any player, full stop — not a
    /// server-side bug, a client-side one, so no server test could have caught it before this feature routed
    /// the decision through the server instead. This test proves the fix concretely: a Merchant WITH an
    /// offerable quest now surfaces BOTH as real gossip options, where the old client could only ever have
    /// reached the shop.
    /// </summary>
    [Fact]
    public async Task Interact_MerchantWithAnOfferableQuest_OpensGossipWithBothOptions_RegressionForThePreviouslyUnreachableQuest()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = new QuestTemplate(Id: 9302, Name: "Merchant's Own Errand", Description: "d", GiverNpcTemplateId: 701, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(quest);
        var merchant = bundle.Npcs.Spawn(MerchantTemplate, PlayerController.DefaultSpawnPos);
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, merchant.Id);

        Assert.NotNull(gossip);
        Assert.Equal(2, gossip.Options.Count);
        Assert.Contains(gossip.Options, o => o.Kind == GossipOptionKind.Quest && o.QuestId == 9302 && o.Name == "Merchant's Own Errand");
        Assert.Contains(gossip.Options, o => o.Kind == GossipOptionKind.Merchant);
    }

    [Fact]
    public async Task Interact_WithMultipleQuests_OpensGossipListingEachWithItsOwnCorrectIndicator()
    {
        var (bundle, player) = await BuildWithPlayer();
        var offerable = new QuestTemplate(Id: 9304, Name: "n1", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 5, RewardGold: 10);
        var activeIncomplete = new QuestTemplate(Id: 9305, Name: "n2", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 5, RewardGold: 10);
        var readyToTurnIn = new QuestTemplate(Id: 9306, Name: "n3", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(offerable, activeIncomplete, readyToTurnIn);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9305));
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9306));
        KillKeltirs(bundle, player, 1); // credits both active Kill/Keltir quests: completes 9306 (count 1), leaves 9305 short (count 5)

        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, farmhand.Id);

        Assert.NotNull(gossip);
        Assert.Equal(3, gossip.Options.Count);
        Assert.Contains(gossip.Options, o => o.QuestId == 9304 && o.Indicator == QuestIndicator.GoldExclamation); // still offerable
        Assert.Contains(gossip.Options, o => o.QuestId == 9305 && o.Indicator == QuestIndicator.GrayQuestion);    // active, not yet complete
        Assert.Contains(gossip.Options, o => o.QuestId == 9306 && o.Indicator == QuestIndicator.GoldQuestion);    // active, ready to turn in
    }

    [Fact]
    public async Task Interact_CreditsAnActiveTalkObjective_OnTheDirectFastPathBranch()
    {
        var (bundle, player) = await BuildWithPlayer();
        var talkQuest = new QuestTemplate(Id: 9307, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Talk, ObjectiveTemplateId: TerrifiedFarmhandTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(talkQuest);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9307));
        var questChangedCount = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => questChangedCount++);
        NpcDialogueOpened dialogue = null;
        bundle.Events.Subscribe<NpcDialogueOpened>(e => dialogue = e);

        await bundle.InteractionSvc.InteractAsync(1, farmhand.Id); // the only available option -> direct fast path

        Assert.NotNull(dialogue); // confirms this really was the direct branch, not gossip
        Assert.Contains(farmhand.Id, player.Quests[9307].InteractedNpcIds); // credited
        Assert.Equal(1, questChangedCount); // exactly one PlayerQuestsChanged for the credit — not missed, not double-fired
    }

    [Fact]
    public async Task Interact_CreditsAnActiveTalkObjective_OnTheGossipBranch()
    {
        var (bundle, player) = await BuildWithPlayer();
        var talkQuest = new QuestTemplate(Id: 9308, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Talk, ObjectiveTemplateId: TerrifiedFarmhandTemplateId, ObjectiveCount: 1, RewardGold: 10);
        // A second, still-offerable quest from the same giver forces totalOptions to 2 -> gossip branch.
        var secondQuest = new QuestTemplate(Id: 9309, Name: "n2", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(talkQuest, secondQuest);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9308));
        var questChangedCount = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => questChangedCount++);
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, farmhand.Id); // 2 options available -> gossip branch

        Assert.NotNull(gossip); // confirms this really was the gossip branch, not the direct fast path
        Assert.Contains(farmhand.Id, player.Quests[9308].InteractedNpcIds); // credited even though gossip (not dialogue) opened
        Assert.Equal(1, questChangedCount); // exactly one PlayerQuestsChanged for the credit — same as the direct branch
    }

    [Fact]
    public async Task BuildDialoguePacket_WithFocusQuestId_FiltersOfferableAndActiveToJustThatOneQuest()
    {
        using var bundle = TestServices.Build(); // must run before QuestDataOverlay below — see that class's own doc comment
        var overlayQuests = new[]
        {
            new QuestTemplate(Id: 9310, Name: "Focused", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
                ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10),
            new QuestTemplate(Id: 9311, Name: "NotFocused", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
                ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10)
        };
        using var overlay = new QuestDataOverlay(overlayQuests);
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);

        var packet = PacketFactory.BuildDialoguePacket(farmhand, player, focusQuestId: 9310);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(packet));
        var offerable = doc.RootElement.GetProperty("payload").GetProperty("offerable");

        Assert.Equal(1, offerable.GetArrayLength());
        Assert.Equal(9310, offerable[0].GetProperty("questId").GetInt32());
        Assert.Equal("Focused", offerable[0].GetProperty("name").GetString());
    }

    [Fact]
    public async Task Interact_GossipBranch_CarriesTheAuthoredGreetingText()
    {
        var greeter = new NpcTemplate(TemplateId: 703, Name: "TestGreeterMerchant",
            Stats: new Stats { Health = 200, AttackDamage = 0 },
            Params: new NpcParams(Kind: NpcKind.Merchant, GreetingText: "Добро пожаловать, путник!"));
        var (bundle, player) = await BuildWithPlayer(); // must run before QuestDataOverlay below — see that class's own doc comment
        var quest = new QuestTemplate(Id: 9312, Name: "n", Description: "d", GiverNpcTemplateId: 703, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        using var overlay = new QuestDataOverlay(quest);
        var npc = bundle.Npcs.Spawn(greeter, PlayerController.DefaultSpawnPos);
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, npc.Id);

        Assert.NotNull(gossip);
        Assert.Equal("Добро пожаловать, путник!", gossip.GreetingText);

        // BuildNpcGossipPacket carries it too, verbatim.
        var packet = PacketFactory.BuildNpcGossipPacket(npc, player, gossip.Options, gossip.GreetingText);
        using var doc = JsonDocument.Parse(JsonSerializer.Serialize(packet));
        Assert.Equal("Добро пожаловать, путник!", doc.RootElement.GetProperty("payload").GetProperty("greetingText").GetString());
    }

    /// <summary>
    /// Same greeting authored, but this Merchant has no quests at all — exactly one capability, so
    /// <see cref="NpcInteractionController.Interact"/> takes the direct fast path straight to
    /// <see cref="MerchantOpened"/>. <see cref="NpcGossipOpened"/> is the only event/packet that ever carries
    /// <see cref="NpcParams.GreetingText"/> — confirming it never fires here confirms the greeting never
    /// surfaces on the fast path, the deliberate scope decision <see cref="NpcParams.GreetingText"/>'s own
    /// doc comment calls out.
    /// </summary>
    [Fact]
    public async Task Interact_DirectFastPathBranch_NeverOpensGossip_SoTheGreetingNeverSurfacesThere()
    {
        var greeter = new NpcTemplate(TemplateId: 704, Name: "TestGreeterMerchantSolo",
            Stats: new Stats { Health = 200, AttackDamage = 0 },
            Params: new NpcParams(Kind: NpcKind.Merchant, GreetingText: "Добро пожаловать, путник!"));
        var (bundle, player) = await BuildWithPlayer();
        var npc = bundle.Npcs.Spawn(greeter, PlayerController.DefaultSpawnPos);
        MerchantOpened opened = null;
        NpcGossipOpened gossip = null;
        bundle.Events.Subscribe<MerchantOpened>(e => opened = e);
        bundle.Events.Subscribe<NpcGossipOpened>(e => gossip = e);

        await bundle.InteractionSvc.InteractAsync(1, npc.Id);

        Assert.NotNull(opened);
        Assert.Null(gossip);
    }
}
