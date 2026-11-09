using Xunit;

/// <summary>
/// Generic coverage for <see cref="AggroController"/>'s own two mechanics, independent of any specific
/// caller (<see cref="GuardBehavior"/>'s village alarm, <see cref="PoiSpawnerController"/>'s pack alert,
/// or a behavior's own scan loop) — those callers each have their own tests covering their specific wiring
/// (<c>GuardBehaviorTests</c>, <c>PoiSpawnerTests</c>); this file only exercises
/// <see cref="AggroController.FindNearbyTarget"/> and <see cref="AggroController.AlertAllies"/> directly.
/// </summary>
public class AggroControllerTests
{
    private static readonly Position Anchor = new(0, 0, 0);

    private static NpcTemplate PassiveTemplate(int templateId) => new(
        TemplateId: templateId, Name: "TestPassive",
        Stats: new Stats { Health = 100 },
        Params: new NpcParams(Kind: NpcKind.Civilian));

    [Fact]
    public void FindNearbyTarget_ReturnsTheFirstMatchWithinRadius()
    {
        using var bundle = TestServices.Build();
        var inRange = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 50 });
        bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 9999 }); // out of range — must not be picked

        var found = bundle.Aggro.FindNearbyTarget(inRange.MapId, Anchor, radius: 100, isValid: _ => true);

        Assert.NotNull(found);
        Assert.Equal(inRange.Id, found.Id);
    }

    [Fact]
    public void FindNearbyTarget_ReturnsNull_WhenNothingMatchesTheRadiusOrPredicate()
    {
        using var bundle = TestServices.Build();
        var npc = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 50 });

        Assert.Null(bundle.Aggro.FindNearbyTarget(npc.MapId, Anchor, radius: 10, isValid: _ => true)); // out of radius
        Assert.Null(bundle.Aggro.FindNearbyTarget(npc.MapId, Anchor, radius: 100, isValid: _ => false)); // fails predicate
    }

    [Fact]
    public void AlertAllies_SkipsTheSourceItself()
    {
        using var bundle = TestServices.Build();
        var source = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor);
        var attacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);

        bundle.Aggro.AlertAllies(new[] { source }, source, attacker);

        Assert.False(source.Behavior.IsFighting); // never delegated onto itself
    }

    [Fact]
    public void AlertAllies_SkipsAnAllyThatIsAlreadyAggroed()
    {
        using var bundle = TestServices.Build();
        var source = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor);
        var busyAlly = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 50 });
        var originalAttacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        var newAttacker = new PlayerActor { Id = 2, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(originalAttacker);
        bundle.Entities.AddPlayer(newAttacker);

        busyAlly.BehaviorCtx.Delegate(new AttackBehavior(originalAttacker));
        Assert.True(busyAlly.Aggro.IsAggroed);

        bundle.Aggro.AlertAllies(new[] { busyAlly }, source, newAttacker);

        Assert.True(busyAlly.Behavior.IsTargeting(originalAttacker)); // untouched, not overwritten onto newAttacker
    }

    [Fact]
    public void AlertAllies_SkipsAHarmlessAlly()
    {
        using var bundle = TestServices.Build();
        var source = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor);
        var harmless = bundle.Npcs.Spawn(HarmlessMonster(702), Anchor with { X = 50 });
        var attacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);

        bundle.Aggro.AlertAllies(new[] { harmless }, source, attacker);

        Assert.False(harmless.Behavior.IsFighting); // a pack alarm does not turn a harmless monster on
    }

    private static NpcTemplate HarmlessMonster(int templateId) => new(
        TemplateId: templateId, Name: "TestHarmless", Stats: new Stats { Health = 100, AttackDamage = 5, MovementSpeed = 60 },
        Params: new NpcParams(Wander: null, Harmless: true));

    private static PlayerActor Attacker(TestServiceBundle bundle)
    {
        var attacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);
        return attacker;
    }

    [Fact]
    public void AHarmlessMonster_HitByAPlayer_NeverFightsBack_AndStaysWhereItSpawned()
    {
        using var bundle = TestServices.Build();
        var attacker = Attacker(bundle);
        var harmless = bundle.Npcs.Spawn(HarmlessMonster(702), Anchor with { X = 30 });
        var ordinary = bundle.Npcs.Spawn(new NpcTemplate(TemplateId: 703, Name: "TestOrdinary", Stats: new Stats { Health = 100, AttackDamage = 5, MovementSpeed = 60 }), Anchor with { X = -30 });

        CombatController.ApplyDamage(bundle.Events, harmless, attacker, 1, onDamaged: harmless.Behavior.NotifyDamaged);
        CombatController.ApplyDamage(bundle.Events, ordinary, attacker, 1, onDamaged: ordinary.Behavior.NotifyDamaged);
        bundle.Loop.AdvanceTicks(60);

        Assert.True(ordinary.Behavior.IsFighting); // the control: any other monster answers a hit
        Assert.False(harmless.Behavior.IsFighting);
        Assert.False(harmless.Aggro.IsAggroed);
        Assert.Equal(Anchor with { X = 30 }, harmless.Position);
        Assert.Equal(100 - 1, harmless.Health.Hp); // it can still be hurt, and killed
    }

    [Fact]
    public void AHarmlessMonster_KeepsNoBehaviorAcrossARespawn()
    {
        using var bundle = TestServices.Build();
        var attacker = Attacker(bundle);
        var harmless = bundle.Npcs.Spawn(HarmlessMonster(702), Anchor with { X = 30 });

        CombatController.ApplyDamage(bundle.Events, harmless, attacker, 1000, onDamaged: harmless.Behavior.NotifyDamaged); // dies
        bundle.Npcs.RemoveCorpse(harmless.Id);
        bundle.Npcs.Respawn(harmless.Id);
        CombatController.ApplyDamage(bundle.Events, harmless, attacker, 1, onDamaged: harmless.Behavior.NotifyDamaged);
        bundle.Loop.AdvanceTicks(60);

        Assert.Equal(NpcLife.Alive, harmless.Life);
        Assert.False(harmless.Behavior.IsFighting);
        Assert.Equal(100, attacker.Health.Hp);
    }

    [Fact]
    public void AlertAllies_WithAFiniteRadius_SkipsAnAllyBeyondIt()
    {
        using var bundle = TestServices.Build();
        var source = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor);
        var farAlly = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 500 });
        var attacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);

        bundle.Aggro.AlertAllies(new[] { farAlly }, source, attacker, alertRadius: 100);

        Assert.False(farAlly.Behavior.IsFighting);
    }

    [Fact]
    public void AlertAllies_WithTheDefaultRadius_ReachesAnAllyAtAnyDistance()
    {
        using var bundle = TestServices.Build();
        var source = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor);
        var farAlly = bundle.Npcs.Spawn(PassiveTemplate(701), Anchor with { X = 50000 });
        var attacker = new PlayerActor { Id = 1, Type = EntityType.player, Movement = new MovementState { Pos = Anchor }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);

        bundle.Aggro.AlertAllies(new[] { farAlly }, source, attacker); // no alertRadius — unconditional

        Assert.True(farAlly.Behavior.IsTargeting(attacker));
    }
}
