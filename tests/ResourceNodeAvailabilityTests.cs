using Xunit;

/// <summary>
/// Covers the wire-visibility fix for gatherable nodes (trees): <see cref="ResourceNodeController.Gather"/>
/// and its scheduled respawn must publish <see cref="ResourceNodeAvailabilityChanged"/> so
/// <see cref="GameEventBroadcaster"/> can tell nearby clients the node's state changed — before this,
/// <see cref="ResourceNodeEntity.Available"/> flipped silently and no client packet was ever built for a
/// node at all (see <see cref="GameEventBroadcaster.OnBecameVisible"/>/<c>OnBecameHidden</c>), so a
/// woodcutter's tree, and its own chopping activity, were invisible in the client.
/// </summary>
public class ResourceNodeAvailabilityTests
{
    private static readonly ResourceNodeTemplate TreeTemplate = new(
        TemplateId: 401, Name: "TestTree", GatherMs: 100, RespawnMs: 500,
        YieldItemTemplateId: 1, YieldMinCount: 1, YieldMaxCount: 1);

    [Fact]
    public void Gather_PublishesAvailabilityChanged_WithAvailableFalse()
    {
        using var bundle = TestServices.Build();
        var node = bundle.Resources.Place(TreeTemplate, new Position(100, 100, 0));

        ResourceNodeEntity published = null;
        bundle.Events.Subscribe<ResourceNodeAvailabilityChanged>(e => published = e.Node);

        bundle.Resources.Gather(node);

        Assert.Same(node, published);
        Assert.False(published.Available);
    }

    /// <summary>
    /// A node's respawn timer no longer flips <see cref="ResourceNodeEntity.Available"/> back true on the
    /// same instance in place — it despawns for good (<see cref="ActorDespawned"/>, same generic
    /// despawn/broadcast <see cref="NpcController.HandleDeath"/> publishes for a killed NPC) and a fresh
    /// instance of its template takes its place (<see cref="ResourceNodeController.Place"/>). No map/zone
    /// is loaded in this test, so the replacement falls back to the gathered node's own last position —
    /// see <see cref="ResourceNodeFlavorTests"/> for the real-zone relocation this same fallback defers to
    /// when one is loaded.
    /// </summary>
    [Fact]
    public void Gather_ThenRespawnTimerElapses_DespawnsTheOldNodeAndPlacesAFreshOneInItsPlace()
    {
        using var bundle = TestServices.Build();
        var node = bundle.Resources.Place(TreeTemplate, new Position(100, 100, 0));

        ActorDespawned despawned = null;
        bundle.Events.Subscribe<ActorDespawned>(e => despawned = e);

        bundle.Resources.Gather(node);
        Assert.False(node.Available);

        bundle.Loop.AdvanceTicks(30); // past RespawnMs (500ms at the default 33ms tick length)

        Assert.NotNull(despawned);
        Assert.Same(node, despawned.Entity);
        Assert.Equal(node.Position, despawned.LastPos);

        var replacement = Assert.Single(bundle.Resources.Nodes);
        Assert.NotSame(node, replacement);
        Assert.True(replacement.Available);
        Assert.Same(node.Template, replacement.Template);
        Assert.Equal(node.Position, replacement.Position); // no zone loaded — falls back to the same spot
    }

    /// <summary>
    /// BUG repro: <see cref="ResourceNodeController.FindNearestAvailable"/> takes only a raw
    /// <see cref="Position"/> and a radius — it has no <c>mapId</c> parameter at all, and its own
    /// implementation (<c>_entities.ResourceNodes.Where(n => n.Available &amp;&amp; !n.Destroyed &amp;&amp;
    /// CombatController.InRange(near, n.Position, radius))</c>) scans every node on every loaded map,
    /// filtering purely by raw coordinate distance. <see cref="MineJobBehavior.TryFindNode"/> and
    /// <see cref="WoodcutJobBehavior.TryFindNode"/> both call it with only their own NPC's
    /// <see cref="NpcActor.WorkAnchor"/>, with no way to constrain the search to their own
    /// <see cref="ActorBase.MapId"/> even if they wanted to. If a node on a completely different map
    /// happens to sit at (or near) the same raw X/Y as the searching NPC's own work anchor — plausible
    /// once more than one location authors resource nodes, since every map is its own independent
    /// coordinate space — this returns that far-away node instead of nothing, and the caller's own
    /// <c>_ctx.Interact.Start</c>/<c>MoveTo</c> calls have no map awareness either (they only ever look at
    /// <see cref="IGatherable.Position"/>), so the worker "gathers" a node it never actually walked to,
    /// silently depleting/griefing a resource on an unrelated map for whoever's actually playing there.
    /// This is a distinct gap from the already-filed "civilian worker cross-map delivery" BUGS.md entry
    /// (<see cref="HuntJobBehavior.SellToMerchant"/>/<see cref="MineJobBehavior.SellToBlacksmith"/>/
    /// <see cref="BlacksmithJobBehavior.SellToMerchant"/>'s own missing-MapId-filter bug) — that one is
    /// about finding a *buyer* to deliver to; this one is about finding a *node* to work in the first
    /// place, a different method in a different controller, and that entry's own proposed fix (add a
    /// <c>MapId</c> filter to those three <c>FirstOrDefault</c> predicates) would not touch this at all.
    /// </summary>
    [Fact(Skip = "BUG: ResourceNodeController.FindNearestAvailable has no mapId parameter/filter at all — see BUGS.md")]
    public void FindNearestAvailable_HasNoMapIdFilter_ReturnsANodeOnACompletelyDifferentMap()
    {
        using var bundle = TestServices.Build();

        var workAnchor = new Position(100, 100, 0);
        // Nothing at all on "my" map near workAnchor — but a node sitting at the exact same raw
        // coordinates on a totally unrelated map.
        var wrongMapNode = bundle.Resources.Place(TreeTemplate, workAnchor, mapId: "test_other_map");

        var found = bundle.Resources.FindNearestAvailable(workAnchor, radius: 50);

        // Expected: nothing on my own map matches, so this should find nothing. Actual: it has no notion
        // of "my own map" at all and returns the cross-map node.
        Assert.Null(found);
    }
}
