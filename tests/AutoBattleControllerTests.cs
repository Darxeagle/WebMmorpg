using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;
using static AutoBattleTestKit;

/// <summary>
/// Covers the server-side Auto-battle driver (<see cref="AutoBattleController"/>) and the pieces it was built
/// from: target selection (nearest valid monster in the seek radius, retaliation first, sticky target, leash),
/// the fight itself (engage, kill → retarget, loot/exp, the skill rotation), the manual-input pause
/// (<see cref="AutoBattleController.NoteManualAction"/> — the call <c>WebSocketHandler</c> makes before
/// dispatching a movement/action packet), the stop conditions (death, map change, despawn, explicit off), the
/// toggle's idempotency and its wire shape (<see cref="PacketFactory.BuildAutoBattlePacket(bool, string, string, int?, System.Collections.Generic.IReadOnlyList{int}?, long?)"/>),
/// plus the three read-only accessors it added to existing controllers. The packet PARSING in
/// <c>WebSocketHandler</c> has no test harness (nothing in this repo drives a real socket); everything behind it —
/// the service calls those packets turn into — is exercised here exactly as the handler would issue them.
///
/// Everything runs on the manual game loop, so all time is ticks (33 ms each): the driver ticks every 8 ticks
/// (250 ms), the movement hold lasts <c>ToTicks(1500)</c> = 46, the action hold 8. Monsters are stationary
/// (<c>MovementSpeed</c> 0 — which Auto-battle explicitly targets too), harmless (<c>AttackDamage</c> 0) and
/// tough (huge HP) unless a test needs a kill; they sit inside melee range (60) of the player unless a test is
/// about distance, so no test depends on wall-clock walking. The player always fights on private maps
/// (<see cref="Open"/>/<see cref="Walled"/>/<see cref="Other"/>) so the real hearthfield geometry never
/// matters — hence the "MapData tests" collection (<see cref="MapDataTestCollection"/>).
/// </summary>
[Collection("MapData tests")]
public class AutoBattleControllerTests
{
    private const string Open = "test_ab_open";
    private const string Walled = "test_ab_walled";
    private const string Other = "test_ab_other";

    private const int HeroicStrike = 1;
    private const int WhirlwindSlash = 2;
    private const int Charge = 3;
    private const int RallyingCry = 4;
    private const int Fireball = 6;
    private const int FrostNova = 7;
    private const int Blink = 10;

    private static readonly Position Home = P(2000, 2000);

    public AutoBattleControllerTests()
    {
        LoadMaps("webrpg_test_maps_auto_battle",
            (Open, "[3000,3000]", ""),
            (Other, "[500,500]", ""),
            // A thin wall (obstacles layer: what HasLineOfSight reads) between Home (2000,2000) and (2040,2000).
            (Walled, "[1500,1500]", """,{"type":"Feature","properties":{"layer":"obstacles"},"geometry":{"type":"Polygon","coordinates":[[[2020,1900],[2030,1900],[2030,2100],[2020,2100],[2020,1900]]]}}"""));
    }

    // ── fixtures (the shared ones — maps, Mob/Spawn, tick helpers — live in AutoBattleTestKit) ──────────

    /// <summary>Fixed 10 damage per player hit, so hp deltas show exactly how many swings landed.</summary>
    private static CombatConfig Dmg10() => new() { MinDamage = 10, MaxDamage = 10 };

    private static TestServiceBundle Build(AutoBattleConfig config = null) =>
        TestServices.Build(combatConfig: Dmg10(), autoBattleConfig: config);

    /// <summary>A bare player (LESSONS: Battle bound to the SAME HealthState) with 100 hp / mp on a private map.</summary>
    private static PlayerActor MakePlayer(TestServiceBundle bundle, int id, Position pos, string mapId = Open, int mp = 100)
    {
        var health = new HealthState { Hp = 100, MaxHp = 100 };
        var player = new PlayerActor
        {
            Id = id, CharacterId = id, Name = "Ab" + id, Type = EntityType.player, MapId = mapId, MovementSpeed = 100,
            Movement = new MovementState { Pos = pos }, Health = health,
            Battle = new RpgUnitModel(new Stats { Health = 100 }, health),
            Mana = new ManaState { Mp = mp, MaxMp = 100 },
        };
        bundle.Entities.AddPlayer(player);
        return player;
    }

    private static NpcTemplate Mob(int id, int hp = 100000, int speed = 0, LootEntry[] loot = null) => AutoBattleTestKit.Mob(Open, id, hp, speed, loot);

    private static List<AutoBattleChanged> Statuses(TestServiceBundle bundle)
    {
        var list = new List<AutoBattleChanged>();
        bundle.Events.Subscribe<AutoBattleChanged>(e => list.Add(e));
        return list;
    }

    private static void Enable(TestServiceBundle bundle, PlayerActor player, params int[] skills)
    {
        bundle.AutoBattle.Enable(player, skills);
        Assert.True(player.AutoBattle.Enabled);
    }

    /// <summary>What WebSocketHandler does for AttackStart: the pre-dispatch hook first, then the packet's own cancels, then the command.</summary>
    private static async Task ManualAttack(TestServiceBundle bundle, int characterId, int targetId)
    {
        bundle.AutoBattleSvc.NoteManualAction(characterId, ManualActionKind.Action);
        bundle.Gather.CancelGather(characterId);
        bundle.Skills.CancelCast(characterId);
        await bundle.Combat.HandleAttackStartAsync(characterId, targetId);
    }

    /// <summary>What WebSocketHandler does for CastSkillStart: hook, then CancelAttack + CancelGather, then the command.</summary>
    private static async Task ManualCast(TestServiceBundle bundle, int characterId, int skillId, int? targetId)
    {
        bundle.AutoBattleSvc.NoteManualAction(characterId, ManualActionKind.Action);
        bundle.Combat.CancelAttack(characterId);
        bundle.Gather.CancelGather(characterId);
        await bundle.Skills.HandleCastStartAsync(characterId, skillId, targetId, null);
    }

    // ── target selection ────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void NearestValidMonsterWithinSeekRadius_IsEngaged_AndTheStatusSaysSo()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2450, 2000));          // 450 px
        var nearest = Spawn(bundle, Mob(9102), P(2000, 2200)); // 200 px
        Spawn(bundle, Mob(9103), P(1700, 2000));          // 300 px
        var statuses = Statuses(bundle);

        Enable(bundle, player);
        Ticks(bundle, 3);

        Assert.Equal(nearest.Id, player.AutoBattle.TargetId);
        Assert.True(Casting(bundle, player));
        Assert.True(player.AutoBattle.OwnsCast);
        var fighting = statuses.Last();
        Assert.True(fighting.Enabled);
        Assert.Equal("fighting", fighting.Status);
        Assert.Equal(nearest.Id, fighting.TargetId);
    }

    [Fact]
    public void SeekRadius_IsMeasuredFromTheAnchor_AndIsInclusiveOfWhatIsInside()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var outside = Spawn(bundle, Mob(9101), P(2520, 2000)); // 520 px: beyond the 500 px radius
        Enable(bundle, player);

        Ticks(bundle, 20);
        Assert.Null(player.AutoBattle.TargetId); // nothing in reach
        Assert.False(Casting(bundle, player));
        Assert.Equal(outside.Health.MaxHp, outside.Health.Hp);

        var inside = Spawn(bundle, Mob(9102), P(2480, 2000)); // 480 px
        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == inside.Id, 30));
    }

    [Theory]
    [InlineData(NpcKind.Civilian)]  // with a Job: force-attackable by hand, still never an Auto-battle target
    [InlineData(NpcKind.Merchant)]
    [InlineData(NpcKind.Guard)]
    public void NonMonsterNpcs_AreNeverTargets(NpcKind kind)
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var template = new NpcTemplate(TemplateId: 9150 + (int)kind, Name: "AbPeaceful" + kind, LocationMapId: Open,
            Stats: new Stats { Health = 1000 },
            Params: new NpcParams(Kind: kind, Job: kind == NpcKind.Civilian ? new JobParams(JobType.Hunter) : null));
        var npc = Spawn(bundle, template, P(2040, 2000));
        Assert.True(template.Params.AttackableWithForce(true)); // sanity: a forced hand-attack could hit it

        Enable(bundle, player);
        Ticks(bundle, 40);

        Assert.Null(player.AutoBattle.TargetId);
        Assert.False(Casting(bundle, player));
        Assert.Equal(npc.Health.MaxHp, npc.Health.Hp);
        Assert.Equal("seeking", player.AutoBattle.PublishedStatus);
    }

    [Fact]
    public void OtherPlayers_EvenFlaggedOnes_AreNeverTargets()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var rival = MakePlayer(bundle, 2, P(2040, 2000));
        rival.Flag.IsFlagged = true;
        rival.Flag.IsPk = true;

        Enable(bundle, player);
        Ticks(bundle, 40);

        Assert.Null(player.AutoBattle.TargetId);
        Assert.False(Casting(bundle, player));
        Assert.Equal(100, rival.Health.Hp);
    }

    [Fact]
    public void DeadMonsters_AreSkipped_AndTheLiveOneBehindThemIsEngaged()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var corpse = Spawn(bundle, Mob(9101), P(2030, 2000));
        corpse.Health.Hp = 0; // dead but (as a bare fixture) still in the grid
        var alive = Spawn(bundle, Mob(9102), P(2300, 2000));

        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == alive.Id, 20));
    }

    [Theory]
    [InlineData(0)]   // a stationary "prop" monster
    [InlineData(60)]  // an ordinary mover
    public void StationaryPropsAndMoversAlike_AreValidTargets(int speed)
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var template = Mob(9101, speed: speed);
        var monster = Spawn(bundle, template, P(2040, 2000));
        Assert.Equal(speed, template.EffectiveStats.MovementSpeed);

        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => monster.Health.Hp < monster.Health.MaxHp, 60)); // actually gets hit
        Assert.Equal(monster.Id, player.AutoBattle.TargetId);
    }

    [Fact]
    public void StickyTarget_IsKeptEvenWhenAnotherMonsterBecomesNearer()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var first = Spawn(bundle, Mob(9101), P(2200, 2000));
        var second = Spawn(bundle, Mob(9102), P(2350, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.Equal(first.Id, player.AutoBattle.TargetId);

        second.Movement.Pos = P(2060, 2000); // now clearly nearer to the anchor than `first`
        bundle.Grid.Update(second, second.Position);
        Ticks(bundle, 80);

        Assert.Equal(first.Id, player.AutoBattle.TargetId);
        Assert.Equal(second.Health.MaxHp, second.Health.Hp);
    }

    [Fact]
    public void EquidistantMonsters_DoNotFlipFlop()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2040, 2000));
        Spawn(bundle, Mob(9102), P(1960, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        var chosen = player.AutoBattle.TargetId;
        Assert.NotNull(chosen);

        for (var i = 0; i < 12; i++)
        {
            Ticks(bundle, 8);
            Assert.Equal(chosen, player.AutoBattle.TargetId);
        }
    }

    [Fact]
    public void Retaliation_AMonsterAlreadyAttackingThePlayer_BeatsANearerIdleOne()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var idleNear = Spawn(bundle, Mob(9101), P(2100, 2000));
        var attacker = Spawn(bundle, Mob(9102), P(2300, 2000));
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);
        Assert.Equal(player.Id, attacker.Aggro.Target?.Id);

        Enable(bundle, player);
        Ticks(bundle, 3);

        Assert.Equal(attacker.Id, player.AutoBattle.TargetId);
        Assert.NotEqual(idleNear.Id, player.AutoBattle.TargetId);
    }

    [Fact]
    public void Retaliation_IsBoundedByTheLeash()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var idleNear = Spawn(bundle, Mob(9101), P(2100, 2000));
        var farAttacker = Spawn(bundle, Mob(9102), P(2700, 2000)); // 700 px: a ranged monster plinking from outside the leash
        farAttacker.Behavior.SetBehavior(new AttackBehavior(player), farAttacker.BehaviorCtx);

        Enable(bundle, player);
        Ticks(bundle, 3);

        Assert.Equal(idleNear.Id, player.AutoBattle.TargetId);
    }

    // ── fighting ────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Kill_RetargetsWithinTicks_CreditsLootToTheBag_AndGrantsExp()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var potion = HearthData.Item("Health Potion").TemplateId;
        var loot = new[] { new LootEntry(TemplateId: potion, Chance: 1.0) }; // one Health Potion per kill
        var a = Spawn(bundle, Mob(9101, hp: 10, loot: loot), P(2040, 2000)); // one 10-damage hit kills
        var b = Spawn(bundle, Mob(9102, hp: 10, loot: loot), P(1960, 2000));
        var expEvents = new List<PlayerExpChanged>();
        bundle.Events.Subscribe<PlayerExpChanged>(expEvents.Add);
        var killTicks = new Dictionary<int, long>();
        bundle.Events.Subscribe<ActorDamaged>(e => { if (e.TargetDied && e.Attacker?.Id == 1) killTicks[e.Target.Id] = Now(bundle); });

        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => killTicks.Count == 1, 80));
        var firstDeadId = killTicks.Keys.Single();
        var survivor = firstDeadId == a.Id ? b : a;
        var killTick = killTicks[firstDeadId];
        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == survivor.Id, 10));
        Assert.True(Now(bundle) <= killTick + 2, $"re-targeted at tick {Now(bundle)}, kill was at {killTick}"); // the kill nudges the driver: no dead 250 ms gap

        Assert.True(RunUntil(bundle, () => killTicks.Count == 2, 150));
        Assert.Equal(2, bundle.Inventory.GetItems(1).Where(i => i.TemplateId == potion).Sum(i => i.Count)); // both drops landed straight in the killer's bag
        Assert.Equal(2, expEvents.Count);
        Assert.True(player.Exp > 0 || player.Level > 1);

        Ticks(bundle, 20);
        Assert.Null(player.AutoBattle.TargetId); // nothing left
        Assert.Equal("seeking", player.AutoBattle.PublishedStatus);
        Assert.False(Casting(bundle, player));
    }

    [Fact]
    public void TargetPulledBeyondTheLeash_CancelsOurCast_AndIsBlacklistedForAWhile()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2200, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.Equal(monster.Id, player.AutoBattle.TargetId);
        Assert.True(Casting(bundle, player));

        monster.Movement.Pos = P(2900, 2000); // 900 px from the anchor
        bundle.Grid.Update(monster, monster.Position);
        Ticks(bundle, 9); // one driver tick

        Assert.False(Casting(bundle, player));
        Assert.False(player.AutoBattle.OwnsCast);
        Assert.Null(player.AutoBattle.TargetId);
        Assert.True(player.AutoBattle.Blacklist.ContainsKey(monster.Id));

        // Brought back into reach it is still ignored until the blacklist lapses (3 s = 91 ticks), then fought again.
        monster.Movement.Pos = P(2200, 2000);
        bundle.Grid.Update(monster, monster.Position);
        Ticks(bundle, 40);
        Assert.Null(player.AutoBattle.TargetId);
        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == monster.Id, 120));
    }

    [Fact]
    public void PlayerStrayingBeyondTheLeash_GivesUpTheTarget_AndTheHuntContinuesFromWhereTheyStand()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var first = Spawn(bundle, Mob(9101), P(2040, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.Equal(first.Id, player.AutoBattle.TargetId);

        // Knock the pair 700 px away (a kiting monster dragged the fight off), and put a fresh monster there.
        player.Movement.Pos = P(2700, 2000);
        bundle.Grid.Update(player, player.Position);
        first.Movement.Pos = P(2740, 2000);
        bundle.Grid.Update(first, first.Position);
        var fresh = Spawn(bundle, Mob(9102), P(2780, 2000));
        Ticks(bundle, 9);

        Assert.True(player.AutoBattle.Blacklist.ContainsKey(first.Id));
        Assert.Equal(P(2700, 2000), player.AutoBattle.Anchor); // re-anchored, not stuck engaging-and-dropping everything around the old anchor
        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == fresh.Id, 30));
    }

    [Fact]
    public void FailedEngages_BlacklistTheTarget_AfterThreeStrikes_AndTheDriverMovesOn()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home, Walled);
        var blocked = Spawn(bundle, Mob(9101), P(2040, 2000), Walled); // 40 px away but behind the wall: no line of sight
        var reachable = Spawn(bundle, Mob(9102), P(1950, 2000), Walled);
        var noLos = new List<CastInterrupted>();
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == 1 && e.Reason == "no_los") noLos.Add(e); });

        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => player.AutoBattle.Blacklist.ContainsKey(blocked.Id), 60));
        Assert.Equal(3, noLos.Count); // exactly three failed engages, then it stops trying
        Assert.Equal(blocked.Health.MaxHp, blocked.Health.Hp);

        // ...and the reachable monster gets the attention instead of the driver retrying the blocked one forever.
        Assert.True(RunUntil(bundle, () => reachable.Health.Hp < reachable.Health.MaxHp, 80));
        Assert.Equal(reachable.Id, player.AutoBattle.TargetId);
        Assert.Equal(blocked.Health.MaxHp, blocked.Health.Hp);
        Assert.Equal(3, noLos.Count);
    }

    [Fact]
    public void AttackStop_FromTheClient_IsHealedWithinOneDriverTick_WithoutCountingAsAManualAction()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2040, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));
        var statuses = Statuses(bundle);

        bundle.Combat.CancelAttack(1); // exactly what the AttackStop packet does (it is NOT a hooked packet)
        Assert.False(Casting(bundle, player));

        Ticks(bundle, 9); // one driver tick
        Assert.True(Casting(bundle, player));
        Assert.True(player.AutoBattle.OwnsCast);
        Assert.Equal(monster.Id, player.AutoBattle.TargetId);
        Assert.Empty(statuses); // no status flap, no pause
        Assert.False(player.AutoBattle.Blacklist.ContainsKey(monster.Id));
    }

    // ── skill rotation ──────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Rotation_CastsMarkedSkillsInSlotOrder_RespectsCooldowns_AndNeverTripsACooldownRejection()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var cast = new List<string>();
        bundle.Events.Subscribe<CastResolved>(e => { if (e.Caster.Id == 1 && e.CastTemplate.Params.CastShape != CastShape.AutoAttack) cast.Add(e.CastTemplate.SkillId); });
        var cooldownRejections = new List<CastInterrupted>();
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == 1 && e.Reason == "cooldown" && e.CastTemplate.Params.CastShape != CastShape.AutoAttack) cooldownRejections.Add(e); });
        var started = new List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) started.Add(e); });

        Enable(bundle, player, HeroicStrike, RallyingCry);
        Ticks(bundle, 400); // ~13 s: heroic_strike (3 s cooldown) recurs, rallying_cry (20 s) fires once

        Assert.Equal(new[] { "heroic_strike", "rallying_cry" }, cast.Take(2));
        Assert.Empty(cooldownRejections);
        Assert.InRange(cast.Count(s => s == "heroic_strike"), 4, 5);
        Assert.Equal(1, cast.Count(s => s == "rallying_cry"));
        var rally = started.Single(s => s.CastTemplate.TemplateId == RallyingCry);
        Assert.Null(rally.TargetActor); // a self cast needs no target...
        Assert.Null(rally.Pos);
        Assert.Equal(monster.Id, started.First(s => s.CastTemplate.TemplateId == HeroicStrike).TargetActor.Id); // ...a targeted one aims at it
        Assert.True(monster.Health.Hp < monster.Health.MaxHp - 40); // and the swing keeps landing in between
    }

    [Fact]
    public void Rotation_WithoutEnoughMana_SkipsTheSkill_AndLeavesTheSwingIntact()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home, mp: 5); // fireball costs 20
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var interrupted = new List<CastInterrupted>();
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == 1) interrupted.Add(e); });
        var fireballs = 0;
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.TemplateId == Fireball) fireballs++; });

        Enable(bundle, player, Fireball);
        Ticks(bundle, 130);

        Assert.Equal(0, fireballs);
        Assert.DoesNotContain(interrupted, e => e.Reason == "no_mana" || e.Reason == "cancelled"); // the swing was never cancelled for a doomed cast
        Assert.Equal(5, player.Mana.Mp);
        Assert.True(monster.Health.Hp <= monster.Health.MaxHp - 30); // three+ swings landed
    }

    [Fact]
    public void Rotation_GroundSkill_IsCastAtTheTargetsPosition()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2045, 2000));
        CastStarted nova = null;
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.TemplateId == FrostNova) nova ??= e; });

        Enable(bundle, player, FrostNova);
        Ticks(bundle, 20);

        Assert.NotNull(nova);
        Assert.Equal(monster.Position, nova.Pos);
        Assert.Null(nova.TargetActor);
    }

    [Fact]
    public void Rotation_SelfAoe_IsCastOnlyWhenTheTargetIsWithinItsRadius()
    {
        // whirlwind_slash: SelfAoe, radius 120.
        using var far = Build();
        var farPlayer = MakePlayer(far, 1, Home);
        Spawn(far, Mob(9101), P(2300, 2000)); // 300 px: the player is still walking up to it
        var farCasts = 0;
        far.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.TemplateId == WhirlwindSlash) farCasts++; });
        Enable(far, farPlayer, WhirlwindSlash);
        Ticks(far, 40);
        Assert.Equal(0, farCasts);
        Assert.True(Casting(far, farPlayer) || farPlayer.Movement.IsMoving); // it is fighting, just not with the AoE

        using var near = Build();
        var nearPlayer = MakePlayer(near, 1, Home);
        Spawn(near, Mob(9101), P(2100, 2000)); // 100 px: inside the radius although outside melee range
        var nearCasts = 0;
        near.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1 && e.CastTemplate.TemplateId == WhirlwindSlash) nearCasts++; });
        Enable(near, nearPlayer, WhirlwindSlash);
        Ticks(near, 40);
        Assert.Equal(1, nearCasts);
    }

    [Fact]
    public void Rotation_AcceptsWhatTheCatalogKnows_DedupesIgnoresUnknownIds_AndAppliesNoClassFilter()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var statuses = Statuses(bundle);

        // fireball/blink are Mage skills, heroic_strike/charge Warrior skills, 999999 does not exist, 6 and 1 repeat.
        bundle.AutoBattle.Enable(player, new[] { Fireball, Fireball, 999999, HeroicStrike, Blink, Charge, HeroicStrike, -4 }, new AutoBattleReply(77));

        Assert.Equal(new[] { Fireball, HeroicStrike, Blink, Charge }, statuses.Single().Skills);
        Assert.Equal(new[] { Fireball, HeroicStrike, Blink, Charge }, player.AutoBattle.SkillIds);

        bundle.AutoBattle.Enable(player, Array.Empty<int>(), new AutoBattleReply(78)); // empty = basic attack only
        Assert.Empty(statuses.Last().Skills);
        bundle.AutoBattle.Enable(player, new[] { Blink }, new AutoBattleReply(79));
        bundle.AutoBattle.Enable(player, null, new AutoBattleReply(80)); // omitted = keep
        Assert.Equal(new[] { Blink }, statuses.Last().Skills);
    }

    [Fact]
    public async Task Rotation_AHandCastSkillDuringTheFight_IsFollowedByTheAutoAttackResuming()
    {
        // The BUGS.md scenario (a hotbar skill permanently ends a player's auto-attack — see the skipped
        // AutoAttackNotResumedAfterSkillCastTests) must not bite a character the driver is playing.
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var autoHits = 0;
        bundle.Events.Subscribe<CastResolved>(e => { if (e.Caster.Id == 1 && e.CastTemplate.SkillId == "auto_attack_melee") autoHits++; });
        var heroic = 0;
        bundle.Events.Subscribe<CastResolved>(e => { if (e.Caster.Id == 1 && e.CastTemplate.TemplateId == HeroicStrike) heroic++; });

        Enable(bundle, player);
        Assert.True(RunUntil(bundle, () => autoHits >= 1, 60));
        var before = autoHits;

        await ManualCast(bundle, 1, HeroicStrike, monster.Id);
        Assert.Equal(1, heroic);

        Assert.True(RunUntil(bundle, () => autoHits > before, 200), "the auto-attack never resumed after the hand-cast skill");
        Assert.True(player.AutoBattle.OwnsCast);
    }

    // ── manual input ────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void MoveHold_PausesImmediately_AndResumesAtTheExactTick_ReTakingTheAnchor()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2040, 2000));
        var statuses = Statuses(bundle);
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));

        var noted = Now(bundle);
        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Move);

        var resumeAt = noted + TickMath.ToTicks(1500, 33);
        Assert.Equal(resumeAt, player.AutoBattle.ResumeAtTick);
        Assert.False(Casting(bundle, player));          // the cast the driver owned is gone at once...
        Assert.False(player.AutoBattle.OwnsCast);
        var pause = statuses.Last();
        Assert.Equal("paused", pause.Status);            // ...and the owner is told right away, not up to a tick later
        Assert.Equal("moving", pause.Reason);

        // The player walks off (we just teleport the actor) while the hold lasts.
        player.Movement.Pos = P(2080, 2000);
        bundle.Grid.Update(player, player.Position);
        while (Now(bundle) < resumeAt - 1)
        {
            Ticks(bundle, 1);
            Assert.False(Casting(bundle, player), $"driver acted at tick {Now(bundle)}, before the hold lapsed at {resumeAt}");
        }

        Assert.True(RunUntil(bundle, () => Casting(bundle, player), 10));
        Assert.InRange(Now(bundle), resumeAt, resumeAt + 8); // the first driver tick at/after the hold
        Assert.Equal(P(2080, 2000), player.AutoBattle.Anchor);
        Assert.Equal("fighting", player.AutoBattle.PublishedStatus);
        Assert.Equal(monster.Id, player.AutoBattle.TargetId);
    }

    [Fact]
    public void MoveHold_EachKeepaliveReArmsIt()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2040, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        var hold = (int)TickMath.ToTicks(1500, 33);

        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Move);
        var first = player.AutoBattle.ResumeAtTick;
        Ticks(bundle, 30); // a held stick re-sends every ~400 ms (12 ticks): three keepalives
        for (var i = 0; i < 3; i++) { bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Move); Ticks(bundle, 12); }

        Assert.True(player.AutoBattle.ResumeAtTick > first + 30);
        Assert.Equal("paused", player.AutoBattle.PublishedStatus); // still held: 66 ticks after the first packet, well past its own 46
        Assert.False(Casting(bundle, player));
        Assert.Equal(Now(bundle) - 12 + hold, player.AutoBattle.ResumeAtTick);

        Assert.True(RunUntil(bundle, () => Casting(bundle, player), hold + 12));
    }

    [Fact]
    public void ActionHold_IsShort_AndSilentWhenNothingCameOfTheAction()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2040, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        var statuses = Statuses(bundle);

        var noted = Now(bundle);
        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Action); // e.g. an AttackStart the server then ignored (invalid target)
        Assert.Equal(noted + TickMath.ToTicks(250, 33), player.AutoBattle.ResumeAtTick);
        Assert.False(Casting(bundle, player));

        Assert.True(RunUntil(bundle, () => Casting(bundle, player), 30));
        Assert.Empty(statuses); // fighting -> (silent hold) -> fighting: no flapping status
    }

    [Fact]
    public void ManualActions_AreIgnoredWhileAutoBattleIsOff()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var statuses = Statuses(bundle);

        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Move);
        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Action);
        bundle.AutoBattleSvc.NoteManualAction(12345, ManualActionKind.Move); // a character with no actor at all

        Assert.Empty(statuses);
        Assert.Equal(0, player.AutoBattle.ResumeAtTick);
        Assert.False(player.AutoBattle.Enabled);
    }

    [Fact]
    public async Task AManualAttackFight_IsAdopted_TheDriverStaysOutAndResumesAfterwards()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var drivers = Spawn(bundle, Mob(9101), P(2030, 2000)); // nearer: the driver's own choice
        var manual = Spawn(bundle, Mob(9102, hp: 10), P(1950, 2000)); // the one the player clicks
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.Equal(drivers.Id, player.AutoBattle.TargetId);

        await ManualAttack(bundle, 1, manual.Id);

        Assert.False(player.AutoBattle.OwnsCast);
        Assert.True(Casting(bundle, player)); // the player's attack runs
        Assert.True(RunUntil(bundle, () => player.AutoBattle.PublishedStatus == "paused", 30));
        Assert.Equal("manual attack", player.AutoBattle.PublishedReason);

        // While the manual fight lasts the driver never touches it: the nearer monster is left alone.
        Assert.True(RunUntil(bundle, () => manual.Health.Hp <= 0, 120));
        Assert.Equal(drivers.Health.MaxHp, drivers.Health.Hp);

        // Afterwards the driver picks the hunt back up, from where the player now stands.
        Assert.True(RunUntil(bundle, () => drivers.Health.Hp < drivers.Health.MaxHp, 200));
        Assert.Equal(drivers.Id, player.AutoBattle.TargetId);
        Assert.True(player.AutoBattle.OwnsCast);
    }

    [Fact]
    public async Task AHandCastWithACastBar_IsAdoptedAsCasting()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);

        await ManualCast(bundle, 1, Fireball, monster.Id); // 1.2 s cast time

        Assert.True(Casting(bundle, player));
        Assert.True(RunUntil(bundle, () => player.AutoBattle.PublishedStatus == "paused", 30));
        Assert.Equal("casting", player.AutoBattle.PublishedReason);
        Assert.False(player.AutoBattle.OwnsCast);

        Assert.True(RunUntil(bundle, () => player.AutoBattle.PublishedStatus == "fighting" && player.AutoBattle.OwnsCast, 120));
    }

    [Fact]
    public void AnInteractionInProgress_PausesAsInteracting_AndLeavingItResumes()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var merchant = Spawn(bundle, new NpcTemplate(TemplateId: 9160, Name: "AbMerchant", LocationMapId: Open, Params: new NpcParams(Kind: NpcKind.Merchant), Stats: new Stats { Health = 100 }), P(2300, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));

        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Action); // what OpenShop/TalkToNpc/InteractNpc do first
        bundle.Interact.Start(player, merchant, (_, _) => { });             // ...then the approach starts; nothing cancels the swing by itself
        Assert.NotNull(bundle.Interact.ActiveIntentTarget(1));
        Assert.False(Casting(bundle, player)); // the hook took the swing away so it cannot fight the approach for the slot

        Assert.True(RunUntil(bundle, () => player.AutoBattle.PublishedStatus == "paused", 40));
        Assert.Equal("interacting", player.AutoBattle.PublishedReason);
        var hp = monster.Health.Hp;
        Ticks(bundle, 40);
        Assert.False(Casting(bundle, player));
        Assert.Equal(hp, monster.Health.Hp);

        bundle.Interact.Cancel(1);
        Assert.True(RunUntil(bundle, () => Casting(bundle, player), 40));
        Assert.Equal("fighting", player.AutoBattle.PublishedStatus);
    }

    [Fact]
    public void AGatherInProgress_PausesAsGathering()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2030, 2000));
        var tree = bundle.Resources.Place(new ResourceNodeTemplate(TemplateId: 9170, Name: "AbTree", GatherMs: 300, RespawnMs: 5000, YieldItemTemplateId: 1), P(2300, 2000), Open);
        Enable(bundle, player);
        Ticks(bundle, 3);

        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Action); // GatherStart
        bundle.Combat.CancelAttack(1);
        bundle.Skills.CancelCast(1);
        bundle.GatherCtl.TryStartGather(player, tree);

        Assert.True(RunUntil(bundle, () => player.AutoBattle.PublishedStatus == "paused", 40));
        Assert.Equal("gathering", player.AutoBattle.PublishedReason);
    }

    // ── termination ─────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void PlayerDeath_StopsWithDied_AndTheAttackDoesNotSurviveTheRespawn()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var statuses = Statuses(bundle);
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));

        CombatController.ApplyDamage(bundle.Events, player, monster, 1000); // lethal: PlayerController respawns at the map's Spawn point

        Assert.Equal(100, player.Health.Hp); // instant respawn
        Assert.Equal(P(3000, 3000), player.Position);
        Assert.False(player.AutoBattle.Enabled);
        var last = statuses.Last();
        Assert.False(last.Enabled);
        Assert.Equal("stopped", last.Status);
        Assert.Equal("died", last.Reason);
        Assert.False(Casting(bundle, player)); // without the cancel the swing would carry on across the respawn

        var starts = 0;
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) starts++; });
        Ticks(bundle, 100);
        Assert.Equal(0, starts);
        Assert.Equal(monster.Health.MaxHp, monster.Health.Hp);
    }

    private const int FindStopperItem = 9300001, PlainItem = 9300002;

    private static ItemDataOverlay FindItems() => new(
        new ItemTemplate(FindStopperItem, "Test Find Stopper", StopsAutoBattle: true),
        new ItemTemplate(PlainItem, "Test Plain Item"));

    [Fact]
    public void AFindThatTheItemDataSaysEndsTheFight_StopsTheDriverWithFound_AnyOtherItemDoesNot()
    {
        using var items = FindItems();
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2030, 2000));
        var statuses = Statuses(bundle);
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));

        bundle.InventoryCtl.AddItem(player, PlainItem, 1);
        Assert.True(player.AutoBattle.Enabled); // an ordinary item changes nothing

        bundle.InventoryCtl.AddItem(player, FindStopperItem, 1);

        Assert.False(player.AutoBattle.Enabled);
        var last = statuses.Last();
        Assert.Equal((false, "stopped", "found"), (last.Enabled, last.Status, last.Reason));
        Assert.False(Casting(bundle, player)); // the swing the driver owned is cancelled like on any stop
        Assert.Contains(player.Inventory.Items, i => i.TemplateId == FindStopperItem); // and the find is in the bag
    }

    [Fact]
    public void AFindWithAutoBattleOff_IsJustAnItem()
    {
        using var items = FindItems();
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var statuses = Statuses(bundle);

        bundle.InventoryCtl.AddItem(player, FindStopperItem, 1);

        Assert.Empty(statuses); // nothing to stop, nothing to say
    }

    [Fact]
    public void AMonsterThatDropsTheFind_EndsTheFightAtThatKill()
    {
        using var items = FindItems();
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9102, hp: 10, loot: new[] { new LootEntry(FindStopperItem, 1.0, 1, 1) }), P(2030, 2000));
        Spawn(bundle, Mob(9103, hp: 10), P(2040, 2000)); // more prey in reach: only the find stops the driver, not a lack of targets
        var statuses = Statuses(bundle);
        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => !player.AutoBattle.Enabled, 300));

        Assert.Equal("found", statuses.Last().Reason);
        Assert.Contains(player.Inventory.Items, i => i.TemplateId == FindStopperItem);
    }

    [Fact]
    public void ActorRemoval_CleansUpSilently_LeavingNoScheduleBehind()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(Casting(bundle, player));
        Assert.NotNull(player.AutoBattle.TickId);
        var statuses = Statuses(bundle);

        bundle.PlayerCtl.RemoveActor(1); // the socket-close path: publishes ActorDespawned for the player

        Assert.False(player.AutoBattle.Enabled);
        Assert.Null(player.AutoBattle.TickId);
        Assert.False(Casting(bundle, player));
        Assert.Empty(statuses); // nobody left to tell
        var starts = 0;
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) starts++; });
        Ticks(bundle, 100); // a leftover tick would throw or restart a swing here
        Assert.Equal(0, starts);
        Assert.Equal(monster.Health.MaxHp, monster.Health.Hp);
    }

    [Fact]
    public async Task ExplicitOff_CancelsAnOwnedAttack_ButNeverAForeignOne()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2030, 2000));
        var manual = Spawn(bundle, Mob(9102), P(1950, 2000));
        Enable(bundle, player);
        Ticks(bundle, 3);
        Assert.True(player.AutoBattle.OwnsCast);

        bundle.AutoBattle.Disable(player);
        Assert.False(Casting(bundle, player)); // ours: cancelled

        bundle.AutoBattle.Enable(player);
        Ticks(bundle, 3);
        await ManualAttack(bundle, 1, manual.Id);
        Ticks(bundle, 12);
        Assert.True(Casting(bundle, player));
        Assert.False(player.AutoBattle.OwnsCast);

        bundle.AutoBattle.Disable(player);
        Assert.True(Casting(bundle, player)); // the player's own fight is left alone
        Assert.True(bundle.SkillCtl.IsAutoAttacking(player));
    }

    [Fact]
    public void AnExceptionInATick_StopsTheDriverWithError_InsteadOfEndingTheChainSilently()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        Spawn(bundle, Mob(9101), P(2030, 2000));
        var statuses = Statuses(bundle);
        Enable(bundle, player);
        player.AutoBattle.Anchor = null; // corrupt the state: the next seek scan dereferences it

        Ticks(bundle, 3);

        Assert.False(player.AutoBattle.Enabled);
        Assert.Null(player.AutoBattle.TickId);
        Assert.Equal("error", statuses.Last().Reason);
    }

    // ── toggle ──────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Toggle_IsIdempotent_AndEveryRequestIsAnswered()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var statuses = Statuses(bundle);

        bundle.AutoBattle.Disable(player); // never enabled, no request behind it: harmless and silent
        Assert.Empty(statuses);

        bundle.AutoBattleSvc.SetAutoBattleAsync(1, false, null, ack: 5);     // redundant off, still answered
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, true, new[] { Fireball }, ack: 6);
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, true, new[] { HeroicStrike, Blink }, ack: 7); // redundant on = a rotation change
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, true, null, ack: 8);       // omitted skills keep the list
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, false, null, ack: 9);
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, false, null, ack: 10);     // and again
        bundle.AutoBattleSvc.SetAutoBattleAsync(1, true, null);               // no clientTime: answered without an ack

        Assert.Equal(7, statuses.Count);
        Assert.Equal(new long?[] { 5, 6, 7, 8, 9, 10, null }, statuses.Select(s => s.Ack).ToArray());
        Assert.Equal(new[] { false, true, true, true, false, false, true }, statuses.Select(s => s.Enabled).ToArray());
        Assert.Equal(new[] { "stopped", "seeking", "seeking", "seeking", "stopped", "stopped", "seeking" }, statuses.Select(s => s.Status).ToArray());
        Assert.Equal(new[] { HeroicStrike, Blink }, statuses[3].Skills);  // the kept list
        Assert.Equal(new[] { HeroicStrike, Blink }, statuses[4].Skills);  // an off answer still reports the list
        Assert.True(player.AutoBattle.Enabled);
        Assert.Equal(new[] { HeroicStrike, Blink }, player.AutoBattle.SkillIds);
    }

    [Fact]
    public void DeadPlayer_IsRefused_WithAnAnsweredStoppedStatus()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        player.Health.Hp = 0;
        var statuses = Statuses(bundle);

        bundle.AutoBattle.Enable(player, new[] { HeroicStrike });

        Assert.False(player.AutoBattle.Enabled);
        var answer = Assert.Single(statuses);
        Assert.False(answer.Enabled);
        Assert.Equal("stopped", answer.Status);
        Assert.Equal("dead", answer.Reason);
    }

    [Fact]
    public void AToggleForACharacterWithNoActor_NeverThrows()
    {
        using var bundle = Build();
        var statuses = Statuses(bundle);

        bundle.AutoBattleSvc.SetAutoBattleAsync(404, true, new[] { HeroicStrike }, ack: 1);
        bundle.AutoBattleSvc.SetAutoBattleAsync(404, false, null, ack: 2);

        Assert.Empty(statuses); // WebSocketHandler answers this case itself before it gets this far
    }

    [Fact]
    public void Status_IsPublishedOnChangeOnly_NeverPerTick()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var statuses = Statuses(bundle);

        Enable(bundle, player);
        Ticks(bundle, 100); // an empty field: seek, back off, seek, ...

        var only = Assert.Single(statuses); // just the toggle's own answer
        Assert.Equal("seeking", only.Status);

        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        Ticks(bundle, 300); // a long fight with nothing changing
        Assert.Equal(2, statuses.Count);
        Assert.Equal("fighting", statuses.Last().Status);
        Assert.Equal(monster.Id, statuses.Last().TargetId);
    }

    // ── no-hit watchdog ─────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void NoHitWatchdog_GivesUpOnAnUnreachableTarget_CancelsOurCast_AndBlacklistsItForAWhile()
    {
        using var bundle = Build(new AutoBattleConfig { NoHitTimeoutMs = 2000 }); // 61 ticks
        var player = MakePlayer(bundle, 1, Home);
        var unreachable = Spawn(bundle, Mob(9101), P(2300, 2000)); // 300 px away, melee range is 60: the player has to walk
        // Rooted for a minute: every MoveTo of the approach loop is refused, so the pursuit neither arrives nor fails — exactly
        // what a target behind water or a fence looks like to the driver (the leash and the engage-failure count never fire).
        bundle.Effects.ApplyBuffByDuration(player, unreachable, "root", 60000);
        Enable(bundle, player);

        Ticks(bundle, 30);
        Assert.Equal(unreachable.Id, player.AutoBattle.TargetId); // still pursuing, not yet given up
        Assert.True(Casting(bundle, player));
        Assert.False(player.AutoBattle.Blacklist.ContainsKey(unreachable.Id));

        var enabledAt = Now(bundle) - 30;
        Assert.True(RunUntil(bundle, () => player.AutoBattle.Blacklist.ContainsKey(unreachable.Id), 100));
        Assert.InRange(Now(bundle) - enabledAt, 61, 80); // measured from the engage (within a driver tick or two of it), not instantly
        Assert.False(Casting(bundle, player));            // the pursuit cast we owned is gone
        Assert.False(player.AutoBattle.OwnsCast);
        Assert.Null(player.AutoBattle.TargetId);
        Assert.Equal("seeking", player.AutoBattle.PublishedStatus);

        // Ignored while blacklisted (5 s = 152 ticks), fought (pursued) again afterwards.
        Ticks(bundle, 100);
        Assert.Null(player.AutoBattle.TargetId);
        Assert.True(RunUntil(bundle, () => player.AutoBattle.TargetId == unreachable.Id, 120));
    }

    [Fact]
    public void NoHitWatchdog_MovesOnToAReachableMonster_InsteadOfPursuingTheUnreachableOneForever()
    {
        using var bundle = Build(new AutoBattleConfig { NoHitTimeoutMs = 1000 });
        var player = MakePlayer(bundle, 1, Home);
        var unreachable = Spawn(bundle, Mob(9101), P(2200, 2000));
        bundle.Effects.ApplyBuffByDuration(player, unreachable, "root", 4000); // rooted for ~121 ticks, long enough to trip the watchdog
        Enable(bundle, player);

        Assert.True(RunUntil(bundle, () => player.AutoBattle.Blacklist.ContainsKey(unreachable.Id), 100));
        var reachable = Spawn(bundle, Mob(9102), P(2030, 2000)); // arrives within melee range (rooted players still fight what is next to them)
        Assert.True(RunUntil(bundle, () => reachable.Health.Hp < reachable.Health.MaxHp, 80));
        Assert.Equal(reachable.Id, player.AutoBattle.TargetId);
    }

    [Fact]
    public void NoHitWatchdog_IsRestartedByEveryLandedHit_SoALongFightNeverTripsIt()
    {
        using var bundle = Build(new AutoBattleConfig { NoHitTimeoutMs = 1500 }); // 46 ticks: longer than one swing (~24 ticks), far shorter than the fight
        var player = MakePlayer(bundle, 1, Home);
        var tough = Spawn(bundle, Mob(9101), P(2040, 2000));
        Enable(bundle, player);

        Ticks(bundle, 400); // ~13 s: many windows' worth

        Assert.Equal(tough.Id, player.AutoBattle.TargetId);
        Assert.False(player.AutoBattle.Blacklist.ContainsKey(tough.Id));
        Assert.True(tough.Health.Hp <= tough.Health.MaxHp - 100); // a dozen hits landed
    }

    [Fact]
    public void NoHitWatchdog_DoesNotCountTimeSpentPaused()
    {
        using var bundle = Build(new AutoBattleConfig { NoHitTimeoutMs = 1000 }); // 31 ticks
        var player = MakePlayer(bundle, 1, Home);
        var unreachable = Spawn(bundle, Mob(9101), P(2300, 2000));
        bundle.Effects.ApplyBuffByDuration(player, unreachable, "root", 60000);
        Enable(bundle, player);
        Ticks(bundle, 12);
        Assert.Equal(unreachable.Id, player.AutoBattle.TargetId); // engaged: the window is running

        bundle.AutoBattleSvc.NoteManualAction(1, ManualActionKind.Move); // the player steers for 1.5 s (46 ticks) — longer than the window
        Ticks(bundle, 44);
        Assert.Equal(unreachable.Id, player.AutoBattle.TargetId); // still held, nothing given up
        Assert.False(player.AutoBattle.Blacklist.ContainsKey(unreachable.Id));

        // The hold lapses; the window starts afresh instead of finding itself long expired.
        Ticks(bundle, 16);
        Assert.Equal(unreachable.Id, player.AutoBattle.TargetId);
        Assert.False(player.AutoBattle.Blacklist.ContainsKey(unreachable.Id));
        Assert.True(RunUntil(bundle, () => player.AutoBattle.Blacklist.ContainsKey(unreachable.Id), 60)); // ...and then it does run out
    }

    // ── wire shape ──────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public void Packet_HasTheDocumentedShape_WithOptionalFieldsOmittedNotNull()
    {
        static string Json(object packet) => JsonSerializer.Serialize(packet);

        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":true,"status":"seeking","reason":"","skills":[7,1],"ack":1760000000000}}""",
            Json(PacketFactory.BuildAutoBattlePacket(true, "seeking", "", null, new[] { 7, 1 }, 1760000000000)));
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":true,"status":"fighting","reason":"","targetId":-12}}""",
            Json(PacketFactory.BuildAutoBattlePacket(true, "fighting", "", -12)));
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":true,"status":"paused","reason":"manual attack"}}""",
            Json(PacketFactory.BuildAutoBattlePacket(true, "paused", "manual attack", null)));
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":false,"status":"stopped","reason":"died","skills":[]}}""",
            Json(PacketFactory.BuildAutoBattlePacket(false, "stopped", "died", null, Array.Empty<int>())));
    }

    [Fact]
    public void Packet_ForAnAttachingConnection_ReportsTheCurrentStateAndRotation()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);

        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":false,"status":"stopped","reason":"","skills":[]}}""",
            JsonSerializer.Serialize(PacketFactory.BuildAutoBattlePacket(player))); // a fresh character: explicitly OFF

        bundle.AutoBattle.Enable(player, new[] { HeroicStrike });
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":true,"status":"seeking","reason":"","skills":[1]}}""",
            JsonSerializer.Serialize(PacketFactory.BuildAutoBattlePacket(player)));
    }

    // ── accessors the driver added ──────────────────────────────────────────────────────────────────────

    [Fact]
    public void FindNearestTarget_ReturnsTheNearestMatch_NotTheFirstTheGridEnumerates()
    {
        using var bundle = Build();
        // Spread across grid cells in an order that makes "first enumerated" differ from "nearest".
        Spawn(bundle, Mob(9101), P(2400, 2300));
        Spawn(bundle, Mob(9102), P(1650, 2000));
        var nearest = Spawn(bundle, Mob(9103), P(2000, 2090));
        Spawn(bundle, Mob(9104), P(2200, 1800));
        var ignoredCloser = Spawn(bundle, Mob(9105), P(2010, 2010));

        var found = bundle.Aggro.FindNearestTarget(Open, Home, 500, e => e.Id != ignoredCloser.Id && e is NpcActor);
        Assert.Equal(nearest.Id, found.Id);

        Assert.Equal(ignoredCloser.Id, bundle.Aggro.FindNearestTarget(Open, Home, 500, e => e is NpcActor).Id);
        Assert.Null(bundle.Aggro.FindNearestTarget(Open, Home, 50, e => e.Id == nearest.Id)); // radius applies
        Assert.Null(bundle.Aggro.FindNearestTarget(Open, Home, 500, e => false));             // so does the predicate
        Assert.Null(bundle.Aggro.FindNearestTarget(Other, Home, 500, e => true));              // and the map
    }

    [Fact]
    public void CooldownReady_ReflectsTheReservedCooldown()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var monster = Spawn(bundle, Mob(9101), P(2030, 2000));
        var heroic = GameData.GetSkillCast(HeroicStrike);

        Assert.True(bundle.SkillCtl.CooldownReady(player, heroic));
        bundle.SkillCtl.StartCast(player, HeroicStrike, monster.Id, null);
        Assert.False(bundle.SkillCtl.CooldownReady(player, heroic));

        Ticks(bundle, (int)TickMath.ToTicks(3000, 33) - 1);
        Assert.False(bundle.SkillCtl.CooldownReady(player, heroic));
        Ticks(bundle, 1);
        Assert.True(bundle.SkillCtl.CooldownReady(player, heroic));
    }

    [Fact]
    public void ActiveIntentTarget_FollowsTheInteractionLifecycle()
    {
        using var bundle = Build();
        var player = MakePlayer(bundle, 1, Home);
        var merchant = Spawn(bundle, new NpcTemplate(TemplateId: 9160, Name: "AbMerchant", LocationMapId: Open, Params: new NpcParams(Kind: NpcKind.Merchant), Stats: new Stats { Health = 100 }), P(2300, 2000));

        Assert.Null(bundle.Interact.ActiveIntentTarget(1));

        bundle.Interact.Start(player, merchant, (_, _) => { }); // out of range: approaching
        Assert.Same(merchant, bundle.Interact.ActiveIntentTarget(1));
        Assert.Null(bundle.Interact.ActiveIntentTarget(2));

        bundle.Interact.Cancel(1);
        Assert.Null(bundle.Interact.ActiveIntentTarget(1));
    }
}
