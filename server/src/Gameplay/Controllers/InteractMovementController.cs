using System;
using System.Collections.Concurrent;

/// <summary>
/// Drives every actor's active "channel this interaction" intent against an <see cref="IGatherable"/>:
/// approaches while out of range (walk up to just inside <see cref="IGatherable.InteractRange"/>, via the
/// shared <see cref="ApproachController"/> — exactly like <see cref="SkillsController"/> does for its own
/// casts, auto-attack included), then holds for
/// <see cref="IGatherable.DurationMs"/> once in range before resolving — re-validating the target still
/// exists/<see cref="IGatherable.CanInteract"/> both when the channel starts and when it finishes, since
/// someone else may have finished it first while this one was waiting. Fully generic over what the target
/// actually is (a <see cref="ResourceNodeEntity"/> today; a future long, non-combat NPC/world-object
/// interaction could reuse this the same way) — resolving *what happens* on success is entirely the
/// caller's job via <paramref name="onComplete"/> (see <see cref="GatherController"/>), this class only
/// owns getting the actor there and waiting out the timer. A single shared instance, one active intent per
/// actor id, same singleton-with-internal-dictionary shape as <see cref="SkillsController"/>.
/// </summary>
public class InteractMovementController
{
    // Same defaults CombatConfig.ApproachStandoff/ApproachRecheckMs use — not worth a shared config
    // object for two constants, same reasoning every other controller's own small consts already follow
    // (e.g. MerchantController.InteractRange).
    private const double ApproachStandoff = 45.0;
    private const long ApproachRecheckMs = 300;

    private class Intent
    {
        public IGatherable Target;
        public Guid? PendingId; // the channel-resolve timer only, now — the approach phase's own pending state lives inside ApproachController
        public bool Cancelled;
        public Action<IActor, IGatherable> OnComplete;
        public Action<IActor> OnUnavailable;
    }

    private readonly EntityRegistry _entities;
    private readonly TickScheduler _scheduler; // only needed here to cancel a still-pending channel-resolve PendingId — the approach phase's own schedule lives in ApproachController
    private readonly TickClock _clock; // still needed for the channel-resolve timer's own tick math (BeginCast-equivalent), not the approach phase
    private readonly ApproachController _approach;
    private readonly GameEventBus _events;
    private readonly ConcurrentDictionary<int, Intent> _active = new(); // actor id -> intent

    public InteractMovementController(EntityRegistry entities, TickScheduler scheduler, TickClock clock, ApproachController approach, GameEventBus events)
    {
        _entities = entities;
        _scheduler = scheduler;
        _clock = clock;
        _approach = approach;
        _events = events;
    }

    /// <summary>
    /// Starts (or retargets) an interaction intent for this actor. A no-op if the actor already has a
    /// live intent against this same target (same "don't restart an in-flight channel" rule
    /// <see cref="SkillsController.StartCast"/> applies). If the target isn't currently
    /// <see cref="IGatherable.CanInteract"/> — already, or it becomes so mid-approach, or someone else's
    /// channel wins the race first — <paramref name="onUnavailable"/> fires instead of
    /// <paramref name="onComplete"/> (optional: a fire-and-forget player action like
    /// <see cref="GatherController"/> can leave it null and simply do nothing; an NPC job behavior that
    /// needs to go find a different node instead — see <see cref="WoodcutJobBehavior"/>/<see cref="MineJobBehavior"/>
    /// — passes one). Retargeting (a different target) replaces the existing intent.
    /// </summary>
    public void Start(IActor actor, IGatherable target, Action<IActor, IGatherable> onComplete, Action<IActor> onUnavailable = null)
    {
        if (_active.TryGetValue(actor.Id, out var existing) && !existing.Cancelled && existing.Target.Id == target.Id) return;
        if (!target.CanInteract) { onUnavailable?.Invoke(actor); return; }

        Cancel(actor.Id);

        var intent = new Intent { Target = target, OnComplete = onComplete, OnUnavailable = onUnavailable };
        _active[actor.Id] = intent;

        // Approach phase delegated entirely to the shared ApproachController (see its own doc comment) —
        // checkInvalid re-validates the target on every recheck (not just here at the start), preserving
        // the "someone else finished it while we were still approaching" race this class always covered.
        _approach.Approach(actor, () => target.Position, target.InteractRange, ApproachStandoff, ApproachRecheckMs,
            onArrived: () => BeginChannel(actor.Id, intent),
            onCancelled: reason =>
            {
                _active.TryRemove(actor.Id, out _);
                intent.OnUnavailable?.Invoke(actor);
            },
            checkInvalid: () => target.Destroyed || !target.CanInteract ? "unavailable" : null);
    }

    /// <summary>The target of <paramref name="actorId"/>'s live interaction intent (approaching its target or channeling against it: gather, pickup, talk, shop, ...), or null if it has none. Read-only; lets <see cref="AutoBattleController"/> stay out of the way of a player's own interaction, and tell a gather (<see cref="ResourceNodeEntity"/>) from any other interaction, without owning the intent.</summary>
    public IGatherable ActiveIntentTarget(int actorId) =>
        _active.TryGetValue(actorId, out var intent) && !intent.Cancelled ? intent.Target : null;

    /// <summary>Explicit cancellation (manual move, retarget, disconnect): cancels whichever's currently pending (approach or channel-resolve) before it fires. Idempotent/no-op if the actor has no active intent.</summary>
    public void Cancel(int actorId)
    {
        if (!_active.TryRemove(actorId, out var intent)) return;
        intent.Cancelled = true;
        _approach.Cancel(actorId);
        if (intent.PendingId.HasValue) _scheduler.Cancel(intent.PendingId.Value);
    }

    /// <summary>The approach's "arrived" hand-off — starts the channel (was <c>Step</c>'s own post-approach body).</summary>
    private void BeginChannel(int actorId, Intent intent)
    {
        if (intent.Cancelled) return; // Cancel() already removed the intent

        var actor = _entities.GetActor(actorId);
        if (actor == null || actor.Destroyed || actor.IsDead()) { _active.TryRemove(actorId, out _); return; }

        _events.Publish(new InteractionStarted(actor, intent.Target));

        // Zero-duration targets (opening a shop/dialogue, picking up a ground item — no
        // real channel) resolve immediately rather than round-tripping through TickScheduler, which only
        // ever fires on the *next* processed tick even for a target tick equal to the current one —
        // routing an instant, already-in-range interaction through it would add a whole tick of pointless
        // latency (and, in a manual/inline test GameLoop, never fire at all without an explicit
        // AdvanceTicks the caller has no reason to expect). A real channel (Gather's GatherMs) still goes
        // through the scheduler below, same as before.
        if (intent.Target.DurationMs <= 0)
        {
            Resolve(actorId, intent);
            return;
        }

        var finishTick = _clock.CurrentTick + TickMath.ToTicks(intent.Target.DurationMs, _clock.TickLengthMs);
        intent.PendingId = _scheduler.Schedule(finishTick, () => Resolve(actorId, intent));
    }

    private void Resolve(int actorId, Intent intent)
    {
        if (intent.Cancelled) return;
        _active.TryRemove(actorId, out _);

        var actor = _entities.GetActor(actorId);
        if (actor == null || actor.Destroyed || actor.IsDead()) return;
        if (intent.Target.Destroyed || !intent.Target.CanInteract)
        {
            intent.OnUnavailable?.Invoke(actor); // lost the race to someone else, or it despawned
            return;
        }

        intent.OnComplete(actor, intent.Target);
    }
}
