using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="QuestController.GetIndicatorFor"/> (the WoW-style "!"/"?" icon a viewer sees above a
/// quest-giving NPC), <see cref="QuestController.RefreshNearbyIndicatorsFor"/> (the reactive push on
/// level-up/quest accept/turn-in/cancel), and <see cref="QuestController.TryAcceptQuest"/>'s
/// <see cref="QuestTemplate.MinLevel"/> hard gate - same "real <see cref="PlayerActor"/> via
/// <see cref="CharacterService.AttachOrCreateAsync"/>, NPCs placed right on top of the player" convention
/// <see cref="QuestTests"/> already establishes. The real-quest scenarios use the shipped Hearthfield kill chain located
/// by shape through <see cref="HearthData"/> (a root Kill quest and its same-giver sequel); the scenarios that need a
/// controlled, synthetic-only offer list hang <see cref="QuestDataOverlay"/> quests on a shipped civilian that offers no
/// real quest at all (<see cref="HearthData.NpcWithoutQuests"/>), so no real quest can leak into those precedence/MinLevel
/// assertions.
/// </summary>
/// <remarks>
/// <see cref="GameData"/> is a bare process-wide static every concurrently-running test class's own
/// <see cref="TestServices.Build"/> call also reloads, so the overlay is kept to the few tests that need a shape no shipped
/// quest has (the same "under load" flakiness risk documented for <c>SkillCastTests</c> itself).
/// </remarks>
[Collection("GameData overlay tests")]
public class QuestIndicatorTests
{
    private static readonly QuestTemplate KillRoot = HearthData.KillChainRoot();
    private static readonly QuestTemplate KillSequel = HearthData.SequelOf(KillRoot);
    private static int HunterTemplateId => KillRoot.GiverNpcTemplateId; // the real giver of the kill chain
    private static int KeltirTemplateId => KillRoot.ObjectiveTemplateId; // the chain's kill target: a monster template, never a quest giver, so also the "no quests at all" NPC below
    private static int TerrifiedFarmhandTemplateId => HearthData.NpcWithoutQuests().TemplateId; // a civilian with no real quests of its own - every fixture below gives it synthetic quests via QuestDataOverlay

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        HearthData.CompletePrerequisites(player, KillRoot); // the shipped chain sits behind prerequisites and a MinLevel: these tests are about the kill chain, not the gates
        player.Level = System.Math.Max(player.Level, KillRoot.MinLevel);
        return (bundle, player);
    }

    private static void Kill(TestServiceBundle bundle, NpcActor target, IActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    private static void KillKeltirs(TestServiceBundle bundle, PlayerActor player, int count)
    {
        for (var i = 0; i < count; i++)
            Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(KeltirTemplateId), PlayerController.DefaultSpawnPos), player);
    }

    // Quest overlay moved to the shared TestServices.QuestDataOverlay (QuestTests/QuestTrackObjectiveTests
    // now need the same additive-synthetic-quest technique this class pioneered).

    [Fact]
    public async Task GetIndicatorFor_ReturnsNone_ForAnNpcWithNoQuestsAtAll()
    {
        var (bundle, player) = await BuildWithPlayer();
        var keltir = bundle.Npcs.Spawn(GameData.GetNpc(KeltirTemplateId), PlayerController.DefaultSpawnPos);

        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, keltir));
    }

    // The tests below need a giver with a controlled, synthetic-only offer list — they use the Terrified
    // Farmhand (39) as that giver rather than the Hunter, specifically BECAUSE it has no real quests of its
    // own (its old real chain was archived) — it never contributes an Offerable/Active/ReadyToTurnIn signal
    // of its own, so QuestDataOverlay's additive real+synthetic merge can't leak an unrelated real quest
    // into these precedence/MinLevel assertions the way the kill-chain giver's own always-offerable root quest would.

    [Fact]
    public async Task GetIndicatorFor_ReturnsGoldExclamation_ForAnOfferableQuestAtOrAboveMinLevel()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = new QuestTemplate(Id: 9101, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 3, RewardGold: 10, MinLevel: 5);
        using var overlay = new QuestDataOverlay(quest);
        player.Level = 5;
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);

        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, farmhand));
    }

    [Fact]
    public async Task GetIndicatorFor_ReturnsGrayExclamation_ForAnOfferableQuestBelowMinLevel()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = new QuestTemplate(Id: 9102, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 3, RewardGold: 10, MinLevel: 5);
        using var overlay = new QuestDataOverlay(quest);
        player.Level = 1;
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);

        Assert.Equal(QuestIndicator.GrayExclamation, QuestController.GetIndicatorFor(player, farmhand));
    }

    /// <summary>The Terrified Farmhand's sole quest requires a prerequisite (given by some other, unmodeled giver) a fresh player has never completed, so it's never offerable and there's no sibling quest from the same giver to otherwise light up the icon.</summary>
    [Fact]
    public async Task GetIndicatorFor_ReturnsNone_WhenTheOnlyOfferableQuestHasAnUnmetPrerequisite()
    {
        var (bundle, player) = await BuildWithPlayer();
        var gated = new QuestTemplate(Id: 9103, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 9099,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 0);
        using var overlay = new QuestDataOverlay(gated);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);

        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, farmhand));
    }

    [Fact]
    public async Task GetIndicatorFor_ReturnsGrayQuestion_ForAnActiveQuestNotYetComplete()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id)); // real chain root: kill N of the target
        KillKeltirs(bundle, player, KillRoot.ObjectiveCount - 1); // one short of what is required

        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.GetIndicatorFor(player, hunter));
    }

    [Fact]
    public async Task GetIndicatorFor_ReturnsGoldQuestion_ForAnActiveQuestReadyToTurnIn()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        KillKeltirs(bundle, player, KillRoot.ObjectiveCount); // exactly meets the objective

        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, hunter));
    }

    [Fact]
    public async Task GetIndicatorFor_GoldQuestionOutranksEverythingElse()
    {
        var (bundle, player) = await BuildWithPlayer();
        var readyToTurnIn = new QuestTemplate(Id: 9106, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        var stillOfferable = new QuestTemplate(Id: 9107, Name: "n2", Description: "d2", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 5, RewardGold: 10);
        using var overlay = new QuestDataOverlay(readyToTurnIn, stillOfferable);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9106));
        KillKeltirs(bundle, player, 1); // completes 9106 -> ready to turn in; 9107 is left untouched, still offerable

        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, farmhand));
    }

    [Fact]
    public async Task GetIndicatorFor_GoldExclamationOutranksGrayQuestion()
    {
        var (bundle, player) = await BuildWithPlayer();
        var stillOfferable = new QuestTemplate(Id: 9108, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10);
        var activeIncomplete = new QuestTemplate(Id: 9109, Name: "n2", Description: "d2", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 5, RewardGold: 10);
        using var overlay = new QuestDataOverlay(stillOfferable, activeIncomplete);
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9109)); // active, nowhere near its 5-kill objective
        // 9108 deliberately left unaccepted — still offerable

        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, farmhand));
    }

    [Fact]
    public async Task TryAcceptQuest_FailsWhenPlayerIsBelowTheQuestsMinLevel()
    {
        var (bundle, player) = await BuildWithPlayer();
        var quest = new QuestTemplate(Id: 9110, Name: "n", Description: "d", GiverNpcTemplateId: TerrifiedFarmhandTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: KeltirTemplateId, ObjectiveCount: 1, RewardGold: 10, MinLevel: 5);
        using var overlay = new QuestDataOverlay(quest);
        player.Level = 1;
        var farmhand = bundle.Npcs.Spawn(GameData.GetNpc(TerrifiedFarmhandTemplateId), PlayerController.DefaultSpawnPos);

        Assert.False(bundle.Quests.TryAcceptQuest(player, farmhand, questId: 9110));
        Assert.False(player.Quests.ContainsKey(9110));
    }

    [Fact]
    public async Task RefreshNearbyIndicatorsFor_PushesAnUpdate_OnLevelUp()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos); // right on top — inside the grid's view radius; the chain root is offerable by default
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));
        player.Level = KillRoot.MinLevel - 1; // one level short of the root: the crossing below is what makes it offerable (gold), not the setup
        player.Exp = 0;

        bundle.Levels.GrantExp(player, new LevelingConfig().ExpToNextLevel(player.Level)); // exactly one level: publishes PlayerLeveledUp

        Assert.Equal(KillRoot.MinLevel, player.Level);
        Assert.Contains(fired, e => e.Npc.Id == hunter.Id && e.Indicator == QuestIndicator.GoldExclamation);
    }

    [Fact]
    public async Task RefreshNearbyIndicatorsFor_PushesAnUpdate_OnQuestAccepted()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos);
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));

        Assert.Contains(fired, e => e.Npc.Id == hunter.Id && e.Indicator == QuestIndicator.GrayQuestion); // no longer offerable, now active but its kill objective isn't met yet
    }

    [Fact]
    public async Task RefreshNearbyIndicatorsFor_PushesAnUpdate_OnQuestTurnedIn()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        KillKeltirs(bundle, player, KillRoot.ObjectiveCount);
        HearthData.CompletePrerequisites(player, KillSequel, except: KillRoot.Id); player.Level = System.Math.Max(player.Level, KillSequel.MinLevel); // so the unlocked sequel reads as offerable-now (gold) rather than below-level (gray)
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.True(bundle.Quests.TryTurnIn(player, hunter, KillRoot.Id));

        // The chain root just completed, which unlocks the giver's real sequel (requires the root) — so the
        // fresh push is GoldExclamation (the chain's next step), not None.
        Assert.Contains(fired, e => e.Npc.Id == hunter.Id && e.Indicator == QuestIndicator.GoldExclamation);
    }

    [Fact]
    public async Task RefreshNearbyIndicatorsFor_PushesAnUpdate_OnQuestCancelled()
    {
        var (bundle, player) = await BuildWithPlayer();
        var hunter = bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), PlayerController.DefaultSpawnPos);
        Assert.True(bundle.Quests.TryAcceptQuest(player, hunter, KillRoot.Id));
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.True(bundle.Quests.TryCancelQuest(player, KillRoot.Id));

        Assert.Contains(fired, e => e.Npc.Id == hunter.Id && e.Indicator == QuestIndicator.GoldExclamation); // cancelled -> offerable again
    }

    [Fact]
    public async Task RefreshNearbyIndicatorsFor_DoesNotFire_ForAGiverOutsideViewRadius()
    {
        var (bundle, player) = await BuildWithPlayer();
        var farAway = new Position(PlayerController.DefaultSpawnPos.X + 5000, PlayerController.DefaultSpawnPos.Y, 0);
        bundle.Npcs.Spawn(GameData.GetNpc(HunterTemplateId), farAway); // the only quest giver in the world, well outside the grid's view radius
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        bundle.Levels.GrantExp(player, 100); // triggers RefreshNearbyIndicatorsFor(player) regardless — nothing nearby to visit

        Assert.Empty(fired);
    }
}
