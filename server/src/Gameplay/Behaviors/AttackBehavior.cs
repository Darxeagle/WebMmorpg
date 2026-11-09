using System;

/// <summary>
/// Aggro/combat behavior: drives the shared <see cref="SkillsController"/> auto-attack cast (approach,
/// cast-timer, hit, cooldown, repeat — the same lifecycle a player's own auto-attack now uses, via
/// <c>CastShape.AutoAttack</c>) targeting whichever actor triggered aggro. Always entered via
/// <see cref="NpcBehaviorContext.Delegate"/> by whoever aggroed (<see cref="WanderBehavior"/> for a
/// monster, <see cref="HuntJobBehavior"/> for a hunting civilian) and hands control back via
/// <see cref="NpcBehaviorContext.Return"/> once the fight ends (target dies/flees/gone) — it doesn't need to
/// know or construct its own fallback, whoever delegated to it resumes automatically.
///
/// While driving a <see cref="NpcParams.SkillTemplateId"/>-bearing monster (today: Keltir/Pixie/Plains
/// Raider/Hill Bandit/Bandit Chief/Bog Stalker), also periodically attempts that skill against the current
/// target on top of the plain auto-attack loop above — see <see cref="AttemptSkill"/>. Both now compete for
/// <see cref="SkillsController"/>'s single active-cast slot: a periodic special-skill attempt that
/// actually starts interrupts this monster's own auto-attack cycle (which the auto-repeat resumes on its
/// own the next time <see cref="AttemptSkill"/> is a no-op) — standard "weave an ability between auto-
/// attacks" behavior, not a bug. A jobless/skill-less NPC (<see cref="NpcParams.SkillTemplateId"/> == 0,
/// every other monster/civilian today) never schedules this at all, zero behavior change for them.
/// </summary>
public class AttackBehavior : INpcBehavior
{
    /// <summary>
    /// How often this behavior retries its assigned skill while fighting — a system-tuning constant, not
    /// content data. Deliberately independent of the skill's own CooldownMs: a too-short interval just
    /// means most attempts silently no-op on cooldown (see <see cref="AttemptSkill"/>'s own comment), never
    /// a double-cast.
    /// </summary>
    private const long SkillAttemptIntervalMs = 250;

    private readonly IActor _target;
    private NpcBehaviorContext _ctx;
    private Guid? _skillAttemptId;

    public AttackBehavior(IActor target)
    {
        _target = target;
    }

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;

        // Target may already be gone (died/disconnected) between aggro triggering and this Enter —
        // nothing to fight, hand control straight back.
        if (_target == null)
        {
            ctx.Return();
            return;
        }

        ctx.Npc.Aggro.Target = _target;

        ctx.Skills.StartAutoAttack(ctx.Npc, _target.Id);

        if (ctx.Npc.Template.Params.SkillTemplateId > 0) ScheduleSkillAttempt(ctx);
    }

    private void ScheduleSkillAttempt(NpcBehaviorContext ctx)
    {
        var attemptTick = ctx.Clock.CurrentTick + TickMath.ToTicks(SkillAttemptIntervalMs, ctx.Clock.TickLengthMs);
        _skillAttemptId = ctx.Scheduler.Schedule(attemptTick, () => AttemptSkill(ctx));
    }

    /// <summary>
    /// Best-effort periodic recheck: <see cref="SkillsController.StartCast"/> silently rejects (cooldown/
    /// range/LOS not met) if the skill isn't ready, with no side effects on failure. If it DOES start, it
    /// replaces this NPC's own auto-attack cast in <see cref="SkillsController"/>'s one active-intent slot
    /// (see that class's own doc comment) — the auto-attack loop this same behavior started in
    /// <see cref="Enter"/> resumes on its own the next time this attempt is a no-op, since auto-attack
    /// re-issues itself every cycle. If it happens to be a <c>ChargeTo</c> dash (e.g. <c>gore_charge</c>), <see cref="StatusEffectKind.Charging"/>
    /// already blocks any <see cref="MovementController.MoveTo"/> the auto-attack loop tries to issue during
    /// the dash via <see cref="MovementController"/>'s own movement-claim guard — the same protection that
    /// already stops a player's manual move mid-charge generalizes here for free, so no explicit
    /// cancel-then-resume choreography is needed around this call. Reschedules itself unconditionally
    /// (success or no-op alike) — <see cref="Exit"/> is what stops the recurrence, once the fight actually
    /// ends.
    /// </summary>
    private void AttemptSkill(NpcBehaviorContext ctx)
    {
        if (_target != null && !_target.Destroyed && !_target.IsDead())
        {
            // Top off auto-attack first if this NPC is genuinely idle right now (e.g. its own last
            // special-skill cast already resolved, and nothing since restarted the loop — auto-attack
            // only re-issues itself while nothing else has taken the slot, see SkillsController.Resolve's
            // own AutoAttack case). Harmless/skipped if auto-attack (or the special skill itself, still
            // mid-cast) is already active — the attempt below still gets first refusal every cycle.
            if (!ctx.Skills.HasActiveCast(ctx.Npc))
                ctx.Skills.StartAutoAttack(ctx.Npc, _target.Id);

            ctx.Skills.StartCast(ctx.Npc, ctx.Npc.Template.Params.SkillTemplateId, _target.Id, null);
        }

        ScheduleSkillAttempt(ctx);
    }

    // No-op if there's no active cast for this NPC (e.g. it already resolved) — SkillsController.Cancel
    // is a safe no-op in that case, same as the old AttackMovementController.Cancel was.
    public void Exit()
    {
        _ctx.Skills.Cancel(_ctx.Npc);
        if (_skillAttemptId.HasValue) { _ctx.Scheduler.Cancel(_skillAttemptId.Value); _skillAttemptId = null; }
        _ctx.Npc.Aggro.Target = null;
    }

    // Already engaged with a target; a second hit (from the same or another attacker) doesn't retarget.
    public void OnDamaged(IActor attacker, int damage) { }

    public bool IsTargeting(IActor actor) => _target.Id == actor.Id;
}
