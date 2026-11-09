using Xunit;

/// <summary>
/// Direct coverage of <see cref="ApproachController.Approach"/> — the shared mechanical core extracted out
/// of <see cref="AttackMovementController"/>/<see cref="InteractMovementController"/>/<see cref="SkillsController"/>'s
/// three near-identical "approach into range, then act" loops. The existing extensive coverage for those
/// three callers (<see cref="SwingCombatTests"/>/<see cref="GatherTests"/>/<see cref="SkillCastTests"/>) all
/// passed unmodified after this extraction — proof the refactor didn't change any of their behavior — but
/// none of them call <see cref="ApproachController.Approach"/> directly, so none would fail if its shared
/// recheck/standoff/in-range math ever silently drifted for one caller without affecting the others. This
/// file exercises that one shared method directly instead, so it's the thing that would actually break if
/// the "shared" part of this refactor were only structural. <see cref="ApproachController"/> now owns the
/// full recheck loop itself (previously each caller re-invoked its own <c>Step</c> method as the
/// <c>onRecheck</c> callback) — these tests observe that the loop keeps running on its own schedule via
/// externally-visible side effects (a re-issued <c>MoveTo</c>, a fired <c>onArrived</c>/<c>onCancelled</c>)
/// rather than a caller-supplied recheck probe, since there's no such hook to supply anymore.
/// </summary>
public class ApproachControllerTests
{
    private const string ExternalInterruptionBug = "BUGS.md: 'A knockback (or any external move interruption) landing mid-approach permanently strands the approach when the target never moves' — remove Skip once ApproachController.Step reissues MoveTo whenever the actor isn't actually where it last commanded it to go, not just when the target's position changed.";

    private static readonly NpcTemplate Dummy = new(
        TemplateId: 951, Name: "ApproachControllerTestDummy",
        Stats: new Stats { Health = 1000, AttackDamage = 1 });

    [Fact]
    public void OutOfRange_CommandsMoveToTheStandoffPoint_AndReChecksAutomatically()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));
        var targetPos = new Position(200, 0, 0); // 200 units away — outside a 60-unit range

        var arrived = false;
        bundle.Approach.Approach(actor, () => targetPos, range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => arrived = true, onCancelled: _ => { });

        Assert.False(arrived); // still well outside range — no arrival yet
        Assert.True(actor.Movement.IsMoving); // MoveTo was actually issued
        // Standoff point: 45 units short of targetPos along the straight line from actor (0,0) to target
        // (200,0) — i.e. (155, 0), the same CombatController.StandoffPoint math every one of the three
        // callers already relied on individually before this extraction.
        Assert.Equal(155, actor.Movement.DestPos.X);
        Assert.Equal(0, actor.Movement.DestPos.Y);

        // Move the target further away right before the recheck is due — a re-issued MoveTo toward a NEW
        // standoff point is the only externally-observable proof the recheck loop actually re-ran on its
        // own internal schedule, now that ApproachController drives it without any caller involvement.
        targetPos = new Position(300, 0, 0);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past recheckMs
        Assert.False(arrived);
        Assert.Equal(255, actor.Movement.DestPos.X); // re-aimed toward the new target's own standoff point
    }

    [Fact]
    public void Recheck_WithAnUnmovedTarget_DoesNotReissueTheMoveCommand()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));
        var targetPos = new Position(200, 0, 0);

        bundle.Approach.Approach(actor, () => targetPos, range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => { }, onCancelled: _ => { });
        var firstDest = actor.Movement.DestPos;

        // Simulate the actor having ended up somewhere else since the first call (e.g. mid-stride at a
        // recheck) without touching the target's own position — directly mutating MovementState.Pos (with
        // IsMoving left false-equivalent for the read) bypasses the live wall-clock interpolation
        // ActorBase.Position normally goes through, giving deterministic control for the test. If Approach
        // recomputed the standoff point from the actor's current position on every recheck (instead of only
        // re-issuing when the TARGET moves), the destination below would shift with it; since the target
        // position returned is identical, it must not.
        actor.Movement.IsMoving = false;
        actor.Movement.Pos = new Position(50, 0, 0);

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past recheckMs — the recheck fires on its own now

        Assert.False(actor.Movement.IsMoving); // MoveTo was NOT reissued — nothing restarted movement
        Assert.Equal(firstDest, actor.Movement.DestPos); // stale destination from the first call, untouched
    }

    [Fact]
    public void AlreadyInRange_StopsAnInFlightMove_PublishesActorMoveStopped_AndFiresOnArrived()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));

        // Get the actor moving first (toward somewhere irrelevant to this test), so there's an in-flight
        // move for the next Approach call to interrupt — same "the approach's own MoveTo never gets an
        // explicit stop otherwise" scenario every one of the three real callers hits once their target
        // comes into range mid-stride.
        bundle.Approach.Approach(actor, () => new Position(500, 0, 0), range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => { }, onCancelled: _ => { });
        Assert.True(actor.Movement.IsMoving);

        ActorMoveStopped stopEvent = null;
        bundle.Events.Subscribe<ActorMoveStopped>(e => stopEvent = e);

        // Now approach a target the actor is already within range of — a fresh Approach() call replaces the
        // pending one above outright (one approach per actor), same "new command always wins" rule every
        // real caller relies on for retargeting.
        var nearTargetPos = new Position(30, 0, 0);
        var arrived = false;
        bundle.Approach.Approach(actor, () => nearTargetPos, range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => arrived = true, onCancelled: _ => { });

        Assert.True(arrived); // resolved synchronously — already in range
        Assert.False(actor.Movement.IsMoving); // interrupted, ready for the caller's own "arrived" action
        Assert.NotNull(stopEvent); // clients were told to stop interpolating too
    }

    /// <summary>
    /// New coverage for the responsibility <see cref="ApproachController"/> took over from its callers:
    /// re-validating the target on every recheck (not just once at the start), via the caller-supplied
    /// <c>checkInvalid</c> delegate — this is what lets a target dying mid-approach abort on the very next
    /// recheck tick instead of only being noticed on arrival.
    /// </summary>
    [Fact]
    public void CheckInvalid_FiringMidApproach_CancelsWithTheGivenReason()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));
        var targetPos = new Position(200, 0, 0);
        var invalid = false;

        string cancelledReason = null;
        bundle.Approach.Approach(actor, () => targetPos, range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => { }, onCancelled: reason => cancelledReason = reason,
            checkInvalid: () => invalid ? "targetGone" : null);

        Assert.Null(cancelledReason); // not invalid yet — the approach proceeded normally

        invalid = true; // simulate the target becoming invalid while still mid-approach
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past recheckMs — checkInvalid is re-evaluated here, before this recheck even looks at positions
        Assert.Equal("targetGone", cancelledReason);
    }

    /// <summary>
    /// <see cref="ApproachController.Cancel(IActor)"/> is the "caller already knows and is handling it"
    /// path (manual move, retarget, disconnect) — unlike <c>checkInvalid</c> failing, it must NOT invoke
    /// <c>onCancelled</c>, since the caller that called <c>Cancel</c> is the one driving this, not something
    /// this class noticed on its own.
    /// </summary>
    [Fact]
    public void Cancel_DoesNotInvokeOnCancelled()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));

        var cancelledCount = 0;
        bundle.Approach.Approach(actor, () => new Position(200, 0, 0), range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => { }, onCancelled: _ => cancelledCount++);

        bundle.Approach.Cancel(actor);
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // past the recheck that would have fired had Cancel not killed it

        Assert.Equal(0, cancelledCount);
    }

    /// <summary>
    /// BUG (see BUGS.md): an external interruption of the actor's in-flight move — e.g.
    /// <see cref="MovementController.Knockback"/>, exactly what <see cref="CombatController.ApplyOnHitEffects"/>
    /// fires on any landed hit from an attacker with a real, already-shipped <see cref="NpcParams.KnockbackDistance"/>
    /// (see <see cref="KnockbackTests"/>) — goes straight through <see cref="MovementController"/> with no way
    /// for <see cref="ApproachController"/> to find out its own commanded move got cut short. Combined with
    /// <see cref="Recheck_WithAnUnmovedTarget_DoesNotReissueTheMoveCommand"/>'s own documented "don't reissue
    /// MoveTo unless the target moved" optimization, a knockback that stops the actor well short of its
    /// standoff point — while the target itself never moves — permanently strands the approach: the actor
    /// never resumes moving, and the recheck loop just keeps confirming it's still out of range forever.
    /// </summary>
    [Fact(Skip = ExternalInterruptionBug)]
    public void ExternalInterruptionMidApproach_WithAnUnmovedTarget_ShouldResumeTheApproach_ButCurrentlyStrandsItForever()
    {
        using var bundle = TestServices.Build();
        var actor = bundle.Npcs.Spawn(Dummy, new Position(0, 0, 0));
        var targetPos = new Position(200, 0, 0);

        bundle.Approach.Approach(actor, () => targetPos, range: 60, standoff: 45, recheckMs: 300,
            onArrived: () => { }, onCancelled: _ => { });
        Assert.True(actor.Movement.IsMoving); // approach kicked off normally, heading for the standoff point (155,0)

        // A landed hit's knockback shoves the actor away from (300,0) — i.e. further from the target, to
        // roughly (-20,0) — cutting the in-flight approach move short without ApproachController's
        // involvement at all.
        bundle.MovementCtl.Knockback(actor, new Position(300, 0, 0), distance: 20);
        Assert.False(actor.Movement.IsMoving); // knocked to a dead stop, nowhere near the standoff point

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(300, 33)); // the next scheduled recheck fires

        // Expected (once fixed): the recheck notices the actor never actually reached the standoff point and
        // resumes moving it there. Actual (the bug): the target's position hasn't changed since the original
        // MoveTo was issued, so the recheck's "only reissue when the target moved" guard skips re-commanding
        // the move — the actor just sits at the knockback's landing spot forever.
        Assert.True(actor.Movement.IsMoving);
    }
}
