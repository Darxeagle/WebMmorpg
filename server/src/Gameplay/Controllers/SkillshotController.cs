using System;
using System.Collections.Generic;

/// <summary>
/// A "dumb mover + collision notifier" for a traveling, DODGEABLE <see cref="SkillCastParams.IsProjectile"/>
/// skillshot (<c>fireball</c>/<c>arcane_missiles</c>/<c>venom_sting</c> — see
/// <see cref="SkillsController.LaunchSkillshotForCast"/>). Deliberately has NO knowledge of Skills/Effects/
/// BattleContext — the caller supplies plain callbacks (<c>onImpact</c>/<c>onFizzle</c>), so there's no
/// circular DI dependency between this and <see cref="SkillsController"/>. Mirrors
/// <see cref="ProjectileController"/>'s self-rescheduling <see cref="TickScheduler"/> step idiom, but
/// (unlike that class) tracks a REAL <see cref="Position"/> every step and checks a real moving hitbox
/// against the spatial grid — the one thing <see cref="ProjectileController"/>'s scalar-distance model
/// genuinely can't express. Fixed-direction flight only: direction is a unit vector computed once at
/// <see cref="Launch"/> and never recomputed, so the shot flies in a straight line toward wherever the aim
/// point was AT LAUNCH — a target that dodges out of the way afterward is genuinely missed. A skill wanting
/// a HOMING (guaranteed-connect) shot instead uses <see cref="ProjectileController.LaunchForSkill"/> — see
/// that method's own doc comment for why a homing shot never needed this class's real-position/hitbox
/// machinery in the first place.
/// </summary>
public class SkillshotController
{
    /// <summary>The three purely-visual fields <see cref="Launch"/> forwards into <see cref="SkillshotLaunched"/> for client-side rendering — this controller itself makes no other use of them.</summary>
    public record SkillshotVisual(double Radius, string Color, string OutlineColor);

    private class Skillshot
    {
        public int Id;
        public IActor Caster;
        public Position Pos;
        public Position Origin;
        public double DirX, DirY; // unit vector, fixed at launch
        public double Speed;
        public double Traveled;
        public double MaxTravel;
        public double HitRadius;
        public bool DestroysOnHit;
        public bool AnyHit;
        public HashSet<int> AlreadyHitIds = new();
        public Func<IActor, bool> IsValidTarget;
        public Action<Position, IActor> OnImpact;
        public Action OnFizzle;
        public string MapId;
        public long LastStepTick;
    }

    // Finer than ProjectileController's 100ms — a real dodgeable skillshot needs tighter step precision
    // than a homing auto-attack shot, since collision here is checked against the shot's own moving
    // hitbox rather than a distance-reached comparison against a live target position.
    private const long StepIntervalMs = 50;

    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly SpatialGridController _grid;
    private readonly GameEventBus _events;
    private int _nextId = 1;

    public SkillshotController(TickScheduler scheduler, TickClock clock, SpatialGridController grid, GameEventBus events)
    {
        _scheduler = scheduler;
        _clock = clock;
        _grid = grid;
        _events = events;
    }

    /// <summary>
    /// Launches a shot from <paramref name="origin"/> toward <paramref name="aimPoint"/> — a no-op fizzle
    /// (calls <paramref name="onFizzle"/> immediately, synchronously) if there's nothing to travel:
    /// zero-length direction (<paramref name="origin"/> == <paramref name="aimPoint"/>), non-positive
    /// <paramref name="speed"/>, or non-positive <paramref name="maxTravel"/>. That degenerate guard case
    /// publishes no <see cref="SkillshotLaunched"/>/<see cref="SkillshotResolved"/> pair at all — there's no
    /// real shot to show, and publishing one would read to the client as a shot that flashes into existence
    /// and vanishes at the same spot. <paramref name="caster"/> replaces the old leading <c>mapId</c>
    /// parameter — <see cref="Skillshot.MapId"/> is derived from <c>caster.MapId</c> internally, and the
    /// launch event needs the live caster object anyway.
    /// </summary>
    public void Launch(IActor caster, Position origin, Position aimPoint, double speed, double maxTravel,
        double hitRadius, bool destroysOnHit, SkillshotVisual visual,
        Func<IActor, bool> isValidTarget, Action<Position, IActor> onImpact, Action onFizzle)
    {
        var dx = aimPoint.X - origin.X;
        var dy = aimPoint.Y - origin.Y;
        var dist = Math.Sqrt(dx * (double)dx + dy * (double)dy);

        if (dist <= 0 || speed <= 0 || maxTravel <= 0)
        {
            onFizzle();
            return;
        }

        var shot = new Skillshot
        {
            Id = _nextId++,
            Caster = caster,
            Pos = origin,
            Origin = origin,
            DirX = dx / dist,
            DirY = dy / dist,
            Speed = speed,
            Traveled = 0,
            MaxTravel = maxTravel,
            HitRadius = hitRadius,
            DestroysOnHit = destroysOnHit,
            AnyHit = false,
            IsValidTarget = isValidTarget,
            OnImpact = onImpact,
            OnFizzle = onFizzle,
            MapId = caster.MapId,
            LastStepTick = _clock.CurrentTick,
        };

        _events.Publish(new SkillshotLaunched(caster, origin, aimPoint, WallClock.NowMs(), speed, shot.Id,
            visual.Radius, visual.Color, visual.OutlineColor));
        ScheduleStep(shot);
    }

    private void ScheduleStep(Skillshot s)
    {
        var stepTick = _clock.CurrentTick + TickMath.ToTicks(StepIntervalMs, _clock.TickLengthMs);
        _scheduler.Schedule(stepTick, () => Step(s));
    }

    /// <summary>Advances one shot by one <see cref="StepIntervalMs"/> tick along its fixed launch direction and checks for a hit.</summary>
    private void Step(Skillshot s)
    {
        // Tick-based elapsed time, not wall-clock — same reasoning as ProjectileController.Step: scheduling
        // itself is tick-based, and in test/manual-mode GameLoop ticks advance instantly with no real sleep
        // between them, so a wall-clock delta here would read as ~0 regardless of how many ticks actually
        // separate two steps.
        var elapsedMs = (_clock.CurrentTick - s.LastStepTick) * _clock.TickLengthMs;
        s.LastStepTick = _clock.CurrentTick;
        s.Traveled += s.Speed * elapsedMs / 1000.0;

        // Recompute Pos from the ORIGIN and accumulated Traveled distance every step (not incrementally
        // from the previous Pos) so rounding never compounds — equivalent to
        // CombatController.PointAtDistance(Origin, aimPoint, Traveled) but using the already-normalized
        // DirX/DirY directly rather than re-deriving them from a reconstructed aim point.
        s.Pos = new Position(
            (int)Math.Round(s.Origin.X + s.Traveled * s.DirX),
            (int)Math.Round(s.Origin.Y + s.Traveled * s.DirY),
            s.Origin.Z);

        // Materialized eagerly (a List<IActor>, not yield return) — same reasoning
        // SkillsController.FindEnemiesInRadius's own doc comment gives: applying a hit can kill/mutate the
        // grid cell mid-enumeration. Scans both NPC and player grid candidates (not just NPCs) — a monster
        // caster's own skillshot (e.g. venom_sting) needs to find a player target the same way a player's
        // already could find a monster one; IsValidTarget (SkillsController.IsValidEnemyTarget, "the
        // opposing side" relative to the caster) is what actually filters same-side/self hits out, same
        // symmetric generalization FindEnemiesInRadius already got.
        var found = new List<IActor>();
        foreach (var entity in _grid.GetNearby(s.MapId, s.Pos))
        {
            if (entity.Id == s.Caster.Id || !entity.IsActor()) continue;
            var candidate = entity.AsActor();
            if (CombatController.Distance(s.Pos, candidate.Position) > s.HitRadius) continue;
            if (!s.IsValidTarget(candidate)) continue;
            if (s.AlreadyHitIds.Contains(candidate.Id)) continue;
            found.Add(candidate);
        }

        if (found.Count > 0)
        {
            if (s.DestroysOnHit)
            {
                var primary = found[0];
                s.AlreadyHitIds.Add(primary.Id);
                s.AnyHit = true;
                s.OnImpact(s.Pos, primary);
                _events.Publish(new SkillshotResolved(s.Id, s.Caster, s.AnyHit));
                s.OnFizzle();
                return;
            }

            s.AnyHit = true;
            foreach (var candidate in found)
            {
                s.AlreadyHitIds.Add(candidate.Id);
                s.OnImpact(s.Pos, candidate);
            }
        }

        if (s.Traveled >= s.MaxTravel)
        {
            _events.Publish(new SkillshotResolved(s.Id, s.Caster, s.AnyHit));
            s.OnFizzle();
            return;
        }

        ScheduleStep(s);
    }
}
