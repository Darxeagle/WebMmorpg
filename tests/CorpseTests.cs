using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// The NPC life cycle <see cref="NpcLife"/>: a killed NPC is DEAD (hp 0, still in the world and the spatial grid, visible to clients, not a target,
/// effects in flight still move it) for <see cref="CorpseConfig.CorpseMs"/>, then DESPAWNED (out of the grid, <see cref="ActorDespawned"/> sent).
/// Respawn counts from the death but never happens while the corpse still lies there.
/// </summary>
public class CorpseTests
{
    private static readonly NpcTemplate Dummy = new(
        TemplateId: 9101, Name: "CorpseDummy",
        Stats: new Stats { Health = 100, AttackDamage = 1 });

    private static readonly CorpseConfig TenSeconds = new() { CorpseMs = 10000 };

    private static int Ticks(long ms) => (int)TickMath.ToTicks(ms, 33);

    private static NpcActor SpawnDummy(TestServiceBundle bundle, Position pos)
    {
        var npc = bundle.Npcs.Spawn(Dummy, pos);
        npc.Behavior.SetBehavior(null, npc.BehaviorCtx); // no wandering: only what the test does moves it
        return npc;
    }

    private static void Kill(TestServiceBundle bundle, NpcActor npc, IActor attacker = null) =>
        CombatController.ApplyDamage(bundle.Events, npc, attacker, npc.Health.MaxHp, npc.Behavior.NotifyDamaged);

    private static bool InGrid(TestServiceBundle bundle, NpcActor npc) =>
        bundle.Grid.GetNearby(npc.MapId, npc.Position).Any(e => e.Id == npc.Id);

    [Fact]
    public void Death_LeavesAnInWorldBody_ThatDespawnsAfterTheCorpseTime()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        var died = new List<ActorDied>();
        var despawned = new List<ActorDespawned>();
        bundle.Events.Subscribe<ActorDied>(died.Add);
        bundle.Events.Subscribe<ActorDespawned>(e => { if (e.Entity.Id == rat.Id) despawned.Add(e); });

        Kill(bundle, rat);

        Assert.Equal(NpcLife.Dead, rat.Life);
        Assert.True(rat.IsDead());
        Assert.Single(died);
        Assert.Empty(despawned);
        Assert.True(InGrid(bundle, rat));

        bundle.Loop.AdvanceTicks(Ticks(9900));
        Assert.Equal(NpcLife.Dead, rat.Life);
        Assert.True(InGrid(bundle, rat));
        Assert.Empty(despawned);

        bundle.Loop.AdvanceTicks(Ticks(300));
        Assert.Equal(NpcLife.Despawned, rat.Life);
        Assert.False(InGrid(bundle, rat));
        Assert.Single(despawned);
        Assert.True(rat.IsDead()); // hp stays 0 until the respawn
    }

    [Fact]
    public async Task ABodyIsInViewOfNearbyPlayers_AndItsSpawnPacketSaysHpZero()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var rat = bundle.Npcs.Spawn(Dummy, new Position(player.Position.X + 30, player.Position.Y, 0), player.MapId);
        rat.Behavior.SetBehavior(null, rat.BehaviorCtx);
        Kill(bundle, rat);

        Assert.Contains(bundle.Grid.GetNearby(player.MapId, player.Position), e => e.Id == rat.Id); // so a viewer arriving later is told about it
        var json = System.Text.Json.JsonSerializer.Serialize(PacketFactory.BuildSpawnPacket(rat));
        using var doc = System.Text.Json.JsonDocument.Parse(json);
        Assert.Equal("NpcSpawn", doc.RootElement.GetProperty("type").GetString());
        Assert.Equal(0, doc.RootElement.GetProperty("payload").GetProperty("hp").GetInt32()); // that is how a client that arrives late knows it is a body
    }

    [Fact]
    public async Task ABody_IsNotATarget_NobodyAggrosOntoItAndNoAttackStartsAgainstIt()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var rat = SpawnDummy(bundle, new Position(430, 300, 0));
        Kill(bundle, rat);

        Assert.False(SkillsController.IsValidEnemyTarget(player, rat));
        Assert.Null(bundle.Aggro.FindNearbyTarget(player.MapId, player.Position, 500, e => e.Type == EntityType.npc));
        Assert.Null(bundle.Aggro.FindNearestTarget(player.MapId, player.Position, 500, e => e.Type == EntityType.npc));

        await bundle.Combat.HandleAttackStartAsync(1, rat.Id);
        bundle.Loop.AdvanceTicks(Ticks(1500));
        Assert.True(rat.IsDead());
        Assert.False(bundle.SkillCtl.IsAutoAttacking(player));
    }

    [Fact]
    public void ASecondLethalHit_IsNotASecondDeath()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        var deaths = 0;
        var died = 0;
        bundle.Events.Subscribe<ActorDamaged>(e => { if (e.Target.Id == rat.Id && e.TargetDied) deaths++; });
        bundle.Events.Subscribe<ActorDied>(e => died++);

        Kill(bundle, rat);
        Kill(bundle, rat);
        CombatController.ReportDamage(bundle.Events, rat, null, 5);

        Assert.Equal(1, deaths);
        Assert.Equal(1, died);
    }

    [Fact]
    public void AKnockbackInFlight_IsNotCancelledByDeath_AndCarriesTheBodyToItsEnd()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        var stops = new List<ActorMoveStopped>();
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == rat.Id) stops.Add(e); });

        bundle.MovementCtl.KnockbackTimed(rat, new Position(300, 500, 0), 100, 100); // 100 units east at 100/s: a one second flight
        Assert.True(rat.Movement.IsMoving);
        bundle.Loop.AdvanceTicks(Ticks(300));

        Kill(bundle, rat);

        Assert.True(rat.Movement.IsMoving); // still flying
        Assert.True(InGrid(bundle, rat));
        bundle.Loop.AdvanceTicks(Ticks(900));
        Assert.False(rat.Movement.IsMoving);
        Assert.Equal(500, rat.Position.X);
        Assert.Equal(NpcLife.Dead, rat.Life);
        Assert.Single(stops); // the landing was announced to the clients
        Assert.False(rat.Battle.HasStatusEffect(StatusEffectKind.Stun));
    }

    [Fact]
    public void AKnockbackThatLandsOnAFreshBody_ShovesIt_ButNotOnceItHasDespawned()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        Kill(bundle, rat);

        bundle.MovementCtl.KnockbackTimed(rat, new Position(300, 500, 0), 100, 200); // the second effect of the very hit that killed it
        Assert.True(rat.Movement.IsMoving);
        bundle.Loop.AdvanceTicks(Ticks(700));
        Assert.Equal(500, rat.Position.X);

        bundle.Loop.AdvanceTicks(Ticks(10000));
        Assert.Equal(NpcLife.Despawned, rat.Life);
        var appeared = 0;
        bundle.Events.Subscribe<ActorBecameVisible>(e => { if (e.Entity.Id == rat.Id) appeared++; });
        bundle.MovementCtl.KnockbackTimed(rat, new Position(300, 500, 0), 100, 200);
        bundle.MovementCtl.Knockback(rat, new Position(300, 500, 0), 100);
        Assert.Equal(500, rat.Position.X);
        Assert.False(InGrid(bundle, rat));
        Assert.Equal(0, appeared);
    }

    [Fact]
    public void ABodyKilledMidWalk_StopsWhereItFell()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        var stops = new List<ActorMoveStopped>();
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == rat.Id) stops.Add(e); });

        bundle.MovementCtl.MoveTo(rat, new Position(700, 500, 0));
        bundle.Loop.AdvanceTicks(Ticks(1000));
        Assert.True(rat.Movement.IsMoving);

        Kill(bundle, rat);

        Assert.False(rat.Movement.IsMoving);
        Assert.Single(stops);
        var x = rat.Position.X;
        bundle.Loop.AdvanceTicks(Ticks(5000));
        Assert.Equal(x, rat.Position.X);
        Assert.Single(stops);
    }

    [Fact]
    public void ADashInFlight_IsNotCancelledByDeath_AndCarriesTheBodyToItsEnd()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));

        bundle.MovementCtl.ChargeTo(rat, new Position(500, 500, 0), 100); // a one second dash
        bundle.Loop.AdvanceTicks(Ticks(300));
        Kill(bundle, rat);

        Assert.True(rat.Movement.IsMoving);
        bundle.Loop.AdvanceTicks(Ticks(900));
        Assert.False(rat.Movement.IsMoving);
        Assert.Equal(500, rat.Position.X);
    }

    [Fact]
    public void ABody_CannotStartAWalkAFleeOrAStickLeg()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        Kill(bundle, rat);

        bundle.MovementCtl.MoveTo(rat, new Position(700, 500, 0));
        Assert.False(rat.Movement.IsMoving);
        bundle.MovementCtl.StartFleeFrom(rat, new Position(300, 500, 0));
        Assert.False(rat.Movement.IsMoving);
        bundle.MovementCtl.MoveInDirection(rat, 0);
        Assert.False(rat.Movement.IsMoving);
        bundle.Loop.AdvanceTicks(Ticks(2000));
        Assert.Equal(400, rat.Position.X);
    }

    [Fact]
    public void ARespawnThatComesDueWhileTheBodyLies_WaitsForTheCorpse()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));
        var respawned = 0;
        var despawned = 0;
        bundle.Events.Subscribe<ActorRespawned>(e => { if (e.Actor.Id == rat.Id) respawned++; });
        bundle.Events.Subscribe<ActorDespawned>(e => { if (e.Entity.Id == rat.Id) despawned++; });

        Kill(bundle, rat);
        bundle.Loop.AdvanceTicks(Ticks(3000));
        bundle.Npcs.Respawn(rat.Id); // e.g. a camp's 3 s reinforcement timer

        Assert.True(rat.IsDead());
        Assert.Equal(NpcLife.Dead, rat.Life);
        Assert.Equal(0, respawned);

        bundle.Loop.AdvanceTicks(Ticks(7100)); // the corpse time is over
        Assert.Equal(NpcLife.Alive, rat.Life);
        Assert.Equal(rat.Health.MaxHp, rat.Health.Hp);
        Assert.True(InGrid(bundle, rat));
        Assert.Equal(1, despawned); // the body was announced gone first
        Assert.Equal(1, respawned);
    }

    [Fact]
    public void TheDefaultRespawn_CountsFromTheDeath_AndComesAfterTheCorpse()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        var rat = SpawnDummy(bundle, new Position(400, 500, 0));

        Kill(bundle, rat);
        bundle.Loop.AdvanceTicks(Ticks(10500));
        Assert.Equal(NpcLife.Despawned, rat.Life);

        bundle.Loop.AdvanceTicks(Ticks(9000)); // 19.5 s since the death
        Assert.Equal(NpcLife.Despawned, rat.Life);

        bundle.Loop.AdvanceTicks(Ticks(1500)); // past the default 20 s
        Assert.Equal(NpcLife.Alive, rat.Life);
        Assert.True(InGrid(bundle, rat));
    }

    [Fact]
    public async Task KillCreditAndLoot_HappenOnceAtTheMoment_OfDeath_NotAtTheDespawn()
    {
        using var bundle = TestServices.Build(corpseConfig: TenSeconds);
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var template = new NpcTemplate(TemplateId: 9102, Name: "CorpseLooter", Stats: new Stats { Health = 10, AttackDamage = 1 }, Level: 1);
        var rat = bundle.Npcs.Spawn(template, new Position(430, 300, 0));
        var exp = 0;
        bundle.Events.Subscribe<PlayerExpChanged>(e => exp++);

        Kill(bundle, rat, player);
        var expAtDeath = exp;
        Kill(bundle, rat, player);
        bundle.Loop.AdvanceTicks(Ticks(11000));

        Assert.Equal(expAtDeath, exp);
    }
}
