using System;
using System.Collections.Concurrent;

/// <summary>
/// The shared mechanical core of every "approach into range, then act" controller
/// (<see cref="InteractMovementController"/>/<see cref="SkillsController"/> — the latter for both real
/// skills and the regular-attack cast, <c>CastShape.AutoAttack</c>): owns the full pursue-until-in-range
/// loop itself via its own <see cref="ApproachIntent"/> (one per actor, keyed by <see cref="IActor.Id"/> —
/// a new <see cref="Approach"/> call always replaces whatever was pending for that actor, same "one
/// channeled thing" rule <see cref="SkillsController"/>'s own <c>CastIntent</c> already enforces). Each
/// caller supplies a target-position getter (a live actor's <c>.Position</c>, or a fixed ground point
/// wrapped in a trivial lambda — this class has no opinion on what it's approaching), its own validity
/// check (<paramref name="checkInvalid"/> below — <see cref="Approach"/>'s own doc comment), and the two
/// terminal callbacks. Previously each caller reimplemented its own recheck-driving <c>Step</c> method
/// purely to re-invoke the old <c>TryApproach</c>; that responsibility now lives entirely here.
/// </summary>
public class ApproachController
{
    private class ApproachIntent
    {
        public int ActorId;
        public IActor Actor;
        public Func<Position> TargetPosition;
        public double Range;
        public double Standoff;
        public long RecheckMs;
        public Func<string> CheckInvalid;
        public Action OnArrived;
        public Action<string> OnCancelled;
        public Position LastCommandedTargetPos;
        public Guid? RecheckId;
        public bool Done;
    }

    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly MovementController _movement;
    private readonly ConcurrentDictionary<int, ApproachIntent> _active = new();

    public ApproachController(TickScheduler scheduler, TickClock clock, MovementController movement)
    {
        _scheduler = scheduler;
        _clock = clock;
        _movement = movement;
    }

    /// <summary>
    /// Starts (or replaces) <paramref name="actor"/>'s approach toward <paramref name="targetPosition"/>'s
    /// LIVE value (re-read every recheck, not snapshotted here) until within <paramref name="range"/> of it,
    /// rechecking every <paramref name="recheckMs"/> while out of range. Fires <paramref name="onArrived"/>
    /// once in range (having already stopped the actor's movement, same as before); fires
    /// <paramref name="onCancelled"/> with a reason if <paramref name="checkInvalid"/> ever returns non-null
    /// — checked on every recheck INCLUDING this very first one, so an already-invalid target aborts
    /// synchronously before this call even returns, the same way an already-in-range actor arrives
    /// synchronously. <paramref name="checkInvalid"/> is this class's substitute for every caller's old
    /// per-recheck validity re-check (target dead? still interactable?) that used to happen naturally
    /// because the caller's own <c>Step</c> was what got re-invoked each recheck; centralizing the loop here
    /// would otherwise silently lose that responsiveness (a target going invalid mid-approach would only be
    /// noticed on arrival, not on the very next recheck) — this callback is how a caller keeps it.
    /// <paramref name="onCancelled"/> does NOT fire for an externally-initiated <see cref="Cancel(IActor)"/>
    /// — see that method's own doc comment for why.
    /// </summary>
    public void Approach(IActor actor, Func<Position> targetPosition, double range, double standoff, long recheckMs,
        Action onArrived, Action<string> onCancelled, Func<string> checkInvalid = null)
    {
        Cancel(actor.Id);
        var intent = new ApproachIntent
        {
            ActorId = actor.Id,
            Actor = actor,
            TargetPosition = targetPosition,
            Range = range,
            Standoff = standoff,
            RecheckMs = recheckMs,
            CheckInvalid = checkInvalid,
            OnArrived = onArrived,
            OnCancelled = onCancelled,
        };
        _active[actor.Id] = intent;
        Step(intent);
    }

    public void Cancel(IActor actor) => Cancel(actor.Id);

    /// <summary>
    /// Silent stop: kills the pending recheck timer (if any) and forgets the intent, but does NOT invoke
    /// <c>onCancelled</c> — for a caller that is itself already mid-handling its own cancellation (manual
    /// move, retarget, disconnect) and doesn't need a callback to tell it something it already knows and is
    /// already reacting to inline. <c>onCancelled</c> exists only for the direction this class notices on
    /// its own (<c>checkInvalid</c> failing) that the caller wasn't expecting. Idempotent/no-op if
    /// <paramref name="actorId"/> has no active approach.
    /// </summary>
    public void Cancel(int actorId)
    {
        if (!_active.TryRemove(actorId, out var intent) || intent.Done) return;
        intent.Done = true;
        if (intent.RecheckId.HasValue) _scheduler.Cancel(intent.RecheckId.Value);
    }

    private void Step(ApproachIntent intent)
    {
        if (intent.Done) return;

        var invalidReason = intent.CheckInvalid?.Invoke();
        if (invalidReason != null)
        {
            Finish(intent);
            intent.OnCancelled(invalidReason);
            return;
        }

        var actor = intent.Actor;
        var actorPos = actor.Position;
        var targetPos = intent.TargetPosition();

        if (!CombatController.InRange(actorPos, targetPos, intent.Range))
        {
            // Standoff point computed from the actor's position *now* (first time we notice we're out of
            // range this recheck), not recomputed on every re-check, so a move already in flight isn't
            // restarted every recheckMs unless the live target position actually changed.
            if (intent.LastCommandedTargetPos == null || intent.LastCommandedTargetPos != targetPos)
            {
                var standoffDest = CombatController.StandoffPoint(actorPos, targetPos, intent.Standoff);
                _movement.MoveTo(actor, standoffDest);
                intent.LastCommandedTargetPos = targetPos;
            }
            var recheckTick = _clock.CurrentTick + TickMath.ToTicks(intent.RecheckMs, _clock.TickLengthMs);
            intent.RecheckId = _scheduler.Schedule(recheckTick, () => Step(intent));
            return;
        }

        // Already within range — but if the actor is GENUINELY MID-TRANSIT under someone else's claim
        // (Root/Fear/Charging, see MovementController.IsMovementClaimed's own doc comment), it isn't
        // actually free to stop-and-act yet. Concretely: AttackBehavior's own periodic auto-attack
        // re-approach can race a gore_charge dash whose travel path happens to pass through/near this same
        // target — without this check, the instant that live position reads as "in range," this branch
        // would go on to fire onArrived and start a whole separate cast on top of the dash (the StopMoving
        // just below refuses to touch a claimed move by itself, but that alone can't stop onArrived from
        // firing). Treat this exactly like "not in range yet" instead — recheck later rather than stealing
        // control. Gated on IsMoving too — a STATIONARY
        // actor already sitting in range has nothing to steal (Root's own "refuses movement, can still
        // fight back" design, and a Feared actor not yet/no-longer fleeing, both need this branch to fall
        // through to the ordinary arrival below, same as before this fix existed).
        if (actor.Movement.IsMoving && _movement.IsMovementClaimed(actor))
        {
            var recheckTick = _clock.CurrentTick + TickMath.ToTicks(intent.RecheckMs, _clock.TickLengthMs);
            intent.RecheckId = _scheduler.Schedule(recheckTick, () => Step(intent));
            return;
        }

        _movement.StopMoving(actor); // publishes only if the actor is actually walking; a walking-and-claimed actor was already deferred above
        Finish(intent);
        intent.OnArrived();
    }

    private void Finish(ApproachIntent intent)
    {
        intent.Done = true;
        _active.TryRemove(intent.ActorId, out _);
    }
}
