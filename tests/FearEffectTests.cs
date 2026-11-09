using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the Fear status effect proposed by the location-designer agent for Duskmere Asylum: a landed hit
/// from an <see cref="NpcTemplate"/> with <see cref="NpcTemplate.InflictsFearMs"/> set redirects the
/// target's own move commands away from the attacker's position at the moment of the hit, rather than
/// refusing movement outright like <see cref="RootEffectTests"/>'s Root — the target still moves, just
/// never where it asked to, and can still attack. Synthetic NPC templates, same "local template, no
/// GameData dependency" approach <see cref="SwingCombatTests"/>/<see cref="RootEffectTests"/> already use.
/// </summary>
public class FearEffectTests
{
    private static readonly NpcTemplate FearingMeleeDummy = new(
        TemplateId: 701, Name: "FearingMeleeDummy",
        Params: new NpcParams(InflictsFearMs: 2000),
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate NonFearingMeleeDummy = new(
        TemplateId: 702, Name: "NonFearingMeleeDummy", Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate FearingRangedDummy = new(
        TemplateId: 703, Name: "FearingRangedDummy",
        Params: new NpcParams(IsRanged: true, AttackRange: 1000, InflictsFearMs: 2000),
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    // NPC windup/recovery now always comes from the real auto_attack_melee/ranged row (400ms/400ms) times
    // the attacker's own AttackSpeedMultiplier (1.0, default, for every dummy here) — see
    // CombatController.ResolveSwingTiming; this config can no longer shorten it for test speed.
    private static CombatConfig FastConfig(double range = 60) => new()
    {
        MinDamage = 1, MaxDamage = 1, AttackRange = range, RangedProjectileSpeed = 500
    };

    [Fact]
    public async Task MeleeHit_WithInflictsFearMs_FearsTheTargetFromTheAttackersPosition()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(FearingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15); // past the 400ms/13-tick windup's hit-frame

        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Fear));
        // Fear's source position isn't stored anywhere (see MovementController.ApplyFear's own doc
        // comment) — it's only ever used once, synchronously, to compute the flee direction at the
        // moment of application. Verify that instead: the flee destination is farther from the
        // attacker than where the player started.
        Assert.True(CombatController.Distance(player.Movement.DestPos, attacker.Position) >
                    CombatController.Distance(player.Position, attacker.Position));
    }

    [Fact]
    public async Task MeleeHit_WithNoInflictsFearMs_LeavesTheTargetUnfeared()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(NonFearingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(15);

        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Fear)); // zero regression — the default (InflictsFearMs: 0) never touches this
        Assert.False(player.Movement.IsMoving); // no fear was ever applied, so nothing kicked off a flee
    }

    [Fact]
    public async Task RangedHit_WithInflictsFearMs_AlsoFearsTheTarget()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig(range: 1000));
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(FearingRangedDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        bundle.Loop.AdvanceTicks(40); // past windup + hit-frame launch, plus at least one 100ms projectile step to resolve impact

        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Fear));
    }

    [Fact]
    public async Task MeleeHit_WithInflictsFearMs_StartsFleeingImmediately_WithNoExplicitMoveRequest()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var attacker = bundle.Npcs.Spawn(FearingMeleeDummy, player.Position);
        attacker.Behavior.SetBehavior(new AttackBehavior(player), attacker.BehaviorCtx);

        Assert.False(player.Movement.IsMoving); // nothing has asked this player to move

        bundle.Loop.AdvanceTicks(15); // past the 400ms/13-tick windup's hit-frame

        Assert.True(player.Movement.IsMoving); // Fear itself started the flee — no move request was ever issued
        Assert.True(CombatController.Distance(player.Movement.DestPos, attacker.Position) >
                    CombatController.Distance(player.Position, attacker.Position));
    }

    [Fact]
    public async Task FearedActor_FurtherMovementRequestIsRefused_UntilFearExpires()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;

        const float durationSeconds = 0.66f; // ~20 ticks @ 33ms/tick, matching this test's old tick-offset duration

        // Applied directly (bypassing MovementController.ApplyFear's own flee-kickoff) to isolate the
        // "further commands are refused" behavior from "the effect starts its own move" — the latter is
        // covered by MeleeHit_WithInflictsFearMs_StartsFleeingImmediately_WithNoExplicitMoveRequest.
        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "fear", Duration = new StatValue(durationSeconds), Power = new StatValue(1) }, 1f, bundle.BattleCtx);

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X - 500, startPos.Y, 0));
        Assert.False(player.Movement.IsMoving); // refused outright — fear already owns this actor's movement, same as Root

        bundle.Loop.AdvanceTicks(25); // past the fear duration
        bundle.BuffTicks.SweepActor(player, durationSeconds + 0.1f); // nothing prunes ActiveBuffs on its own — force the sweep that BuffTickController would otherwise do on its own 250ms cadence
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(startPos.X - 500, startPos.Y, 0));
        Assert.True(player.Movement.IsMoving); // fear has expired — the requested move goes through normally
    }

    [Fact]
    public async Task FearedPlayer_CanStillAttack()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig(range: 1000));
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(NonFearingMeleeDummy, player.Position); // already in range — no approach needed

        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = "fear", Duration = new StatValue(3.3f), Power = new StatValue(1) }, 1f, bundle.BattleCtx);

        // Unarmed player attacker: baseline AttackSpeed 0.8 (no weapon bonus) -> a 1000/0.8 = 1250ms cycle,
        // split 1:1 by auto_attack_melee's own 400:400 row ratio -> a 625ms windup = 19 ticks @ 33ms/tick.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19);

        Assert.True(dummy.Health.Hp < dummy.Template.Stats.Health); // the swing still landed despite being feared — Fear only redirects movement
    }
}
