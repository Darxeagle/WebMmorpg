using System;
using System.Collections.Concurrent;
using System.Collections.Generic;

/// <summary>Tunable skill-cast numbers — thin/near-empty since most tuning lives per-skill in <see cref="SkillCastTemplate"/> (mirrors <see cref="CombatConfig"/>'s role for regular attacks); kept as its own injected config for the same DI-consistency reason, and as a home for a future global knob (e.g. a global-cooldown floor shared by every skill) if one's ever needed.</summary>
public class SkillConfig
{
    /// <summary>How far short of a skill's own <see cref="SkillCastTemplate.Range"/> to stop when approaching into it — mirrors <see cref="CombatConfig.ApproachStandoff"/>'s "comfortably inside range" buffer, but expressed relative to each skill's own Range (subtracted from it) rather than one fixed absolute distance, since skill ranges vary far more widely here (60 to 500) than the single melee/ranged split CombatConfig covers.</summary>
    public double ApproachStandoffBuffer { get; init; } = 15.0;
    public long ApproachRecheckMs { get; init; } = 300;

    /// <summary>
    /// Collision-detection radius for a traveling <see cref="SkillshotController"/> shot's own "body" —
    /// a global physics constant, deliberately distinct from <see cref="SkillCastParams.Radius"/>, which is
    /// the SPLASH radius fanned out around the IMPACT POINT once a hit is already confirmed (per-skill
    /// content data — fireball's 70, arcane_missiles' unauthored 0). This one only governs how close the
    /// shot itself has to get to a candidate enemy, every step, to register a hit in the first place.
    /// </summary>
    public double SkillshotHitboxRadius { get; init; } = 30.0;

    /// <summary>
    /// Whether an <see cref="CastShape.AutoAttack"/> engage that gets queued because the weapon's shared
    /// cooldown hasn't cleared yet (see <see cref="SkillsController.StartCast"/>'s own cooldown-queue
    /// branch) should immediately stop the caster's current movement, even though the cast itself won't
    /// actually begin until the queue fires. Without this, clicking a fresh target right after finishing
    /// off a previous one (still within the old target's recovery window) produces no visible reaction at
    /// all — no cast bar, no movement change — which reads as "the attack didn't register," even though
    /// it's correctly queued and will fire once the weapon's ready. Default on; every other
    /// <c>CastShape</c> is unaffected (they reject a cooldown-gated cast outright, never queue).
    /// </summary>
    public bool StopMoveOnCooldownQueue { get; init; } = true;

    /// <summary>
    /// Whether a <see cref="PlayerActor"/> may only cast the skills it has learned (<see cref="SkillBookController.Knows"/>):
    /// an unlearned cast is a silent no-op in <see cref="SkillsController.StartCast"/> (no mana, no cooldown, no
    /// <see cref="CastStarted"/>), and the auto-battle rotation skips it. Default on. The test bundle turns it off so
    /// the pre-existing cast/auto-battle tests (which cast level-gated skills at level 1) keep exercising the cast
    /// mechanics; the skill-book tests turn it back on. NPC/monster casters and the auto-attack templates are never gated.
    /// </summary>
    public bool EnforceLearnedSkills { get; init; } = true;
}

/// <summary>
/// Owns the cast lifecycle for every skill: approaches into range (via the shared <see cref="ApproachController"/>
/// — the same "move to standoff, recheck every <see cref="SkillConfig.ApproachRecheckMs"/>, then act" loop
/// <see cref="InteractMovementController"/> also drives through it; this class keeps only its own validation
/// around that shared shape — see <see cref="ApproachThenCast"/>), then
/// validates cooldown/mana/line-of-sight and starts the cast itself ("reserve now, resolve later, refund
/// only if cancelled before resolve" — <see cref="CastIntent.CastBegun"/>/<see cref="CastIntent.Resolved"/>
/// track exactly that). One active cast per actor, auto-attack included now (a new <see cref="StartCast"/>
/// replaces any existing intent, same "one channeled action" rule attack/gather already enforce against
/// each other — see <see cref="WebSocketHandler"/>'s cross-cancellation wiring; <see cref="IsAutoAttacking"/>
/// lets <see cref="CombatService.CancelAttack"/> tell the two apart when it only means to stop auto-attack).
///
/// Cast lifecycle only — approach, timers, cooldown/mana economy, and the movement-shape numbers
/// (<c>MeleeStandoff</c>/<c>DashSpeed</c>/<c>Distance</c>) a handful of <see cref="SkillCastParams.CastShape"/> values
/// need. Actually resolving/applying a skill's BattleSystem effect tree — Damage, Buff/Root, and now
/// Knockback/Teleport too (see <see cref="KnockbackEffect"/>/<see cref="TeleportEffect"/>) — is
/// <see cref="EffectsController"/>'s job (see <see cref="EffectsController.ResolveAndApply"/>); this class
/// never touches <c>Battle</c> directly at all anymore.
///
/// A skill's engine effect resolves generically no matter which shape cast it; <see cref="Resolve"/>'s
/// dispatch on <see cref="SkillCastParams.CastShape"/> only decides HOW the caster reaches its resolution
/// point (a plain single target, a self/ground-centered AoE fan-out, or a real dash — see
/// <see cref="CastShape"/>'s own doc comment for the full set and why each one needs SkillsController-level
/// orchestration rather than being expressible as an Effect: AoE fan-out is a grid query
/// <see cref="EffectsController"/> has no business making, and a dash's own re-validate-on-arrival
/// sequencing is inherently async in a way a synchronous Effect tree can't express). Deserialization itself
/// guarantees <c>ct.Params.CastShape</c> is one of <see cref="CastShape"/>'s own members (a Sheet typo fails
/// loudly at <c>GameData.Load</c>, see that enum's own doc comment), so <see cref="Resolve"/>'s switch can
/// throw on an unhandled value rather than needing a separate startup assertion the way the old
/// <c>string</c>-typed field once did.
/// </summary>
public class SkillsController
{
    private class CastIntent
    {
        public SkillCastTemplate CastTemplate;
        public int? TargetId;
        public Position GroundPos;
        public Guid? PendingId;
        public bool Cancelled;
        /// <summary>Mana deducted / cooldown reserved — set the instant the actual cast timer begins (post-approach).</summary>
        public bool CastBegun;
        public bool Resolved;
        /// <summary>
        /// The force flag this cast was started with (see <see cref="StartCast"/>'s own <c>force</c>
        /// parameter) — captured once at cast-start and re-read by every later re-validation of THIS same
        /// cast (<see cref="ApproachThenCast"/>'s <c>checkInvalid</c>, <see cref="Resolve"/>'s own
        /// re-check, and the closure <see cref="LaunchSkillshotForCast"/> hands a traveling skillshot for
        /// its own per-tick hit predicate) rather than defaulting back to false partway through a cast that
        /// was legitimately forced at click-time.
        /// </summary>
        public bool Force;
    }

    private readonly EntityRegistry _actors;
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly GameEventBus _events;
    private readonly MapCollisionService _collision;
    private readonly MovementController _movement;
    private readonly ApproachController _approach;
    private readonly SkillshotController _skillshots;
    private readonly ProjectileController _projectiles;
    private readonly SpatialGridController _grid;
    private readonly BattleContext _battleContext;
    private readonly EffectsController _effects;
    private readonly SkillConfig _config;
    /// <summary>Regular-attack math (<see cref="CastShape.AutoAttack"/> only) — <see cref="CombatController.ResolveAttackProfile"/>/<see cref="CombatController.ResolveSwingTiming"/> for the dynamic per-cast range/timing every other skill authors as a fixed row value, and <see cref="CombatController.ResolveAndApplyAutoAttackHit"/> to actually roll/apply the hit. Every other <see cref="CastShape"/> never touches these.</summary>
    private readonly CombatController _combat;
    private readonly CombatConfig _combatConfig;

    private readonly ConcurrentDictionary<IActor, CastIntent> _active = new();

    /// <summary>Per (actor, skillId) "not ready again until this tick" — analogous to <see cref="CombatController"/>'s own <c>_cooldownEndTick</c>, but keyed per-skill (not per-actor) since a player has several independently-cooldown-gated skills, unlike the single shared weapon cooldown regular attacks share.</summary>
    private readonly ConcurrentDictionary<(IActor Actor, string SkillId), long> _cooldownEndTick = new();

    /// <summary>
    /// <see cref="CastShape.AutoAttack"/>'s own scheduled "wait out the remaining recoveryMs, then restart"
    /// callback (see <see cref="Resolve"/>) — tracked separately from <see cref="_active"/> since the cast
    /// that just resolved already vacated its slot there by the time this gets scheduled, but a manual
    /// move/retarget/real-skill-cast during that gap still needs to actually cancel the upcoming restart
    /// (not just let it fire anyway) — see <see cref="Cancel"/>, which cancels this the same as an active
    /// cast. Also what <see cref="IsAutoAttacking"/>/<see cref="HasActiveCast"/> check, so a caster between
    /// hits still reads as "still auto-attacking," not idle.
    /// </summary>
    private readonly ConcurrentDictionary<IActor, (Guid RepeatId, SkillCastTemplate Ct)> _pendingAutoAttackRepeat = new();

    /// <summary>
    /// Casters with a currently in-flight <see cref="CastShape.DashAndTouch"/> dash — tracked separately
    /// from <see cref="_active"/> for the exact same reason <see cref="_pendingAutoAttackRepeat"/> is: by
    /// the time the physical dash is actually traveling, <see cref="Resolve"/>'s own top-of-method cleanup
    /// has already vacated <see cref="_active"/> for this caster (every shape's cast is considered
    /// "resolved" the instant <c>Resolve</c> starts running, regardless of how long its own aftermath
    /// actually takes). Without this, <see cref="HasActiveCast"/> would read this caster as idle for the
    /// dash's ENTIRE physical travel time — which is exactly what let <see cref="AttackBehavior.AttemptSkill"/>'s
    /// own "if not already busy" check (see its own doc comment) start a competing auto-attack cast on top
    /// of a monster's own still-flying gore_charge dash, whose approach then raced the dash's live movement
    /// (see <see cref="ApproachController.Step"/>'s own doc comment for the interference that used to allow).
    /// Populated when the dash starts, removed by <see cref="DashStep"/> the instant it actually ends
    /// (completion or the caster dying mid-flight) — never left dangling.
    /// </summary>
    private readonly ConcurrentDictionary<IActor, DashState> _activeDash = new();

    public SkillsController(EntityRegistry actors, TickScheduler scheduler, TickClock clock, GameEventBus events, MapCollisionService collision, MovementController movement, ApproachController approach, SkillshotController skillshots, ProjectileController projectiles, SpatialGridController grid, BattleContext battleContext, EffectsController effects, SkillConfig config, CombatController combat, CombatConfig combatConfig)
    {
        _actors = actors;
        _scheduler = scheduler;
        _clock = clock;
        _events = events;
        _collision = collision;
        _movement = movement;
        _approach = approach;
        _skillshots = skillshots;
        _projectiles = projectiles;
        _grid = grid;
        _battleContext = battleContext;
        _effects = effects;
        _config = config;
        _combat = combat;
        _combatConfig = combatConfig;
    }

    /// <summary>
    /// Whether <paramref name="caster"/> may cast <paramref name="skill"/> as far as the skill book goes: always true
    /// for an NPC/monster caster, for the <see cref="CastShape.AutoAttack"/> templates and when
    /// <see cref="SkillConfig.EnforceLearnedSkills"/> is off; otherwise a <see cref="PlayerActor"/> must
    /// <see cref="SkillBookController.Knows"/> it. Public so the auto-battle rotation applies the identical rule at cast time.
    /// </summary>
    public bool CanCast(IActor caster, SkillCastTemplate skill) =>
        !_config.EnforceLearnedSkills || caster is not PlayerActor player || skill.Params.CastShape == CastShape.AutoAttack || SkillBookController.Knows(player, skill);

    /// <summary>
    /// Starts (or retargets) a cast for <paramref name="caster"/>. Validates, in order: the skill exists,
    /// a player has learned it (<see cref="CanCast"/>) and the request shape matches it (a <see cref="SkillCastParams.RequiresTarget"/> skill
    /// needs a live, valid enemy <paramref name="targetId"/>; a <see cref="SkillCastParams.IsGroundTargeted"/>
    /// one needs a <paramref name="groundPos"/>) — silently no-ops on a malformed/invalid request, same
    /// "silently ignore" treatment <see cref="CombatService.HandleAttackStartAsync"/> gives an unattackable
    /// target; then an upfront cooldown check (cheap and monotonic — no reason to walk the caster all the
    /// way to a target for a skill that's already known to be on cooldown). Mana is deliberately NOT checked
    /// here — it can still change while approaching (a different skill might get cast first), so it's
    /// re-checked for real right before the cast actually begins (see <see cref="BeginCast"/>). A no-op if
    /// this exact cast (same skill/target/point) is already in flight — otherwise every re-issued command
    /// against a target already being fought (e.g. auto-attack's own re-issue every cycle, or clicking the
    /// same NPC again) would restart the approach/cast-timer from scratch, and a cast could never survive
    /// long enough to land.
    ///
    /// <paramref name="force"/> is the skill-cast twin of <see cref="CombatService.HandleAttackStartAsync"/>'s
    /// own <c>force</c> (the client's Ctrl+click override) — only meaningful against a player target (see
    /// <see cref="IsValidEnemyTarget"/>'s <see cref="PlayerActor"/> branch); ignored everywhere else,
    /// including the <see cref="CastShape.AutoAttack"/> branch of <see cref="IsValidCastTarget"/>, which
    /// never re-derives PvP legality here at all (see that method's own doc comment for why). Captured onto
    /// the resulting <see cref="CastIntent.Force"/> so every later re-validation of this same cast — approach,
    /// resolve, and a traveling skillshot's own per-tick hit predicate — keeps honoring it, not just this
    /// initial check.
    /// </summary>
    public void StartCast(IActor caster, int templateId, int? targetId, Position groundPos, bool force = false)
    {
        if (caster == null || caster.Destroyed || caster.IsDead()) return;

        var castTemplate = GameData.GetSkillCast(templateId);
        if (castTemplate == null) return; // unknown skill
        if (!CanCast(caster, castTemplate)) return; // a player casting a skill it has not learned: silent, like every other invalid request
        if (caster.Battle.HasStatusEffect(StatusEffectKind.Stun))
        {
            RetryAutoAttackAfterStun(caster, castTemplate, targetId, groundPos, force);
            return; // hard control: nothing can be started while stunned
        }

        IActor target = null;
        if (castTemplate.Params.RequiresTarget)
        {
            target = targetId.HasValue ? _actors.GetActor(targetId.Value) : null;
            if (!IsValidCastTarget(caster, target, castTemplate.Params, force)) return;
        }
        if (castTemplate.Params.IsGroundTargeted && groundPos == null) return;

        if (_active.TryGetValue(caster, out var existing) && !existing.Cancelled && !existing.Resolved
            && existing.CastTemplate.TemplateId == castTemplate.TemplateId && existing.TargetId == targetId && existing.GroundPos == groundPos)
            return;

        if (!CooldownReady(caster, castTemplate))
        {
            // Every other shape rejects outright — a discretionary skill press shouldn't "remember"
            // itself for whenever its cooldown clears, the situation may have changed by then.
            // CastShape.AutoAttack is different: it's a continuous action the caller expects to just keep
            // going once engaged, and (unlike a player re-clicking) AttackBehavior.Enter calls this exactly
            // ONCE per fight with no retry loop of its own — so without a queue, engaging while the
            // previous fight's weapon cooldown hasn't fully cleared would silently never start at all.
            // Queue it for the moment the cooldown actually clears instead, tracked the same
            // cancellable way as the post-hit recovery-gap repeat (see Resolve) — a retarget/cancel while
            // still queued replaces or drops it via the ordinary Cancel(caster) call just below.
            if (castTemplate.Params.CastShape == CastShape.AutoAttack)
            {
                Cancel(caster);

                // Give some immediate feedback that the engage command was actually received, even though
                // the cast itself can't start until the queue below fires — otherwise clicking a target
                // (fresh, or one already fought a moment ago and re-engaged before its shared cooldown
                // cleared) produces no visible reaction at all for up to a full cast+recovery cycle: no
                // movement change if the caster was already standing still, and — without the publish
                // below — no message either, reading as "my attack didn't register" even though it's
                // correctly queued. Two independent signals, since neither alone covers every case: moving
                // callers see themselves stop (see StopMoveOnCooldownQueue's own doc comment), and every
                // caller (moving or not) gets the same "not ready yet" CastInterrupted every other skill
                // already publishes for this exact reason — harmless that the attack still silently
                // resumes once the queue fires afterward; nothing here undoes the queue itself.
                if (_config.StopMoveOnCooldownQueue)
                    _movement.StopMoving(caster, ignoreMovementClaim: true); // unchanged from before StopMoving existed: this site never deferred to a Root/Fear/Charging claim
                _events.Publish(new CastInterrupted(caster, castTemplate, "cooldown"));

                var readyTick = _cooldownEndTick.TryGetValue((caster, castTemplate.SkillId), out var t) ? t : _clock.CurrentTick;
                var repeatId = _scheduler.Schedule(readyTick, () =>
                {
                    _pendingAutoAttackRepeat.TryRemove(caster, out _);
                    StartCast(caster, templateId, targetId, groundPos, force);
                });
                _pendingAutoAttackRepeat[caster] = (repeatId, castTemplate);
                return;
            }

            _events.Publish(new CastInterrupted(caster, castTemplate, "cooldown"));
            return;
        }

        Cancel(caster);

        var intent = new CastIntent { CastTemplate = castTemplate, TargetId = targetId, GroundPos = groundPos, Force = force };
        _active[caster] = intent;
        ApproachThenCast(caster, intent, target);
    }

    /// <summary>How soon a stunned fighter tries its auto-attack again (see <see cref="RetryAutoAttackAfterStun"/>).</summary>
    private const long StunRetryMs = 200;

    /// <summary>
    /// A stunned fighter cannot start or finish a cast, but its auto-attack loop must not die with the stun (an NPC engages exactly once, see
    /// <see cref="AttackBehavior.Enter"/>): the auto-attack is queued to try again shortly, the same cancellable way the cooldown queue works,
    /// and keeps retrying until the stun is over. Every other skill is simply dropped.
    /// </summary>
    private void RetryAutoAttackAfterStun(IActor caster, SkillCastTemplate castTemplate, int? targetId, Position groundPos, bool force)
    {
        if (castTemplate.Params.CastShape != CastShape.AutoAttack) return;
        if (_pendingAutoAttackRepeat.ContainsKey(caster)) return;
        var retryTick = _clock.CurrentTick + TickMath.ToTicks(StunRetryMs, _clock.TickLengthMs);
        var repeatId = _scheduler.Schedule(retryTick, () =>
        {
            _pendingAutoAttackRepeat.TryRemove(caster, out _);
            StartCast(caster, castTemplate.TemplateId, targetId, groundPos, force);
        });
        _pendingAutoAttackRepeat[caster] = (repeatId, castTemplate);
    }

    /// <summary>
    /// Starts (or retargets) <paramref name="attacker"/>'s regular attack against <paramref name="targetId"/>:
    /// resolves which of the two authored auto-attack skills (melee/ranged) the attacker's own LIVE attack
    /// profile calls for (<see cref="CombatController.ResolveAutoAttackTemplate"/>) and hands it to
    /// <see cref="StartCast"/>. The one place the "pick the auto-attack template, then StartCast" pair lives —
    /// a player's AttackStart (<see cref="CombatService.HandleAttackStartAsync"/>), an NPC's fight
    /// (<see cref="AttackBehavior"/>, on entry and when topping the loop back off) and the player-side
    /// auto-battle driver (<see cref="AutoBattleController"/>) all go through here. Attackability of the
    /// target is the caller's job, exactly as it was when each caller made the two calls itself.
    /// </summary>
    public void StartAutoAttack(IActor attacker, int targetId)
    {
        var ct = CombatController.ResolveAutoAttackTemplate(attacker, _combatConfig);
        StartCast(attacker, ct.TemplateId, targetId, null);
    }

    /// <summary>
    /// Cancels this caster's active cast, if any — including a <see cref="CastShape.AutoAttack"/> that's
    /// currently between hits, waiting on its own scheduled <see cref="_pendingAutoAttackRepeat"/> restart
    /// (that gets cancelled too, so the restart never fires). Idempotent/no-op otherwise. Refunds mana/undoes
    /// the cooldown reservation only if the cast had actually begun and not yet resolved ("cancel before
    /// resolve = free, after = cooldown stands") — but always publishes <see cref="CastInterrupted"/>, even
    /// for a cast still mid-approach (or mid-recovery-gap) with no reservation to undo.
    /// </summary>
    public void Cancel(IActor caster)
    {
        if (_pendingAutoAttackRepeat.TryRemove(caster, out var pending))
        {
            _scheduler.Cancel(pending.RepeatId);
            _events.Publish(new CastInterrupted(caster, pending.Ct, "cancelled"));
        }

        if (!_active.TryRemove(caster, out var intent) || intent.Cancelled || intent.Resolved) return;

        intent.Cancelled = true;
        _approach.Cancel(caster);
        if (intent.PendingId.HasValue) _scheduler.Cancel(intent.PendingId.Value);

        if (intent.CastBegun) Refund(caster, intent.CastTemplate);

        _events.Publish(new CastInterrupted(caster, intent.CastTemplate, "cancelled"));
    }

    /// <summary>
    /// Whether <paramref name="caster"/>'s currently active cast (if any) is the auto-attack loop
    /// (<see cref="CastShape.AutoAttack"/>), as opposed to a real skill cast that happens to be active at
    /// the same moment — e.g. a hotkeyed ability already replaced the auto-attack intent (see
    /// <see cref="StartCast"/>'s own "one active cast, period" rule), and the player's right-click auto-
    /// attack-hold is only released afterward. Lets <see cref="CombatService.CancelAttack"/> (driven by the
    /// network layer's own "AttackStop", which knows nothing about what's active server-side) cancel only
    /// the auto-attack loop, never a real cast it doesn't mean to touch — auto-attack and real skill casts
    /// used to live in two separate controllers with their own separate dictionaries (so they could never
    /// collide); now that both share this class's one active-intent slot, this is what tells them apart.
    /// </summary>
    public bool IsAutoAttacking(IActor caster) =>
        _pendingAutoAttackRepeat.ContainsKey(caster) ||
        (_active.TryGetValue(caster, out var intent) && !intent.Cancelled && !intent.Resolved && intent.CastTemplate.Params.CastShape == CastShape.AutoAttack);

    /// <summary>
    /// Whether <paramref name="caster"/> has ANY active cast right now — auto-attack, a real skill,
    /// mid-approach or mid-cast-timer, or a still-physically-flying <see cref="CastShape.DashAndTouch"/>
    /// dash (see <see cref="_activeDash"/>'s own doc comment for why that needs its own tracking separate
    /// from <see cref="_active"/>), doesn't matter which. Lets <see cref="AttackBehavior.AttemptSkill"/>
    /// safely "top off" a monster's auto-attack loop only when it's genuinely idle (e.g. its own last
    /// special-skill attempt already resolved, and nothing since restarted auto-attack — see
    /// <see cref="Resolve"/>'s own <see cref="CastShape.AutoAttack"/> case, which stops re-issuing itself
    /// the instant anything else claims this caster's one active-cast slot), without ever clobbering a cast
    /// that's still genuinely in flight.
    /// </summary>
    public bool HasActiveCast(IActor caster) =>
        _pendingAutoAttackRepeat.ContainsKey(caster) ||
        _activeDash.ContainsKey(caster) ||
        (_active.TryGetValue(caster, out var intent) && !intent.Cancelled && !intent.Resolved);

    private void Refund(IActor caster, SkillCastTemplate ct)
    {
        caster.Mana.Mp = Math.Min(caster.Mana.MaxMp, caster.Mana.Mp + ct.ManaCost);
        if (caster is PlayerActor player) _events.Publish(new ManaChanged(player, caster.Mana.Mp, caster.Mana.MaxMp));
        _cooldownEndTick.TryRemove((caster, ct.SkillId), out _);
    }

    /// <summary>
    /// Approach-then-act — the approach phase itself is entirely <see cref="ApproachController"/>'s job now
    /// (see its own doc comment); this method keeps only its own "does this cast even need to approach"
    /// gating and its "arrived" hand-off to <see cref="BeginCast"/>. Target liveness is <c>checkInvalid</c>
    /// below, re-checked by <see cref="ApproachController"/> on every recheck, not just here at the start.
    /// </summary>
    private void ApproachThenCast(IActor caster, CastIntent intent, IActor target)
    {
        if (intent.Cancelled) return;
        if (caster.Destroyed || caster.IsDead()) { End(caster, intent, "cancelled"); return; }

        var ct = intent.CastTemplate;
        var aimPoint = ct.Params.IsGroundTargeted ? intent.GroundPos : target?.Position;

        // CastShape.AutoAttack's own Range row-value is a fallback only — the real range comes from the
        // caster's LIVE attack profile (equipped weapon for a player, template stats for an NPC), same as
        // its cast-time/cooldown (see BeginCast). Resolved fresh on every ApproachThenCast entry, which
        // includes every auto-repeat cycle (see Resolve's own StartCast re-issue) — a mid-fight weapon
        // swap changes melee/ranged range the very next cycle, mirroring the old AttackMovementController's
        // own per-cycle re-resolve.
        var range = ct.Params.CastShape == CastShape.AutoAttack
            ? CombatController.ResolveAttackProfile(caster, _combatConfig).Range
            : ct.Range;

        // A skill authoring CastFromPlace=true (today: only blink — see that field's own doc comment)
        // treats Range as something other than a minimum-proximity gate, so it skips the approach loop
        // entirely. A Range<=0/no-aim-point skill (a pure self-cast like rallying_cry/arcane_barrier) has
        // nothing to approach either, so both fall straight through to the plant-and-cast step below.
        if (range > 0 && aimPoint != null && !ct.Params.CastFromPlace)
        {
            var standoff = Math.Max(0, range - _config.ApproachStandoffBuffer);
            _approach.Approach(caster, () => ct.Params.IsGroundTargeted ? intent.GroundPos : target?.Position, range, standoff, _config.ApproachRecheckMs,
                onArrived: () => BeginCast(caster, intent, target),
                onCancelled: reason => End(caster, intent, reason),
                checkInvalid: () => ct.Params.RequiresTarget && !IsValidCastTarget(caster, target, ct.Params, intent.Force) ? "targetGone" : null);
            return;
        }

        // No approach needed (blink, or a Range<=0/no-aim-point skill) — still plant before casting,
        // same reasoning InteractMovementController's own approach call documents for its own hand-off,
        // since ApproachController only ever does this stop as part of Approach's own arrival, which
        // this branch never calls. (ignoreMovementClaim: unchanged from before StopMoving existed — this
        // site never deferred to a Root/Fear/Charging claim.)
        _movement.StopMoving(caster, ignoreMovementClaim: true);

        BeginCast(caster, intent, target);
    }

    /// <summary>
    /// Final validation (cooldown re-checked — it only ever decreases, but mana may have been spent on a
    /// different skill while approaching; then line of sight, reusing <see cref="MapCollisionService.HasLineOfSight"/>
    /// exactly as <see cref="CombatController.StartSwing"/> already does) then commits: deducts mana,
    /// reserves the cooldown, publishes <see cref="CastStarted"/> (and <see cref="GroundTargetIndicatorShown"/>
    /// for a ground-targeted skill), and either resolves immediately (CastTimeMs == 0 — avoids a pointless
    /// tick of scheduler latency for an already-in-range instant cast, same reasoning
    /// <see cref="InteractMovementController"/>'s own zero-duration fast path documents) or schedules
    /// <see cref="Resolve"/> for when the cast timer elapses.
    /// </summary>
    private void BeginCast(IActor caster, CastIntent intent, IActor target)
    {
        var ct = intent.CastTemplate;

        if (!CooldownReady(caster, ct)) { End(caster, intent, "cooldown"); return; }
        if (!CanAfford(caster, ct)) { End(caster, intent, "no_mana"); return; }

        var aimPoint = ct.Params.IsGroundTargeted ? intent.GroundPos : target?.Position;
        if (aimPoint != null && !_collision.HasLineOfSight(caster.MapId, caster.Position, aimPoint))
        {
            End(caster, intent, "no_los");
            return;
        }

        // CastShape.AutoAttack's own CastTimeMs/CooldownMs row values are read here not as literal
        // durations but as the cast:recovery RATIO applied to the caster's own live attack speed — see
        // ResolveSwingTiming's own doc comment. Every other shape just uses its authored row values as
        // literal milliseconds, unchanged.
        var castTimeMs = ct.CastTimeMs;
        var cooldownMs = ct.CooldownMs;
        if (ct.Params.CastShape == CastShape.AutoAttack)
        {
            var profile = CombatController.ResolveAttackProfile(caster, _combatConfig);
            var (windupMs, recoveryMs) = CombatController.ResolveSwingTiming(caster, profile, ct.CastTimeMs, ct.CooldownMs);
            castTimeMs = windupMs;
            cooldownMs = windupMs + recoveryMs;
        }

        caster.Mana.Mp -= ct.ManaCost;
        if (caster is PlayerActor player) _events.Publish(new ManaChanged(player, caster.Mana.Mp, caster.Mana.MaxMp));
        _cooldownEndTick[(caster, ct.SkillId)] = _clock.CurrentTick + TickMath.ToTicks(cooldownMs, _clock.TickLengthMs);
        intent.CastBegun = true;

        var castStart = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var castEnd = castStart + castTimeMs;
        _events.Publish(new CastStarted(caster, ct, castStart, castEnd, target, ct.Params.IsGroundTargeted ? intent.GroundPos : null));
        if (ct.Params.IsGroundTargeted && intent.GroundPos != null)
            _events.Publish(new GroundTargetIndicatorShown(caster, ct, intent.GroundPos, castEnd));

        if (castTimeMs <= 0) { Resolve(caster, intent, target); return; }

        var resolveTick = _clock.CurrentTick + TickMath.ToTicks(castTimeMs, _clock.TickLengthMs);
        intent.PendingId = _scheduler.Schedule(resolveTick, () => Resolve(caster, intent, target));
    }

    /// <summary>
    /// Applies the skill's effects (via the shape <see cref="SkillCastParams.CastShape"/> dictates) and
    /// publishes <see cref="CastResolved"/>. Once a cast reaches this point mana/cooldown are already spent
    /// for good — a target that died/vanished during the cast time is reported as <see cref="CastInterrupted"/>
    /// with reason "targetGone" but is NOT refunded ("cancel after the hit-frame/resolve keeps the cooldown
    /// reservation"). Every shape but <see cref="CastShape.Charge"/>/<see cref="CastShape.DashAndTouch"/> is synchronous and falls
    /// through to the shared <see cref="CastResolved"/> publish at the bottom — both dash shapes take real
    /// travel time (see <see cref="MovementController.ChargeTowardTarget"/>/<see cref="MovementController.ChargeTo"/>)
    /// before they actually land, so both <c>return</c> immediately after kicking the dash off instead of
    /// falling through here. <see cref="CastShape.Charge"/> publishes its own <see cref="CastResolved"/> from
    /// <c>ChargeTowardTarget</c>'s own <c>onArrived</c> callback; <see cref="CastShape.DashAndTouch"/> instead
    /// publishes it from <see cref="DashStep"/>'s own completion check (see that method's own doc comment for
    /// why it doesn't rely on an arrival callback at all).
    /// </summary>
    private void Resolve(IActor caster, CastIntent intent, IActor target)
    {
        if (intent.Cancelled) return;
        _active.TryRemove(caster, out _);
        intent.Resolved = true;

        if (caster.Destroyed || caster.IsDead()) return; // no one left to report this to

        var ct = intent.CastTemplate;
        if (caster.Battle.HasStatusEffect(StatusEffectKind.Stun))
        {
            // Stunned while the cast timer ran: the cast is lost (the cooldown stands), an auto-attack comes back once the stun is over.
            _events.Publish(new CastInterrupted(caster, ct, "stunned"));
            RetryAutoAttackAfterStun(caster, ct, intent.TargetId, intent.GroundPos, intent.Force);
            return;
        }
        if (ct.Params.RequiresTarget && !IsValidCastTarget(caster, target, ct.Params, intent.Force))
        {
            _events.Publish(new CastInterrupted(caster, ct, "targetGone"));
            return;
        }

        // The one shape whose hit-application/damage math stays entirely on CombatController (see
        // CastShape.AutoAttack's own doc comment for why — an NPC's per-template MinDamage/MaxDamage can't
        // be reproduced by a single shared BattleSystem StatValue formula) and that auto-repeats — the one
        // behavior no other shape has (every other CastShape is fire-once). Checked before IsProjectile
        // below since ranged auto-attack's own "shot" is CombatController.ResolveAndApplyAutoAttackHit's
        // plain ProjectileController.Launch call, not this class's own IsProjectile/LaunchSkillshotForCast
        // path (that's for an authored skill's own splash/homing visual, which auto-attack has neither of).
        if (ct.Params.CastShape == CastShape.AutoAttack)
        {
            var profile = CombatController.ResolveAttackProfile(caster, _combatConfig);
            _combat.ResolveAndApplyAutoAttackHit(caster, target, profile, _combatConfig);
            _events.Publish(new CastResolved(caster, ct));

            // Melee-only visual (ranged auto-attack already has its own arrow via ProjectileController) —
            // opt-in via the row's own EffectColor, same PublishImpactFlash every other skill's direct hit
            // already uses (see its own doc comment). Deliberately gated on IsRanged rather than just
            // leaving auto_attack_ranged's own EffectColor unauthored: this fires at cast-RESOLVE time,
            // which for melee is the same instant the hit lands (ResolveAndApplyAutoAttackHit applies it
            // synchronously, right above), but for ranged is when the SHOT LAUNCHES, not when it actually
            // impacts — authoring a ranged flash here would show it at the wrong moment.
            if (!profile.IsRanged) PublishImpactFlash(target.Position, 20, ct, caster.MapId);

            // We're only windupMs into the weapon's own windup+recovery cooldown right now (reserved back
            // in BeginCast) — restarting immediately would just fail that same cooldown gate and silently
            // drop, permanently ending the loop after a single hit. Wait out the remaining recoveryMs
            // (recomputed fresh — gear may have changed) and retry then, so the cadence between hits stays
            // exactly windupMs+recoveryMs. Tracked in _pendingAutoAttackRepeat (not _active, already vacated
            // above) so Cancel() can still stop this "between hits" caster from swinging again — a manual
            // move/retarget/real-skill-cast during this gap must actually prevent the next hit, not let it
            // fire regardless just because nothing was technically "active" to cancel.
            if (IsValidCastTarget(caster, target, ct.Params, intent.Force))
            {
                var (_, recoveryMs) = CombatController.ResolveSwingTiming(caster, profile, ct.CastTimeMs, ct.CooldownMs);
                var repeatTick = _clock.CurrentTick + TickMath.ToTicks(recoveryMs, _clock.TickLengthMs);
                var repeatId = _scheduler.Schedule(repeatTick, () =>
                {
                    _pendingAutoAttackRepeat.TryRemove(caster, out _);
                    StartCast(caster, ct.TemplateId, target.Id, null, intent.Force);
                });
                _pendingAutoAttackRepeat[caster] = (repeatId, ct);
            }
            return;
        }

        var skill = _battleContext.GetSkill(ct.SkillId);

        // A real, physically-traveling skillshot (today: fireball/arcane_missiles) — locked-direction flight
        // toward the aim point captured at THIS instant, checked every step for a real collision, so a
        // target that dodges out of the way after the cast resolves genuinely avoids it (unlike the
        // homing/scalar-distance ProjectileController auto-attack model). Like the dash shapes below, this
        // defers its own CastResolved publish to an async callback (the shot's eventual impact/fizzle) rather
        // than falling through to the shared publish at the bottom of this method, since the cast having
        // "resolved" no longer means the hit has landed yet.
        if (ct.Params.IsProjectile)
        {
            LaunchSkillshotForCast(caster, target, ct, skill, intent.Force);
            return;
        }

        switch (ct.Params.CastShape)
        {
            case CastShape.Charge:
                // Gap-closer: a REAL, physically-traveled homing dash (see MovementController.ChargeTowardTarget)
                // toward the target's LIVE position, stopping MeleeStandoff short of it (or reaching it
                // exactly if unauthored/0), capped at Range so it can't chase a kiting target forever. Takes
                // genuine travel time — the hit/CastResolved can't fire until the caster actually arrives (or
                // the charge fizzles), so this case returns immediately instead of falling through to the
                // shared CastResolved publish below; the callbacks ARE this cast's real resolution,
                // re-validating the target the same way Resolve's own top-of-method check already does (real
                // time has now passed since the cast began — the target may have died/vanished mid-charge).
                // Knockback (if this skill authors one) is just another effect in its own Trigger tree now —
                // ResolveAndApply below applies it generically, nothing charge-specific needed here anymore.
                _movement.ChargeTowardTarget(caster, target, ct.Params.DashSpeed, ct.Params.MeleeStandoff, ct.Range,
                    onArrived: _ =>
                    {
                        if (caster.Destroyed || caster.IsDead()) return; // no one left to report this to — mirrors this method's own top-of-method guard
                        if (!IsValidEnemyTarget(caster, target, intent.Force)) { _events.Publish(new CastInterrupted(caster, ct, "targetGone")); return; }

                        _effects.ResolveAndApply(caster, target, skill);
                        _events.Publish(new CastResolved(caster, ct));
                    },
                    onFizzle: () => _events.Publish(new CastInterrupted(caster, ct, "targetGone")));
                return;

            case CastShape.DashAndTouch:
                // Keltir's gap-closer: unlike Charge (which re-aims toward the target and stops SHORT of it
                // by MeleeStandoff — a polite reposition-to-melee-range), this plows a straight line captured
                // once at dash-start (no re-aiming). Its travel distance is either a real boar/wolf-style
                // FIXED length (Params.Distance, nonzero — gore_charge's own 300, MeleeStandoff unused) or,
                // when Distance is unauthored (0), an ADAPTIVE "close to melee range and stop" distance —
                // distance-to-target minus MeleeStandoff, clamped at 0 — the same reading MeleeStandoff has
                // for Charge, just computed once up front instead of re-aimed hop-by-hop. ct.Range is only
                // the CAST-TRIGGER range (how close the caster needs to already be to start this cast at
                // all), completely decoupled from either flavor of the dash's own travel distance.
                //
                // Resolves CONTINUOUSLY while traveling, not just on arrival — DashStep below is the sole
                // owner of both the per-step touch detection AND detecting the dash's own completion (when
                // its own elapsed-tick/speed math reaches TotalDistance) — see that method's own doc comment
                // for why this reads position from ticks rather than the caster's live (wall-clock, purely
                // cosmetic) MovementState. _movement.ChargeTo below only needs to physically move the caster
                // (so the client sees the walk/dash animation); DashStep never depends on its onArrived
                // callback firing at all.
                var dashOrigin = caster.Position;
                var distanceToTarget = CombatController.Distance(dashOrigin, target.Position);
                var dashDistance = ct.Params.Distance != 0 ? ct.Params.Distance : Math.Max(0, distanceToTarget - ct.Params.MeleeStandoff);
                var dashDest = CombatController.PointAtDistance(dashOrigin, target.Position, dashDistance);
                var dash = new DashState
                {
                    Caster = caster, Ct = ct, Skill = skill,
                    Origin = dashOrigin, Dest = dashDest,
                    Speed = ct.Params.DashSpeed,
                    TotalDistance = dashDistance,
                    StartTick = _clock.CurrentTick,
                };
                _activeDash[caster] = dash;
                _movement.ChargeTo(caster, dashDest, ct.Params.DashSpeed);
                ScheduleDashStep(dash);
                return;

            case CastShape.SelfAoe:
                // AoE centered on the caster's own position (Bandit Chief's brutal_slam and the warrior's
                // whirlwind_slash are structurally identical once Knockback is an ordinary per-skill effect
                // instead of a hand-checked KnockbackDistance>0 — whichever of the two doesn't author one
                // just never produces a KnockbackEffect to apply).
                ResolveImpact(caster, ct, skill, null, caster.Position);
                break;

            case CastShape.GroundAoe:
                // Ground-targeted AoE, centered on the *clicked point* (not recentered on wherever the
                // caster ended up approaching to).
                ResolveImpact(caster, ct, skill, null, intent.GroundPos);
                break;

            case CastShape.SingleTarget:
                // A plain single-target hit (or a pure self-buff, target == null), or — for blink
                // specifically — a pure self-cast whose own skill.Triggers contains nothing but a
                // TeleportEffect (aimPoint passed through so a ground-targeted teleport moves toward the
                // actual click, not target.Position — see EffectsController.ApplyResolvedEffect's own doc
                // comment on that fallback).
                _effects.ResolveAndApply(caster, target ?? caster, skill, aimPoint: intent.GroundPos);
                break;

            default:
                // Deserialization already guarantees ct.Params.CastShape is one of this enum's own members
                // (see CastShape's own doc comment) — this is a pure safety net for a shape added to the
                // enum but never given a case here, same discipline the Effect/Modifier switches elsewhere
                // in this codebase follow.
                throw new NotSupportedException($"Unhandled CastShape in SkillsController.Resolve: {ct.Params.CastShape}");
        }

        _events.Publish(new CastResolved(caster, ct));
    }

    /// <summary>
    /// Resolves this skill against <paramref name="primaryOrNull"/> (a guaranteed hit — a projectile's own
    /// impact target, or <c>null</c> when there's no single already-known target, e.g. <see cref="CastShape.SelfAoe"/>/
    /// <see cref="CastShape.GroundAoe"/>, where every hit comes from the radius scan itself), then — if this
    /// skill authors a nonzero <see cref="SkillCastParams.Radius"/> — fans an AoE out around
    /// <paramref name="center"/>, deduping against <paramref name="primaryOrNull"/> so it's never double-
    /// applied, then flashes. The one shared "resolve a hit, optionally splash around a point" shape three
    /// independent call sites used to each hand-roll separately: <see cref="CastShape.SelfAoe"/>/
    /// <see cref="CastShape.GroundAoe"/> above, and <see cref="LaunchSkillshotForCast"/>'s own projectile-
    /// impact callback (a projectile always has a primary; <c>Radius</c> — fireball's 70, arcane_missiles'
    /// unauthored 0 — decides whether it also splashes). The 20-unit flash-radius floor only ever applies
    /// when there's a primary target and no authored splash (a zero-splash skillshot still gets a small,
    /// visible burst rather than an invisible radius-0 circle) — the two AoE shapes' own <c>Radius</c> is
    /// already meaningfully sized and never needs one.
    /// </summary>
    private void ResolveImpact(IActor caster, SkillCastTemplate ct, Skill skill, IActor primaryOrNull, Position center)
    {
        if (caster.Destroyed || caster.IsDead()) return;

        if (primaryOrNull != null) _effects.ResolveAndApply(caster, primaryOrNull, skill, aimPoint: center);

        if (ct.Params.Radius > 0)
        {
            var hitIds = primaryOrNull != null ? new HashSet<int> { primaryOrNull.Id } : new HashSet<int>();
            foreach (var enemy in FindEnemiesInRadius(caster, center, ct.Params.Radius))
                if (hitIds.Add(enemy.Id)) _effects.ResolveAndApply(caster, enemy, skill, aimPoint: center);
        }

        PublishImpactFlash(center, Math.Max(ct.Params.Radius, primaryOrNull != null ? 20 : 0), ct, caster.MapId);
    }

    /// <summary>Opt-in per skill (see <see cref="SkillCastParams.EffectColor"/>'s own doc comment), so an unauthored skill (most today) publishes nothing at all.</summary>
    private void PublishImpactFlash(Position at, double radius, SkillCastTemplate ct, string mapId)
    {
        if (!string.IsNullOrEmpty(ct.Params.EffectColor))
            _events.Publish(new SkillEffectShown(at, radius, ct.Params.EffectColor, ct.Params.EffectDurationMs, mapId));
    }

    /// <summary>
    /// How often a <see cref="CastShape.DashAndTouch"/> charge re-checks for enemies near wherever the
    /// caster currently is while still traveling — matches <see cref="SkillshotController"/>'s own step
    /// cadence (a real, physically-moving hitbox needs the same tight precision a dodgeable skillshot
    /// does), not <see cref="ProjectileController"/>'s coarser one (which never tracks a real position).
    /// </summary>
    private const long DashStepIntervalMs = 50;

    /// <summary>
    /// Everything one in-flight <see cref="CastShape.DashAndTouch"/> charge's step loop needs to keep
    /// recomputing its own live position and dedup its hits — mirrors <see cref="ProjectileController"/>'s/
    /// <see cref="SkillshotController"/>'s own per-shot state records (<c>Projectile</c>/<c>Skillshot</c>).
    /// </summary>
    private class DashState
    {
        public IActor Caster;
        public SkillCastTemplate Ct;
        public Skill Skill;
        public HashSet<int> HitIds = new();
        public Position Origin;
        public Position Dest;
        public double Speed;
        public double TotalDistance;
        public long StartTick;
    }

    private void ScheduleDashStep(DashState d)
    {
        var stepTick = _clock.CurrentTick + TickMath.ToTicks(DashStepIntervalMs, _clock.TickLengthMs);
        _scheduler.Schedule(stepTick, () => DashStep(d));
    }

    /// <summary>
    /// One <see cref="CastShape.DashAndTouch"/> re-check, self-rescheduling the same "step, then reschedule"
    /// idiom <see cref="ProjectileController.Step"/>/<see cref="SkillshotController"/>'s own <c>Step</c>
    /// already use — including recomputing position from elapsed ticks since <see cref="DashState.StartTick"/>
    /// rather than reading a live interpolated <see cref="MovementState.Pos"/>, which is wall-clock-based and
    /// purely cosmetic (see <see cref="MovementController"/>'s own doc comment on the deliberate dual-clock
    /// design) — it would desync from tick-based game time entirely in manual/test-clock mode, where ticks
    /// advance instantly with no matching real-world delay. This method is the SOLE owner of both the
    /// per-step touch check AND detecting the dash's own completion (<c>traveled >= TotalDistance</c>) — once
    /// that happens it resolves one final time at the exact landing spot, publishes
    /// <see cref="CastResolved"/>, and simply doesn't reschedule itself again; it never depends on
    /// <see cref="MovementController.ChargeTo"/>'s own <c>onArrived</c> callback (not even passed one) or on
    /// <see cref="MovementState.IsMoving"/> at all, so a wall/obstacle clipping the physical movement short
    /// doesn't desync from this method's own idea of when the dash ends.
    /// </summary>
    private void DashStep(DashState d)
    {
        if (d.Caster.Destroyed || d.Caster.IsDead()) { _activeDash.TryRemove(d.Caster, out _); return; }

        var elapsedMs = (_clock.CurrentTick - d.StartTick) * _clock.TickLengthMs;
        var traveled = Math.Min(d.Speed * elapsedMs / 1000.0, d.TotalDistance);
        var pos = CombatController.PointAtDistance(d.Origin, d.Dest, traveled);

        ResolveDashHits(d.Caster, d.Ct, d.Skill, d.HitIds, pos);

        if (traveled >= d.TotalDistance)
        {
            _activeDash.TryRemove(d.Caster, out _);
            _events.Publish(new CastResolved(d.Caster, d.Ct));
            return;
        }

        ScheduleDashStep(d);
    }

    /// <summary>
    /// Applies this skill's effect to every enemy within <c>ct.Params.Radius</c> of <paramref name="center"/>
    /// that hasn't already been hit this same dash — <paramref name="alreadyHit"/> persists across every
    /// <see cref="DashStep"/> of one <see cref="CastShape.DashAndTouch"/> charge (unlike <see cref="ResolveImpact"/>'s
    /// own dedup set, which only ever spans a single call). Flashes once, centered on
    /// <paramref name="center"/>, only when this step actually lands a NEW hit — not every step regardless,
    /// which would spam an authored <see cref="SkillCastParams.EffectColor"/> (gore_charge's own is
    /// unauthored today, so this is a no-op either way — see <see cref="PublishImpactFlash"/>).
    /// </summary>
    private void ResolveDashHits(IActor caster, SkillCastTemplate ct, Skill skill, HashSet<int> alreadyHit, Position center)
    {
        var newHits = false;
        foreach (var enemy in FindEnemiesInRadius(caster, center, ct.Params.Radius))
        {
            if (!alreadyHit.Add(enemy.Id)) continue;
            _effects.ResolveAndApply(caster, enemy, skill, aimPoint: center);
            newHits = true;
        }
        if (newHits) PublishImpactFlash(center, ct.Params.Radius, ct, caster.MapId);
    }

    /// <summary>
    /// Launches the real, physically-traveling shot for an <see cref="SkillCastParams.IsProjectile"/> skill
    /// (today: fireball/arcane_missiles/venom_sting). Whether the shot stays on a fixed direction locked at
    /// this instant (dodgeable — a target that moves off the flight line afterward is genuinely missed) or
    /// continuously re-aims toward <paramref name="target"/>'s LIVE position (homing — guaranteed to
    /// eventually connect) for the rest of its flight is <see cref="SkillCastParams.IsSkillshot"/>'s own
    /// per-skill toggle — true (the default, so every skill authored today is unaffected) routes through
    /// <see cref="SkillshotController"/> (real position + moving hitbox, unchanged); false routes through
    /// <see cref="ProjectileController.LaunchForSkill"/> instead (same scalar-distance model that class
    /// already uses for ranged auto-attacks — see its own doc comment for why a homing shot never needed a
    /// real position at all). Either way, impact resolves through the same shared <see cref="ResolveImpact"/>
    /// (direct hit + optional splash — a future projectile skill authoring a KnockbackEffect just works, no
    /// extra plumbing needed here); <see cref="CastResolved"/> only fires once the shot actually fizzles
    /// (misses or explodes) — mana/cooldown are already spent either way, mirroring
    /// <see cref="CastShape.Charge"/>'s own deferred-publish reasoning above.
    ///
    /// <paramref name="force"/> is the ORIGINAL cast command's force flag (see <see cref="CastIntent.Force"/>),
    /// captured once into the closure handed to <see cref="SkillshotController.Launch"/>'s own
    /// <c>isValidTarget</c> predicate — <see cref="SkillshotController.Step"/> then re-invokes that same
    /// closure on every later tick for every candidate the shot's hitbox passes near, so a forced cast keeps
    /// treating every player as a legal hit for the shot's ENTIRE flight, and an unforced one keeps skipping
    /// (passing through) any player who isn't Flagged/PK the same way for its entire flight — no new
    /// pass-through mechanism needed, <see cref="SkillshotController.Step"/> already skips anyone this
    /// predicate rejects.
    /// </summary>
    private void LaunchSkillshotForCast(IActor caster, IActor target, SkillCastTemplate ct, Skill skill, bool force)
    {
        var visual = new SkillshotController.SkillshotVisual(ct.Params.ProjectileRadius, ct.Params.ProjectileColor, ct.Params.ProjectileOutlineColor);

        if (!ct.Params.IsSkillshot)
        {
            _projectiles.LaunchForSkill(caster, target, ct.Params.ProjectileSpeed, ct.Range, visual,
                onImpact: primary => ResolveImpact(caster, ct, skill, primary, primary.Position),
                onFizzle: () => { if (!caster.Destroyed) _events.Publish(new CastResolved(caster, ct)); });
            return;
        }

        _skillshots.Launch(caster, caster.Position, target.Position, ct.Params.ProjectileSpeed, ct.Range,
            _config.SkillshotHitboxRadius, ct.Params.DestroysOnHit, visual,
            candidate => IsValidEnemyTarget(caster, candidate, force),
            (impactPos, primary) => ResolveImpact(caster, ct, skill, primary, impactPos),
            () => { if (!caster.Destroyed) _events.Publish(new CastResolved(caster, ct)); });
    }

    /// <summary>Every valid enemy (see <see cref="IsValidEnemyTarget"/> — "the opposing side" relative to <paramref name="caster"/>, not hardcoded to always mean "must be a monster") within <paramref name="radius"/> of <paramref name="center"/> — reuses the grid's coarse "who's nearby" query (same idiom <c>WanderBehavior.Scan</c>'s own aggro-radius scan already uses) then filters to an exact circle. Scans both NPC and player grid candidates (not just NPCs) so a monster caster's own AoE/dash skills (<c>gore_charge</c>/<c>brutal_slam</c>) can find a player target the same way a player's already could find a monster one. Materialized eagerly (not <c>yield return</c>) since applying a hit can kill an enemy and mutate the very grid cell this is enumerating.</summary>
    private List<IActor> FindEnemiesInRadius(IActor caster, Position center, double radius)
    {
        var result = new List<IActor>();
        foreach (var entity in _grid.GetNearby(caster.MapId, center))
        {
            if (entity.Id == caster.Id || !entity.IsActor()) continue;
            var candidate = entity.AsActor();
            if (!IsValidEnemyTarget(caster, candidate)) continue;
            if (CombatController.Distance(center, candidate.Position) <= radius) result.Add(candidate);
        }
        return result;
    }

    /// <summary>
    /// "The opposing side" relative to <paramref name="caster"/> — symmetric, not hardcoded to only the
    /// player-casts-at-monster direction every one of the original ten skills needed. A player's target is
    /// either a live NPC that's a legal attack target right now (<see cref="NpcParams.AttackableWithForce"/>
    /// — Monster always, a working Civilian/Merchant only with <paramref name="force"/>, same rule
    /// <see cref="CombatService.IsAttackable(NpcTemplate, bool)"/> already applies to the regular-attack
    /// path — this used to only allow Monster here, which is exactly why a real skill cast against a
    /// force-attackable Civilian/Merchant silently never worked even though the identical basic attack
    /// did), OR another live player who's a legal PvP target right now (<see cref="FlagState.AttackableWithForce"/>,
    /// the analogous rule <see cref="CombatService.IsAttackable(PlayerActor, bool)"/> already applies) —
    /// both shared here rather than re-derived (<paramref name="force"/> is this cast's own force flag —
    /// see <see cref="StartCast"/>'s own doc comment for where it comes from and how it stays attached to
    /// one cast's entire lifecycle, including a traveling skillshot's later hit-checks). A Monster-kind
    /// NPC's target must be a live player — the six monster skills (<c>gore_charge</c>/<c>venom_sting</c>/
    /// <c>cripple_slash</c>/<c>ambush_strike</c>/<c>brutal_slam</c>/<c>bog_snare</c>) need this direction to
    /// ever validate at all; <paramref name="force"/> is meaningless for a monster caster (a monster can't
    /// force-cast) and is simply ignored on that branch. Anything else (a Civilian/Merchant NPC
    /// caster, or a monster targeting another monster) is never a valid enemy pairing.
    /// </summary>
    public static bool IsValidEnemyTarget(IActor caster, IActor target, bool force = false)
    {
        if (target == null || target.Destroyed || target.IsDead()) return false;
        if (caster is PlayerActor casterPlayer)
        {
            if (target is NpcActor npc) return npc.Template.Params.AttackableWithForce(force);
            return target is PlayerActor targetPlayer && targetPlayer.Id != casterPlayer.Id && targetPlayer.Flag.AttackableWithForce(force);
        }
        if (caster is NpcActor casterNpc && casterNpc.Template.Params.Kind == NpcKind.Monster) return target is PlayerActor;
        return false;
    }

    /// <summary>
    /// Whether <paramref name="target"/> is a legitimate target for a cast with these <paramref name="p"/>
    /// right now. Every shape but <see cref="CastShape.AutoAttack"/> uses <see cref="IsValidEnemyTarget"/>'s
    /// "opposing side" pairing unchanged — no real skill has ever needed anything broader.
    /// <c>CastShape.AutoAttack</c> is different: <see cref="CombatService.HandleAttackStartAsync"/>/
    /// <see cref="AttackBehavior.Enter"/> already vetted the FULL attackability rule (a force-attacked
    /// working Civilian is a valid auto-attack target too — see <see cref="CombatService.IsAttackable"/>,
    /// which <see cref="IsValidEnemyTarget"/>'s own doc comment explicitly notes it deliberately doesn't
    /// cover) before ever calling <see cref="StartCast"/>, so re-running that narrower pairing check here
    /// would incorrectly reject an already-approved force-attack. Auto-attack only needs to keep
    /// re-confirming the target is still alive — the one thing that can actually change mid-approach/cast.
    /// <paramref name="force"/> is passed straight through to <see cref="IsValidEnemyTarget"/> for every
    /// other shape; unused on the <c>AutoAttack</c> branch for the same reason its own doc comment gives.
    /// </summary>
    private static bool IsValidCastTarget(IActor caster, IActor target, SkillCastParams p, bool force = false) =>
        p.CastShape == CastShape.AutoAttack
            ? target != null && !target.Destroyed && !target.IsDead()
            : IsValidEnemyTarget(caster, target, force);

    /// <summary>
    /// Whether <paramref name="caster"/>'s cooldown for <paramref name="ct"/> has cleared (true if the skill
    /// was never cast, or its reserved cooldown tick has passed) — the very check <see cref="StartCast"/>/
    /// <see cref="BeginCast"/> gate on. Public and read-only so a caller that auto-casts on its caster's
    /// behalf (<see cref="AutoBattleController"/>'s skill rotation) can pre-check instead of calling
    /// <see cref="StartCast"/> blind: a cooldown-rejected non-auto-attack cast publishes
    /// <see cref="CastInterrupted"/> "cooldown" to everyone nearby on every attempt.
    /// </summary>
    public bool CooldownReady(IActor caster, SkillCastTemplate ct) =>
        !_cooldownEndTick.TryGetValue((caster, ct.SkillId), out var readyTick) || readyTick <= _clock.CurrentTick;

    /// <summary>
    /// Whether <paramref name="caster"/> has the mana for <paramref name="ct"/> right now — the other pre-start check
    /// <see cref="BeginCast"/> gates on, next to <see cref="CooldownReady"/>, and public for the same reason: an auto-caster
    /// (<see cref="AutoBattleController"/>) must pre-check both, because <see cref="StartCast"/> cancels the active swing
    /// before it reaches either.
    /// </summary>
    public bool CanAfford(IActor caster, SkillCastTemplate ct) => caster.Mana.Mp >= ct.ManaCost;

    /// <summary>Removes the intent (if it's still the active one) and publishes <see cref="CastInterrupted"/> — the mid-approach/mid-validation twin of <see cref="Cancel"/>, for a failure this class discovers on its own (target died while approaching, cooldown/mana/LOS failed) rather than an external cancel request.</summary>
    private void End(IActor caster, CastIntent intent, string reason)
    {
        if (intent.Cancelled) return;
        intent.Cancelled = true;
        _active.TryRemove(caster, out _);
        _events.Publish(new CastInterrupted(caster, intent.CastTemplate, reason));
    }
}
