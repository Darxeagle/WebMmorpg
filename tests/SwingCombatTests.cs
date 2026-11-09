using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers regular attacks as a real skill cast (<c>CastShape.AutoAttack</c>, <c>auto_attack_melee</c>/
/// <c>auto_attack_ranged</c> — see that enum member's own doc comment): the caster's own dynamic
/// range/cast-timer/cooldown (<see cref="CombatController.ResolveAttackProfile"/>/
/// <see cref="CombatController.ResolveSwingTiming"/>), the persistent per-attacker cooldown that survives
/// a cancelled attack and gates the "recovery gap" between hits (<see cref="SkillsController"/>'s own
/// <c>_pendingAutoAttackRepeat</c>), and ranged/<see cref="ProjectileController"/> behavior. Synthetic
/// templates and a short, fixed cast-timer/recovery config — same "local synthetic template, fast timings"
/// rationale <see cref="CivilianNpcTests"/> documents for its own tests, so these stay deterministic
/// without depending on production npcs.json tuning. Retained the class/file name (and two method names
/// referenced elsewhere — <see cref="ApproachingAttacker_StopsMovingOnceInRange_InsteadOfSlidingThroughTheSwing"/>/
/// <see cref="RangedProjectile_TargetDiesMidFlight_FizzlesWithoutApplyingDamage"/>) even though "swing" is
/// retired terminology now, to avoid a much larger rename cascade across every other test file's own
/// doc-comment cross-references to this one.
/// </summary>
public class SwingCombatTests
{
    private static readonly NpcTemplate MeleeDummy = new(
        TemplateId: 301, Name: "TestDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    private static readonly NpcTemplate RangedDummy = new(
        TemplateId: 302, Name: "TestRangedDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 },
        Params: new NpcParams(IsRanged: true, AttackRange: 400));

    private static readonly NpcTemplate SlowMeleeDummy = new(
        TemplateId: 304, Name: "TestSlowDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 },
        Params: new NpcParams(AttackSpeedMultiplier: 3.0));

    // Fixed 10 damage/hit so hp deltas unambiguously reveal how many attacks actually landed. Unlike
    // before CastShape.AutoAttack's ratio moved onto the auto_attack_melee/ranged row (see
    // CombatController.ResolveSwingTiming), the actual cast-timer/recovery durations can no longer be
    // shortened here for test readability — GameData.GetSkillCastBySkillId reads the real, production
    // skill_casts.json row (400ms/400ms for both) no matter what this config carries, so every
    // AdvanceTicks count below is computed against that real 400:400 ratio combined with each
    // caster's own live attack speed (CombatController.PlayerBaseAttackSpeed 0.8 for the player, each
    // NpcParams.AttackSpeedMultiplier for an NPC).
    private static CombatConfig FastConfig() => new()
    {
        MinDamage = 10, MaxDamage = 10, AttackRange = 60, RangedProjectileSpeed = 500
    };

    [Fact]
    public async Task ApproachingAttacker_StopsMovingOnceInRange_InsteadOfSlidingThroughTheSwing()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 450, 0)); // 150 units away — outside the 60-unit range, needs an approach

        ActorMoveStopped stopEvent = null;
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == 1) stopEvent = e; });

        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        var player = bundle.Entities.GetPlayer(1);
        Assert.True(player.Movement.IsMoving); // approach kicked off

        bundle.Loop.AdvanceTicks(60); // plenty of time to close the distance and register in range

        Assert.False(player.Movement.IsMoving); // stopped to cast, not sliding through the whole fight
        Assert.NotNull(stopEvent); // and clients were told, via ActorMoveStopped, to stop interpolating too
    }

    [Fact]
    public async Task SlowAttacker_TakesSpeedMultiplierTimesLongerToLandItsHit()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var slowAttacker = bundle.Npcs.Spawn(SlowMeleeDummy, new Position(400, 300, 0)); // same spot as the player — in range immediately
        var player = bundle.Entities.GetPlayer(1);

        slowAttacker.Behavior.SetBehavior(new AttackBehavior(player), slowAttacker.BehaviorCtx);

        // auto_attack_melee's row CastTimeMs (400ms) times SlowMeleeDummy's own 3x AttackSpeedMultiplier ->
        // a 1200ms/37-tick windup, vs. a 1x-speed attacker's own bare 400ms/13-tick windup.
        bundle.Loop.AdvanceTicks(20); // past a 1x-speed attacker's 13-tick windup, well before this 3x-slower attacker's own 37-tick windup
        Assert.Equal(100, player.Health.Hp); // this 3x-slower attacker hasn't landed its hit yet

        bundle.Loop.AdvanceTicks(20); // now at tick 40 — past the 37-tick windup
        Assert.True(player.Health.Hp < 100); // now it has
    }

    [Fact]
    public async Task Attack_DealsNoDamageBeforeTheCastResolves()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0)); // same spot as player spawn — in range immediately

        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(5); // 165ms — well before the unarmed baseline's ≈625ms/19-tick cast-timer resolves

        Assert.Equal(1000, dummy.Health.Hp);
    }

    [Fact]
    public async Task Attack_HitsOnceWhenTheCastResolves_ThenNoSecondHitUntilTheNextCycleCompletes()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0));

        // An unarmed player attacker uses the additive model against auto_attack_melee's own real row:
        // baseline AttackSpeed 0.8 (no weapon bonus) -> a 1000/0.8 = 1250ms cycle, split 1:1 (the row's own
        // 400:400 CastTimeMs:CooldownMs ratio) into a 625ms cast-timer and a 625ms recovery gap ->
        // 19 ticks/19 ticks @ 33ms/tick.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19); // past the ≈625ms cast-timer (19 ticks @ 33ms) — the cast resolves
        Assert.Equal(990, dummy.Health.Hp); // exactly one hit landed

        bundle.Loop.AdvanceTicks(18); // through most of the ≈625ms recovery gap (total tick 37; the auto-repeat restarts the cast at tick 38)
        Assert.Equal(990, dummy.Health.Hp); // no second hit yet — still in the recovery gap

        bundle.Loop.AdvanceTicks(20); // tick 57 — past the repeat's restart (38) plus its own cast-timer (+19 = 57)
        Assert.Equal(980, dummy.Health.Hp); // the auto-repeat restarted at 38 and its own cast has now resolved
    }

    [Fact]
    public async Task ReEngagingSameTarget_DuringTheCastTimer_DoesNotRestartTheCast()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0));

        // Unarmed player attacker: baseline AttackSpeed 0.8 -> ≈625ms cast-timer -> 19 ticks @ 33ms (see
        // Attack_HitsOnceWhenTheCastResolves_ThenNoSecondHitUntilTheNextCycleCompletes for the full arithmetic).
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(9); // mid-cast (the cast isn't due to resolve until tick 19)

        // Re-issuing AttackStart against the *same* target it's already fighting — e.g. the player
        // right-clicking the same NPC again — must not cancel and restart the in-flight cast, or an
        // auto-attack could never survive long enough to land a hit.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);

        bundle.Loop.AdvanceTicks(10); // reaches the original resolve tick (19) — would've been reset to tick 28 (19+9) if restarted
        Assert.Equal(990, dummy.Health.Hp); // the original cast's hit landed on schedule
    }

    [Fact]
    public async Task ManualMove_DuringTheCastTimer_CancelsTheCast_AndRefundsTheCooldown()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0));

        var ended = false;
        bundle.Events.Subscribe<CastInterrupted>(_ => ended = true);

        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(3); // still mid-cast — well before the unarmed baseline's ≈625ms/19-tick resolve

        bundle.Combat.CancelAttack(1); // mirrors WebSocketHandler's MoveRequest handling
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(410, 300, 0)); // short hop, stays in range

        Assert.True(ended); // moving mid-cast interrupted it before its hit landed

        bundle.Loop.AdvanceTicks(5); // let the short move finish
        Assert.Equal(1000, dummy.Health.Hp); // the cancelled cast never dealt its hit

        // Re-engage right away — since the interrupted cast never reached its resolve tick, it shouldn't
        // have reserved any cooldown: the new cast's hit should land after a normal cast-timer, not a
        // delayed one (unlike a cancel that happens *after* a hit already landed — see the recovery-gap test).
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19); // a normal cast-timer — unarmed player baseline (AttackSpeed 0.8) ≈625ms ≈ 19 ticks @ 33ms
        Assert.Equal(990, dummy.Health.Hp); // landed right on schedule — no leftover cooldown delay
    }

    [Fact]
    public async Task ManualMove_DuringTheRecoveryGap_CancelsThePendingRepeat_AndCooldownGatesReEngage()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0));

        var endedCount = 0;
        bundle.Events.Subscribe<CastInterrupted>(_ => endedCount++);

        // Unarmed player attacker: baseline AttackSpeed 0.8 -> 625ms cast-timer/625ms recovery gap -> 19
        // ticks/19 ticks @ 33ms (see Attack_HitsOnceWhenTheCastResolves_ThenNoSecondHitUntilTheNextCycleCompletes),
        // and the cooldown reserved at cast-start spans the whole cast+recovery in one combined
        // ceiling-rounded step: TickMath.ToTicks(625+625, 33) = ceil(1250/33) = 38 ticks from cast-start.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19); // the cast resolves -> hp=990, now waiting out the recovery gap to auto-repeat
        Assert.Equal(990, dummy.Health.Hp);

        // Move away right in the gap, before the scheduled repeat ever fires — a manual move cancels the
        // pending repeat outright, same as cancelling a cast still mid-timer (just without a hit to refund).
        bundle.Combat.CancelAttack(1);
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(410, 300, 0));
        Assert.Equal(1, endedCount);

        // Re-engaging right away is queued, not dropped: the weapon's cooldown (reserved at cast-start,
        // covering the FULL cast+recovery cycle, still running since a mid-recovery cancel doesn't refund
        // it — only a cancel *before* the hit lands does, see the cast-timer test above) isn't clear until
        // tick 38. StartCast remembers this one engage request and fires it the moment the cooldown
        // actually clears — same "can't swing faster than the weapon allows, but doesn't need a second
        // click either" behavior the old bespoke swing loop had.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(26); // now at tick 45 — past the tick-38 cooldown, but the queued cast's own ≈625ms cast-timer (until tick 57) hasn't finished yet
        Assert.Equal(990, dummy.Health.Hp); // not landed quite yet

        bundle.Loop.AdvanceTicks(12); // tick 57 — past cooldown (38) plus a full cast-timer (19) = 57
        Assert.True(dummy.Health.Hp < 990); // the queued attack landed once the weapon was finally ready
    }

    [Fact]
    public async Task EngageRequest_QueuedOnCooldown_StopsAnyInFlightMovement_ForImmediateFeedback()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(MeleeDummy, new Position(400, 300, 0));
        var player = bundle.Entities.GetPlayer(1);

        var moveStoppedCount = 0;
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == 1) moveStoppedCount++; });

        // First cycle lands a hit (reserving the weapon's full cast+recovery cooldown), same arithmetic
        // as the recovery-gap test above.
        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);
        bundle.Loop.AdvanceTicks(19);
        Assert.Equal(990, dummy.Health.Hp);

        // Still well inside the recovery gap (cooldown clears at tick 38) — send the player wandering off
        // on a long walk, then immediately re-engage while they're still mid-stride. Without
        // StopMoveOnCooldownQueue, the engage would just silently queue with zero visible reaction (the
        // character keeps walking away as if the click never registered) until the cooldown finally
        // clears — this is exactly the "doesn't feel like my attack did anything" symptom to avoid.
        await bundle.Movement.HandleMoveRequestAsync(1, new Position(2000, 300, 0)); // far enough that arrival won't happen for many ticks
        Assert.True(player.Movement.IsMoving);

        await bundle.Combat.HandleAttackStartAsync(1, dummy.Id);

        Assert.False(player.Movement.IsMoving); // stopped immediately, even though the cast itself is still queued
        Assert.Equal(1, moveStoppedCount); // and the client was told, via ActorMoveStopped, same as any other movement interrupt
    }

    [Fact]
    public async Task RangedAttacker_DoesNotApplyDamageWhenTheCastResolves_OnlyOnProjectileImpact()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var target = bundle.Entities.GetPlayer(1);
        // A monster's auto-attack, like its real skills, only ever validates a monster-vs-player pairing
        // (see SkillsController.IsValidEnemyTarget) — unlike the old bespoke swing loop, which fought
        // whatever target AttackBehavior was handed regardless of kind. A player target (not another NPC
        // dummy) is what these ranged tests need now.
        var archer = bundle.Npcs.Spawn(RangedDummy, new Position(400, 340, 0)); // 40 units away, within the 400 ranged range

        archer.Behavior.SetBehavior(new AttackBehavior(target), archer.BehaviorCtx);
        bundle.Loop.AdvanceTicks(13); // the cast resolves (400ms/13-tick windup @ 1.0x speed) -> launches a projectile instead of applying damage directly

        Assert.Equal(100, target.Health.Hp); // still in flight — no damage yet

        bundle.Loop.AdvanceTicks(10); // 40 units at 500u/s ≈ 80ms — comfortably covered by the projectile's own step cadence
        Assert.True(target.Health.Hp < 100); // impact landed the hit
    }

    [Fact]
    public async Task RangedProjectile_ChasesAMovingTarget_ByLiveDistanceNotLaunchTimeDistance()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var target = bundle.Entities.GetPlayer(1);
        var archer = bundle.Npcs.Spawn(RangedDummy, new Position(400, 340, 0));

        archer.Behavior.SetBehavior(new AttackBehavior(target), archer.BehaviorCtx);
        bundle.Loop.AdvanceTicks(13); // launches at 40 units away (400ms/13-tick windup @ 1.0x speed)

        // Move the target much further away right as the shot launches — a naive "fixed launch-time
        // distance" model would still resolve a hit almost immediately; the real model re-measures the
        // live distance to the (now-moving) target every step, so it should still be in flight.
        await bundle.Movement.HandleMoveRequestAsync(target.Id, new Position(400, 900, 0));
        bundle.Loop.AdvanceTicks(3); // a fixed 40-unit shot at 500u/s would already have landed by now

        Assert.Equal(100, target.Health.Hp); // still chasing — the target outran the original short distance
    }

    [Fact]
    public async Task RangedProjectile_TargetDiesMidFlight_FizzlesWithoutApplyingDamage()
    {
        using var bundle = TestServices.Build(combatConfig: FastConfig());
        await bundle.Characters.AttachOrCreateAsync(1);
        var target = bundle.Entities.GetPlayer(1);
        var archer = bundle.Npcs.Spawn(RangedDummy, new Position(400, 340, 0));

        archer.Behavior.SetBehavior(new AttackBehavior(target), archer.BehaviorCtx);
        bundle.Loop.AdvanceTicks(13); // launches (400ms/13-tick windup @ 1.0x speed) — projectile now in flight, no damage applied yet

        // Kill the target directly (a real damage-application call would publish ActorDamaged and trigger
        // PlayerController's own instant-respawn-to-full-HP death policy, which would defeat the point of
        // this assertion — same "direct-mutation to simulate an external state change" idiom
        // SkillCastTests.HomingSkillshot_FizzlesImmediately_IfItsTargetDiesMidFlight already uses; only the
        // "already dead by the time Step runs" state matters here, not how it got that way).
        target.Health.Hp = 0;

        bundle.Loop.AdvanceTicks(20); // past the projectile's travel time — it should fizzle, not double-apply damage
        Assert.Equal(0, target.Health.Hp); // clamped at 0, not negative — the fizzle never touched it again
    }
}
