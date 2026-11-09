using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="SkillsController"/>'s cast lifecycle (approach → cast bar → resolve, mirroring
/// <see cref="CombatController.StartSwing"/>/<see cref="AttackMovementController"/>'s own shape) against
/// the real, Sheet-authored skill content (loaded into <see cref="TestServiceBundle.BattleCtx"/> by
/// <see cref="TestServices.Build"/> the same way <c>server/src/Program.cs</c> loads it at startup — see
/// that method's own comment) rather than a synthetic local skill definition, so these tests exercise the
/// actual heroic_strike/execute/frost_nova/etc. numbers a real cast would use. Synthetic NPC dummies, same
/// "local template, no GameData dependency" approach <see cref="SwingCombatTests"/>/<see cref="KnockbackTests"/>
/// already use for the *target* side. Every damage number in a comment is the exact StatValue arithmetic
/// for a fresh player with no equipped weapon (AttackDamage=0) and the baseline AbilityPower constant
/// (<see cref="CombatController.PlayerBaseAbilityPower"/> = 50).
/// </summary>
[Collection("MapData tests")] // some tests call the process-wide GameData.Load themselves: must not overlap another class's TestServices.Build()
public class SkillCastTests
{
    private const int HeroicStrike = 1;
    private const int WhirlwindSlash = 2;
    private const int Charge = 3;
    private const int Execute = 5;
    private const int Fireball = 6;
    private const int FrostNova = 7;
    private const int ArcaneMissiles = 8;
    private const int Blink = 10;

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 901, Name: "SkillTestDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact]
    public async Task HeroicStrike_AlreadyInRange_ResolvesImmediatelyForCorrectDamage()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // same spot — inside the 60-unit range immediately

        // CastTimeMs=0 and no approach needed — GameLoop.CreateManual runs Enqueue's action inline, so the
        // whole cast (validate -> begin -> resolve) has already happened by the time this await returns.
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);

        Assert.Equal(1000 - 30, dummy.Health.Hp); // 30 + 80*AD/100, AD=0 (no equipment) -> 30
    }

    [Fact]
    public async Task HeroicStrike_OutOfRange_ApproachesFirst_ThenLandsOnceInRange()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 450, 0)); // 150 units away — outside the 60-unit range, needs an approach
        var player = bundle.Entities.GetPlayer(1);

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.True(player.Movement.IsMoving); // approach kicked off, no cast bar yet
        Assert.Equal(1000, dummy.Health.Hp);

        bundle.Loop.AdvanceTicks(60); // plenty of time to close the distance and land the (instant) cast

        Assert.False(player.Movement.IsMoving); // stopped to cast, not sliding through it
        Assert.Equal(1000 - 30, dummy.Health.Hp);
    }

    [Fact]
    public async Task FrostNova_DamageDoesNotLandBeforeCastEnd_ThenLandsAfter()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(450, 300, 0)); // inside frost_nova's 100-unit Radius of the clicked point below
        var groundPos = new Position(450, 300, 0); // 50 units away — inside the 400-unit cast Range, no approach needed

        await bundle.Skills.HandleCastStartAsync(1, FrostNova, null, groundPos);

        bundle.Loop.AdvanceTicks(5); // 165ms — well before the 300ms cast time elapses
        Assert.Equal(1000, dummy.Health.Hp);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past cast end (10 ticks @ 33ms, ceiling-rounded)
        Assert.Equal(1000 - 40, dummy.Health.Hp); // 20 + 40*AP/100, AP=50 (baseline, no staff) -> 20+20=40
    }

    [Fact]
    public async Task FrostNova_RootsEveryEnemyItHits()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(450, 300, 0));
        var groundPos = new Position(450, 300, 0);

        await bundle.Skills.HandleCastStartAsync(1, FrostNova, null, groundPos);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33));

        Assert.True(dummy.Battle.HasStatusEffect(StatusEffectKind.Root));
    }

    /// <summary>
    /// Regression coverage for the BUGS.md "Frost Nova gives no visible feedback that it landed" report:
    /// frost_nova's own <c>skills.json</c> trigger authors a plain <c>BuffEffect</c> referencing the shared
    /// "root" engine buff (see <see cref="EffectsController"/>'s own doc comment for why that's the correct,
    /// intentional design here — not "slow" as originally suspected; nothing in the game authors a Slow
    /// buff today). The actual, confirmed root cause of "no visible indication" was that <see cref="BuffApplied"/>
    /// never carried the landed buff's own <see cref="StatusEffectKind"/> tag over the wire at all, for ANY
    /// buff — so the client had no signal to single out a movement-control effect (Root/Fear/Charging/Slow)
    /// from a plain stat/DoT buff without hardcoding a buffId allowlist. This asserts the fixed pipeline:
    /// the event <see cref="EffectsController.ApplyResolvedEffect"/> publishes for frost_nova's landed hit
    /// carries <see cref="BuffApplied.StatusEffect"/> = <see cref="StatusEffectKind.Root"/>, which is what
    /// <see cref="GameEventBroadcaster.OnBuffApplied"/> (see that method's own comment) now serializes as
    /// the wire packet's <c>statusEffect</c> field for the client to key its status-effect chip styling off.
    /// </summary>
    [Fact]
    public async Task FrostNova_BuffAppliedCarriesTheRootStatusEffectTag()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(450, 300, 0));
        var groundPos = new Position(450, 300, 0);

        BuffApplied applied = null;
        bundle.Events.Subscribe<BuffApplied>(e => { if (e.BuffId == "root") applied = e; });

        await bundle.Skills.HandleCastStartAsync(1, FrostNova, null, groundPos);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33));

        Assert.NotNull(applied);
        Assert.Equal(StatusEffectKind.Root, applied.StatusEffect);
    }

    [Fact]
    public async Task Fireball_DeductsManaOnCastStart_RefundsOnCancelBeforeResolve()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // in range (fireball Range=500)
        var player = bundle.Entities.GetPlayer(1);

        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);

        Assert.Equal(100, player.Mana.Mp);
        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
        Assert.Equal(80, player.Mana.Mp); // 20 mana spent the instant the 1200ms cast timer begins

        bundle.Skills.CancelCast(1); // cancel well before the cast would resolve
        Assert.Equal(100, player.Mana.Mp); // refunded — cancel before resolve = free, mirrors SwingHandle.Cancel
        Assert.Equal("cancelled", interrupted?.Reason);

        bundle.Loop.AdvanceTicks(60); // well past where the 1200ms cast would have resolved
        Assert.Equal(1000, dummy.Health.Hp); // cancelled cast never dealt its hit
    }

    /// <summary>
    /// Covers <see cref="SkillshotController"/>'s real, physically-traveled flight for
    /// <see cref="SkillCastParams.IsProjectile"/> skills (see <see cref="SkillsController.LaunchSkillshotForCast"/>):
    /// the cast's own CastTimeMs (1200ms) and the shot's SEPARATE, ADDITIONAL travel time (200 units at
    /// ProjectileSpeed=400/sec = 0.5s) are two independent delays, not one — damage lands only once BOTH have
    /// elapsed, not the instant the cast bar finishes.
    /// </summary>
    [Fact]
    public async Task Fireball_TravelsAsARealSkillshot_DamageDoesNotLandUntilRealFlightTimeElapses()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away, directly in the flight path — well inside fireball's 500 Range

        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs only — the cast has resolved and launched the shot, but the shot itself has only just begun its ~500ms flight
        Assert.Equal(1000, dummy.Health.Hp); // cast landed, but the shot is still mid-flight — no damage yet

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // another full second — comfortably past the ~500ms flight time
        Assert.Equal(1000 - 80, dummy.Health.Hp); // 40 + 80*AP/100, AP=50 (baseline, no staff) -> 40+40=80 — now landed
    }

    /// <summary>
    /// Client-side rendering needs to know a shot actually launched (so it can draw the flight) and how it
    /// resolved (so it can stop drawing it) — covers <see cref="SkillshotController.Launch"/>'s
    /// <see cref="SkillshotLaunched"/>/<see cref="SkillshotResolved"/> publishes end to end (see
    /// <see cref="GameEventBroadcaster"/>'s "SkillshotLaunch"/"SkillshotEnd" wire translation), using the
    /// same setup as <see cref="Fireball_TravelsAsARealSkillshot_DamageDoesNotLandUntilRealFlightTimeElapses"/>.
    /// </summary>
    [Fact]
    public async Task Fireball_PublishesSkillshotLaunchedAndResolved_ForClientSideFlightRendering()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away, directly in the flight path
        var player = bundle.Entities.GetPlayer(1);

        SkillshotLaunched launched = null;
        var launchedCount = 0;
        bundle.Events.Subscribe<SkillshotLaunched>(e => { launched = e; launchedCount++; });
        SkillshotResolved resolved = null;
        var resolvedCount = 0;
        bundle.Events.Subscribe<SkillshotResolved>(e => { resolved = e; resolvedCount++; });

        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs only — the shot has launched but is still mid-flight
        Assert.Equal(1, launchedCount);
        Assert.Same(player, launched.Caster);
        Assert.Equal(player.Position, launched.Origin); // caster's position at the moment of launch
        Assert.Equal(400, launched.SpeedUnitsPerSec); // fireball's authored ProjectileSpeed
        Assert.Equal(0, resolvedCount); // still mid-flight — no resolution published yet

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1000, 33)); // comfortably past the ~500ms flight time
        Assert.Equal(1, resolvedCount); // published exactly once, not per-step
        Assert.True(resolved.Hit);
    }

    /// <summary>
    /// A real, dodgeable skillshot: direction is locked at launch (the target's position the instant the
    /// cast resolves), never recomputed — unlike the homing, locked-target <see cref="ProjectileController"/>
    /// auto-attack model. Moving the target off the flight line after the shot has launched (the same direct-
    /// mutation technique <see cref="ApproachControllerTests.Recheck_WithAnUnmovedTarget_DoesNotReissueTheMoveCommand"/>
    /// already uses to simulate an actor having moved) makes the shot miss entirely once it exhausts its
    /// MaxTravel (== the skill's own Range) — a genuine fizzle, not a targetGone interruption, since the cast
    /// itself was perfectly valid and already fully resolved (mana/cooldown spent, CastResolved deferred only
    /// until the shot's own fizzle/impact — see <see cref="SkillsController.LaunchSkillshotForCast"/>'s own doc
    /// comment).
    /// </summary>
    [Fact]
    public async Task Fireball_MissesEntirely_IfTheTargetMovesOutOfTheHitboxRadiusBeforeImpact()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

        CastResolved resolved = null;
        var resolvedCount = 0;
        bundle.Events.Subscribe<CastResolved>(e => { resolved = e; resolvedCount++; });
        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);
        SkillshotResolved shotResolved = null;
        var shotResolvedCount = 0;
        bundle.Events.Subscribe<SkillshotResolved>(e => { shotResolved = e; shotResolvedCount++; });

        await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — the shot has now launched, direction locked toward (400,500)

        // Simulate the dummy having moved off the flight line (the vertical line X=400) by well more than
        // SkillshotHitboxRadius (30) — a real dodge, happening after the shot's direction was already fixed.
        dummy.Movement.Pos = new Position(700, 300, 0);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1500, 33)); // well past the ~1250ms it'd take the shot to travel its full 500-unit Range (400 units/sec) and fizzle

        Assert.Equal(1000, dummy.Health.Hp); // never hit — a genuine miss, not merely "target gone"
        Assert.Null(interrupted); // the cast itself was valid throughout — no CastInterrupted, just a shot that didn't connect
        Assert.NotNull(resolved); // mana/cooldown were already spent when the cast resolved
        Assert.Equal(1, resolvedCount); // CastResolved fires exactly once — deferred until the shot's fizzle, not double-published
        Assert.Equal(1, shotResolvedCount); // client-facing SkillshotResolved also fires exactly once
        Assert.False(shotResolved.Hit); // a genuine dodge — the shot never connected with anything before exhausting its Range
    }

    /// <summary>
    /// Fireball's splash (<see cref="SkillCastParams.Radius"/>=70, authored on this row) fans out around the
    /// IMPACT point once the direct hit is confirmed — a bystander close to the direct-hit target but never
    /// itself within the shot's own <see cref="SkillConfig.SkillshotHitboxRadius"/> (30) still takes damage.
    /// </summary>
    [Fact]
    public async Task Fireball_SplashRadius_AlsoHitsANearbyBystander_NotJustTheDirectHitTarget()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var directHit = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away, directly in the flight path
        var bystander = bundle.Npcs.Spawn(Dummy, new Position(450, 495, 0)); // ~50 units from directHit (within the 70 splash Radius), but ~50 units off the X=400 flight line itself (outside the 30-unit hitbox), so it's never the direct-hit target

        await bundle.Skills.HandleCastStartAsync(1, Fireball, directHit.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(2200, 33)); // CastTimeMs (1200) + comfortably past the ~500ms flight time

        Assert.Equal(1000 - 80, directHit.Health.Hp); // direct hit: 40 + 80*AP/100, AP=50 -> 80
        Assert.Equal(1000 - 80, bystander.Health.Hp); // splash: same skill effect applied a second time, once, via the impact-point AoE
    }

    /// <summary>
    /// Regression test for the union-based splash logic in <see cref="SkillsController.LaunchSkillshotForCast"/>:
    /// arcane_missiles' Sheet row leaves Radius unauthored (defaults to 0), meaning NO splash at all — not
    /// "hits everyone found nearby". Mirrors <see cref="Fireball_SplashRadius_AlsoHitsANearbyBystander_NotJustTheDirectHitTarget"/>'s
    /// exact bystander placement, just with a skill whose Radius is 0.
    /// </summary>
    [Fact]
    public async Task ArcaneMissiles_ZeroRadius_OnlyHitsTheDirectHitTarget_NeverABystander()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var directHit = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away — inside arcane_missiles' 450-unit Range
        var bystander = bundle.Npcs.Spawn(Dummy, new Position(450, 495, 0)); // same near-impact placement as the fireball splash test above

        await bundle.Skills.HandleCastStartAsync(1, ArcaneMissiles, directHit.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1500, 33)); // CastTimeMs (800) + comfortably past the ~400ms flight time (200 units at 500/sec)

        Assert.Equal(1000 - 50, directHit.Health.Hp); // direct hit: 25 + 50*AP/100, AP=50 -> 50
        Assert.Equal(1000, bystander.Health.Hp); // untouched — Radius:0 means no splash, proven here rather than just assumed
    }

    [Fact]
    public async Task HeroicStrike_CooldownGatesASecondCast()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(970, dummy.Health.Hp); // first cast landed: 1000-30

        CastInterrupted interrupted = null;
        bundle.Events.Subscribe<CastInterrupted>(e => interrupted = e);
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null); // immediately re-cast — still on its 3000ms cooldown
        Assert.Equal(970, dummy.Health.Hp); // rejected, no second hit
        Assert.Equal("cooldown", interrupted?.Reason);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(3000, 33)); // wait out the cooldown
        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Equal(940, dummy.Health.Hp); // cooldown elapsed — second hit lands: 970-30
    }

    /// <summary>
    /// Covers charge's own data-driven MeleeStandoff/KnockbackDistance/DashSpeed (SkillCastTemplate fields
    /// authored on the "SkillCasts" Sheet tab, no longer C# constants — see SkillsController.Resolve's
    /// ChargeSkillId case) end to end: the real skill_casts.json this bundle loads (same file GameDataSync
    /// just regenerated with charge's MeleeStandoff=50/KnockbackDistance=80/DashSpeed=500 row) has to
    /// actually flow through GameData.GetSkillCast into this reposition/knockback/travel-time math for these
    /// numbers to come out right — a test that would fail if any value were still 0 (the record's default)
    /// or read from the wrong column.
    ///
    /// Unlike the old instant-teleport charge (MovementController.Blink), charge is now a REAL,
    /// visibly-traveled dash (MovementController.ChargeTo) — the caster physically moves toward the melee
    /// standoff point over real time at DashSpeed, the same interpolated-move machinery an ordinary walk
    /// uses, not an instant snap. This test proves that travel time exists (asserting the caster is NOT yet
    /// at the destination the instant the cast resolves) and that the hit/knockback only land once the dash
    /// actually arrives, not before.
    /// </summary>
    [Fact]
    public async Task Charge_DashesToMeleeStandoffOverRealTravelTime_ThenKnocksTheTargetBackOnArrival()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away — inside charge's 300-unit Range, no approach needed

        await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
        Assert.False(player.Movement.IsMoving); // winding up: Charge has a 600ms cast time, nothing moves yet
        Assert.Equal(300, player.Position.Y);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // Charge's 600ms cast time: the caster stands and winds up, the dash starts when it elapses

        // Dash target: MeleeStandoff (50) units short of the dummy's (400,500) position, along the straight
        // line from the caster's own pre-cast (400,300): StandoffPoint((400,300),(400,500),50) = (400,450) —
        // 150 units away. At DashSpeed (500 units/sec) that's a real ~300ms (10 ticks @ 33ms) trip, not an
        // instant snap: the moment the cast resolves, the dash has only just started.
        Assert.True(player.Movement.IsMoving); // a real, in-flight move — not an instant teleport
        Assert.NotEqual(450, player.Position.Y); // not yet at the destination — travel time hasn't elapsed
        Assert.Equal(1000, dummy.Health.Hp); // the hit hasn't landed yet either — it waits for arrival
        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Charging)); // mid-dash, movement is claimed

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past the ~300ms dash travel time

        Assert.False(player.Movement.IsMoving); // arrived — dash complete
        Assert.Equal(400, player.Position.X);
        Assert.Equal(450, player.Position.Y); // the last hop ends on the standoff point (50 short of the dummy at y=500)
        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Charging)); // Charging expires right on arrival — removed deterministically by ChargeTo's own arrival callback, not left to BuffTickController's sweep

        // The hit lands only once the dash arrived, and the knockback is a timed hard control: the dummy is stunned and
        // FLIES 120 units away from the caster's new (400,450) position (straight along the same axis, to (400,620)) at
        // 240 units/sec, ~500ms, instead of snapping there.
        Assert.True(dummy.Health.Hp < 1000);
        Assert.True(dummy.Battle.HasStatusEffect(StatusEffectKind.Stun));
        Assert.True(dummy.Movement.IsMoving);
        Assert.Equal(400, dummy.Movement.DestPos.X);
        Assert.Equal(620, dummy.Movement.DestPos.Y);
        Assert.NotEqual(620, dummy.Position.Y); // still in the air

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(560, 33)); // past the ~500ms flight
        Assert.False(dummy.Movement.IsMoving);
        Assert.False(dummy.Battle.HasStatusEffect(StatusEffectKind.Stun)); // the stun ends the instant it lands
        Assert.Equal(400, dummy.Position.X);
        Assert.Equal(620, dummy.Position.Y);
    }

    /// <summary>
    /// A manual move command (the player's own right-click-to-move, see MovementService.HandleMoveRequestAsync)
    /// issued mid-dash must be refused — StatusEffectKind.Charging claims movement control the same way Root
    /// already does (see MovementController.ClaimsMovementControl), so ScheduleMove's guard silently ignores
    /// it, same "refused outright, never started" assertion style RootEffectTests.RootedActor_MovementRequestIsRefused_UntilTheRootExpires
    /// already uses for Root. Crucially, the dash's OWN scripted movement (ChargeTowardTarget's own hop-by-hop
    /// DoScheduleMove calls, bypassing ScheduleMove's guard, same as ApplyFear's own flee move) is NOT itself
    /// blocked by the very status it just applied. Charge's real cast shape is a homing flight (see
    /// MovementController.ChargeTowardTarget): for a target that stands still, one move straight to the standoff point (450) -
    /// the manual-move-refused assertion below checks that the in-flight move was left untouched.
    /// See Charge_ReAimsMidDash_WhenTheTargetMovesBetweenHops for the re-aiming behavior.
    /// </summary>
    [Fact]
    public async Task ManualMove_DuringCharge_IsRefused_UntilTheDashArrives()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

        await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // Charge's 600ms cast time: the caster stands and winds up, the dash starts when it elapses
        Assert.True(player.Movement.IsMoving); // the dash's first hop, already under way

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(800, 800, 0)); // a manual move command mid-dash
        // The dash must be genuinely UNTOUCHED, not merely "replaced by nothing" — MovementController.MoveTo
        // used to call InterruptMovement() unconditionally before ever reaching ScheduleMove's own
        // ClaimsMovementControl guard, so a refused manual move still silently cancelled the dash's own
        // scheduled arrival (IsMoving flips false right here, stranding the actor mid-flight, never firing
        // the hop chain's onArrived callback — losing the hit entirely and leaving the client's last known
        // position at whatever midpoint the dash happened to be interrupted at, not its real destination).
        // DestPos alone doesn't catch this (InterruptMovement never touches that field, so it looks
        // unchanged either way) — IsMoving is the assertion that actually distinguishes "refused outright"
        // from "silently cancelled, then blocked from restarting".
        Assert.True(player.Movement.IsMoving); // still genuinely in flight — the manual move never touched it
        Assert.Equal(400, player.Movement.DestPos.X); // still the dash's own (first-hop) destination — the manual command never took effect
        Assert.Equal(450, player.Movement.DestPos.Y); // one flight all the way to the standoff point (50 short of the dummy at y=500)

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past both hops' combined travel time
        Assert.False(player.Movement.IsMoving); // now false because the dash genuinely arrived, not because the earlier manual move stranded it
        Assert.Equal(400, player.Position.X); // landed exactly where the dash was actually headed
        Assert.Equal(450, player.Position.Y);
        Assert.True(dummy.Health.Hp < 1000); // the dash's own onArrived callback fired for real — the hit landed, proving it wasn't silently lost to the earlier manual move attempt

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(800, 800, 0)); // Charging has expired — now it goes through normally
        Assert.True(player.Movement.IsMoving);
        Assert.Equal(800, player.Movement.DestPos.X);
        Assert.Equal(800, player.Movement.DestPos.Y);
    }

    /// <summary>
    /// The actual point of MovementController.ChargeTowardTarget over the old fixed-destination ChargeTo: a
    /// target that sidesteps mid-dash is followed, not evaded. The dummy starts 150 units north (a 50-unit
    /// standoff leaves 100 units to cover — two 75-unit hops at 500 units/sec), so hop 1 heads due north
    /// exactly like a straight-line dash would. While hop 1 is still in flight, the dummy sidesteps 300 units
    /// due east; when hop 1 lands and re-aims (see MovementController.ChargeHop), hop 2 must head toward the
    /// dummy's NEW position, not continue straight north along the original line.
    /// </summary>
    [Fact]
    public async Task Charge_ReAimsMidDash_WhenTheTargetMovesBetweenHops()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 450, 0)); // 150 units north
        dummy.Behavior.SetBehavior(null, dummy.BehaviorCtx); // clear the default WanderBehavior — its own WanderRadius:0 would otherwise fight the manual reposition below, re-steering the dummy back toward its spawn position

        await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // Charge's 600ms cast time: the caster stands and winds up, the dash starts when it elapses
        Assert.Equal(400, player.Movement.DestPos.X); // one flight straight north, to the standoff point of the dummy's spawn position
        Assert.Equal(400, player.Movement.DestPos.Y);

        dummy.Position = new Position(700, 375, 0); // dummy sidesteps due east while the flight is in the air

        bundle.Loop.AdvanceTicks(2); // the watch sees it and re-aims off the dummy's NEW position
        Assert.True(player.Movement.IsMoving); // still charging
        Assert.True(player.Movement.DestPos.X > 450, $"the flight should head east now, dest x={player.Movement.DestPos.X}"); // not the original north-south line (x stays 400)
    }

    /// <summary>A target that does not move at all costs no recalculation: the whole charge is one move, one MoveStart.</summary>
    [Fact]
    public async Task Charge_AtAStandingTarget_IsOneFlight()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));
        dummy.Behavior.SetBehavior(null, dummy.BehaviorCtx);
        var legs = new List<Position>();
        bundle.Events.Subscribe<ActorMoveStarted>(e => { if (e.Actor.Id == player.Id) legs.Add(e.Dest); });

        await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600 + 400, 33));

        Assert.Single(legs);
        Assert.Equal(450, legs[0].Y);
        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Charging));
        Assert.True(dummy.Health.Hp < 1000);
    }

    /// <summary>
    /// The user's reported case: the target steps away once during the flight. That costs one re-aim (a second MoveStart), nothing trails it after
    /// the landing. A step in the flight's LAST tick is not followed at all: that flight was already decided to be the final one, the hit lands.
    /// </summary>
    [Fact]
    public async Task Charge_AtATargetThatStepsAway_ReAimsOnceAndThenLands_AndIgnoresAStepInTheLastTick()
    {
        foreach (var stepInLastTick in new[] { false, true })
        {
            using var bundle = TestServices.Build();
            await bundle.Characters.AttachOrCreateAsync(1);
            var player = bundle.Entities.GetPlayer(1);
            var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 450, 0));
            dummy.Behavior.SetBehavior(null, dummy.BehaviorCtx);
            var legs = new List<Position>();
            bundle.Events.Subscribe<ActorMoveStarted>(e => { if (e.Actor.Id == player.Id) legs.Add(e.Dest); });

            await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // the flight (100 units, 200 ms = 7 ticks) starts
            Assert.Single(legs);

            bundle.Loop.AdvanceTicks(stepInLastTick ? 6 : 2);
            dummy.Position = new Position(400, 453, 0); // steps 3 units away
            bundle.Loop.AdvanceTicks(20);

            Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Charging));
            Assert.True(dummy.Health.Hp < 1000);
            if (stepInLastTick) { Assert.Single(legs); Assert.Equal(400, player.Position.Y); }
            else { Assert.Equal(2, legs.Count); Assert.Equal(403, player.Position.Y); }
        }
    }

    /// <summary>
    /// A charge that cannot close on its target and does not get anywhere (here the target jumps to the other side of the caster every tick, so the
    /// caster only shuffles back and forth and the travelled distance never reaches the max) is abandoned after 3x the time it is meant to take
    /// (300 units at 500 units/sec = 0.6 s, so 1.8 s): Charging ends and the cast is reported interrupted.
    /// </summary>
    [Fact]
    public async Task Charge_ThatNeverGetsAnywhere_IsAbandonedAfterThreeTimesTheIntendedTime()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 450, 0));
        dummy.Behavior.SetBehavior(null, dummy.BehaviorCtx);
        var interrupted = new List<string>();
        bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == player.Id) interrupted.Add(e.Reason); });

        await bundle.Skills.HandleCastStartAsync(1, Charge, dummy.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33));
        var north = false;
        void Flip() { north = !north; dummy.Position = new Position(400, north ? 450 : 150, 0); bundle.Loop.AdvanceTicks(1); }

        for (var i = 0; i < (int)TickMath.ToTicks(1600, 33); i++) Flip(); // 1.6 s: still shuffling
        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Charging));
        Assert.Empty(interrupted);

        for (var i = 0; i < (int)TickMath.ToTicks(400, 33); i++) Flip(); // past 1.8 s
        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Charging));
        Assert.Equal(new[] { "targetGone" }, interrupted);
        Assert.Equal(1000, dummy.Health.Hp);
    }

    private static readonly NpcTemplate Fragile = new(
        TemplateId: 902, Name: "SkillTestFragile",
        Stats: new Stats { Health = 5, AttackDamage = 1 });

    /// <summary>
    /// A kill by Charge leaves a body (NpcLife.Dead, in the grid) and the knockback that follows in the same skill still carries it: effects apply to
    /// a dead target exactly as to a living one. The body is announced gone only after the corpse time.
    /// </summary>
    [Fact]
    public async Task Charge_KillingTheTarget_LeavesACorpseThatIsStillShoved_ThenDespawns()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var fragile = bundle.Npcs.Spawn(Fragile, new Position(400, 500, 0));
        fragile.Behavior.SetBehavior(null, fragile.BehaviorCtx);
        var despawned = 0;
        bundle.Events.Subscribe<ActorDespawned>(e => { if (e.Entity.Id == fragile.Id) despawned++; });

        await bundle.Skills.HandleCastStartAsync(1, Charge, fragile.Id, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(600, 33)); // the cast
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(400, 33)); // the dash lands and kills (20 damage against 5 hp)
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(700, 33)); // the 120-unit knockback at 240/s (500 ms) has run its course on the body

        Assert.True(fragile.IsDead());
        Assert.Equal(NpcLife.Dead, fragile.Life);
        Assert.Contains(bundle.Grid.GetNearby(fragile.MapId, fragile.Position), e => e.Id == fragile.Id); // still in the world
        Assert.True(fragile.Position.Y >= 600, $"the body should have been shoved away from the caster, it is at y={fragile.Position.Y}");
        Assert.False(fragile.Battle.HasStatusEffect(StatusEffectKind.Stun));
        Assert.Equal(0, despawned);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(10000, 33));
        Assert.Equal(NpcLife.Despawned, fragile.Life);
        Assert.Equal(1, despawned);
    }

    [Fact]
    public async Task Knockback_IsAHardControl_NothingCanBeCastWhileFlying_ThenItWorksAgain()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(450, 300, 0));
        var started = new System.Collections.Generic.List<CastStarted>();
        bundle.Events.Subscribe<CastStarted>(e => { if (e.Caster.Id == 1) started.Add(e); });

        bundle.MovementCtl.KnockbackTimed(player, new Position(300, 300, 0), 100, 200); // flies 100 units east at 200/s: a 500ms stun
        Assert.True(player.Battle.HasStatusEffect(StatusEffectKind.Stun));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Empty(started); // refused while stunned
        Assert.Equal(1000, dummy.Health.Hp);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(560, 33));
        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Stun));
        Assert.Equal(500, player.Position.X);

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);
        Assert.Contains(started, e => e.CastTemplate.TemplateId == HeroicStrike);
    }

    [Fact]
    public async Task WhirlwindSlash_HitsEveryEnemyInRadius_ButNotOneOutsideIt()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var inRangeNear = bundle.Npcs.Spawn(Dummy, new Position(450, 300, 0)); // 50 units away — inside the 120 radius
        var inRangeFar = bundle.Npcs.Spawn(Dummy, new Position(400, 400, 0)); // 100 units away — inside the 120 radius
        var outOfRange = bundle.Npcs.Spawn(Dummy, new Position(600, 300, 0)); // 200 units away — outside the 120 radius

        await bundle.Skills.HandleCastStartAsync(1, WhirlwindSlash, null, null);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(500, 33)); // whirlwind_slash's 500ms cast time

        Assert.Equal(1000 - 15, inRangeNear.Health.Hp); // 15 + 40*AD/100, AD=0 -> 15
        Assert.Equal(1000 - 15, inRangeFar.Health.Hp);
        Assert.Equal(1000, outOfRange.Health.Hp); // untouched — outside the AoE radius
    }

    [Fact]
    public async Task Execute_TargetAboveHealthThreshold_OnlyBaseDamageApplies()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0)); // 100% HP — above the 30% threshold

        await bundle.Skills.HandleCastStartAsync(1, Execute, dummy.Id, null);

        Assert.Equal(1000 - 20, dummy.Health.Hp); // 20 + 40*AD/100, AD=0 -> 20; the HealthCondition-gated bonus never promotes
    }

    [Fact]
    public async Task Execute_TargetBelowHealthThreshold_BonusDamageAlsoApplies()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));
        dummy.Health.Hp = 250; // 25% of 1000 — below the 30% threshold

        await bundle.Skills.HandleCastStartAsync(1, Execute, dummy.Id, null);

        // Condition is evaluated against HP as it stood before this cast's own damage lands (250, not
        // 250-20): base (20) + bonus (60) = 80 against 250 remaining HP -> 170.
        Assert.Equal(170, dummy.Health.Hp);
    }

    [Fact]
    public async Task Blink_TeleportsCasterInstantly_WithNoCombatEffect()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var groundPos = new Position(600, 300, 0); // 200 units away — inside blink's 250-unit Range

        await bundle.Skills.HandleCastStartAsync(1, Blink, null, groundPos);

        Assert.Equal(600, player.Position.X); // landed exactly on the clicked point (within range)
        Assert.Equal(300, player.Position.Y);
        Assert.Equal(90, player.Mana.Mp); // 10 mana spent — nothing else: no damage, no buff, no status effect
    }

    [Fact]
    public async Task Blink_ClickBeyondRange_CapsDistanceInsteadOfFailing()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
        var player = bundle.Entities.GetPlayer(1);
        var farGroundPos = new Position(1400, 300, 0); // 1000 units away — far beyond the 250-unit Range

        await bundle.Skills.HandleCastStartAsync(1, Blink, null, farGroundPos);

        Assert.Equal(650, player.Position.X); // capped at 250 units toward the click point (400 + 250), not rejected outright
        Assert.Equal(300, player.Position.Y);
    }

    /// <summary>
    /// Covers <see cref="SkillEffectShown"/>'s "opt-in per skill" gate (see <see cref="SkillCastParams.EffectColor"/>'s
    /// own doc comment): heroic_strike's real Sheet row has no EffectColor authored (true of all ten skills
    /// at the time this test was written — the Sheet-authoring step is a separate, later pass, not part of
    /// this change), so its cast must publish nothing new at all — the exact backward-compatibility guarantee
    /// the whole feature depends on for every skill that hasn't opted in.
    /// </summary>
    [Fact]
    public async Task SkillEffectShown_DoesNotFire_ForARealSkillWithNoEffectColorAuthored()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0));

        var fired = new System.Collections.Generic.List<SkillEffectShown>();
        bundle.Events.Subscribe<SkillEffectShown>(e => fired.Add(e));

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);

        Assert.Empty(fired);
    }

    /// <summary>
    /// Covers all three of <see cref="SkillsController"/>'s <see cref="SkillEffectShown"/> publish sites
    /// (skillshot impact, frost_nova's ground AoE, whirlwind_slash's self-centered AoE) end to end, driven
    /// through the real cast pipeline (StartCast -> BeginCast -> Resolve/LaunchSkillshotForCast are all
    /// private, so a real <see cref="SkillService.HandleCastStartAsync"/> call is the only way in).
    ///
    /// The Sheet hasn't authored <see cref="SkillCastParams.EffectColor"/> on any real row yet at the time
    /// this test was written (grepping server/src/Data/config/skill_casts.json for "EffectColor" comes up
    /// empty), so this temporarily overlays <see cref="GameData"/>'s skill-casts table with a byte-for-byte
    /// copy of the real config directory whose fireball/frost_nova/whirlwind_slash rows additionally carry
    /// EffectColor/EffectDurationMs (every other row, and every other table, is untouched real content) —
    /// then restores the real data in a <c>finally</c> block, since <see cref="GameData"/> is a bare
    /// process-wide static and this test suite's other classes read it too. Once the Sheet is actually
    /// authored this overlay becomes unnecessary and the test could cast the three real skills directly
    /// instead — left as an overlay for now per this feature's own "don't block on Sheet timing" guidance.
    /// </summary>
    [Fact]
    public async Task SkillEffectShown_FiresAtAllThreePublishSites_WithAnAuthoredEffectColor()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_skillfx_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            var augmented = casts.ConvertAll(t =>
                t.SkillId is "fireball" or "frost_nova" or "whirlwind_slash"
                    ? t with { Params = t.Params with { EffectColor = "#ff4500", EffectDurationMs = 250 } }
                    : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build(); // loads the real config dir first...
            GameData.Load(tempConfigDir); // ...then overlays it with the EffectColor-augmented copy

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)

            var fired = new System.Collections.Generic.List<SkillEffectShown>();
            bundle.Events.Subscribe<SkillEffectShown>(e => fired.Add(e));

            // 1) Skillshot impact — fireball, same setup as Fireball_TravelsAsARealSkillshot... above.
            var fireballTarget = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0)); // 200 units away, directly in the flight path
            await bundle.Skills.HandleCastStartAsync(1, Fireball, fireballTarget.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(2200, 33)); // CastTimeMs (1200) + comfortably past the ~500ms flight time

            // 2) frost_nova's ground-targeted AoE.
            var groundPos = new Position(450, 300, 0);
            await bundle.Skills.HandleCastStartAsync(1, FrostNova, null, groundPos);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // frost_nova's own cast time

            // 3) whirlwind_slash's self-centered AoE — caster hasn't moved, still at (400,300).
            await bundle.Skills.HandleCastStartAsync(1, WhirlwindSlash, null, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(500, 33)); // whirlwind_slash's own cast time

            Assert.Equal(3, fired.Count); // exactly once per site, not double-published

            var skillshot = fired[0];
            // Impact lands wherever the shot's own hitbox radius (30) first reaches the stationary target,
            // not necessarily exactly on the target's own position — see SkillshotController.Step's
            // per-50ms-step travel math — so this asserts "close to the target", not an exact coordinate.
            Assert.True(CombatController.Distance(new Position(400, 500, 0), skillshot.Pos) <= 30);
            Assert.Equal(70, skillshot.Radius); // fireball's own authored Radius (70) already exceeds LaunchSkillshotForCast's 20-unit floor
            Assert.Equal("#ff4500", skillshot.Color);
            Assert.Equal(250, skillshot.DurationMs);

            var frostNova = fired[1];
            Assert.Equal(groundPos, frostNova.Pos); // the clicked point itself, not wherever the caster ended up
            Assert.Equal(100, frostNova.Radius); // frost_nova's own authored Radius, unmodified — already sized, no floor needed
            Assert.Equal("#ff4500", frostNova.Color);
            Assert.Equal(250, frostNova.DurationMs);

            var whirlwind = fired[2];
            Assert.Equal(new Position(400, 300, 0), whirlwind.Pos); // the caster's own position — never moved this test
            Assert.Equal(120, whirlwind.Radius); // whirlwind_slash's own authored Radius
            Assert.Equal("#ff4500", whirlwind.Color);
            Assert.Equal(250, whirlwind.DurationMs);
        }
        finally
        {
            GameData.Load(realConfigDir); // restore real data — GameData is a bare process-wide static every other test also reads
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }

    /// <summary>
    /// Covers <see cref="SkillCastParams.IsSkillshot"/>:false's HOMING flight model
    /// (<see cref="ProjectileController.LaunchForSkill"/> — see that method's own doc comment for why a
    /// homing skill shot routes through <see cref="ProjectileController"/>, not <see cref="SkillshotController"/>)
    /// — the mirror-image of <see cref="Fireball_MissesEntirely_IfTheTargetMovesOutOfTheHitboxRadiusBeforeImpact"/>:
    /// same target-relocation technique (direct <c>dummy.Movement.Pos</c> mutation) right after the shot
    /// launches, but this time the shot must re-aim and still connect, proving it isn't merely retracing the
    /// launch-time direction. Nothing authors <c>IsSkillshot</c> on any real Sheet row yet, so this uses the
    /// same synthetic byte-for-byte temp-config-dir overlay technique
    /// <see cref="SkillEffectShown_FiresAtAllThreePublishSites_WithAnAuthoredEffectColor"/> already
    /// established for <see cref="SkillCastParams.EffectColor"/>, just augmenting fireball's own row with
    /// <c>IsSkillshot:false</c> instead.
    /// </summary>
    [Fact]
    public async Task HomingSkillshot_StillLandsOnATarget_ThatMovesOffTheOriginalFlightLineAfterLaunch()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_homing_hit_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            var augmented = casts.ConvertAll(t =>
                t.SkillId == "fireball" ? t with { Params = t.Params with { IsSkillshot = false } } : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build(); // loads the real config dir first...
            GameData.Load(tempConfigDir); // ...then overlays it with the IsSkillshot:false-augmented copy

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
            var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

            ProjectileResolved shotResolved = null;
            var shotResolvedCount = 0;
            bundle.Events.Subscribe<ProjectileResolved>(e => { shotResolved = e; shotResolvedCount++; });

            await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — the shot has now launched, initial direction locked toward (400,500)

            // Same relocation technique as the fixed-direction miss test — a fixed-direction shot would now
            // fly harmlessly past this point and eventually fizzle against MaxTravel. This one re-aims toward
            // the dummy's live position every step instead.
            dummy.Movement.Pos = new Position(700, 300, 0);

            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // comfortably past the ~750ms it now takes (roughly 300 units at 400/sec) to home in on the relocated target — well inside fireball's own 500-unit Range/MaxTravel

            Assert.Equal(1000 - 80, dummy.Health.Hp); // 40 + 80*AP/100, AP=50 (baseline, no staff) -> 80 — it re-aimed and caught up, proving this isn't the dodgeable model
            Assert.Equal(1, shotResolvedCount); // resolved exactly once, not double-published
            Assert.True(shotResolved.Hit);
        }
        finally
        {
            GameData.Load(realConfigDir);
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }

    /// <summary>
    /// The other half of <see cref="SkillCastParams.IsSkillshot"/>:false's contract: it acts like an
    /// auto-attack (<see cref="ProjectileController"/>), so a target that dies mid-flight must fizzle it
    /// immediately rather than perversely retargeting or erroring — mirrors
    /// <see cref="SwingCombatTests.RangedProjectile_TargetDiesMidFlight_FizzlesWithoutApplyingDamage"/>'s own
    /// assertion shape, but kills the target via a direct <c>Health.Hp</c> mutation (same "direct-mutation to
    /// simulate an external state change" idiom <see cref="HomingSkillshot_StillLandsOnATarget_ThatMovesOffTheOriginalFlightLineAfterLaunch"/>
    /// above already uses for relocation) rather than a real damage-application call, since only the "already
    /// dead by the time Step runs" state matters here, not how it got that way.
    /// </summary>
    [Fact]
    public async Task HomingSkillshot_FizzlesImmediately_IfItsTargetDiesMidFlight()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_homing_death_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            var augmented = casts.ConvertAll(t =>
                t.SkillId == "fireball" ? t with { Params = t.Params with { IsSkillshot = false } } : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build();
            GameData.Load(tempConfigDir);

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
            var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

            ProjectileResolved shotResolved = null;
            var shotResolvedCount = 0;
            bundle.Events.Subscribe<ProjectileResolved>(e => { shotResolved = e; shotResolvedCount++; });
            CastResolved resolved = null;
            var resolvedCount = 0;
            bundle.Events.Subscribe<CastResolved>(e => { resolved = e; resolvedCount++; });

            await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — the shot has launched, still mid-flight, no Step() has run yet

            dummy.Health.Hp = 0; // kill the target directly, before the shot's next Step() would naturally reach it

            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // comfortably past when it would otherwise have caught up

            Assert.Equal(1, shotResolvedCount); // fizzled exactly once, immediately on the very next Step() — not double-published, no retargeting, no error
            Assert.False(shotResolved.Hit);
            Assert.Equal(0, dummy.Health.Hp); // clamped at 0, never touched again by a phantom impact
            Assert.Equal(1, resolvedCount); // CastResolved still fires exactly once, from the fizzle callback — mana/cooldown stay spent either way
        }
        finally
        {
            GameData.Load(realConfigDir);
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }

    /// <summary>
    /// Covers <see cref="SkillshotLaunched"/>'s <see cref="SkillshotLaunched.Radius"/>/<see cref="SkillshotLaunched.Color"/>/
    /// <see cref="SkillshotLaunched.OutlineColor"/> fields (see <see cref="SkillCastParams.ProjectileRadius"/>
    /// and its sibling params) carrying through end to end for a dodgeable skill (<c>IsSkillshot</c> left at
    /// its default, true) that authors non-default values — see
    /// <see cref="HomingSkillshot_PublishesProjectileLaunchedWithTheSkillsAuthoredVisual"/> below for the
    /// homing (<c>IsSkillshot:false</c>) mirror of this same coverage, on <see cref="ProjectileLaunched"/>
    /// instead.
    /// </summary>
    [Fact]
    public async Task SkillshotLaunched_CarriesThroughAuthoredVisualFields()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_skillshot_visuals_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            var augmented = casts.ConvertAll(t =>
                t.SkillId == "fireball"
                    ? t with { Params = t.Params with { ProjectileRadius = 15, ProjectileColor = "#123456", ProjectileOutlineColor = "#abcdef" } }
                    : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build();
            GameData.Load(tempConfigDir);

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
            var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

            SkillshotLaunched launched = null;
            bundle.Events.Subscribe<SkillshotLaunched>(e => launched = e);

            await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — the shot has launched

            Assert.NotNull(launched);
            Assert.Equal(15, launched.Radius);
            Assert.Equal("#123456", launched.Color);
            Assert.Equal("#abcdef", launched.OutlineColor);
        }
        finally
        {
            GameData.Load(realConfigDir);
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }

    /// <summary>
    /// The homing (<c>IsSkillshot:false</c>) mirror of <see cref="SkillshotLaunched_CarriesThroughAuthoredVisualFields"/>
    /// — proves the skill's own authored <see cref="SkillCastParams.ProjectileRadius"/>/sibling params still
    /// carry through end to end once <see cref="ProjectileController.LaunchForSkill"/> publishes
    /// <see cref="ProjectileLaunched"/> instead of <see cref="SkillshotLaunched"/> for this case (see that
    /// method's own doc comment for why).
    /// </summary>
    [Fact]
    public async Task HomingSkillshot_PublishesProjectileLaunchedWithTheSkillsAuthoredVisual()
    {
        var realConfigDir = System.IO.Path.Combine(System.AppContext.BaseDirectory, "Data", "config");
        var tempConfigDir = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "webrpg_test_homing_visuals_" + System.Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(tempConfigDir);
        try
        {
            foreach (var file in System.IO.Directory.EnumerateFiles(realConfigDir, "*.json"))
                System.IO.File.Copy(file, System.IO.Path.Combine(tempConfigDir, System.IO.Path.GetFileName(file)), overwrite: true);

            var jsonOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
            var castsPath = System.IO.Path.Combine(tempConfigDir, "skill_casts.json");
            var casts = JsonSerializer.Deserialize<System.Collections.Generic.List<SkillCastTemplate>>(System.IO.File.ReadAllText(castsPath), jsonOptions);
            var augmented = casts.ConvertAll(t =>
                t.SkillId == "fireball"
                    ? t with { Params = t.Params with { IsSkillshot = false, ProjectileRadius = 15, ProjectileColor = "#123456", ProjectileOutlineColor = "#abcdef" } }
                    : t);
            System.IO.File.WriteAllText(castsPath, JsonSerializer.Serialize(augmented, new JsonSerializerOptions { WriteIndented = true }));

            using var bundle = TestServices.Build();
            GameData.Load(tempConfigDir);

            await bundle.Characters.AttachOrCreateAsync(1); // (400,300)
            var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 500, 0));

            ProjectileLaunched launched = null;
            bundle.Events.Subscribe<ProjectileLaunched>(e => launched = e);

            await bundle.Skills.HandleCastStartAsync(1, Fireball, dummy.Id, null);
            bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(1200, 33)); // past CastTimeMs — the shot has launched

            Assert.NotNull(launched);
            Assert.Equal(15, launched.Radius);
            Assert.Equal("#123456", launched.Color);
            Assert.Equal("#abcdef", launched.OutlineColor);
        }
        finally
        {
            GameData.Load(realConfigDir);
            System.IO.Directory.Delete(tempConfigDir, recursive: true);
        }
    }

    /// <summary>
    /// BUG repro: neither <see cref="SkillService.HandleCastStartAsync"/> nor
    /// <see cref="SkillsController.StartCast"/>/<see cref="SkillsController.IsValidEnemyTarget"/> ever compare
    /// the caster's own <see cref="ActorBase.MapId"/> against the resolved target's — <c>IsValidEnemyTarget</c>
    /// only checks liveness and actor-kind (player-vs-Monster), and every downstream range/approach check
    /// (<see cref="CombatController.InRange"/>, <see cref="ApproachController"/>) is bare Euclidean distance
    /// with no <c>MapId</c> component at all, per the already-filed
    /// <c>GatherService</c>/<c>InteractableService</c>/<c>QuestService</c> entries in BUGS.md. A player only
    /// needs a valid, live <c>targetId</c> from a completely different map (cached from an earlier visit, or
    /// guessed — object ids are small sequential ints) and to stand at whatever raw X/Y that target's position
    /// happens to be on their OWN map; the cast resolves and damages an NPC no one on the caster's map can see,
    /// on a map the caster was never on. Same gap class, one more instance — see BUGS.md.
    /// </summary>
    [Fact(Skip = "BUG: SkillService/SkillsController never check caster.MapId against the target's MapId — see BUGS.md")]
    public async Task HeroicStrike_TargetIsOnACompletelyDifferentMapThanTheCaster_ShouldBeRejected()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1); // spawns at (400,300) on the default map

        // The only dummy anywhere in this test lives on a totally different, unrelated map, at the exact
        // same raw coordinates the player themselves spawned at on their own map.
        var dummy = bundle.Npcs.Spawn(Dummy, new Position(400, 300, 0), mapId: "test_skillcast_other_map");

        await bundle.Skills.HandleCastStartAsync(1, HeroicStrike, dummy.Id, null);

        // Expected: a target on a map the caster isn't on shouldn't be castable at all, regardless of raw
        // coordinate coincidence. Actual: nothing anywhere ever compares the two MapIds, so this resolves
        // exactly as if the dummy were genuinely local.
        Assert.Equal(1000, dummy.Health.Hp);
    }
}
