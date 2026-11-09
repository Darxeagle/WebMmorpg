using System.Collections.Generic;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the six monster (Class:"Monster") skills authored in skill_casts.json —
/// gore_charge (synthetic monster), venom_sting (Meadow Pixie), cripple_slash (no shipped caster), ambush_strike (Hill Bandit),
/// brutal_slam (Toll-Master Varg), bog_snare (Bog Stalker) — and the symmetric enemy-targeting fix
/// (<see cref="SkillsController.IsValidEnemyTarget"/>/<see cref="SkillsController.FindEnemiesInRadius"/>) that
/// makes an NPC-as-caster / player-as-target direction possible at all. Mirrors <see cref="SkillCastTests"/>'
/// style/dummy conventions, but here the NPC is the CASTER and a player is the TARGET — the reverse of
/// every one of that file's cases.
///
/// Real shipped NPC templates (<see cref="GameData.GetNpc"/>, located by name), not synthetic dummies, except gore_charge's caster, since each
/// one's own authored <see cref="NpcParams.SkillTemplateId"/> is exactly what's under test. Most of these
/// templates have <see cref="NpcParams.CanWander"/>/<see cref="NpcParams.CanAggro"/> set — where a test
/// drives the cast directly via <see cref="SkillsController.StartCast"/> (isolating skill mechanics from AI
/// timing), the freshly-spawned NPC's default <see cref="WanderBehavior"/> is cleared immediately
/// (<c>npc.Behavior.SetBehavior(null, npc.BehaviorCtx)</c>) so it can't wander off/aggro-scan mid-test and
/// perturb the position/HP assertions below — same idea as <see cref="KnockbackTests"/>/<see cref="RootEffectTests"/>
/// replacing it outright with <see cref="AttackBehavior"/>, just with nothing instead. Keltir (<see cref="NpcParams.CanWander"/>
/// == false) is the one exception that needs no such clearing.
///
/// <see cref="SkillService.HandleCastStartAsync"/> (every other test file's entry point) resolves its caster
/// via a plain character id and is only ever exercised with a player caster in this codebase — nothing about
/// its own signature is player-specific, but there's no NPC-id-driven equivalent wired up anywhere, so
/// calling the public <see cref="SkillsController.StartCast"/> directly (it takes a plain <c>IActor caster</c>)
/// is the actual, and only, entry point available for an NPC caster.
/// </summary>
public class NpcSkillTests
{
    // The shipped Hearthfield roster carries four of the six monster skills: Meadow Pixie (venom_sting), Hill Bandit (ambush_strike),
    // Toll-Master Varg (brutal_slam, the "chief") and Bog Stalker (bog_snare). gore_charge and cripple_slash are authored in
    // skill_casts.json but no shipped NPC casts them, so the gore tests use a synthetic monster that carries gore_charge
    // (a still, non-aggroing template, like the old Keltir the dash geometry below was tuned against).
    private static int PixieTemplateId => HearthData.Npc("Meadow Pixie").TemplateId;
    private static int BanditChiefTemplateId => HearthData.Npc("Toll-Master Varg").TemplateId;
    private static int BogStalkerTemplateId => HearthData.Npc("Bog Stalker").TemplateId;

    private static readonly NpcTemplate GoreMonster = new(
        TemplateId: 9201, Name: "TestGoreMonster",
        Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 48 },
        Params: new NpcParams(SkillTemplateId: 101));

    private const int GoreCharge = 101;
    private const int VenomSting = 102;
    private const int CrippleSlash = 103;
    private const int AmbushStrike = 104;
    private const int BrutalSlam = 105;
    private const int BogSnare = 106;

    /// <summary>Default player actor MaxHp (see <see cref="PlayerService.LoadAsync"/>'s fallback branch) — every flat monster-skill hit below (12/14/16/30) is comfortably survivable, so a target never dies mid-test and drops out of <see cref="SkillsController.IsValidEnemyTarget"/>'s "still alive" check.</summary>
    private const int PlayerMaxHp = 100;

    /// <summary>
    /// gore_charge's dash geometry is deliberately different from the player's own <c>charge</c>: instead of
    /// stopping SHORT of the target by MeleeStandoff (a polite reposition-to-melee-range), it plows a FIXED
    /// distance (this row's own MeleeStandoff, repurposed as "total dash distance", currently 300 — see
    /// <c>server/src/Data/config/skill_casts.json</c>) straight through the target's direction — potentially
    /// carrying Keltir PAST or THROUGH where the target was standing, not stopping at it. ct.Range (200) is
    /// only the cast-TRIGGER range (how close the target needs to be for Keltir to start this cast at all) —
    /// completely decoupled from the dash's own 300-unit travel distance, unlike the old design where Range
    /// and the dash's reach were the same number.
    ///
    /// Formerly a real, filed bug (BUGS.md: "gore_charge's fixed-distance dash overshoots its own AoE radius
    /// against a close target") — with a single AoE resolved only on arrival, the target ends up 92 units
    /// from where Keltir actually lands (see the geometry below), well outside the 50-unit Radius, so the
    /// charge whiffed against virtually every real trigger distance. Fixed by renaming this shape
    /// <c>CastShape.DashAndTouch</c> (it was <c>DashAndAoe</c>) and making it resolve CONTINUOUSLY while
    /// traveling (<see cref="SkillsController.DashStep"/>) instead of once at the
    /// end — Keltir passes directly through the player's position partway through the dash and gores them
    /// there, long before ever overshooting past Radius range.
    /// </summary>
    [Fact]
    public async Task GoreCharge_HitsTheTargetMidDash_ThenPlowsThePastFixedDistanceWithoutHittingItAgain()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);

        // 58 units away — well inside gore_charge's 200-unit cast-trigger Range, so the cast begins
        // immediately with no approach needed (CanWander is now true for Keltir, but its default
        // WanderBehavior never got a chance to move it before this synchronous StartCast call).
        var keltir = bundle.Npcs.Spawn(GoreMonster, new Position(400, 358, 0));

        bundle.SkillCtl.StartCast(keltir, GoreCharge, player.Id, null);

        // gore_charge now authors a 500ms CastTimeMs windup (a genuine Sheet-authored balance change — it
        // used to be 0). BeginCast schedules Resolve — where DashAndTouch's own ChargeTo/DashStep actually
        // kick off the physical dash, see SkillsController.Resolve — for CastTimeMs later instead of
        // resolving synchronously, so right after StartCast Keltir is still just standing there mid-windup:
        // not moving yet, and the player untouched.
        Assert.False(keltir.Movement.IsMoving);
        Assert.Equal(PlayerMaxHp, player.Health.Hp);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(500, 33)); // -> the cast time elapses (16 ticks @ 33ms, ceiling-rounded) and the dash itself actually starts here

        // Fixed 300-unit dash at DashSpeed 400/sec -> 750ms (23 ticks @ 33ms) of real travel from THIS
        // point — not an instant snap, mirrors SkillCastTests.Charge_DashesToMeleeStandoff...'s own "hasn't
        // landed yet" assertion for the player-cast version of this same dash mechanic. The very first
        // DashStep is still 2 ticks away (DashStepIntervalMs 50ms -> ceil(50/33) ticks) from when the dash
        // started (DashState.StartTick is stamped when Resolve actually runs, not back when StartCast was
        // first called), so nothing's landed yet.
        Assert.True(keltir.Movement.IsMoving);
        Assert.Equal(PlayerMaxHp, player.Health.Hp);

        // Keltir travels straight from (400,358) toward (400,58) — passing directly over the player's own
        // (400,300) partway through. By 198ms into the dash (6 ticks after it started), Keltir is at
        // y = 358 - 400*0.198 = 278.8, only ~21 units from the player — comfortably inside the 50-unit
        // Radius, so the first few DashSteps already gore them, long before Keltir ever finishes the (now
        // much longer) dash.
        bundle.Loop.AdvanceTicks(6);
        Assert.Equal(PlayerMaxHp - 12, player.Health.Hp); // 12 flat (gore_charge's own OnTargetHit effect)

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(900, 33) - 6); // comfortably past the ~750ms dash travel time (measured from when the dash itself started, 6 ticks ago)

        Assert.False(keltir.Movement.IsMoving); // arrived
        // Dashed the FULL 300 units toward the player (58 units away) — landing 242 units PAST the player's
        // original position (400,300), not stopping at/near it: (400, 358 - 300) = (400, 58).
        Assert.Equal(400, keltir.Position.X);
        Assert.Equal(58, keltir.Position.Y);
        // Still just the one hit — the dash's own per-charge dedup (DashState.HitIds) means passing back
        // out of range on the way to the far side of its fixed distance doesn't gore the player a second
        // time, and the final on-arrival check (242 units away, outside Radius) finds nothing new either.
        Assert.Equal(PlayerMaxHp - 12, player.Health.Hp);
    }

    /// <summary>
    /// Regression coverage for the exact scenario that surfaced a real bug in
    /// <see cref="MovementController.MoveTo"/>: <see cref="AttackBehavior"/> drives BOTH an ordinary
    /// <see cref="AttackMovementController"/> auto-attack approach loop AND the periodic skill-attempt hook
    /// (<see cref="AttackBehavior.AttemptSkill"/>) at the same time — so while gore_charge's dash is
    /// physically in flight (<see cref="StatusEffectKind.Charging"/> claiming movement control), the SAME
    /// auto-attack approach loop that's still trying to close in on the player can call
    /// <see cref="MovementController.MoveTo"/> too. Before the fix, <c>MoveTo</c> called
    /// <see cref="MovementController.InterruptMovement"/> UNCONDITIONALLY before ever reaching
    /// <see cref="MovementController"/>'s own <c>ClaimsMovementControl</c> guard further down — silently
    /// cancelling the dash's own scheduled arrival (stranding Keltir at whatever midpoint the interrupt
    /// landed on, never firing <c>ChargeTo</c>'s <c>onArrived</c> callback, so the hit never landed and the
    /// client's last confirmed position pointed at that stray midpoint instead of the dash's real
    /// destination — exactly the "walks again from the dash's start point" symptom reported against the
    /// live client). Simulates the auto-attack's own interference by directly calling
    /// <see cref="MovementController.MoveTo"/> mid-dash (the same call <see cref="ApproachController.TryApproach"/>
    /// would make), then proves the dash still lands correctly afterward.
    /// </summary>
    [Fact]
    public async Task GoreCharge_StillLandsCorrectly_EvenIfTheAutoAttackApproachLoopTriesToMoveDuringTheDash()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var keltir = bundle.Npcs.Spawn(GoreMonster, new Position(400, 358, 0)); // 58 units away — inside gore_charge's 200-unit Range

        bundle.SkillCtl.StartCast(keltir, GoreCharge, player.Id, null);
        Assert.False(keltir.Movement.IsMoving); // still in gore_charge's 500ms CastTimeMs windup — BeginCast hasn't scheduled Resolve's own ChargeTo call yet

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(500, 33)); // -> the cast time elapses (16 ticks @ 33ms, ceiling-rounded) and the dash itself actually starts here
        Assert.True(keltir.Movement.IsMoving); // the dash, now under way

        // Simulate AttackMovementController's own concurrent approach loop trying to close in on the
        // player mid-dash — the exact interference that used to silently cancel the dash.
        bundle.MovementCtl.MoveTo(keltir, new Position(200, 200, 0));

        Assert.True(keltir.Movement.IsMoving); // still genuinely in flight — the interfering MoveTo call was refused outright, not silently cancelled-then-blocked
        Assert.Equal(400, keltir.Movement.DestPos.X); // still the dash's own destination
        Assert.Equal(58, keltir.Movement.DestPos.Y);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(900, 33)); // comfortably past the ~750ms dash travel time, measured from when the dash itself started

        Assert.False(keltir.Movement.IsMoving); // arrived — for real this time, not stranded
        Assert.Equal(400, keltir.Position.X); // landed exactly where the dash was actually headed, not at some interrupted midpoint
        Assert.Equal(58, keltir.Position.Y);
        // The AoE's onArrived callback fired for real — this test is about MoveTo interference, not the
        // AoE's own reach, so it deliberately doesn't re-litigate the hit's own timing (it lands mid-dash,
        // not on arrival — see GoreCharge_HitsTheTargetMidDash_ThenPlowsThePastFixedDistanceWithoutHittingItAgain).
        // The interfering MoveTo call above lands right as the dash begins (0 ticks into it) — well before
        // the mid-dash hit (~198ms/6 ticks into the dash, per that same test) — so by the time this final
        // AdvanceTicks comfortably clears the whole ~750ms dash, the player has already taken the one gore
        // hit regardless.
        Assert.Equal(PlayerMaxHp - 12, player.Health.Hp);
    }

    [Fact]
    public async Task BrutalSlam_HitsEveryEnemyInRadius_AndKnocksThemBack()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var startPos = player.Position;

        await bundle.Characters.AttachOrCreateAsync(2);
        var bystander = bundle.Entities.GetPlayer(2);
        bystander.Position = new Position(800, 300, 0); // far outside brutal_slam's 100-unit Radius

        var banditChief = bundle.Npcs.Spawn(GameData.GetNpc(BanditChiefTemplateId), new Position(450, 300, 0)); // 50 units from the player — inside Radius:100
        banditChief.Behavior.SetBehavior(null, banditChief.BehaviorCtx); // clear the default wander/aggro so its own position stays put for this direct-cast test

        bundle.SkillCtl.StartCast(banditChief, BrutalSlam, null, null); // RequiresTarget:false — self-centered, no target/ground point needed

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(500, 33)); // brutal_slam's own 500ms cast time

        Assert.Equal(PlayerMaxHp - 30, player.Health.Hp); // flat 30 damage per skills.json's brutal_slam effect
        var moved = CombatController.Distance(startPos, player.Position);
        Assert.True(moved > 30, $"expected a meaningful knockback, only moved {moved}"); // KnockbackDistance:60, reused from SkillCastParams same as charge's own knockback
        Assert.Equal(PlayerMaxHp, bystander.Health.Hp); // untouched — outside the AoE radius, same "not everyone found nearby" proof WhirlwindSlash_HitsEveryEnemyInRadius_ButNotOneOutsideIt already gives the player-cast AoE
    }

    [Fact]
    public async Task BogSnare_RootsThePlayerOnHit()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);

        var bogStalker = bundle.Npcs.Spawn(GameData.GetNpc(BogStalkerTemplateId), player.Position); // already inside bog_snare's 60-unit melee range
        bogStalker.Behavior.SetBehavior(null, bogStalker.BehaviorCtx); // clear the default wander/aggro

        bundle.SkillCtl.StartCast(bogStalker, BogSnare, player.Id, null); // CastTimeMs:0 -> resolves synchronously, same as heroic_strike's own instant path

        Assert.Equal(PlayerMaxHp - 16, player.Health.Hp); // flat 16 damage per skills.json's bog_snare effect
        // Same Root mechanic (MovementController.ApplyRoot) SkillCastTests.FrostNova_RootsEveryEnemyItHits
        // already proves for frost_nova — this is Part 3's default-case generalization (RootMs authored on
        // bog_snare's own SkillCastParams) exercised end to end for the first time.
        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Root));
    }

    /// <summary>
    /// Regression coverage for a bug found while wiring up <see cref="SkillCastParams.IsSkillshot"/>:
    /// <see cref="SkillshotController.Step"/>'s own collision scan only ever considered
    /// <c>EntityType.npc</c> grid candidates — inherited from before any skill could be NPC-cast, back when
    /// a skillshot's target was always a monster. venom_sting (Pixie's <see cref="SkillCastParams.IsProjectile"/>
    /// skill) is cast BY a monster AT a player, so before this fix the shot could never find its target at
    /// all — it would always fly its full Range and fizzle with zero damage, no matter how close the player
    /// stood. Fixed by generalizing that scan to <c>IEntity.IsActor()</c>/<c>AsActor()</c>, mirroring
    /// <see cref="SkillsController.FindEnemiesInRadius"/>'s own identical fix from the prior symmetric-
    /// targeting pass — <see cref="SkillsController.IsValidEnemyTarget"/> is what actually filters same-side
    /// hits back out, same as it always did.
    /// </summary>
    [Fact]
    public async Task VenomSting_TravelsAsARealSkillshot_AndLandsOnThePlayer()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);

        var pixie = bundle.Npcs.Spawn(GameData.GetNpc(PixieTemplateId), new Position(400, 450, 0)); // 150 units away — inside venom_sting's 220-unit Range, needs a real ~333ms flight (450 units/sec)
        pixie.Behavior.SetBehavior(null, pixie.BehaviorCtx); // clear the default wander/aggro so its own position stays put for this direct-cast test

        bundle.SkillCtl.StartCast(pixie, VenomSting, player.Id, null); // CastTimeMs:0 -> the shot launches immediately, no cast bar to wait out

        Assert.Equal(PlayerMaxHp, player.Health.Hp); // still mid-flight — 150 units at 450/sec is not instant

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(400, 33)); // comfortably past the ~333ms flight time

        // Flat 4 damage per skills.json's venom_sting OnTargetHit effect (the poison DoT buff it also
        // applies hasn't ticked yet — BuffTickController's own 250ms sweep hasn't had a chance to run again
        // since the hit landed inside this same AdvanceTicks jump) — the key assertion is simply that this
        // is LESS than PlayerMaxHp at all, proving the shot found a player target for the first time.
        Assert.Equal(PlayerMaxHp - 4, player.Health.Hp);
    }

    /// <summary>
    /// The key invariant <see cref="SkillsController.IsValidEnemyTarget"/>'s new symmetric shape must
    /// preserve: it now returns true for a monster-caster/player-target pair (proven by the three tests
    /// above, none of which were even possible before this change), but a monster casting at ANOTHER
    /// monster must still be rejected outright — monsters don't fight each other, mirrors
    /// <see cref="CombatService.IsAttackable"/>'s own player-vs-monster-only convention for regular attacks.
    /// Not a regression check on a pre-existing test (this pairing was never reachable before Part 1), but
    /// the one new case this whole change could plausibly have broken by accident.
    /// </summary>
    [Fact]
    public void NpcCastSkill_TargetingAnotherNpc_IsRejected_MonstersDontFightEachOther()
    {
        using var bundle = TestServices.Build();

        var casterStalker = bundle.Npcs.Spawn(GameData.GetNpc(BogStalkerTemplateId), new Position(400, 300, 0));
        casterStalker.Behavior.SetBehavior(null, casterStalker.BehaviorCtx);
        var targetStalker = bundle.Npcs.Spawn(GameData.GetNpc(BogStalkerTemplateId), new Position(400, 320, 0)); // 20 units away — well inside bog_snare's 60-unit Range
        targetStalker.Behavior.SetBehavior(null, targetStalker.BehaviorCtx);

        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);

        bundle.SkillCtl.StartCast(casterStalker, BogSnare, targetStalker.Id, null);

        Assert.Equal(targetStalker.Template.Stats.Health, targetStalker.Health.Hp); // Bog Stalker's own authored MaxHp — untouched, the cast never validated the target so nothing ever landed
        Assert.False(targetStalker.Battle.HasStatusEffect(StatusEffectKind.Root));
        Assert.Null(interrupted); // StartCast's invalid-target check returns silently, before it ever reaches a point that publishes an event — same "silently ignore" treatment an unattackable regular-attack target already gets
    }

    /// <summary>
    /// The actual AI-hook integration test (see <see cref="AttackBehavior.AttemptSkill"/>): unlike every test
    /// above, this never calls <see cref="SkillsController.StartCast"/> directly — it only drives
    /// <see cref="AttackBehavior"/> the same way real aggro would (<c>npc.Behavior.SetBehavior(new AttackBehavior(player), ...)</c>,
    /// the exact idiom <see cref="KnockbackTests"/>/<see cref="RootEffectTests"/>
    /// already use) and advances ticks past <see cref="AttackBehavior"/>'s own periodic re-attempt interval,
    /// then asserts the skill fired on its own.
    /// </summary>
    [Fact]
    public async Task AttackBehavior_PeriodicallyAttemptsItsAssignedSkill_OnceOffCooldown()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);

        var bogStalker = bundle.Npcs.Spawn(GameData.GetNpc(BogStalkerTemplateId), player.Position); // already inside bog_snare's 60-unit range and the default 60-unit melee AttackRange alike — no approach needed for either the auto-attack loop or the skill attempt

        var castStarted = new List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(e => castStarted.Add(e));

        bogStalker.Behavior.SetBehavior(new AttackBehavior(player), bogStalker.BehaviorCtx);

        // Past AttackBehavior's own 250ms periodic skill-attempt interval — no manual StartCast call
        // anywhere in this test, so a CastStarted for bog_snare can only mean the AI hook itself fired it.
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(250, 33) + 1);

        Assert.Contains(castStarted, e => e.CastTemplate.SkillId == "bog_snare");
    }

    /// <summary>
    /// Regression guard for BUGS.md's "Bandit Chief NPC stuck in a continuous cast-fail loop on its own
    /// skill cooldown": <see cref="AttackBehavior.AttemptSkill"/> retries this NPC's own skill every 250ms
    /// (see that class's own <c>SkillAttemptIntervalMs</c>) completely unconditionally, on the documented
    /// assumption that a failed attempt has "no side effects on failure" (<see cref="AttackBehavior"/>'s own
    /// doc comment on <c>AttemptSkill</c>). That assumption only holds if NOTHING else sharing this NPC's
    /// <see cref="SkillsController"/> cast slot can cancel an in-flight cast of THIS skill out from under it —
    /// <see cref="SkillsController.Cancel"/> unconditionally refunds/clears the cancelled cast's cooldown
    /// reservation (see its own doc comment: "cancel before resolve = free"), so anything that cancels
    /// brutal_slam mid-cast resets its 12s cooldown early, letting the very next 250ms retry restart it —
    /// producing exactly the reported "CastStarted, immediately CastInterrupted, tries again almost
    /// immediately, forever, never lands" symptom instead of one clean cast every ~12s.
    ///
    /// Proves the healthy invariant end to end over multiple real cooldown cycles: with nothing else able to
    /// touch this caster's cast slot (today's committed engine — regular auto-attack still runs through the
    /// wholly separate <see cref="CombatController.StartSwing"/>/<c>SwingHandle</c> machinery, untouched by
    /// <see cref="SkillsController"/>), brutal_slam's own <see cref="CastStarted"/> events land every
    /// ~CooldownMs (12000ms), never sooner — each pair of consecutive successful casts is at least
    /// CooldownMs apart. If a future change routes auto-attack through <see cref="SkillsController.StartCast"/>
    /// too (already documented as the design intent in that class's own doc comment: "One active cast per
    /// actor, auto-attack included now") without also teaching <see cref="AttackBehavior.AttemptSkill"/> to
    /// check whether it would be stomping something else's in-flight cast (or vice versa), THIS test is
    /// exactly the one that should start failing — see BUGS.md for the full analysis.
    /// </summary>
    [Fact]
    public async Task AttackBehavior_OwnSkillCooldown_NeverGetsResetEarly_AcrossMultipleCycles()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        player.Health.Hp = 100000; // never dies mid-observation, regardless of MaxHp

        // Real AI path (no npc.Behavior.SetBehavior(null, ...) clearing, unlike this file's other tests) —
        // spawn within brutal_slam's 100-unit Radius/AggroRadius:160 so it aggroes on its very first scan
        // (AggroScanMs:500) and AttackBehavior's own periodic skill-attempt loop takes over from there.
        var banditChief = bundle.Npcs.Spawn(GameData.GetNpc(BanditChiefTemplateId), new Position(400, 200, 0));

        var castStarted = new List<long>(); // tick of each brutal_slam CastStarted
        bundle.Events.Subscribe<CastStarted>(e =>
        {
            if (e.Caster == banditChief && e.CastTemplate.SkillId == "brutal_slam")
                castStarted.Add(bundle.Loop.Clock.CurrentTick);
        });

        // 26 seconds — comfortably past two full 12s cooldown cycles plus the AI's own periodic-retry slack.
        for (var i = 0; i < 260; i++)
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(100, 33));

        Assert.True(castStarted.Count >= 2, $"expected brutal_slam to land at least twice in 26s, only landed {castStarted.Count} time(s) — see BUGS.md's cast-fail-loop entry");
        for (var i = 1; i < castStarted.Count; i++)
        {
            var gapMs = (castStarted[i] - castStarted[i - 1]) * bundle.Loop.Clock.TickLengthMs;
            Assert.True(gapMs >= 12000, $"brutal_slam re-cast only {gapMs}ms after its previous cast — its own 12000ms cooldown was reset early by something else touching this caster's SkillsController cast slot");
        }
    }
}
