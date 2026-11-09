using System;

/// <summary>
/// Server-side model for a "guaranteed-eventual-connection" in-flight shot — a ranged auto-attack's arrow
/// (launched by <see cref="CombatController.ResolveAndApplyAutoAttackHit"/> once the caster's attack
/// profile turns out to be ranged, via <see cref="Launch"/>) or a skill's own HOMING shot
/// (<see cref="SkillCastParams.IsSkillshot"/>:false,
/// via <see cref="LaunchForSkill"/> — see that method's own doc comment for why a homing skillshot reduces
/// to exactly this same model instead of needing <see cref="SkillshotController"/>'s real-position/hitbox
/// machinery). Deliberately tracks no real 2D projectile position — only scalar distance travelled versus
/// the *current* distance from the fixed launch point to the (possibly moving) target, re-measured every
/// step. Once travelled distance reaches that live distance, the shot is considered to have reached the
/// target and hits; visually homing toward wherever the target actually is right now is purely a
/// client-side rendering concern (see <c>ProjectileModel.js</c>) built from the same origin/launch-time/
/// speed this publishes. <see cref="Step"/> itself is generic over WHAT happens on impact/fizzle — each
/// entry point wires up its own <see cref="Projectile.OnImpact"/>/<see cref="Projectile.OnFizzle"/> and
/// its own launch event; only the flight/collision-timing math itself is shared. Steps itself via the same
    /// "self-rescheduling <see cref="TickScheduler"/> entry" idiom <see cref="ApproachController"/>
    /// already uses for its own recheck loop, rather than a per-tick "update all" loop — there's no other
/// continuous-simulation concept in this codebase to hook into.
/// </summary>
public class ProjectileController
{
    private class Projectile
    {
        public int Id;
        public IActor Attacker;
        public IActor Target;
        public Position Origin;
        public double Traveled;
        public double Speed;
        public double MaxTravel;
        public long LastStepTick; // tick-based, not wall-clock — see Step()'s comment
        public Action<IActor> OnImpact;
        public Action OnFizzle;
    }

    private const long StepIntervalMs = 100;

    // A plain ranged auto-attack authors no visual of its own (unlike a skill's SkillCastParams.ProjectileRadius/
    // Color/OutlineColor) — this is the exact hardcoded look CanvasView.js's _drawProjectiles has always used.
    private const double AutoAttackRadius = 4;
    private const string AutoAttackColor = "#ffe066";

    private readonly TickScheduler _scheduler;
    private readonly TickClock _clock;
    private readonly GameEventBus _events;
    private readonly MovementController _movement;
    private readonly EffectsController _effects;
    private int _nextId = 1;

    public ProjectileController(TickScheduler scheduler, TickClock clock, GameEventBus events, MovementController movement, EffectsController effects)
    {
        _scheduler = scheduler;
        _clock = clock;
        _events = events;
        _movement = movement;
        _effects = effects;
    }

    /// <summary>Launches a shot for a hit-frame already known to be ranged — <paramref name="damage"/> is rolled once, up front, and applied unchanged on impact (or never, on a fizzle).</summary>
    public void Launch(IActor attacker, IActor target, int damage, CombatConfig config)
    {
        var profile = CombatController.ResolveAttackProfile(attacker, config);
        var origin = attacker.Position;
        var launchMs = WallClock.NowMs();
        var id = _nextId++;

        var projectile = new Projectile
        {
            Id = id,
            Attacker = attacker,
            Target = target,
            Origin = origin,
            Traveled = 0,
            Speed = config.RangedProjectileSpeed,
            MaxTravel = profile.Range * config.ProjectileFizzleRangeMultiplier,
            LastStepTick = _clock.CurrentTick,
            OnImpact = hitTarget =>
            {
                var atk = attacker.Destroyed ? null : attacker;
                var onDamaged = hitTarget is NpcActor npc ? (Action<IActor, int>)npc.Behavior.NotifyDamaged : null;
                CombatController.ApplyDamage(_events, hitTarget, atk, damage, onDamaged);
                CombatController.ApplyOnHitEffects(_movement, _effects, atk, hitTarget);
                _events.Publish(new ProjectileResolved(id, attacker, hitTarget, true));
            },
            OnFizzle = () => _events.Publish(new ProjectileResolved(id, attacker, target, false)),
        };

        _events.Publish(new ProjectileLaunched(attacker, target, origin, launchMs, projectile.Speed, id,
            AutoAttackRadius, AutoAttackColor, null));
        ScheduleStep(projectile);
    }

    /// <summary>
    /// A homing skill-cast shot (<see cref="SkillCastParams.IsSkillshot"/>:false) — the exact same
    /// guaranteed-eventual-connection model <see cref="Launch"/> already uses for ranged auto-attacks,
    /// reused here instead of <see cref="SkillshotController"/> deriving its own real-<see cref="Position"/>
    /// re-aim math for a shot that (being homing) never actually needs a real position at all: it always
    /// connects, so there's nothing to check a moving hitbox against — the same "no real position, the
    /// client draws its own homing visual" reasoning this class's own doc comment already gives for
    /// auto-attacks applies unchanged here. Publishes <see cref="ProjectileLaunched"/>/<see cref="ProjectileResolved"/>
    /// (not <see cref="SkillshotLaunched"/>/<see cref="SkillshotResolved"/>) — client-side, <c>CanvasView.js</c>'s
    /// <c>_drawProjectiles</c> is already unconditionally homing (it re-resolves the target's live position
    /// every frame), exactly what this shot needs and <c>_drawSkillshots</c> doesn't do by default; the
    /// skill's own authored look still carries through via <paramref name="visual"/>, now on
    /// <see cref="ProjectileLaunched"/>'s own <c>Radius</c>/<c>Color</c>/<c>OutlineColor</c> fields.
    /// </summary>
    public void LaunchForSkill(IActor caster, IActor target, double speed, double maxTravel,
        SkillshotController.SkillshotVisual visual, Action<IActor> onImpact, Action onFizzle)
    {
        var origin = caster.Position;
        var id = _nextId++;

        var projectile = new Projectile
        {
            Id = id,
            Attacker = caster,
            Target = target,
            Origin = origin,
            Traveled = 0,
            Speed = speed,
            MaxTravel = maxTravel,
            LastStepTick = _clock.CurrentTick,
            OnImpact = hitTarget => { _events.Publish(new ProjectileResolved(id, caster, hitTarget, true)); onImpact(hitTarget); },
            OnFizzle = () => { _events.Publish(new ProjectileResolved(id, caster, target, false)); onFizzle(); },
        };

        _events.Publish(new ProjectileLaunched(caster, target, origin, WallClock.NowMs(), speed, id,
            visual.Radius, visual.Color, visual.OutlineColor));
        ScheduleStep(projectile);
    }

    private void ScheduleStep(Projectile p)
    {
        var stepTick = _clock.CurrentTick + TickMath.ToTicks(StepIntervalMs, _clock.TickLengthMs);
        _scheduler.Schedule(stepTick, () => Step(p));
    }

    private void Step(Projectile p)
    {
        if (p.Target.Destroyed || p.Target.IsDead())
        {
            p.OnFizzle();
            return;
        }

        // Tick-based elapsed time, not wall-clock: scheduling itself is tick-based (see ScheduleStep), and
        // in test/manual-mode GameLoop ticks advance instantly with no real sleep between them — a
        // wall-clock delta here would read as ~0 regardless of how many ticks actually separate two steps.
        var elapsedMs = (_clock.CurrentTick - p.LastStepTick) * _clock.TickLengthMs;
        p.Traveled += p.Speed * elapsedMs / 1000.0;
        p.LastStepTick = _clock.CurrentTick;

        // The target may have moved since launch (or since the last step) — re-measure the distance
        // it'd take to reach it *now* rather than trusting a distance computed at launch time.
        var currentDistance = CombatController.Distance(p.Origin, p.Target.Position);

        if (p.Traveled >= currentDistance)
        {
            p.OnImpact(p.Target);
            return;
        }

        if (p.Traveled >= p.MaxTravel)
        {
            p.OnFizzle();
            return;
        }

        ScheduleStep(p);
    }
}
