using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the Root status effect proposed by the location-designer agent for Glimmerspore Hollow's
/// Mycelial Stalker: a landed hit from an <see cref="NpcTemplate"/> with <see cref="NpcTemplate.InflictsRootMs"/>
/// set refuses the target's movement until the duration elapses, but never blocks attacking — a lesser
/// effect than a full stun. Synthetic NPC templates, same "local template, no GameData dependency" approach
/// <see cref="SwingCombatTests"/> already uses.
/// </summary>
public class RootEffectTests
{
    private static readonly NpcTemplate RootingMeleeDummy = new(
        TemplateId: 501, Name: "RootingMeleeDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 },
        Params: new NpcParams(InflictsRootMs: 2000));

    private static readonly NpcTemplate NonRootingMeleeDummy = new(
        TemplateId: 502, Name: "NonRootingMeleeDummy", Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate RootingRangedDummy = new(
        TemplateId: 503, Name: "RootingRangedDummy",
        Params: new NpcParams(IsRanged: true, AttackRange: 1000, InflictsRootMs: 2000),
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    // NPC windup/recovery now always comes from the real auto_attack_melee/ranged row (400ms/400ms) times
    // the attacker's own AttackSpeedMultiplier (1.0, default, for every dummy here) — see
    // CombatController.ResolveSwingTiming; this config can no longer shorten it for test speed.
    private static CombatConfig FastConfig(double range = 60) => new()
    {
        MinDamage = 1, MaxDamage = 1, AttackRange = range, RangedProjectileSpeed = 500
    };

    [Fact]
    public async Task MeleeHit_WithInflictsRootMs_RootsTheTarget()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(RootingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15); // past the 400ms/13-tick windup's hit-frame

        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Root));
    }

    [Fact]
    public async Task MeleeHit_WithNoInflictsRootMs_LeavesTheTargetUnrooted()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(NonRootingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15);

        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Root)); // zero regression — the default (InflictsRootMs: 0) never touches this
    }

    [Fact]
    public async Task RangedHit_WithInflictsRootMs_AlsoRootsTheTarget()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig(range: 1000));
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(RootingRangedDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(40); // past windup + hit-frame launch, plus at least one 100ms projectile step to resolve impact (target is at distance 0)

        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Root));
    }

    [Fact]
    public async Task MeleeHit_WithInflictsRootMs_InterruptsMovementAlreadyInProgress()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;
        var attacker = bundle.Npcs.Spawn(RootingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X + 1000, startPos.Y, 0));
        Assert.True(player.Movement.IsMoving);

        bundle.Loop.AdvanceTicks(15); // past the 400ms/13-tick windup's hit-frame

        Assert.False(player.Movement.IsMoving); // the hit interrupted the walk in progress, not just refused the next command
    }

    [Fact]
    public async Task RootedActor_MovementRequestIsRefused_UntilTheRootExpires()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;

        const float durationSeconds = 0.66f; // ~20 ticks @ 33ms/tick, matching this test's old tick-offset duration
        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "root", Duration = new StatValue(durationSeconds), Power = new StatValue(1) }, 1f, bundle.BattleCtx);

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X + 500, startPos.Y, 0));
        Assert.False(player.Movement.IsMoving); // refused outright — never started

        bundle.Loop.AdvanceTicks(25); // past the root's real-time duration
        bundle.BuffTicks.SweepActor(player, durationSeconds + 0.1f); // nothing prunes ActiveBuffs on its own — force the sweep that BuffTickController would otherwise do on its own 250ms cadence
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X + 500, startPos.Y, 0));
        Assert.True(player.Movement.IsMoving); // now it goes through normally
    }

    [Fact]
    public async Task RootedPlayer_CanStillAttack()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig(range: 1000));
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(NonRootingMeleeDummy, player.Position); // already in range — no approach needed

        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "root", Duration = new StatValue(3.3f), Power = new StatValue(1) }, 1f, bundle.BattleCtx);

        // Unarmed player attacker: baseline AttackSpeed 0.8 (no weapon bonus) -> a 1000/0.8 = 1250ms cycle,
        // split 1:1 by auto_attack_melee's own 400:400 row ratio -> a 625ms windup = 19 ticks @ 33ms/tick.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19);

        Assert.True(dummy.Health.Hp < dummy.Template.Stats.Health); // the swing still landed despite being rooted — Root isn't a full stun
    }
}
