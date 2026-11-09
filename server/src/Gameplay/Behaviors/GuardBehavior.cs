using System;

/// <summary>
/// Root behavior for a <see cref="NpcKind.Guard"/> NPC — holds its post at <see cref="NpcActor.SpawnPos"/>
/// rather than patrolling/wandering the way <see cref="WanderBehavior"/>/<see cref="HuntJobBehavior"/> do:
/// no <c>Step</c>/patrol loop of its own, and every time this behavior gains control (fresh spawn, or
/// resumed after a fight — see <see cref="Enter"/>) it walks back to <see cref="NpcActor.SpawnPos"/> first,
/// the same unconditional <see cref="MovementController.MoveTo"/> idiom <see cref="CivilianRoutineBehavior.GoHome"/>
/// already uses (harmless as a same-position move when nothing carried it off) — so a fight that dragged it
/// away from the gate always settles back at its post afterward instead of drifting for good.
///
/// Once back, periodically scans nearby — the same generic <see cref="AggroParams.ScanMs"/>/
/// <see cref="AggroParams.Radius"/> knobs (<see cref="NpcParams.Aggro"/>) <see cref="WanderBehavior"/>'s own aggro scan already uses —
/// for a valid target: either a live <see cref="NpcKind.Monster"/> NPC (the same "civilian scans for a
/// nearby monster" pairing <see cref="HuntJobBehavior.Scan"/> already uses), or a live player who's
/// currently fair game without force (<see cref="FlagState.AttackableWithForce"/> called with
/// <c>force: false</c> — i.e. currently Flagged or PK; an ordinary peaceful player is never a valid target,
/// since this guard never force-attacks). Either way, delegates to the existing <see cref="AttackBehavior"/>
/// unchanged — same combat loop a player or a wandering monster uses.
///
/// Fights back immediately on <see cref="OnDamaged"/> rather than fleeing — unlike <see cref="HuntJobBehavior"/>'s
/// low-HP retreat, a guard holds its post even hurt.
/// </summary>
public class GuardBehavior : INpcBehavior
{
    private NpcBehaviorContext _ctx;
    private Guid? _scanId;

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        _ctx.Movement.MoveTo(_ctx.Npc, _ctx.Npc.SpawnPos, onArrived: _ => ScheduleScan());
    }

    public void Exit()
    {
        if (_scanId.HasValue) _ctx.Scheduler.Cancel(_scanId.Value);
        _ctx.Movement.InterruptMovement(_ctx.Npc); // stop mid-walk-back so a hand-off (e.g. to AttackBehavior) starts from a clean position
    }

    public void OnDamaged(IActor attacker, int damage) => _ctx.Delegate(new AttackBehavior(attacker));

    public bool IsTargeting(IActor actor) => false;

    private void ScheduleScan()
    {
        var scanMs = _ctx.Npc.Template.Params.Aggro?.ScanMs ?? 500;
        var scanTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(scanMs, _ctx.Clock.TickLengthMs);
        _scanId = _ctx.Scheduler.Schedule(scanTick, Scan);
    }

    private void Scan()
    {
        var template = _ctx.Npc.Template;
        var myPos = _ctx.Npc.Position;
        if (myPos == null) return; // dead — NpcService already stopped this behavior

        var target = _ctx.Aggro.FindNearbyTarget(_ctx.Npc.MapId, myPos, template.Params.Aggro?.Radius ?? 0, IsValidTarget);
        if (target != null)
        {
            _ctx.Delegate(new AttackBehavior(target.AsActor()));
            return;
        }

        ScheduleScan();
    }

    /// <summary>A live Monster-kind NPC, or a live player currently attackable without force — see the class doc comment for the full rule.</summary>
    private static bool IsValidTarget(IEntity other) => other.Type switch
    {
        EntityType.npc => other.AsNpc().Template.Params.Kind == NpcKind.Monster && !other.AsNpc().IsDead(),
        EntityType.player => other.AsPlayer().Flag.AttackableWithForce(false) && !other.AsPlayer().IsDead(),
        _ => false
    };
}
