using System;
using NetTopologySuite.Geometries;

/// <summary>
/// Default idle behavior for a wandering NPC: walks to a random point near its spawn, pauses, repeats.
/// If the template allows aggro, also periodically scans for a nearby player to fight and hands off
/// to <see cref="AttackBehavior"/> — either from that scan or immediately on <see cref="OnDamaged"/>.
/// Also the root behavior for any <see cref="NpcKind.Monster"/> at all, even one with
/// <see cref="NpcParams.CanWander"/>/<see cref="NpcParams.CanAggro"/> both false (see
/// <see cref="NpcBehaviorController.AssignInitialBehavior"/>) — <see cref="Step"/> is harmless with no
/// <see cref="NpcParams.Wander"/> authored (reads radius 0 via the null-safe fallback, always computes its
/// own spawn point as the destination, so it just idles in place), but <see cref="OnDamaged"/>'s
/// counter-attack hand-off still needs to be reachable
/// so a passive, non-aggroing monster (e.g. Keltir — "rarely attacks first unless provoked") still fights
/// back once it's actually hit, rather than never having any root behavior to notify at all.
/// </summary>
public class WanderBehavior : INpcBehavior
{
    private NpcBehaviorContext _ctx;
    private Guid? _stepId;
    private Guid? _aggroScanId;

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        Step();
        if (ctx.Npc.Template.Params.CanAggro)
            ScheduleAggroScan();
    }

    public void Exit()
    {
        if (_stepId.HasValue) _ctx.Scheduler.Cancel(_stepId.Value);
        if (_aggroScanId.HasValue) _ctx.Scheduler.Cancel(_aggroScanId.Value);
        _ctx.Movement.InterruptMovement(_ctx.Npc); // stop mid-wander movement so a hand-off (e.g. to AttackBehavior) starts from a clean position
    }

    public void OnDamaged(IActor attacker, int damage) => _ctx.Delegate(new AttackBehavior(attacker));

    public bool IsTargeting(IActor actor) => false;

    private void Step()
    {
        _ctx.Movement.MoveTo(_ctx.Npc, PickDestination(), onArrived: _ => OnArrived());
    }

    /// <summary>
    /// A random point within the wander radius of the spawn point. A monster spawned in a zone (<see cref="NpcActor.SpawnZone"/>) only
    /// picks points inside it: it tries a few times, then stays at its spawn point (which is inside the zone) rather than step out.
    /// </summary>
    private Position PickDestination()
    {
        var npc = _ctx.Npc;
        var anchor = npc.SpawnPos;
        var maxRadius = npc.Template.Params.Wander?.Radius ?? 0;
        for (var attempt = 0; attempt < 8; attempt++)
        {
            var angle = Random.Shared.NextDouble() * Math.PI * 2;
            var radius = Random.Shared.NextDouble() * maxRadius;
            var dest = new Position(
                anchor.X + (int)Math.Round(Math.Cos(angle) * radius),
                anchor.Y + (int)Math.Round(Math.Sin(angle) * radius),
                anchor.Z);
            if (npc.SpawnZone == null || npc.SpawnZone.Geometry.Contains(npc.SpawnZone.Geometry.Factory.CreatePoint(new Coordinate(dest.X, dest.Y))))
                return dest;
        }
        return anchor;
    }

    private void OnArrived()
    {
        var template = _ctx.Npc.Template;
        var pauseMinMs = template.Params.Wander?.PauseMinMs ?? 0;
        var pauseMaxMs = template.Params.Wander?.PauseMaxMs ?? 0;
        var pauseMs = pauseMinMs + (long)(Random.Shared.NextDouble() * (pauseMaxMs - pauseMinMs));
        var stepTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(pauseMs, _ctx.Clock.TickLengthMs);
        _stepId = _ctx.Scheduler.Schedule(stepTick, Step);
    }

    private void ScheduleAggroScan()
    {
        var scanMs = _ctx.Npc.Template.Params.Aggro?.ScanMs ?? 500;
        var scanTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(scanMs, _ctx.Clock.TickLengthMs);
        _aggroScanId = _ctx.Scheduler.Schedule(scanTick, Scan);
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

        ScheduleAggroScan();
    }

    private static bool IsValidTarget(IEntity other) => other.Type == EntityType.player && !other.AsActor().IsDead();
}
