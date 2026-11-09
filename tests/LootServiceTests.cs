using System.Threading.Tasks;
using Xunit;

public class LootServiceTests
{
    private static readonly int PotionId = HearthData.Item("Health Potion").TemplateId; // any real stackable item works as the drop

    // Local synthetic templates rather than the production Keltir/Pixie tuning, so these tests
    // don't silently break (or need updating for unrelated reasons) if someone rebalances drop rates.
    private static readonly NpcTemplate GuaranteedDropTemplate = new(
        TemplateId: 99, Name: "TestMob",
        Stats: new Stats { Health = 10, AttackDamage = 1 },
        Loot: new[] { new LootEntry(TemplateId: PotionId, Chance: 1.0, MinCount: 2, MaxCount: 2) });

    private static readonly NpcTemplate NoDropTemplate = new(
        TemplateId: 98, Name: "EmptyMob",
        Stats: new Stats { Health = 10, AttackDamage = 1 });

    [Fact]
    public async Task NpcDeath_WithGuaranteedLoot_DropsGroundItemAtDeathPosition()
    {
        using var bundle = TestServices.Build();
        var pos = new Position(100, 100, 0);
        var npc = bundle.Npcs.Spawn(GuaranteedDropTemplate, pos);

        await bundle.Combat.ApplyDamageAsync(attackerId: 1, characterId: npc.Id, damage: 100);

        var dropped = Assert.Single(bundle.Entities.GroundItems);
        Assert.Equal(PotionId, dropped.TemplateId);
        Assert.Equal(2, dropped.Count);
        Assert.Equal(pos, dropped.Position);
    }

    [Fact]
    public async Task NpcDeath_WithNoLootTable_DropsNothing()
    {
        using var bundle = TestServices.Build();
        var npc = bundle.Npcs.Spawn(NoDropTemplate, new Position(100, 100, 0));

        await bundle.Combat.ApplyDamageAsync(attackerId: 1, characterId: npc.Id, damage: 100);

        Assert.Empty(bundle.Entities.GroundItems);
    }

    [Fact]
    public async Task PickupItem_InRange_MovesItIntoInventoryAndRemovesFromWorld()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at PlayerController.DefaultSpawnPos

        var npc = bundle.Npcs.Spawn(GuaranteedDropTemplate, PlayerController.DefaultSpawnPos);
        await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: npc.Id, damage: 100);
        var dropped = Assert.Single(bundle.Entities.GroundItems);

        await bundle.Loot.PickupItemAsync(1, dropped.Id);

        Assert.Empty(bundle.Entities.GroundItems);
        var stack = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(PotionId, stack.TemplateId);
        Assert.Equal(2, stack.Count);
    }

    /// <summary>
    /// PickupItem now auto-approaches an out-of-range item instead of silently rejecting the request — see
    /// <see cref="LootController.TryStartPickup"/>/<see cref="InteractMovementController"/>, the same
    /// mechanism <see cref="GatherTests.TryStartGather_OutOfRange_ApproachesFirst_ThenChannelsAndGathers"/>
    /// proves for resource nodes. Immediately after the request the item is still there and unclaimed
    /// (only the walk has started); once the walk finishes it resolves instantly (no channel).
    /// </summary>
    [Fact]
    public async Task PickupItem_OutOfRange_ApproachesFirst_ThenPicksItUp()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // default spawn (400,300), far from the drop below

        var npc = bundle.Npcs.Spawn(GuaranteedDropTemplate, new Position(100, 100, 0));
        await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: npc.Id, damage: 100);
        var dropped = Assert.Single(bundle.Entities.GroundItems);

        await bundle.Loot.PickupItemAsync(1, dropped.Id);

        var player = bundle.Entities.GetPlayer(1);
        Assert.True(player.Movement.IsMoving); // approach kicked off, not an immediate no-op
        Assert.Single(bundle.Entities.GroundItems);
        Assert.Empty(bundle.Inventory.GetItems(1));

        bundle.Loop.AdvanceTicks(200); // plenty of time to close the distance and pick it up (instant once in range)

        Assert.Empty(bundle.Entities.GroundItems);
        var stack = Assert.Single(bundle.Inventory.GetItems(1));
        Assert.Equal(2, stack.Count);
    }

    /// <summary>
    /// BUGS.md: "LootController.GiveOrDrop silently discards loot when the killer is an NpcActor whose
    /// behavior stack doesn't override OnLootReceived". A monster's own root behavior (WanderBehavior, then
    /// AttackBehavior once it's fighting) never overrides INpcBehavior.OnLootReceived — only HuntJobBehavior
    /// does. When one NpcActor lands the killing blow on another (loot-bearing) NpcActor without a
    /// HuntJobBehavior anywhere in its stack, LootController.GiveOrDrop's `case NpcActor` branch calls
    /// NotifyLoot, which silently no-ops on every stack entry — no ground item, no credit anywhere. Compare
    /// to the documented "no live killer" fallback (NpcDeath_WithGuaranteedLoot_DropsGroundItemAtDeathPosition
    /// above, and this class's null-attacker tests), which correctly drops the loot on the ground instead of
    /// destroying it.
    /// </summary>
    [Fact(Skip = "BUGS.md: LootController.GiveOrDrop discards loot when the killer NPC's behavior stack doesn't override OnLootReceived")]
    public async Task NpcDeath_KilledByAnotherNpcWithNoLootHandling_StillDropsLootOnTheGround_InsteadOfDiscardingIt()
    {
        using var bundle = TestServices.Build();
        var killer = bundle.Npcs.Spawn(NoDropTemplate, new Position(100, 130, 0)); // plain Monster template -> WanderBehavior root, no HuntJobBehavior anywhere in its stack
        var victim = bundle.Npcs.Spawn(GuaranteedDropTemplate, new Position(100, 100, 0));

        await bundle.Combat.ApplyDamageAsync(attackerId: killer.Id, characterId: victim.Id, damage: 100);

        // Expected: same as a killer-less death — the loot still ends up as a ground item, not silently gone.
        var dropped = Assert.Single(bundle.Entities.GroundItems);
        Assert.Equal(PotionId, dropped.TemplateId);
        Assert.Equal(2, dropped.Count);
    }

    [Fact]
    public async Task PickupItem_UnknownItem_DoesNotThrow()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);

        await bundle.Loot.PickupItemAsync(1, 999);

        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    [Fact]
    public async Task DespawnTimeout_RemovesUnpickedItem()
    {
        using var bundle = TestServices.Build(lootConfig: new LootConfig { DespawnMs = 100 });
        var npc = bundle.Npcs.Spawn(GuaranteedDropTemplate, new Position(100, 100, 0));
        await bundle.Combat.ApplyDamageAsync(attackerId: 1, characterId: npc.Id, damage: 100);
        Assert.Single(bundle.Entities.GroundItems);

        bundle.Loop.AdvanceTicks(10); // 10 * 33ms = 330ms, past the 100ms despawn window

        Assert.Empty(bundle.Entities.GroundItems);
    }

    [Fact]
    public async Task PickupItem_AfterDespawn_DoesNotThrowOrDuplicate()
    {
        using var bundle = TestServices.Build(lootConfig: new LootConfig { DespawnMs = 100 });
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at PlayerController.DefaultSpawnPos

        var npc = bundle.Npcs.Spawn(GuaranteedDropTemplate, PlayerController.DefaultSpawnPos);
        await bundle.Combat.ApplyDamageAsync(attackerId: 2, characterId: npc.Id, damage: 100);
        var dropped = Assert.Single(bundle.Entities.GroundItems);

        bundle.Loop.AdvanceTicks(10);
        await bundle.Loot.PickupItemAsync(1, dropped.Id);

        Assert.Empty(bundle.Entities.GroundItems);
        Assert.Empty(bundle.Inventory.GetItems(1));
    }

    /// <summary>
    /// BUG repro: <see cref="LootService.PickupItemAsync"/> resolves the player and the ground item
    /// independently via <see cref="EntityRegistry.GetPlayer"/>/<see cref="EntityRegistry.GetGroundItem"/> —
    /// both flat, global, map-unaware lookups — and hands off to <see cref="LootController.TryStartPickup"/>
    /// with no <see cref="ActorBase.MapId"/> check anywhere in between. <see cref="LootController.TryPickup"/>
    /// itself only checks <see cref="CombatController.InRange"/> (bare Euclidean distance, no <c>MapId</c>
    /// component). Same class of gap as the already-filed "<c>GatherService</c>/<c>InteractableService</c>
    /// never check the requesting player's own <c>MapId</c> against the target's" entry in BUGS.md — one more
    /// instance, found auditing every remaining <c>Service</c> class for the same "resolve two ids
    /// independently, then interact them" shape. See BUGS.md.
    /// </summary>
    [Fact(Skip = "BUG: LootService/LootController never check player.MapId against the ground item's MapId — see BUGS.md")]
    public async Task PickupItem_GroundItemIsOnACompletelyDifferentMapThanThePlayer_ShouldBeRejected()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at PlayerController.DefaultSpawnPos, the default map

        // The only ground item anywhere in this test lives on a totally different, unrelated map, at the
        // exact same raw coordinates the player themselves spawned at on their own map.
        bundle.LootCtl.SpawnItem(1, 2, PlayerController.DefaultSpawnPos, "test_loot_other_map");
        var dropped = Assert.Single(bundle.Entities.GroundItems);

        await bundle.Loot.PickupItemAsync(1, dropped.Id);

        // Expected: a ground item on a map the player isn't on shouldn't be pickup-able at all, regardless of
        // raw coordinate coincidence. Actual: nothing anywhere ever compares the two MapIds, so this succeeds
        // exactly as if the item were genuinely local.
        Assert.Empty(bundle.Inventory.GetItems(1));
    }
}
