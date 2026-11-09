using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers player-facing gathering — <see cref="InteractMovementController"/>'s generic approach-then-
/// channel mechanism (the same shape <see cref="AttackMovementController"/> already runs for combat, see
/// <see cref="SwingCombatTests.ApproachingAttacker_StopsMovingOnceInRange_InsteadOfSlidingThroughTheSwing"/>
/// for the combat-side precedent this mirrors) driven through <see cref="GatherController"/>, plus the new
/// <see cref="QuestObjectiveKind.Gather"/> counting logic. A successful gather lands straight in the
/// player's own inventory (<see cref="InventoryController.AddItem"/>) — same direct-credit convention
/// monster kill-loot now uses — so these check the player's inventory, not <see cref="EntityRegistry.GroundItems"/>.
/// Local synthetic <see cref="ResourceNodeTemplate"/> (short GatherMs) for the same determinism reasons
/// <see cref="SwingCombatTests"/> documents for its own fast <see cref="CombatConfig"/>.
/// </summary>
public class GatherTests
{
    private static readonly int PotionId = HearthData.Item("Health Potion").TemplateId; // any real stackable item works as the yield

    private static readonly ResourceNodeTemplate TestTree = new(
        TemplateId: 501, Name: "TestTree", GatherMs: 300, RespawnMs: 5000,
        YieldItemTemplateId: PotionId, YieldMinCount: 2, YieldMaxCount: 2);

    [Fact]
    public async Task TryStartGather_InRange_YieldsItemAndDepletesTheNode_AfterTheChannel()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var node = bundle.Resources.Place(TestTree, new Position(430, 300, 0)); // 30 units away — well within InteractRange (80)

        GatherCompleted completed = null;
        bundle.Events.Subscribe<GatherCompleted>(e => completed = e);

        bundle.GatherCtl.TryStartGather(player, node);
        Assert.False(player.Movement.IsMoving); // already in range — no approach needed

        bundle.Loop.AdvanceTicks(20); // past the 300ms channel

        Assert.False(node.Available);
        var stack = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(PotionId, stack.TemplateId);
        Assert.Equal(2, stack.Count);
        Assert.Empty(bundle.Entities.GroundItems); // granted directly, never touched the ground
        Assert.NotNull(completed);
        Assert.Equal(node.Id, completed.Node.Id);
        Assert.Equal(PotionId, completed.ItemTemplateId);
        Assert.Equal(2, completed.Count);
    }

    [Fact]
    public async Task TryStartGather_OutOfRange_ApproachesFirst_ThenChannelsAndGathers()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var node = bundle.Resources.Place(TestTree, new Position(400, 500, 0)); // 200 units away — outside InteractRange (80), needs an approach

        bundle.GatherCtl.TryStartGather(player, node);
        Assert.True(player.Movement.IsMoving); // approach kicked off, same as combat's out-of-range case

        bundle.Loop.AdvanceTicks(80); // plenty of time to close the distance, plant, and finish the channel

        Assert.False(player.Movement.IsMoving); // stopped to channel, not sliding through it
        Assert.False(node.Available);
        var stack = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(PotionId, stack.TemplateId);
        Assert.Equal(2, stack.Count);
    }

    [Fact]
    public async Task CancelGather_BeforeTheChannelResolves_GrantsNothing()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var node = bundle.Resources.Place(TestTree, new Position(430, 300, 0));

        bundle.GatherCtl.TryStartGather(player, node);
        bundle.GatherCtl.CancelGather(player);
        bundle.Loop.AdvanceTicks(20); // well past when the channel would have resolved, had it not been cancelled

        Assert.True(node.Available); // never gathered
        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    [Fact]
    public async Task TryStartGather_NodeAlreadyUnavailable_NoOp()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var node = bundle.Resources.Place(TestTree, new Position(430, 300, 0));
        node.Available = false; // e.g. someone else just gathered it

        bundle.GatherCtl.TryStartGather(player, node);
        bundle.Loop.AdvanceTicks(20);

        Assert.Empty(bundle.Inventory.GetItems(1)); // nothing to gather
    }

    /// <summary>Both players start channeling the same node in the same tick; only whichever one's channel resolves first actually gets the yield — <see cref="InteractMovementController.Resolve"/> re-checks <see cref="ResourceNodeEntity.Available"/> right before granting it, so the loser's own resolve sees it already gone and bails, same race-safety <see cref="WoodcutJobBehavior"/>'s NPC-side Chop/FinishChop already relies on.</summary>
    [Fact]
    public async Task TwoPlayersRaceForTheSameNode_OnlyOneActuallyGetsIt()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        await bundle.Characters.AttachOrCreateAsync(2);
        var p1 = bundle.Entities.GetPlayer(1);
        var p2 = bundle.Entities.GetPlayer(2);
        var node = bundle.Resources.Place(TestTree, new Position(430, 300, 0));

        bundle.GatherCtl.TryStartGather(p1, node);
        bundle.GatherCtl.TryStartGather(p2, node);

        bundle.Loop.AdvanceTicks(20);

        // Only one gather's worth of loot is ever granted, not two — the loser's InteractMovementController.Resolve
        // saw the node already unavailable and bailed rather than granting a second time.
        var p1Count = bundle.Inventory.GetItems(1)?.Sum(i => i.Count) ?? 0;
        var p2Count = bundle.Inventory.GetItems(2)?.Sum(i => i.Count) ?? 0;
        Assert.Equal(2, p1Count + p2Count);
    }

    /// <summary>The read-side of <see cref="QuestObjectiveKind.Gather"/> — same persisted-counter shape <see cref="QuestObjectiveKind.Kill"/> already uses, verified directly against synthetic <see cref="QuestTemplate"/>/<see cref="QuestProgress"/> objects (no GameData needed, same technique <see cref="QuestTests.PrereqMet_RequiresThePrimaryAndEveryExtraPrerequisite"/> uses for its own synthetic quest).</summary>
    [Fact]
    public void ProgressValue_GatherObjective_ReadsThePersistedCounter_SameShapeAsKill()
    {
        var quest = new QuestTemplate(
            Id: 9020, Name: "Test Gather Quest", Description: "d", GiverNpcTemplateId: 1, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Gather, ObjectiveTemplateId: TestTree.TemplateId, ObjectiveCount: 3, RewardGold: 0);
        var progress = new QuestProgress { State = QuestState.Active, Progress = 2 };
        var player = new PlayerActor();

        Assert.Equal(2, QuestController.ProgressValue(player, quest, progress));
        Assert.False(QuestController.IsObjectiveComplete(player, quest, progress));

        progress.Progress = 3;
        Assert.True(QuestController.IsObjectiveComplete(player, quest, progress));
    }

    /// <summary>
    /// BUG repro: <see cref="GatherService.GatherStartAsync"/> resolves both the player and the node purely
    /// by id via <see cref="EntityRegistry.GetPlayer"/>/<see cref="EntityRegistry.GetResourceNode"/> — both
    /// flat, global, map-unaware lookups — and never compares <see cref="ActorBase.MapId"/> against
    /// <see cref="ResourceNodeEntity.MapId"/> before handing off to <see cref="GatherController.TryStartGather"/>.
    /// Same class of gap as the already-filed cross-map entries in BUGS.md (a service that never checks the
    /// acting player's own <c>MapId</c>), just one layer up, in the network-facing service that
    /// resolves a raw client-supplied <c>nodeId</c> rather than an NPC id — a player never needs to have
    /// actually visited (or even be capable of reaching) the node's real map at all; the client only needs
    /// to already know a valid <c>nodeId</c> (e.g. cached from an earlier visit, or simply guessed/enumerated
    /// — object ids are small sequential ints) and to be standing somewhere reachable, on their OWN map,
    /// close enough to the node's raw X/Y coordinate for <see cref="ApproachController"/> to walk them there.
    /// See BUGS.md.
    /// </summary>
    [Fact(Skip = "BUG: GatherService/GatherController never check player.MapId against the node's MapId — see BUGS.md")]
    public async Task TryStartGather_NodeIsOnACompletelyDifferentMapThanThePlayer_ShouldBeRejected()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300) on the default map
        var player = bundle.Entities.GetPlayer(1);

        // The only tree anywhere in this test lives on a totally different, unrelated map, at the exact
        // same raw coordinates the player themselves spawned at on their own map.
        var node = bundle.Resources.Place(TestTree, new Position(400, 300, 0), mapId: "test_gather_other_map");

        await bundle.Gather.GatherStartAsync(1, node.Id); // the real network entry point, WebSocketHandler's "GatherStart"
        bundle.Loop.AdvanceTicks(20); // past the 300ms channel, if one was wrongly allowed to start

        // Expected: a node on a map the player isn't on shouldn't be gatherable at all, regardless of raw
        // coordinate coincidence. Actual: nothing anywhere ever compares the two MapIds, so this succeeds
        // exactly as if the node were genuinely local.
        Assert.True(node.Available);
        Assert.Empty(bundle.Inventory.GetItems(1));
    }
}
