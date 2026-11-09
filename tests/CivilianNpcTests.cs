using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Local synthetic templates (fast timings, high monster HP) rather than the production Hunter/Woodcutter
/// tuning in npcs.json, so these tests stay deterministic and don't need to change if that tuning is
/// rebalanced — same rationale <see cref="LootServiceTests"/> documents for its own synthetic templates.
/// Actual per-hit damage always comes from <see cref="CombatConfig"/> (5-15 by default), not
/// <see cref="NpcTemplate.MinDamage"/>/<see cref="NpcTemplate.MaxDamage"/> — those fields aren't wired
/// into <see cref="CombatController.ResolveCast"/> for any NPC, monster or civilian.
/// </summary>
public class CivilianNpcTests
{
    private static readonly Position Home = new(0, 0, 0);
    private static readonly Position Work = new(100, 0, 0);

    // RestMinMs/MaxMs deliberately long: long enough that "arrived home" tests get a wide, non-flaky
    // window to check before the civilian naturally heads back out for its next shift.
    // MinDamage/MaxDamage: 10/10 (not CombatConfig's own default range) — CombatController.ResolveDamage
    // reads an NPC ATTACKER's own NpcTemplate.Stats for its damage roll, never the injected CombatConfig
    // (that override only ever applies to a PLAYER attacker), so this civilian one-shots the 10-HP
    // KillableMonsterTemplate below by design, not by luck — no randomness either way, ResolveDamage's
    // NPC-attacker branch is a flat (Min+Max)/2 average, not a roll. See LESSONS.md: this template used to
    // carry 1/1 (assuming the unused CombatConfig override applied here), so the hunter needed ~10 hits to
    // land a kill that most of these tests' tick budgets never actually afforded.
    private static NpcTemplate HunterTemplate(int workCyclesPerShift = 1) => new(
        TemplateId: 201, Name: "TestHunter",
        Stats: new Stats { Health = 100, AttackDamage = 10, MovementSpeed = 1000 },
        Params: new NpcParams(
            Wander: new WanderParams(Radius: 0, PauseMinMs: 100, PauseMaxMs: 100),
            Kind: NpcKind.Civilian,
            Job: new JobParams(Type: JobType.Hunter, WorkRadius: 300, ScanMs: 50, CyclesPerShift: workCyclesPerShift,
                RestMinMs: 60000, RestMaxMs: 60000)));

    private static NpcTemplate WoodcutterTemplate(int workCyclesPerShift = 10) => new(
        TemplateId: 202, Name: "TestWoodcutter",
        Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 1000 },
        Params: new NpcParams(
            Wander: new WanderParams(Radius: 0, PauseMinMs: 100, PauseMaxMs: 100),
            Kind: NpcKind.Civilian,
            Job: new JobParams(Type: JobType.Woodcutter, WorkRadius: 300, ScanMs: 50, CyclesPerShift: workCyclesPerShift,
                RestMinMs: 1000, RestMaxMs: 1000)));

    // High HP so a hit or two never kills it mid-test — it only needs to sit there and take damage
    // without ever dying (used where the fight must still be ongoing, e.g. ForgetTarget mid-fight).
    private static readonly NpcTemplate TargetMonsterTemplate = new(
        TemplateId: 203, Name: "TestTargetMonster", Stats: new Stats { Health = 1000, AttackDamage = 1 });

    // Dies in at most two hits (CombatConfig's default damage is 5-15/hit) so a hunt cycle actually
    // completes — AttackBehavior only Return()s when the fight ends, and it never ends against a
    // target that never dies.
    private static readonly NpcTemplate KillableMonsterTemplate = new(
        TemplateId: 205, Name: "TestKillableMonster", Stats: new Stats { Health = 10, AttackDamage = 1 });

    private static readonly int WoodLogId = HearthData.Item("Wood Log").TemplateId;

    private static readonly ResourceNodeTemplate TreeTemplate = new(
        TemplateId: 204, Name: "TestTree", GatherMs: 100, RespawnMs: 500,
        YieldItemTemplateId: WoodLogId, YieldMinCount: 1, YieldMaxCount: 1);

    [Fact]
    public void HunterCivilian_EngagesNearbyMonster_AndReturnsHomeAfterShift()
    {
        using var bundle = TestServices.Build();
        var monster = bundle.Npcs.Spawn(KillableMonsterTemplate, Work);
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 1), Home, Work);

        bundle.Loop.AdvanceTicks(100); // travel to work, scan, approach (already in range), cast(s) resolve, monster dies

        Assert.Equal(0, monster.Health.Hp);

        bundle.Loop.AdvanceTicks(50); // one hunt cycle used up -> shift ends -> heads home (RestMinMs/MaxMs is long, so it stays put)

        Assert.Equal(Home, hunter.Position);
    }

    [Fact]
    public void WoodcutterCivilian_CarriesLogsHomeInsteadOfDroppingAtEachTree()
    {
        using var bundle = TestServices.Build();
        // Three separate trees (not one) so the shift never has to sit through a respawn wait between
        // chops — each of the three gathers hits a fresh, already-available tree.
        var nodeA = bundle.Resources.Place(TreeTemplate, Work);
        bundle.Resources.Place(TreeTemplate, Work with { X = Work.X + 5 });
        bundle.Resources.Place(TreeTemplate, Work with { X = Work.X - 5 });
        var woodcutter = bundle.Npcs.SpawnCivilian(WoodcutterTemplate(workCyclesPerShift: 3), Home, Work);

        bundle.Loop.AdvanceTicks(10); // travel to work + first chop resolves — one log gathered, shift not done yet

        Assert.Empty(bundle.Entities.GroundItems); // carried, not dropped at the tree
        Assert.False(nodeA.Available);

        bundle.Loop.AdvanceTicks(40); // remaining two chops, then walk home and deliver the whole haul at once

        var dropped = Assert.Single(bundle.Entities.GroundItems);
        Assert.Equal(TreeTemplate.YieldItemTemplateId, dropped.TemplateId);
        Assert.Equal(3, dropped.Count); // sum of all three gathers (fixed yield 1 each), not just the last one
        Assert.Equal(Home, dropped.Position); // delivered at home, not at any tree's position

        // nodeA's 500ms respawn timer is long past by now — it no longer flips back available in place,
        // it despawns for good and a fresh, available instance takes its spot (no zone loaded in this
        // test, so the replacement falls back to nodeA's own last position — see ResourceNodeAvailabilityTests).
        Assert.DoesNotContain(nodeA, bundle.Resources.Nodes);
        var replacement = bundle.Resources.Nodes.Single(n => n.Position == nodeA.Position);
        Assert.True(replacement.Available);
    }

    /// <summary>
    /// BUG repro: <see cref="ResourceNodeController.FindNearestAvailable"/> (the shared node-lookup both
    /// <see cref="WoodcutJobBehavior.TryFindNode"/> and <see cref="MineJobBehavior.TryFindNode"/> call
    /// through <see cref="NpcActor.WorkAnchor"/>) filters candidates purely by Euclidean distance
    /// (<see cref="CombatController.InRange"/>) with no <see cref="ResourceNodeEntity.MapId"/> check at all
    /// — unlike <see cref="HuntJobBehavior.Scan"/>'s own correctly map-scoped monster search
    /// (<c>_ctx.Grid.GetNearby(_ctx.Npc.MapId, anchor)</c>) a few methods away in a sibling file. A
    /// civilian worker whose own map genuinely has no resource node at all can still find, "approach" (at
    /// its own map's raw coordinates — <see cref="Position"/> carries no <c>MapId</c> of its own), and
    /// gather a node that's actually resident on a completely unrelated map, silently depleting it for
    /// whoever's really standing there and delivering logs/ore the woodcutter never actually sourced from
    /// its own map. See BUGS.md.
    /// </summary>
    [Fact(Skip = "BUG: ResourceNodeController.FindNearestAvailable picks a node globally with no MapId filter — see BUGS.md")]
    public void WoodcutterCivilian_NoTreeOnItsOwnMap_StillGathersATreeOnACompletelyDifferentMap()
    {
        using var bundle = TestServices.Build();

        const string woodcutterMapId = "test_gather_map_a";
        const string otherMapId = "test_gather_map_b";

        // Long RespawnMs (unlike the shared TreeTemplate's 500ms) so that IF it gets wrongly gathered,
        // Available deterministically stays false for the whole test window instead of racing a respawn.
        var farTreeTemplate = TreeTemplate with { TemplateId = 299, RespawnMs = 999_999 };

        // The only tree anywhere in this test lives on a totally different, unrelated map, at the exact
        // same raw coordinates as the woodcutter's own Work anchor — the woodcutter's own map has none.
        var farAwayTree = bundle.Resources.Place(farTreeTemplate, Work, otherMapId);

        var woodcutter = bundle.Npcs.SpawnCivilian(WoodcutterTemplate(workCyclesPerShift: 1), Home, Work, mapId: woodcutterMapId);

        bundle.Loop.AdvanceTicks(50); // travel to work, then repeated JobScanMs(50ms) rescans — should never find anything

        // Expected, mirroring the already-filed cross-map worker-sale bug's own "no buyer on my map -> drop
        // the haul" fallback: with no tree on its own map, the woodcutter should just keep scanning, never
        // gather anything, and never touch a node it has no business reaching.
        Assert.True(farAwayTree.Available);
        Assert.Equal(woodcutterMapId, woodcutter.MapId);
        Assert.Empty(bundle.Entities.GroundItems);
    }

    [Fact]
    public async Task WoodcutterCivilian_FleesHomeWhenAttacked()
    {
        using var bundle = TestServices.Build();
        var work = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 }; // within attack range of the player's spawn
        var home = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 600 }; // far away, so "went home" is unambiguous
        // A slow chop (2s), not the shared 100ms TreeTemplate: the player's swing only lands ~18 ticks (~600ms) after the attack
        // starts (auto_attack_melee windup), so a 100ms chop finishes first and there is nothing left to abandon.
        var slowTree = TreeTemplate with { TemplateId = 206, GatherMs = 2000 };
        var node = bundle.Resources.Place(slowTree, work);
        var woodcutter = bundle.Npcs.SpawnCivilian(WoodcutterTemplate(), home, work);

        await bundle.Characters.AttachOrCreateAsync(1); // spawns at DefaultSpawnPos
        bundle.Loop.AdvanceTicks(10); // let the woodcutter start its shift (still not combat-capable)

        await bundle.Combat.HandleAttackStartAsync(1, woodcutter.Id, force: true); // working Civilians are peaceful by default (CombatService.IsAttackable) — force simulates the client's Ctrl+attack override
        // Advance a tick at a time until the hit actually lands (rather than a fixed tick count tuned to
        // a particular windup/recovery split) — the swing model deals damage at the windup's hit-frame,
        // not at the end of the whole windup+recovery cycle, so a fixed count is timing-fragile. Cancel
        // the moment the flee starts: left running, the attacker's own re-approach loop would eventually
        // re-engage every time the woodcutter cycles back through the (still-camped) work spot on its
        // next shift, racing this test's assertions against that recurring encounter instead of a single
        // clean trip home.
        for (var i = 0; i < 60 && woodcutter.Health.Hp == woodcutter.Template.Stats.Health; i++)
            bundle.Loop.AdvanceTicks(1);
        Assert.True(woodcutter.Health.Hp < woodcutter.Template.Stats.Health); // sanity: the hit landed within budget
        bundle.Combat.CancelAttack(1);

        // Advance until it actually arrives home, rather than a fixed tick budget: RestMinMs/MaxMs is
        // only 1000ms, so a fixed-enough budget to safely reach home risks overshooting into the next
        // shift's walk back out to work (now uninterrupted, since the attack above was cancelled) and
        // catching it mid-cycle instead.
        for (var i = 0; i < 100 && woodcutter.Position != home; i++)
            bundle.Loop.AdvanceTicks(1);

        Assert.Equal(home, woodcutter.Position);
        Assert.True(node.Available); // abandoned the node instead of finishing the chop
    }

    [Fact]
    public async Task HunterCivilian_FleesHomeAndHealsInsteadOfFightingBackWhenHpDropsLow()
    {
        // Fixed 80 damage/hit (vs. the default 5-15 range) so one hit deterministically drops a 100-HP
        // hunter to 20 — below HuntJobBehavior's 30%-of-MaxHp threshold — without risking a second hit
        // landing before it flees.
        using var bundle = TestServices.Build(combatConfig: new CombatConfig { MinDamage = 80, MaxDamage = 80 });
        var work = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 };
        var home = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 600 };
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 5), home, work);

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Loop.AdvanceTicks(30); // let the hunter finish traveling home->work and start patrolling

        await bundle.Combat.HandleAttackStartAsync(1, hunter.Id, force: true); // working Civilians are peaceful by default (CombatService.IsAttackable) — force simulates the client's Ctrl+attack override
        // Advance a tick at a time until the hit lands, same reasoning as WoodcutterCivilian_FleesHomeWhenAttacked
        // — the swing model deals damage at the windup's hit-frame, not at cast-end, so a fixed tick count
        // tuned to the old timing can land either before the hit or after the hunter's already fled home.
        for (var i = 0; i < 60 && hunter.Health.Hp == hunter.Template.Stats.Health; i++)
            bundle.Loop.AdvanceTicks(1);

        Assert.Equal(20, hunter.Health.Hp);
        Assert.Equal(100, bundle.Combat.GetHp(1)); // never fought back — bailed to HuntJobBehavior.OnDamaged's low-HP branch instead

        // Stop the player's attack now that the flee is underway (see WoodcutterCivilian_FleesHomeWhenAttacked
        // for why): otherwise the attacker's re-approach loop keeps re-engaging every time the hunter
        // cycles back through the (still-camped) work spot on its next shift.
        bundle.Combat.CancelAttack(1);
        bundle.Loop.AdvanceTicks(200); // travel all the way home (Speed:1000 easily outruns the player's approach)

        Assert.Equal(home, hunter.Position);
        Assert.Equal(100, hunter.Health.Hp); // healed to full on arrival, same as CivilianRoutineBehavior.GoHome for any other return-home trigger
    }

    [Fact]
    public async Task HunterCivilian_FightsBackWhenAttackedWhilePatrolling()
    {
        using var bundle = TestServices.Build();
        var work = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 };
        var home = PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 600 };
        // No monster nearby to hunt — the only way this hunter ever attacks anyone is by fighting back.
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 5), home, work);

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Loop.AdvanceTicks(30); // let the hunter finish traveling home->work and start patrolling (no target to scan onto)

        await bundle.Combat.HandleAttackStartAsync(1, hunter.Id, force: true); // working Civilians are peaceful by default (CombatService.IsAttackable) — force simulates the client's Ctrl+attack override
        bundle.Loop.AdvanceTicks(50); // player's cast lands on the hunter -> HuntJobBehavior.OnDamaged

        var hp = bundle.Combat.GetHp(1);
        Assert.NotNull(hp);
        var hpAfterHunterDamage = hp.Value;
        Assert.True(hpAfterHunterDamage < 100); // player's default max HP — hunter delegated to AttackBehavior(player) and hit back

        bundle.Loop.AdvanceTicks(50);
        Assert.True(bundle.Combat.GetHp(1) <= hpAfterHunterDamage); // keeps fighting, doesn't flee
    }

    [Fact]
    public void ForgetTarget_ResumesHuntingInsteadOfHardReset()
    {
        using var bundle = TestServices.Build();
        var monster = bundle.Npcs.Spawn(TargetMonsterTemplate, Work);
        var hunter = bundle.Npcs.SpawnCivilian(HunterTemplate(workCyclesPerShift: 2), Home, Work);

        bundle.Loop.AdvanceTicks(100); // engages the monster, lands at least one hit
        var hpAfterFirstEngagement = monster.Health.Hp;
        Assert.True(hpAfterFirstEngagement < 1000);

        // NpcBehaviorController reacts to ActorRespawned by dropping any NPC currently targeting the
        // respawned actor (same trigger PlayerController's death-respawn relies on) — publish it
        // directly against the still-alive monster to force the hunter to disengage mid-fight without a
        // hard reset, since only the second work cycle (of 2) was used.
        bundle.Events.Publish(new ActorRespawned(monster));
        bundle.Loop.AdvanceTicks(100); // resumes HuntJobBehavior -> re-scans -> re-engages the only monster around

        Assert.True(monster.Health.Hp < hpAfterFirstEngagement);
    }
}
