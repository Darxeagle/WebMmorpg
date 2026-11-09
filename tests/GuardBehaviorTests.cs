using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Generic coverage for <see cref="GuardBehavior"/> — the root behavior for a <see cref="NpcKind.Guard"/>
/// NPC (a stationary sentry, converted from a
/// working Hunter civilian). Local synthetic templates (fast Speed/AggroScanMs, high or low HP tuned per
/// test), same "stay deterministic, don't need to change if production tuning is rebalanced" rationale
/// <see cref="CivilianNpcTests"/>/<see cref="MerchantTests"/> already document for their own <c>HunterTemplate</c>
/// helpers — this file never references the real production TemplateId-3 NPC.
/// </summary>
public class GuardBehaviorTests
{
    private static readonly Position Post = new(0, 0, 0);

    private static NpcTemplate GuardTemplate(int aggroRadius = 200) => new(
        TemplateId: 601, Name: "TestGuard",
        Stats: new Stats { Health = 100, AttackDamage = 10, MovementSpeed = 1000 },
        Params: new NpcParams(
            Aggro: new AggroParams(Radius: aggroRadius, ScanMs: 50),
            Kind: NpcKind.Guard));

    // Dies in at most two hits (Guard's own flat 10 AttackDamage — CombatController.ResolveDamage reads an
    // NPC attacker's own NpcTemplate.Stats, never the injected CombatConfig) so a fight actually completes
    // within these tests' tick budgets.
    private static readonly NpcTemplate KillableMonsterTemplate = new(
        TemplateId: 602, Name: "TestKillableMonster", Stats: new Stats { Health = 10, AttackDamage = 1 });

    // A jobless Civilian "village resident" — no CanWander/CanAggro, so it gets no root behavior at all
    // (NpcBehaviorController.AssignInitialBehavior) and never reacts to being hit on its own; only stands
    // in for "some non-Guard, non-Monster NPC the village alarm should still fire for" in the tests below.
    private static NpcTemplate VillagerTemplate() => new(
        TemplateId: 603, Name: "TestVillager",
        Stats: new Stats { Health = 50 },
        Params: new NpcParams(Kind: NpcKind.Civilian));

    private static PlayerActor SpawnAttacker(TestServiceBundle bundle, int id, Position pos)
    {
        var attacker = new PlayerActor { Id = id, Type = EntityType.player, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);
        return attacker;
    }

    [Fact]
    public void AggroesAndFightsANearbyMonster()
    {
        using var bundle = TestServices.Build();
        var monster = bundle.Npcs.Spawn(KillableMonsterTemplate, Post with { X = 50 });
        var guard = bundle.Npcs.Spawn(GuardTemplate(), Post);

        bundle.Loop.AdvanceTicks(100); // settle at post, scan finds the monster, approach (already in range), cast(s) resolve, monster dies

        Assert.Equal(0, monster.Health.Hp);
        Assert.False(guard.Health.Hp < guard.Template.Stats.Health); // the 1-damage monster never actually lands a hit before dying — sanity, not the point of this test
    }

    [Fact]
    public async Task AggroesAndFightsANearbyFlaggedPlayer()
    {
        using var bundle = TestServices.Build();
        var guard = bundle.Npcs.Spawn(GuardTemplate(), PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 50 });

        await bundle.Characters.AttachOrCreateAsync(1); // lands at DefaultSpawnPos
        bundle.Entities.GetPlayer(1)!.Flag.IsFlagged = true;

        bundle.Loop.AdvanceTicks(100); // scan finds the Flagged player, approaches, lands a hit

        Assert.True(bundle.Combat.GetHp(1) < 100); // player's default max HP
    }

    [Fact]
    public async Task AggroesAndFightsANearbyPkPlayer()
    {
        using var bundle = TestServices.Build();
        var guard = bundle.Npcs.Spawn(GuardTemplate(), PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 50 });

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Entities.GetPlayer(1)!.Flag.IsPk = true;

        bundle.Loop.AdvanceTicks(100);

        Assert.True(bundle.Combat.GetHp(1) < 100);
    }

    [Fact]
    public async Task DoesNotAttackAnOrdinaryPeacefulPlayer()
    {
        using var bundle = TestServices.Build();
        var guard = bundle.Npcs.Spawn(GuardTemplate(), PlayerController.DefaultSpawnPos with { X = PlayerController.DefaultSpawnPos.X + 50 });

        await bundle.Characters.AttachOrCreateAsync(1); // ordinary — never Flagged, never PK

        bundle.Loop.AdvanceTicks(100); // plenty of time to have aggroed if it were going to

        Assert.Equal(100, bundle.Combat.GetHp(1)); // untouched
    }

    [Fact]
    public async Task FightsBackWhenAttacked()
    {
        using var bundle = TestServices.Build();
        // No monster or Flagged/PK player nearby to aggro onto — the only way this guard ever attacks
        // anyone in this test is by fighting back, same convention CivilianNpcTests'
        // HunterCivilian_FightsBackWhenAttackedWhilePatrolling uses. Placed close to the player's own
        // spawn (rather than at Post/(0,0,0), far away) so the player's own attack doesn't need a long
        // approach first — matching that same precedent's own "within attack range of the player's spawn"
        // placement.
        var guard = bundle.Npcs.Spawn(GuardTemplate(aggroRadius: 0), PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 });

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Loop.AdvanceTicks(10); // let the guard settle at its post and start scanning

        // Guard reads as an ordinary friendly NPC — force is required to land a hit on it, same rule as a
        // working Civilian/Merchant (NpcParams.AttackableWithForce).
        await bundle.Combat.HandleAttackStartAsync(1, guard.Id, force: true);
        bundle.Loop.AdvanceTicks(50); // player's cast lands on the guard -> GuardBehavior.OnDamaged -> AttackBehavior(player)

        Assert.True(bundle.Combat.GetHp(1) < 100); // guard delegated to AttackBehavior(player) and hit back, rather than ignoring the hit
    }

    /// <summary>A Guard reads as an ordinary friendly NPC — a plain attack attempt (no force) never lands, same gate a working Civilian/Merchant already uses (NpcParams.AttackableWithForce).</summary>
    [Fact]
    public async Task AttackingAGuardWithoutForce_IsRejected()
    {
        using var bundle = TestServices.Build();
        var guard = bundle.Npcs.Spawn(GuardTemplate(aggroRadius: 0), PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 });

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Loop.AdvanceTicks(10);

        await bundle.Combat.HandleAttackStartAsync(1, guard.Id); // force: false (default)
        bundle.Loop.AdvanceTicks(50);

        Assert.Equal(guard.Template.Stats.Health, guard.Health.Hp); // never hit
    }

    /// <summary>Landing a force-attack on a Guard (re)Flags the attacker — FlagController's own Civilian-kind branch, shared with Guard, reacting to the landed hit.</summary>
    [Fact]
    public async Task ForceAttackingAGuard_FlagsTheAttacker()
    {
        using var bundle = TestServices.Build();
        var guard = bundle.Npcs.Spawn(GuardTemplate(aggroRadius: 0), PlayerController.DefaultSpawnPos with { Y = PlayerController.DefaultSpawnPos.Y + 40 });

        await bundle.Characters.AttachOrCreateAsync(1);
        bundle.Loop.AdvanceTicks(10);
        Assert.False(bundle.Entities.GetPlayer(1)!.Flag.IsFlagged);

        await bundle.Combat.HandleAttackStartAsync(1, guard.Id, force: true);
        bundle.Loop.AdvanceTicks(50); // cast resolves, hit lands, FlagController reacts to the same ActorDamaged event

        Assert.True(bundle.Entities.GetPlayer(1)!.Flag.IsFlagged);
    }

    /// <summary>
    /// After a fight ends (the target dies), the guard goes back to periodically scanning rather than
    /// getting stuck — proven by handing it a second, later-spawned target and confirming it engages that
    /// one too. Also confirms it settles back at its own post in between (see GuardBehavior.Enter's own
    /// doc comment on why every re-Enter walks back there first), not wherever the first fight left it.
    /// </summary>
    [Fact]
    public void ResumesScanningAfterAFightEnds()
    {
        using var bundle = TestServices.Build();
        var monsterA = bundle.Npcs.Spawn(KillableMonsterTemplate, Post with { X = 50 });
        var guard = bundle.Npcs.Spawn(GuardTemplate(), Post);

        bundle.Loop.AdvanceTicks(100); // kills monsterA
        Assert.Equal(0, monsterA.Health.Hp);

        bundle.Loop.AdvanceTicks(50); // fight's over — walks back to Post and resumes scanning
        Assert.Equal(Post, guard.Position);

        var monsterB = bundle.Npcs.Spawn(KillableMonsterTemplate, Post with { X = 50 });
        bundle.Loop.AdvanceTicks(100); // resumes scanning -> re-engages the new monster -> kills it too

        Assert.Equal(0, monsterB.Health.Hp);
    }

    /// <summary>
    /// The village-wide guard alarm (AggroController.OnVillagerDamaged, subscribed to ActorDamaged): damaging
    /// ANY non-Monster village NPC — not just a Guard itself — alerts every live, not-already-fighting Guard
    /// within AggroController.VillageAlarmRadius of the attack onto the attacker, but leaves a Guard farther
    /// away alone. Bounded rather than map-wide so a map with several settlements shares one
    /// shared MapId — an unconditional alert (this test's own contract before the radius existed) meant a
    /// single fight in one city pulled every gate guard in every city off their post; see BUGS.md's
    /// "Village-wide guard alarm has no per-city scope or distance cap" entry.
    /// </summary>
    [Fact]
    public void DamagingAVillageNpc_AlertsGuardsWithinTheAlarmRadius_ButNotFartherOnes()
    {
        using var bundle = TestServices.Build();
        var nearGuard = bundle.Npcs.Spawn(GuardTemplate(), Post);
        var farGuard = bundle.Npcs.Spawn(GuardTemplate(), Post with { X = 5000, Y = 5000 });
        var villager = bundle.Npcs.Spawn(VillagerTemplate(), Post with { X = 1000 });
        bundle.Loop.AdvanceTicks(10); // let both guards settle at their posts before the alert fires

        var attacker = SpawnAttacker(bundle, id: 1, villager.Position);
        CombatController.ApplyDamage(bundle.Events, villager, attacker, damage: 1, onDamaged: villager.Behavior.NotifyDamaged);

        Assert.True(nearGuard.Behavior.IsTargeting(attacker));
        Assert.False(farGuard.Behavior.IsFighting);
    }

    /// <summary>A Guard already mid-fight against a different attacker is left alone by the alarm (same "don't yank an already-fighting ally" rule PoiSpawnerController's own pack alert uses) — only the still-idle Guard gets delegated onto the new attacker.</summary>
    [Fact]
    public void AGuardAlreadyFighting_IsNotReAlertedOntoADifferentAttacker()
    {
        using var bundle = TestServices.Build();
        var busyGuard = bundle.Npcs.Spawn(GuardTemplate(), Post);
        var idleGuard = bundle.Npcs.Spawn(GuardTemplate(), Post with { X = 1500 });
        var villager = bundle.Npcs.Spawn(VillagerTemplate(), Post with { X = 1800 }); // within idleGuard's alarm radius
        bundle.Loop.AdvanceTicks(10);

        var originalAttacker = SpawnAttacker(bundle, id: 1, busyGuard.Position);
        var newAttacker = SpawnAttacker(bundle, id: 2, villager.Position);

        busyGuard.BehaviorCtx.Delegate(new AttackBehavior(originalAttacker));
        Assert.True(busyGuard.Behavior.IsFighting);

        CombatController.ApplyDamage(bundle.Events, villager, newAttacker, damage: 1, onDamaged: villager.Behavior.NotifyDamaged);

        Assert.True(idleGuard.Behavior.IsTargeting(newAttacker)); // alerted
        Assert.True(busyGuard.Behavior.IsTargeting(originalAttacker)); // untouched by the alert
    }

    /// <summary>A Guard on a different map from the damaged villager never hears the alarm — AggroController.OnVillagerDamaged filters allies down to the target's own MapId.</summary>
    [Fact]
    public void AGuardOnADifferentMap_IsNotAlerted()
    {
        using var bundle = TestServices.Build();
        var sameMapGuard = bundle.Npcs.Spawn(GuardTemplate(), Post);
        var otherMapGuard = bundle.Npcs.Spawn(GuardTemplate(), Post, mapId: "other_test_map");
        var villager = bundle.Npcs.Spawn(VillagerTemplate(), Post with { X = 1000 }); // same (default) map as sameMapGuard, within its alarm radius
        bundle.Loop.AdvanceTicks(10);

        var attacker = SpawnAttacker(bundle, id: 1, villager.Position);
        CombatController.ApplyDamage(bundle.Events, villager, attacker, damage: 1, onDamaged: villager.Behavior.NotifyDamaged);

        Assert.True(sameMapGuard.Behavior.IsTargeting(attacker));
        Assert.False(otherMapGuard.Behavior.IsFighting);
    }
}
