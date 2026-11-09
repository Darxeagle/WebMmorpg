using System;

/// <summary>
/// Movement mechanics shared by <see cref="NpcController"/> and <see cref="PlayerController"/>,
/// operating purely through <see cref="IActor"/> so both entity kinds share one implementation of the
/// parts that are identical. Damage/death mechanics live on the sibling <see cref="CombatController"/>.
/// Grid visibility is the caller's job (<see cref="SpatialGridController.Update"/>) — this class has no
/// knowledge of the spatial grid, packets, or sockets. Fully synchronous — publishes domain events via
/// <see cref="GameEventBus"/> fire-and-forget (no await), so it never itself becomes async.
/// </summary>
public class MovementController
{
    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly GameEventBus _events;
    private readonly MapCollisionService _collision;
    private readonly PathfindingService _pathfinding;
    private readonly SpatialGridController _grid;
    private readonly BattleContext _battleContext;

    public MovementController(TickScheduler scheduler, TickClock clock, GameEventBus events, MapCollisionService collision, PathfindingService pathfinding, SpatialGridController grid, BattleContext battleContext)
    {
        _scheduler = scheduler;
        _clock = clock;
        _events = events;
        _collision = collision;
        _pathfinding = pathfinding;
        _grid = grid;
        _battleContext = battleContext;
    }

    /// <summary>
    /// Moves toward <paramref name="dest"/>, routing around obstacles via the navmesh (see
    /// <see cref="PathfindingService"/>) when it isn't directly reachable in a straight line — the common
    /// case (nearby destination, clear line of sight) skips pathfinding entirely and moves directly.
    /// Falls back to <see cref="MapCollisionService.ClipToNavigable"/>'s slide-to-wall behavior if no
    /// navmesh route exists either (e.g. the map has no navmesh, or dest is on a disjoint island).
    ///
    /// Refuses outright (leaving whatever's currently in flight completely untouched) if
    /// <see cref="ClaimsMovementControl"/> says some other effect already owns this actor's movement —
    /// checked HERE, before <see cref="InterruptMovement"/> ever runs, not just inside
    /// <see cref="SetMovement"/>'s own guard further down. <see cref="InterruptMovement"/> unconditionally
    /// cancels whatever move is currently scheduled (including a <see cref="ChargeTo"/> dash's own arrival)
    /// and snaps <see cref="MovementState.Pos"/> to wherever the actor was mid-interpolation — so an
    /// ordinary approach-loop <see cref="MoveTo"/> call arriving mid-dash (e.g. <see cref="ApproachController"/>'s
    /// own periodic recheck, running in parallel with a skill's <see cref="ChargeTo"/> dash) would silently
    /// strand the dash at whatever point it happened to be interrupted — never reaching its real
    /// destination, never firing its <c>onArrived</c> callback (losing the hit), and leaving the client's
    /// last <see cref="ActorMoveStopped"/> pointing at that stray midpoint instead of the dash's actual
    /// endpoint — even though <see cref="SetMovement"/>'s own guard would already correctly refuse to
    /// START the replacement move afterward. Same "this *is* the move the effect claims control for, every
    /// ordinary command is what gets refused" reasoning <see cref="SetMovement"/>'s own doc comment
    /// documents — this fixes the gap where <see cref="MoveTo"/> reached in and cancelled the claim's own
    /// move before that guard ever got a say.
    /// </summary>
    public void MoveTo(IActor actor, Position dest, Action<IActor> onArrived = null)
    {
        if (IsBody(actor) || ClaimsMovementControl(actor)) return;
        var current = InterruptMovement(actor);
        // A destination inside an obstacle (e.g. a click that lands on a wall) must be snapped to the
        // nearest walkable point up front — otherwise the navmesh below happily paths straight into it
        // (Locate()'s nearest-triangle fallback never says "unwalkable", and Funnel() substitutes the
        // raw, unclamped dest back in as the final waypoint regardless of what triangle it's actually in).
        dest = _collision.ClampToWalkable(actor.MapId, dest);

        if (_collision.IsPathClear(actor.MapId, current, dest))
        {
            StartMove(actor, current, dest, onArrived);
            return;
        }

        var path = _pathfinding.FindPath(actor.MapId, current, dest);
        if (path is { Count: > 1 })
            MoveAlongWaypoints(actor, path, 1, onArrived, dest); // dest here is already ClampToWalkable'd above — the true final destination every leg below should keep reporting
        else
            StartMove(actor, current, _collision.ClipToNavigable(actor.MapId, current, dest), onArrived);
    }

    /// <summary>
    /// How many milliseconds of walking at the actor's current <see cref="EffectiveSpeed"/> one
    /// <see cref="MoveInDirection"/> request covers — one "leg" (not to be confused with
    /// <see cref="MoveAlongWaypoints"/>'s pathfinding legs). Bounded on purpose: the client re-sends its
    /// direction every ~400 ms while the on-screen stick is held, so a leg that outlives the resend interval
    /// is simply replaced by the next one before it ever ends; and when the client dies, disconnects or
    /// just stops sending, the walk runs out on its own after at most this long. That is what makes a
    /// separate deadman timer unnecessary — a lost "stop" packet can never cause a runaway.
    /// </summary>
    public const long LegMs = 1000;

    /// <summary>
    /// Joystick movement: walks <paramref name="actor"/> in a fixed compass direction for one
    /// <see cref="LegMs"/>-long leg (<c>EffectiveSpeed * LegMs</c> world units, so the Slow/MoveSpeedBonus
    /// buffs apply exactly as they do to <see cref="MoveTo"/>) and stops at the first obstacle on the way —
    /// <see cref="MapCollisionService.ClipToNavigable"/> only: no navmesh detour and no sliding along the
    /// wall, so a character pushed into a wall just stands there. Re-issuing it mid-leg (the client's
    /// keepalive, or a change of direction) retargets from the actor's interpolated position and publishes
    /// only a fresh <see cref="ActorMoveStarted"/> — the replaced leg's scheduled arrival is cancelled by
    /// <see cref="InterruptMovement"/> so no stray <see cref="ActorMoveStopped"/> follows, exactly as for
    /// a repeated <see cref="MoveTo"/>.
    ///
    /// <paramref name="directionDegrees"/>: same compass as <see cref="Displace(IActor, double, double)"/> —
    /// 0° = east (+X), 90° = south (+Y), clockwise on screen; any real number is fine, it wraps.
    ///
    /// Refused outright (the in-flight move left completely untouched) while <see cref="ClaimsMovementControl"/>
    /// holds the actor — the same guard, for the same stranded-dash reason, as <see cref="MoveTo"/>'s.
    ///
    /// A leg never ends exactly on the walkable boundary (see <see cref="StopShortOfEdge"/>). If the clipped
    /// leg is shorter than one world unit the actor is pressed against an obstacle: nothing is scheduled, and
    /// nothing is published if it was standing still (a held stick against a wall re-sends every ~400 ms —
    /// that must not cost a <see cref="ActorMoveStarted"/>/<see cref="ActorMoveStopped"/> pair and a DB write
    /// each time); if it WAS walking, the walk we just cancelled is announced as a stop at the interpolated
    /// position instead, so clients stop interpolating toward the old destination.
    /// </summary>
    public void MoveInDirection(IActor actor, double directionDegrees)
    {
        if (IsBody(actor) || ClaimsMovementControl(actor)) return;

        var wasMoving = actor.Movement.IsMoving;
        var current = InterruptMovement(actor);
        var reach = EffectiveSpeed(actor) * LegMs / 1000.0;
        var raw = PointAlong(current, directionDegrees, reach);
        var dest = _collision.ClipToNavigable(actor.MapId, current, raw);
        dest = StopShortOfEdge(actor.MapId, current, dest);

        if (CombatController.Distance(current, dest) < 1)
        {
            // The one deliberate exception to StopMoving: the leg can only be judged "too short" AFTER
            // InterruptMovement has produced `current` to measure it from, and StopMoving (which acts only on
            // a walking actor, and would re-interpolate at a later instant) would now find the actor idle —
            // so announce the stop of the walk we just cancelled here, at that same `current`.
            if (wasMoving) _events.Publish(new ActorMoveStopped(actor, current));
            return;
        }

        SetMotion(actor, current, dest, onArrived: null);
    }

    /// <summary>
    /// Pulls a <see cref="MoveInDirection"/> leg's end back off the walkable boundary, so a stick-driven actor
    /// never comes to rest exactly ON it: returns <paramref name="dest"/> if it is already strictly walkable
    /// (<c>IsPathClear(p, p)</c> — the very test <see cref="MapCollisionService.ClipToNavigable"/> applies to a
    /// START point), otherwise the nearest point back along the heading that is, or <paramref name="from"/> if
    /// there is none at least a pixel ahead (the actor is already against the edge).
    ///
    /// Why: the clearance test accepts a segment that merely ENDS on the boundary but rejects one that STARTS
    /// there, so a leg's end can land on an edge — both a clipped end (on whole coordinates an axis-aligned
    /// edge routinely does) and an unclipped one that happens to hit it. The next request from that point then
    /// takes <see cref="MapCollisionService.ClipToNavigable"/>'s "start is not walkable" recovery, which hops
    /// the actor ~1.4 px sideways, and the request after that steps back onto the edge. A held stick re-sends
    /// every ~400 ms, so without this it would shuffle on-edge/off-edge for as long as it is held, publishing a
    /// MoveStart/MoveStop pair (and a player DB write) each time — exactly the churn "pressed against a wall =
    /// nothing happens" must not cost. Every point returned here is at least a pixel ahead of
    /// <paramref name="from"/> along the heading, so repeated requests converge instead of wobbling.
    ///
    /// Left alone when the actor's own start is not walkable: <paramref name="dest"/> is then
    /// <see cref="MapCollisionService.ClipToNavigable"/>'s recovery hop (or a move straight back inside), and
    /// the actor should simply be allowed to walk to it so it ends up on valid ground.
    /// </summary>
    private Position StopShortOfEdge(string mapId, Position from, Position dest)
    {
        if (!_collision.IsPathClear(mapId, from, from)) return dest;
        if (_collision.IsPathClear(mapId, dest, dest)) return dest;

        var dx = dest.X - from.X;
        var dy = dest.Y - from.Y;
        var length = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (length < 1) return from;
        var ux = dx / length;
        var uy = dy / length;

        for (var back = 1; ; back++)
        {
            var candidate = new Position(
                (int)Math.Round(dest.X - ux * back),
                (int)Math.Round(dest.Y - uy * back),
                dest.Z);
            var ahead = (candidate.X - from.X) * ux + (candidate.Y - from.Y) * uy;
            if (ahead < 1) return from; // backed off all the way to where we started: nothing useful before the edge
            if (_collision.IsPathClear(mapId, candidate, candidate) && _collision.IsPathClear(mapId, from, candidate))
                return candidate;
        }
    }

    /// <summary>
    /// Like <see cref="MoveTo"/>, but stops at <paramref name="zone"/>'s edge instead of continuing all the
    /// way to <paramref name="destInsideZone"/> (typically the zone's centroid — just something inside it
    /// to path toward) — for an NPC that should start working as soon as it reaches its work zone rather
    /// than walking all the way to a fixed interior point first. Already inside the zone (or given a null
    /// <paramref name="zone"/>) means "nothing to clip": <paramref name="onArrived"/> fires immediately with
    /// no movement, or this falls back to a plain <see cref="MoveTo"/>, respectively. Falls back to the
    /// unclipped <see cref="StartMove"/> if no navmesh route exists at all (e.g. map has no navmesh).
    /// </summary>
    public void MoveToZoneEdge(IActor actor, Position destInsideZone, MapZone zone, Action<IActor> onArrived = null)
    {
        if (IsBody(actor) || ClaimsMovementControl(actor)) return; // same reasoning as MoveTo's own top-of-method guard — refuse before InterruptMovement can strand an in-flight claimed move (e.g. a dash)

        if (zone == null)
        {
            MoveTo(actor, destInsideZone, onArrived);
            return;
        }

        var current = InterruptMovement(actor);
        var path = _pathfinding.FindPathToZoneEdge(actor.MapId, current, destInsideZone, zone);
        switch (path)
        {
            case { Count: > 1 }:
                MoveAlongWaypoints(actor, path, 1, onArrived, path[^1]); // last waypoint IS the zone-edge point this walk actually ends at
                break;
            case { Count: 1 }:
                onArrived?.Invoke(actor); // already inside the zone — nowhere to walk
                break;
            default:
                StartMove(actor, current, destInsideZone, onArrived); // no navmesh for this map — fall back to the old unclipped move
                break;
        }
    }

    /// <summary>
    /// Chains movement through a navmesh path's waypoints, only invoking <paramref name="onArrived"/>
    /// after the final leg. Schedules each leg directly via <see cref="SetMovement"/> rather than going
    /// through <see cref="StartMove"/>'s own clear-path check — every corner the funnel algorithm emits
    /// sits exactly on the (padded) walkable boundary by construction (it's hugging an obstacle's edge),
    /// and <see cref="MapCollisionService.IsPathClear"/>'s strict NTS <c>Contains</c> treats a segment
    /// that starts or ends exactly on that boundary as blocked (see <c>MapCollisionServiceTests</c>).
    /// Re-validating an already-computed, guaranteed-walkable corridor leg through that check was
    /// clipping it right back near its own start, so the actor stalled at the corner for several
    /// unproductive re-clipped legs before the waypoint chain finally ran out.
    ///
    /// <paramref name="finalDest"/> is threaded unchanged through every recursive call and every leg's
    /// <see cref="SetMovement"/>/<see cref="ActorMoveStarted"/> — see <see cref="ActorMoveStarted.FinalDest"/>'s
    /// own doc comment for why (each leg's own <c>next</c> is only that corner, not where the whole walk
    /// ends up).
    /// </summary>
    private void MoveAlongWaypoints(IActor actor, List<Position> waypoints, int index, Action<IActor> onArrived, Position finalDest)
    {
        var from = waypoints[index - 1];
        var next = waypoints[index];
        var isLast = index == waypoints.Count - 1;
        SetMovement(actor, from, next, isLast ? onArrived : a => MoveAlongWaypoints(a, waypoints, index + 1, onArrived, finalDest), finalDest);
    }

    /// <summary>Cancels any in-flight movement and returns the actor's current interpolated position. Null if dead/gone.</summary>
    public Position InterruptMovement(IActor actor)
    {
        if (actor.Destroyed) return actor.Movement.Pos;
        if (!actor.Movement.IsMoving) return actor.Movement.Pos;

        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var current = MovementMath.Interpolate(actor.Movement, now);

        if (actor.Movement.ScheduledId.HasValue)
            _scheduler.Cancel(actor.Movement.ScheduledId.Value);

        actor.Movement.IsMoving = false;
        actor.Movement.ScheduledId = null;
        actor.Movement.Pos = current;
        _grid.Update(actor, current); // see OnArrival's comment — same "grid must track real position" reasoning

        return current;
    }

    /// <summary>
    /// The one "stop walking right where you are and tell the clients" helper: <see cref="InterruptMovement"/>
    /// (cancels the scheduled arrival, snaps <see cref="MovementState.Pos"/> to the interpolated position)
    /// followed by an <see cref="ActorMoveStopped"/> at exactly that position. Used by the joystick's
    /// <c>StopMove</c> packet and by the three call sites that used to hand-copy this interrupt+publish pair
    /// (<see cref="ApproachController.Step"/>'s arrival, and <see cref="SkillsController"/>'s cooldown-queue
    /// feedback and plant-before-casting stops). <see cref="InterruptMovement"/> alone publishes nothing, so
    /// every caller that wants clients to stop interpolating must also announce the stop — that pairing now
    /// lives here once.
    ///
    /// Idempotent: does nothing, and in particular publishes nothing (a player's <see cref="ActorMoveStopped"/>
    /// is a DB SELECT+UPDATE), when the actor is not currently walking — every one of the former hand-copied
    /// pairs was gated on <c>Movement.IsMoving</c> the same way, so stopping an idle actor never produced an
    /// event before this helper existed either.
    ///
    /// Refuses (leaving the in-flight move untouched) while <see cref="ClaimsMovementControl"/> holds the
    /// actor, for the same stranded-dash reason as <see cref="MoveTo"/>. <paramref name="ignoreMovementClaim"/>
    /// exists only to keep the two <see cref="SkillsController"/> call sites exactly as they were: unlike
    /// <see cref="ApproachController.Step"/> (which defers via <see cref="IsMovementClaimed"/> before ever
    /// stopping), they never checked the claim and so could interrupt a Charging dash / Fear flee in flight.
    /// Whether they should honour the claim too is a separate behavior question, deliberately not changed by
    /// this refactor.
    /// </summary>
    public void StopMoving(IActor actor, bool ignoreMovementClaim = false)
    {
        if (!ignoreMovementClaim && ClaimsMovementControl(actor)) return;
        if (!actor.Movement.IsMoving) return;

        var stoppedAt = InterruptMovement(actor);
        _events.Publish(new ActorMoveStopped(actor, stoppedAt));
    }

    /// <summary>
    /// Immediately displaces <paramref name="actor"/> away from <paramref name="from"/> by <paramref name="distance"/>
    /// world units, along the from-to-actor vector — e.g. a landed hit shoving its target back. A no-op if
    /// <paramref name="from"/> and the actor's current position coincide — there's no meaningful direction
    /// to shove along. See <see cref="Displace(IActor, double, double)"/>'s doc comment for the shared
    /// "physics shove, not a walk request" semantics both overloads share.
    /// </summary>
    public void Knockback(IActor actor, Position from, double distance)
    {
        var current = InterruptMovement(actor);
        var dx = current.X - from.X;
        var dy = current.Y - from.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (dist < 1) return;

        Displace(actor, current, PointAlong(current, dx / dist, dy / dist, distance));
    }

    /// <summary>
    /// A knockback as a timed hard control: <paramref name="actor"/> is stunned (<see cref="StatusEffectKind.Stun"/>, the "knocked_back" buff:
    /// no walking, attacking or casting) and flies <paramref name="distance"/> world units away from <paramref name="from"/> at
    /// <paramref name="speed"/> units per second, a real interpolated move like <see cref="ChargeTo"/>'s dash; the stun lasts exactly the flight
    /// and is removed the instant it lands. A dead body still lying in the world is shoved like a living target (effects apply the same to it, and a flight
    /// that was running when it died is not cancelled, see <see cref="HaltWalkOnDeath"/>); a destroyed or already despawned one is left alone. A shove with
    /// no direction or no free room is a no-op. <paramref name="speed"/> of 0 or less falls back to the instant <see cref="Knockback(IActor, Position, double)"/>.
    /// </summary>
    public void KnockbackTimed(IActor actor, Position from, double distance, double speed)
    {
        if (IsOutOfWorld(actor)) return;
        if (speed <= 0) { Knockback(actor, from, distance); return; }

        var current = InterruptMovement(actor);
        var dx = current.X - from.X;
        var dy = current.Y - from.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (dist < 1 || distance <= 0) return;

        var clipped = _collision.ClipToNavigable(actor.MapId, current, PointAlong(current, dx / dist, dy / dist, distance));
        if (clipped.X == current.X && clipped.Y == current.Y) return;

        var flightMs = MovementMath.CalculateTravelTimeMs(current, clipped, speed);
        ApplyStatusBuff(actor, "knocked_back", flightMs);
        SetMotion(actor, current, clipped, a => RemoveStatusBuff(a, "knocked_back"), speedOverride: speed, isDisplacement: true);
    }

    /// <summary>A dead NPC still lying in the world: it cannot start a walk, a flee or a joystick leg (only a forced flight already under way, or a new shove, moves it).</summary>
    private static bool IsBody(IActor actor) => actor is NpcActor { Life: NpcLife.Dead };

    /// <summary>An actor that is gone from the world for good (destroyed, or an NPC whose corpse has despawned): moving it would put it back into the grid and tell clients it appeared.</summary>
    private static bool IsOutOfWorld(IActor actor) => actor.Destroyed || actor is NpcActor { Life: NpcLife.Despawned };

    /// <summary>
    /// Called when an NPC dies: a body does not keep walking or fleeing, so any such move stops where it is (clients are told). A
    /// <see cref="MovementState.IsDisplacement"/> (a timed knockback, a dash) is left running to its end: effects keep applying to a body the way they did to the living NPC.
    /// </summary>
    public void HaltWalkOnDeath(IActor actor)
    {
        if (actor.Movement.IsMoving && !actor.Movement.IsDisplacement) StopMoving(actor, ignoreMovementClaim: true);
    }

    /// <summary>
    /// Immediately displaces <paramref name="actor"/> toward <paramref name="towardPoint"/> — the <c>blink</c>
    /// skill's own instant self-teleport, and <c>charge</c>'s gap-closing reposition-to-melee-range
    /// (see <see cref="SkillsController"/>). Structurally the mirror of <see cref="Knockback"/> (same
    /// "compute direction, clamp distance, delegate to <see cref="Displace(IActor, Position, Position)"/>"
    /// shape) but toward a point instead of away from one, and capped at <paramref name="maxDistance"/>
    /// instead of a fixed push distance — a click beyond <paramref name="maxDistance"/> still blinks the
    /// actor the full <paramref name="maxDistance"/> toward it rather than failing outright (same "always
    /// succeeds, distance capped" semantics a real Blink/Flash-style spell has); a click already closer than
    /// that reaches <paramref name="towardPoint"/> exactly. A no-op if the actor is already standing on
    /// <paramref name="towardPoint"/> — there's no meaningful direction to move along.
    /// </summary>
    public void Blink(IActor actor, Position towardPoint, double maxDistance)
    {
        var current = InterruptMovement(actor);
        var dx = towardPoint.X - current.X;
        var dy = towardPoint.Y - current.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);
        if (dist < 1) return;

        Displace(actor, current, PointAlong(current, dx / dist, dy / dist, Math.Min(dist, maxDistance)));
    }

    /// <summary>
    /// Immediately displaces <paramref name="actor"/> by <paramref name="distance"/> world units along a
    /// fixed compass bearing — e.g. a wind-gust zone's constant push, independent of any attacker.
    /// <paramref name="directionDegrees"/>: 0° = east (+X), 90° = south (+Y), increasing clockwise — this
    /// codebase's Y-down world space, so "clockwise on screen" is the natural reading. A physics shove, not
    /// a walk request: interrupts any current movement, sets the new position directly rather than going
    /// through <see cref="SetMovement"/>'s tick-based arrival, and clips along the shove itself to the
    /// furthest still-walkable point (same slide-to-wall behavior <see cref="ClipToNavigable"/> gives an
    /// ordinary move, so it can't launch the target through a wall or off the map).
    /// </summary>
    public void Displace(IActor actor, double directionDegrees, double distance)
    {
        var current = InterruptMovement(actor);
        Displace(actor, current, PointAlong(current, directionDegrees, distance));
    }

    /// <summary>
    /// The one place the "origin + direction * distance, rounded onto the int grid" math lives:
    /// the whole-coordinate point <paramref name="distance"/> world units from <paramref name="from"/> along
    /// the unit vector (<paramref name="unitDx"/>, <paramref name="unitDy"/>). Z carries over unchanged.
    /// Shared by <see cref="Knockback"/>, <see cref="Blink"/>, <see cref="Displace(IActor, double, double)"/> and
    /// <see cref="MoveInDirection"/>.
    /// </summary>
    private static Position PointAlong(Position from, double unitDx, double unitDy, double distance) => new Position(
        (int)Math.Round(from.X + unitDx * distance),
        (int)Math.Round(from.Y + unitDy * distance),
        from.Z);

    /// <summary><see cref="PointAlong(Position, double, double, double)"/> along a compass bearing: 0° = east (+X), 90° = south (+Y), clockwise on screen (this codebase's Y-down world space); any real number is fine, it wraps. The one place a bearing in degrees becomes a direction — shared by <see cref="Displace(IActor, double, double)"/> and <see cref="MoveInDirection"/>.</summary>
    private static Position PointAlong(Position from, double directionDegrees, double distance)
    {
        var radians = directionDegrees * Math.PI / 180.0;
        return PointAlong(from, Math.Cos(radians), Math.Sin(radians), distance);
    }

    /// <summary>Shared instant-move-and-clip core behind <see cref="Knockback"/>, <see cref="Blink"/> and <see cref="Displace(IActor, double, double)"/> — clips the shove from <paramref name="current"/> to <paramref name="raw"/> (the unclipped target, from <see cref="PointAlong(Position, double, double, double)"/>) and publishes <see cref="ActorMoveStopped"/> so clients snap the entity to its new position, the same "instantly relocated" treatment any other non-walked position change already gets.</summary>
    private void Displace(IActor actor, Position current, Position raw)
    {
        // A corpse still lying in the world is displaced like anyone; one that has despawned is out of the grid, moving it would put it back.
        if (IsOutOfWorld(actor)) return;

        var landed = _collision.ClipToNavigable(actor.MapId, current, raw);

        actor.Movement.Pos = landed;
        _grid.Update(actor, landed);
        _events.Publish(new ActorMoveStopped(actor, landed));
    }

    /// <summary>Starts movement from <paramref name="startPos"/> toward <paramref name="dest"/>, clipping to the wall first if it's not directly reachable (see <see cref="MapCollisionService.ClipToNavigable"/>) — the entry point for a fresh, unvalidated move request.</summary>
    public void StartMove(IActor actor, Position startPos, Position dest, Action<IActor> onArrived = null)
    {
        if (IsBody(actor)) return;
        if (!_collision.IsPathClear(actor.MapId, startPos, dest))
            dest = _collision.ClipToNavigable(actor.MapId, startPos, dest);

        SetMovement(actor, startPos, dest, onArrived);
    }

    /// <summary>How far <see cref="StartFleeFrom"/>'s flee move reaches toward, away from its source. Deliberately larger than a wander step (<see cref="Behaviors.WanderBehavior"/>'s own radius is a fraction of this) since the point is putting real distance between the actor and the fear source, not a token flinch — clipped to whatever's actually walkable either way.</summary>
    private const double FearFleeDistance = 300;

    /// <summary>Floor on the Slow-derived speed factor below — guards against a stacked/misauthored Slow (or any future one exceeding -100%) producing a zero or negative travel speed, which would break <see cref="MovementMath.CalculateTravelTimeMs"/>'s division.</summary>
    private const double MinSlowFactor = 0.1;

    /// <summary>
    /// The Slow-buff-derived multiplier alone (e.g. 0.5 = half speed) — <c>public static</c> so a test can
    /// assert "this zone/hit slows the player to Nx" directly, the same testability role
    /// <see cref="CombatController.ResolveEffectiveStats"/>/<see cref="CombatController.ResolveAttackProfile"/>
    /// already play for their own callers, without needing the actor's own base <see cref="IActor.MovementSpeed"/>
    /// folded in too the way <see cref="EffectiveSpeed"/> does. <see cref="HazardController"/>'s zone-based
    /// slow is itself just another Slow-tagged buff ("hazard_slow", applied/refreshed via
    /// <see cref="EffectsController.ApplyBuffByDuration"/> as zones are entered/exited — see that class's
    /// own doc comment), not a separate multiplicative layer, so there's only ever one Slow source to read
    /// here regardless of whether it came from a zone, a skill, or a regular hit.
    /// </summary>
    public static double SlowFactor(IActor actor) =>
        Math.Max(MinSlowFactor, 1.0 + actor.Battle.GetStatusEffectPower(StatusEffectKind.Slow) / 100.0);

    /// <summary>
    /// <paramref name="actor"/>'s real per-second movement speed for this move: its base <see cref="IActor.MovementSpeed"/>
    /// plus any flat buff bonus (<see cref="Stats.MoveSpeedBonus"/>), times <see cref="SlowFactor"/>.
    /// Bypassed entirely by a <c>speedOverride</c> caller (e.g. <see cref="ChargeTo"/>'s dash speed).
    /// <c>public</c> (not <c>private</c>) so <see cref="EffectsController"/>/<see cref="BuffTickController"/>
    /// can snapshot it before/after a buff apply/remove/expiry to detect whether <see cref="RecalculateSpeed"/>
    /// actually needs to run — see that method's own doc comment.
    /// </summary>
    public static double EffectiveSpeed(IActor actor) =>
        (actor.MovementSpeed + actor.Battle.Stats.MoveSpeedBonus) * SlowFactor(actor);

    /// <summary>
    /// Re-anchors an in-flight ordinary move from wherever <paramref name="actor"/> currently is to its
    /// SAME original destination, recomputing the remaining travel time from its CURRENT
    /// <see cref="EffectiveSpeed"/> — called whenever a buff that feeds <see cref="EffectiveSpeed"/> (Slow
    /// applied/removed/expired, a flat <see cref="Stats.MoveSpeedBonus"/> buff like <c>pixies_grace</c>
    /// applied/removed/expired) changes mid-walk, so the change actually shows up in the move already under
    /// way instead of only affecting the next move command issued after it. A no-op if the actor isn't
    /// currently on an ordinary move, INCLUDING while <see cref="ClaimsMovementControl"/> holds it (a
    /// <see cref="ChargeTo"/>/<see cref="ChargeTowardTarget"/> dash runs at its own fixed
    /// <c>speedOverride"</c>, never <see cref="EffectiveSpeed"/> — recalculating it here would silently
    /// substitute the actor's ordinary walk speed for the dash's own, corrupting its timing; Root/Fear
    /// don't leave <see cref="MovementState.IsMoving"/> true for this to ever reach anyway). Publishes the
    /// same <see cref="ActorMoveStarted"/>/"MoveStart" broadcast an ordinary retarget already does — no new
    /// wire packet needed, the client's existing handler re-anchors its own interpolation from it.
    /// </summary>
    public void RecalculateSpeed(IActor actor)
    {
        var motion = actor.Movement;
        if (!motion.IsMoving || ClaimsMovementControl(actor)) return;

        var dest = motion.DestPos;
        var onArrived = motion.OnArrived;
        var current = InterruptMovement(actor);
        SetMotion(actor, current, dest, onArrived);
    }

    /// <summary>
    /// Kinds that claim exclusive control of an actor's movement while active — Root via
    /// <see cref="EffectsController.ApplyResolvedEffect"/>'s own dispatch, Fear via
    /// <see cref="StartFleeFrom"/>, Charging via <see cref="ChargeTo"/>. Checked by <see cref="SetMovement"/> to refuse any
    /// ordinary move command for the duration; a future <see cref="StatusEffectKind"/> that should behave
    /// the same way (e.g. a full stun) just needs adding here.
    /// </summary>
    private bool ClaimsMovementControl(IActor actor) =>
        actor.Battle.HasStatusEffect(StatusEffectKind.Root) ||
        actor.Battle.HasStatusEffect(StatusEffectKind.Fear) ||
        actor.Battle.HasStatusEffect(StatusEffectKind.Charging) ||
        actor.Battle.HasStatusEffect(StatusEffectKind.Stun);

    /// <summary>
    /// Public twin of <see cref="ClaimsMovementControl"/> for a caller outside this class that needs to
    /// know WITHOUT attempting a move — <see cref="ApproachController.Step"/>'s "already within range, stop
    /// and arrive" branch checks this before treating that as "safe to interrupt" (see that method's own
    /// doc comment for the race it closes): its <see cref="StopMoving"/> would silently refuse under a claim,
    /// but that branch would then go on to fire the caller's <c>onArrived</c> anyway (starting a cast on top
    /// of the dash), so it needs its own explicit check to defer the whole arrival instead of getting the
    /// guard for free.
    /// </summary>
    public bool IsMovementClaimed(IActor actor) => ClaimsMovementControl(actor);

    /// <summary>Applies the "charging" system buff (see <see cref="BattleContext"/>'s own constructor) for <paramref name="durationMs"/> and publishes <see cref="BuffApplied"/>, mirroring <see cref="EffectsController.ApplyResolvedEffect"/>'s own publish so these get the same buff-chip UI any other buff does, for free. <see cref="ChargeTo"/>'s sole remaining caller — Root/Fear's own apply now routes through <see cref="EffectsController.ApplyBuffByDuration"/> instead, so their matching movement side effect (see that class's own doc comment) fires from one place regardless of who applied them.</summary>
    private void ApplyStatusBuff(IActor actor, string buffId, long durationMs)
    {
        actor.Battle.ApplyEffectSingle(new BuffEffect { BuffId = buffId, Duration = new StatValue(durationMs / 1000f), Power = new StatValue(1) }, 1f, _battleContext);
        var appliedAt = WallClock.NowMs();
        _events.Publish(new BuffApplied(actor, buffId, 1, appliedAt, appliedAt + durationMs, _battleContext.GetBuff(buffId).StatusEffect));
    }

    /// <summary>
    /// Kicks off a Fear's flee move: interrupts whatever the actor is doing and moves it
    /// <see cref="FearFleeDistance"/> away from <paramref name="source"/> right now, once, computed only
    /// at this moment (an actor with nothing else asking it to move would otherwise just stand there
    /// despite being "feared") — <paramref name="source"/> is used only for this one-time direction
    /// calculation, never stored. Bypasses <see cref="SetMovement"/>'s <see cref="ClaimsMovementControl"/>
    /// guard on purpose — this *is* the move the effect claims control for; every ordinary move command
    /// after it is what gets refused, for the same duration. Called by <see cref="EffectsController"/>
    /// right after a Fear-tagged buff lands (the buff-apply itself, and the resulting
    /// <see cref="ClaimsMovementControl"/> block on future move commands, already happened generically
    /// before this fires — this is only the immediate kickoff) — or directly by
    /// <see cref="PoiSpawnerController"/>'s pack-morale break via <see cref="EffectsController.ApplyFearFromPosition"/>.
    /// </summary>
    public void StartFleeFrom(IActor actor, Position source)
    {
        if (IsBody(actor)) return;
        var current = InterruptMovement(actor);
        var dest = _collision.ClipToNavigable(actor.MapId, current, FleeDestination(current, source));
        SetMotion(actor, current, dest, onArrived: null);
    }

    /// <summary>
    /// A real, visibly-traveled dash toward <paramref name="dest"/> at <paramref name="speed"/> — <c>charge</c>'s
    /// gap-closer (see <see cref="SkillsController"/>'s <c>ChargeSkillId</c> case), the moving counterpart to
    /// the instant <see cref="Blink"/> displacement the <c>blink</c> mage skill still uses (this method covers
    /// exactly the "physically travels over real time" half of that split — <paramref name="speed"/> is
    /// typically far higher than the actor's own <see cref="IActor.MovementSpeed"/>, e.g. charge's Sheet-authored
    /// <c>DashSpeed</c>, but the travel still takes real, interpolated time rather than snapping instantly).
    /// Inflicts Charging for the dash's own computed travel time (via <see cref="MovementMath.CalculateTravelTimeMs"/>,
    /// same duration-driven idiom Root/Fear already use) so a manual move command issued mid-dash is
    /// refused by <see cref="SetMovement"/>'s <see cref="ClaimsMovementControl"/> guard — but removed
    /// deterministically the instant the dash actually lands (not left to expire on its own), since
    /// <see cref="BuffTickController"/>'s periodic sweep only prunes every 250ms and the very next move
    /// command after a charge (e.g. the auto-attack loop's own re-approach) needs to go through immediately
    /// on arrival, not up to 250ms later. Then performs the dash itself via <see cref="SetMotion"/>
    /// directly, bypassing <see cref="SetMovement"/>'s own guard — same "this *is* the move the effect
    /// claims control for; every ordinary move command after it is what gets refused" reasoning
    /// <see cref="StartFleeFrom"/> documents for its own flee move — passing <paramref name="speed"/> through
    /// <see cref="SetMotion"/>'s speed override instead of letting it derive travel time from
    /// <see cref="IActor.MovementSpeed"/> as usual. Destination is clipped to navigable first
    /// (<see cref="MapCollisionService.ClipToNavigable"/>), same slide-to-wall treatment <see cref="StartFleeFrom"/>'s
    /// flee destination already gets, so a dash can't be aimed through a wall. <paramref name="onArrived"/>
    /// fires once the dash actually lands — same shape <see cref="MoveTo"/>/<see cref="MoveToZoneEdge"/> already
    /// give their own callers — which is how <see cref="SkillsController"/> hooks charge's hit/knockback/
    /// CastResolved sequence onto the dash's real arrival instead of firing it up front.
    ///
    /// Applies/removes its own "charging" buff directly (<see cref="ApplyStatusBuff"/>/a plain
    /// <see cref="RemoveBuffEffect"/> below) rather than through <see cref="EffectsController"/> the way
    /// Root/Fear now do — deliberately: this is self-managed movement-engine bookkeeping the dash itself
    /// owns end-to-end (never "an effect that landed on someone from an outside source"), and
    /// <see cref="EffectsController"/> already depends on this class (for the Root/Fear side-effect
    /// dispatch) — routing Charging back through it here would create a dependency cycle for no real
    /// benefit, since Charging has no <see cref="StatusEffectKind"/> dispatch of its own to gain from it.
    /// </summary>
    public void ChargeTo(IActor actor, Position dest, double speed, Action<IActor> onArrived = null)
    {
        var current = InterruptMovement(actor);
        var clipped = _collision.ClipToNavigable(actor.MapId, current, dest);
        var travelMs = MovementMath.CalculateTravelTimeMs(current, clipped, speed);
        ApplyStatusBuff(actor, "charging", travelMs);
        SetMotion(actor, current, clipped, a =>
        {
            RemoveStatusBuff(a, "charging");
            onArrived?.Invoke(a);
        }, speedOverride: speed, isDisplacement: true);
    }

    /// <summary>
    /// The counterpart of <see cref="ApplyStatusBuff"/>: takes a movement-owned buff off the moment its motion ends and tells the clients
    /// (<see cref="BuffExpired"/>). A silent removal left the client's buff model showing the buff for good (<see cref="BuffTickController"/>
    /// only reports buffs it sees expire, and this one was already gone): a stale Charging kept the joystick silent until the player re-entered the game.
    /// </summary>
    private void RemoveStatusBuff(IActor actor, string buffId)
    {
        var wasActive = actor.Battle.ActiveBuffs.ContainsKey(buffId);
        actor.Battle.ApplyEffectSingle(new RemoveBuffEffect { BuffId = buffId, StacksToRemove = new StatValue(999) }, 1f, _battleContext);
        if (wasActive && !actor.Battle.ActiveBuffs.ContainsKey(buffId))
            _events.Publish(new BuffExpired(actor, buffId));
    }

    /// <summary>A homing charge (see <see cref="ChargeTowardTarget"/>) is abandoned once it has been flying this many times longer than <c>maxTravel / speed</c>, the time it is meant to take: it can only run longer when its hops stop covering ground (pinned against a wall, a target it can never close on).</summary>
    private const double ChargeMaxTimeFactor = 3;

    private class HomingCharge
    {
        public long StartTick;
        public long MaxTicks;
        public IActor Actor;
        public IActor Target;
        public double Speed;
        public double Standoff;
        public Position Origin;
        public double MaxTravel;
        public Action<IActor> OnArrived;
        public Action OnFizzle;
        /// <summary>Where the target stood when the current flight was aimed: the flight is only re-aimed when the target is no longer there.</summary>
        public Position AimedAt;
        /// <summary>The tick the current flight lands.</summary>
        public long LandTick;
        /// <summary>Bumped on every new flight; a watch tick of an older flight sees the mismatch and stops.</summary>
        public int Epoch;
    }

    /// <summary>
    /// <c>charge</c>'s real cast shape: unlike <see cref="ChargeTo"/>'s single fixed destination computed
    /// once at cast time, this re-aims toward <paramref name="target"/>'s LIVE position repeatedly — a
    /// target that sidesteps mid-charge is followed, not evaded, the same "keep re-checking a live
    /// position" idea <see cref="ApproachController.TryApproach"/> already uses for an ordinary walk-in,
    /// just at <paramref name="speed"/> (typically far above the actor's own <see cref="IActor.MovementSpeed"/>,
    /// e.g. the skill's authored <c>DashSpeed</c>) instead of it.
    ///
    /// One flight is ONE ordinary <see cref="SetMotion"/> all the way to the standoff point (so the client gets a single MoveStart for a target that
    /// stands still), and a watch runs every tick next to it: while the target has not moved at all nothing is recomputed; once it has, the flight is
    /// re-aimed from where the caster is by then (a new flight, a new MoveStart). The one exception is the flight's LAST tick: whether a flight is the final
    /// one is decided before that, so when it lands it simply ends the charge (<paramref name="onArrived"/>) without looking at the target again. A target
    /// that moved or blinked after that is its own problem, the hit still lands; re-checking the distance on landing would instead chase a target that keeps
    /// walking away, one tiny hop per tick behind it.
    ///
    /// Stops at once (fires <paramref name="onArrived"/>) if it already stands within <paramref name="standoff"/> of the target (0 = reach it exactly).
    /// Fizzles (fires <paramref name="onFizzle"/>, no <c>onArrived</c>) if it travels <paramref name="maxTravel"/> total without ever closing that gap,
    /// if the target dies/despawns mid-charge (same dead-target guard <see cref="SkillshotController.Step"/>'s own homing mode already applies to a
    /// traveling shot), or if it has been going for more than 3 times <c>maxTravel / speed</c>.
    ///
    /// Inflicts <see cref="StatusEffectKind.Charging"/> up front for the WORST-CASE full
    /// <paramref name="maxTravel"/>/<paramref name="speed"/> duration (the real stop time depends on the
    /// live target and isn't known in advance, unlike <see cref="ChargeTo"/>'s single precomputed
    /// destination) and removes it deterministically the instant the charge actually stops — never left to
    /// expire on its own, same reasoning <see cref="ChargeTo"/>'s own doc comment gives.
    /// </summary>
    public void ChargeTowardTarget(IActor actor, IActor target, double speed, double standoff, double maxTravel, Action<IActor> onArrived, Action onFizzle)
    {
        var current = InterruptMovement(actor);
        var worstCaseMs = (long)Math.Ceiling(maxTravel / Math.Max(speed, 0.01) * 1000.0);
        ApplyStatusBuff(actor, "charging", worstCaseMs);

        var charge = new HomingCharge
        {
            Actor = actor,
            Target = target,
            Speed = speed,
            Standoff = Math.Max(0, standoff),
            Origin = current,
            MaxTravel = maxTravel,
            StartTick = _clock.CurrentTick,
            MaxTicks = TickMath.ToTicks((long)Math.Ceiling(worstCaseMs * ChargeMaxTimeFactor), _clock.TickLengthMs),
            OnArrived = onArrived,
            OnFizzle = onFizzle,
        };
        ChargeHop(charge, current);
    }

    /// <summary>Aims a new flight from <paramref name="current"/> at the target's live position (see <see cref="ChargeTowardTarget"/>).</summary>
    private void ChargeHop(HomingCharge c, Position current)
    {
        if (c.Actor.Destroyed) return; // nothing left to move or report to
        if (c.Actor.IsDead()) { FinishHomingCharge(c, null); return; } // the flight that was running at its death landed; a body does not aim another
        if (c.Target.Destroyed || c.Target.IsDead()) { FinishHomingCharge(c, c.OnFizzle); return; }

        if (_clock.CurrentTick - c.StartTick > c.MaxTicks) { FinishHomingCharge(c, c.OnFizzle); return; }

        var traveled = CombatController.Distance(c.Origin, current);
        if (traveled >= c.MaxTravel) { FinishHomingCharge(c, c.OnFizzle); return; }

        var distToTarget = CombatController.Distance(current, c.Target.Position);
        if (distToTarget <= c.Standoff) { FinishHomingCharge(c, () => c.OnArrived(c.Actor)); return; }

        var standoffDest = CombatController.StandoffPoint(current, c.Target.Position, c.Standoff);
        var standoffDist = CombatController.Distance(current, standoffDest);
        var flightDist = Math.Min(standoffDist, c.MaxTravel - traveled); // never fly past MaxTravel
        if (flightDist < 1) { FinishHomingCharge(c, () => c.OnArrived(c.Actor)); return; } // already standing right at the standoff point

        var flightDest = CombatController.PointAtDistance(current, standoffDest, flightDist);
        var clipped = _collision.ClipToNavigable(c.Actor.MapId, current, flightDest);
        var endsTheCharge = flightDist >= standoffDist && clipped == flightDest; // reaches the standoff point; a wall or the range cap means another aim after landing

        c.AimedAt = c.Target.Position;
        c.LandTick = _clock.CurrentTick + TickMath.ToTicks(MovementMath.CalculateTravelTimeMs(current, clipped, c.Speed), _clock.TickLengthMs);
        var epoch = ++c.Epoch;
        SetMotion(c.Actor, current, clipped,
            arrived => { if (endsTheCharge) FinishHomingCharge(c, () => c.OnArrived(c.Actor)); else ChargeHop(c, arrived.Position); },
            speedOverride: c.Speed, isDisplacement: true);
        ScheduleChargeWatch(c, epoch);
    }

    private void ScheduleChargeWatch(HomingCharge c, int epoch) =>
        _scheduler.Schedule(_clock.CurrentTick + 1, () => ChargeWatch(c, epoch));

    /// <summary>One tick of the watch next to a flight: gives up on a gone target / an overlong charge, re-aims when the target moved (unless the flight lands within this tick), else does nothing.</summary>
    private void ChargeWatch(HomingCharge c, int epoch)
    {
        if (c.Epoch != epoch || c.Actor.Destroyed || c.Actor.IsDead() || !c.Actor.Movement.IsMoving) return; // a newer flight, or this one already landed / was cut short

        if (c.Target.Destroyed || c.Target.IsDead() || _clock.CurrentTick - c.StartTick > c.MaxTicks)
        {
            StopMoving(c.Actor, ignoreMovementClaim: true);
            FinishHomingCharge(c, c.OnFizzle);
            return;
        }

        if (c.Target.Position != c.AimedAt && c.LandTick - _clock.CurrentTick > 1)
        {
            var here = InterruptMovement(c.Actor);
            ChargeHop(c, here);
            if (c.Epoch == epoch && !c.Actor.Movement.IsMoving) _events.Publish(new ActorMoveStopped(c.Actor, here)); // no new flight: the charge ended right here, tell the clients
            return;
        }

        ScheduleChargeWatch(c, epoch);
    }

    private void FinishHomingCharge(HomingCharge c, Action after)
    {
        if (!c.Actor.Destroyed) RemoveStatusBuff(c.Actor, "charging");
        after?.Invoke();
    }

    /// <summary>
    /// Guarded entry every ordinary move request funnels through (direct move, pathfinding waypoints,
    /// zone-edge) — refuses outright, a silent no-op same "just don't start" treatment
    /// <see cref="IGatherable.CanInteract"/> false gets elsewhere, whenever <see cref="ClaimsMovementControl"/>
    /// says some other effect already owns this actor's movement. <see cref="StartFleeFrom"/>'s own flee move is
    /// the one exception — it goes straight to <see cref="SetMotion"/>, since it's what's claiming
    /// control in the first place, not a command being refused by it.
    ///
    /// <paramref name="finalDest"/>: null (every caller except <see cref="MoveAlongWaypoints"/>) means
    /// "this IS the final destination" — falls back to <paramref name="dest"/> inside <see cref="SetMotion"/>.
    /// Only a pathfound multi-hop walk's intermediate legs pass something different (the true end of the
    /// whole walk, not this leg's own corner) — see <see cref="ActorMoveStarted.FinalDest"/>.
    /// </summary>
    private void SetMovement(IActor actor, Position startPos, Position dest, Action<IActor> onArrived, Position? finalDest = null)
    {
        if (ClaimsMovementControl(actor)) return;
        SetMotion(actor, startPos, dest, onArrived, finalDest: finalDest);
    }

    /// <summary>
    /// Sets motion fields, schedules arrival, raises <see cref="ActorMoveStarted"/> — the shared scheduling
    /// core behind <see cref="SetMovement"/>'s guarded ordinary moves, <see cref="StartFleeFrom"/>'s
    /// self-claimed one, and <see cref="ChargeTo"/>'s speed-overridden dash, with no collision
    /// (re-)validation of its own. <paramref name="speedOverride"/>: null (every existing caller) derives
    /// travel time from <paramref name="actor"/>'s own <see cref="IActor.MovementSpeed"/> exactly as before; a
    /// caller that needs the move to travel at some other rate (<see cref="ChargeTo"/>'s dash speed) passes
    /// it explicitly instead. <paramref name="finalDest"/>: null (every caller except
    /// <see cref="MoveAlongWaypoints"/>'s multi-hop legs) falls back to <paramref name="dest"/> — see
    /// <see cref="ActorMoveStarted.FinalDest"/>'s own doc comment for why only a pathfound walk's legs need
    /// to say otherwise.
    /// </summary>
    private void SetMotion(IActor actor, Position startPos, Position dest, Action<IActor> onArrived, double? speedOverride = null, Position? finalDest = null, bool isDisplacement = false)
    {
        var startTime = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var travelMs = MovementMath.CalculateTravelTimeMs(startPos, dest, speedOverride ?? EffectiveSpeed(actor));
        var arrival = startTime + travelMs;
        var arrivalTick = _clock.CurrentTick + TickMath.ToTicks(travelMs, _clock.TickLengthMs);

        var motion = actor.Movement;
        motion.IsMoving = true;
        motion.IsDisplacement = isDisplacement;
        motion.StartPos = startPos;
        motion.DestPos = dest;
        motion.OnArrived = onArrived;
        // Wall-clock, not tick-based — feeds MovementMath.Interpolate/ActorBase.Position, a purely
        // cosmetic read path kept independent of the tick-based arrival scheduling below (see
        // server/ARCHITECTURE.md's note on the deliberate dual-clock design).
        motion.StartTimeMs = startTime;
        motion.ArrivalTimeMs = arrival;
        motion.ScheduledId = _scheduler.Schedule(arrivalTick, () => OnArrival(actor, dest, onArrived));

        _events.Publish(new ActorMoveStarted(actor, startPos, dest, startTime, arrival, finalDest ?? dest));
    }

    /// <summary>A point <see cref="FearFleeDistance"/> units directly away from <paramref name="source"/>, starting from <paramref name="from"/> — the raw, unclipped destination <see cref="StartFleeFrom"/>'s flee move targets. Picks an arbitrary direction if the actor is standing exactly on the source, rather than returning <paramref name="from"/> unchanged (a real, if arbitrary, escape beats freezing in place).</summary>
    private static Position FleeDestination(Position from, Position source)
    {
        var dx = (double)(from.X - source.X);
        var dy = (double)(from.Y - source.Y);
        var dist = Math.Sqrt(dx * dx + dy * dy);
        if (dist < 1) { dx = 1; dy = 0; dist = 1; }

        return new Position(
            (int)Math.Round(from.X + dx / dist * FearFleeDistance),
            (int)Math.Round(from.Y + dy / dist * FearFleeDistance),
            from.Z);
    }

    /// <summary>Clears motion flags on arrival, raises <see cref="ActorMoveStopped"/>, then runs the caller's follow-up (only if the actor is still alive).</summary>
    private void OnArrival(IActor actor, Position pos, Action<IActor> onArrived)
    {
        var motion = actor.Movement;
        motion.IsMoving    = false;
        motion.ScheduledId = null;
        motion.Pos         = pos;

        // Grid membership otherwise only gets set once at spawn/teleport (EntityRegistry.AddPlayer/
        // AddNpc, PlayerController.HandleDeath, NpcController.Respawn) and is never touched again while
        // an actor merely walks — a civilian NPC that job-walks far from its home cell (e.g. to a distant
        // work zone) would then silently stay registered as "near home" forever, so nobody standing next
        // to where it actually ended up ever gets its NpcSpawn/MoveStart, even though the actor's own
        // interpolated Position (and the resource nodes it's working) are otherwise perfectly correct.
        // Refreshing here — once per leg, on every arrival including MoveAlongWaypoints' intermediate
        // corners — keeps it close enough without needing a per-tick grid update for every mover.
        _grid.Update(actor, pos);

        _events.Publish(new ActorMoveStopped(actor, pos));

        if (!actor.Destroyed)
            onArrived?.Invoke(actor);
    }
}

public static class MovementMath
{
    public static long CalculateTravelTimeMs(Position start, Position dest, double speed)
    {
        var dx = dest.X - start.X;
        var dy = dest.Y - start.Y;
        var dz = dest.Z - start.Z;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy + dz * (double)dz);
        return (long)Math.Ceiling(dist / speed * 1000.0);
    }

    /// <summary>Interpolates the entity's current world position from its movement state. Returns <see cref="MovementState.Pos"/> if not moving.</summary>
    public static Position Interpolate(MovementState s, long nowMs)
    {
        if (!s.IsMoving || s.ArrivalTimeMs <= s.StartTimeMs)
            return s.Pos;

        var t = Math.Max(0.0, Math.Min(1.0,
            (double)(nowMs - s.StartTimeMs) / (s.ArrivalTimeMs - s.StartTimeMs)));

        return new Position(
            (int)Math.Round(s.StartPos.X + (s.DestPos.X - s.StartPos.X) * t),
            (int)Math.Round(s.StartPos.Y + (s.DestPos.Y - s.StartPos.Y) * t),
            (int)Math.Round(s.StartPos.Z + (s.DestPos.Z - s.StartPos.Z) * t));
    }
}
