using System;

/// <summary>
/// Root behavior for a <see cref="NpcKind.Civilian"/> NPC with a job (<see cref="JobType"/> other than
/// <see cref="JobType.None"/>): walks to <see cref="NpcActor.WorkPos"/>, delegates to the job-specific
/// behavior (<see cref="HuntJobBehavior"/>/<see cref="WoodcutJobBehavior"/>) for a work shift, then walks
/// home to <see cref="NpcActor.HomePos"/> and rests before repeating — the same jittered-pause self-scheduling
/// style <see cref="WanderBehavior"/> uses. A single persistent instance for the NPC's whole lifetime: it's
/// re-<see cref="Enter"/>ed (not reconstructed) each time the delegated job hands control back, so
/// <see cref="_returnedFromJob"/> is the only state needed to tell "just started" apart from "shift just ended".
/// </summary>
public class CivilianRoutineBehavior : INpcBehavior
{
    private NpcBehaviorContext _ctx;
    private Guid? _restId;
    private bool _returnedFromJob;

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        if (_returnedFromJob)
        {
            _returnedFromJob = false;
            GoHome();
        }
        else
        {
            GoToWork();
        }
    }

    public void Exit()
    {
        if (_restId.HasValue) _ctx.Scheduler.Cancel(_restId.Value);
        _ctx.Movement.InterruptMovement(_ctx.Npc);
    }

    // Only fires while this behavior is actually in control (traveling/resting) — a delegated job
    // behavior is Current while working and handles its own OnDamaged. Flee straight home.
    public void OnDamaged(IActor attacker, int damage) => GoHome();

    public bool IsTargeting(IActor actor) => false;

    // Stops at the work zone's edge rather than walking all the way to its centroid (WorkPos is just the
    // target used to pick a direction/zone to path toward) — WorkAnchor becomes wherever that actually
    // was, so the job behaviors below scan/patrol from there instead of the zone's (possibly distant) center.
    private void GoToWork() =>
        _ctx.Movement.MoveToZoneEdge(_ctx.Npc, _ctx.Npc.WorkPos, _ctx.Npc.WorkZone, onArrived: npc =>
        {
            _ctx.Npc.WorkAnchor = npc.Position;
            StartJob();
        });

    private void StartJob()
    {
        INpcBehavior job = _ctx.Npc.Template.Params.Job?.Type switch
        {
            JobType.Hunter => new HuntJobBehavior(),
            JobType.Woodcutter => new WoodcutJobBehavior(),
            JobType.Miner => new MineJobBehavior(),
            JobType.Blacksmith => new BlacksmithJobBehavior(),
            _ => null
        };

        if (job == null)
        {
            GoHome();
            return;
        }

        _returnedFromJob = true; // once the job hands control back, Enter() should go home, not back to work
        _ctx.Delegate(job);
    }

    // Arriving home always tops HP back up before resting — the only place healing happens, so
    // whatever sent the NPC home (end of shift, fleeing a hit, HuntJobBehavior's low-HP bailout)
    // doubles as "go home to regenerate".
    private void GoHome() =>
        _ctx.Movement.MoveTo(_ctx.Npc, _ctx.Npc.HomePos, onArrived: _ =>
        {
            _ctx.Npc.Health.Hp = _ctx.Npc.Health.MaxHp;
            Rest();
        });

    private void Rest()
    {
        var template = _ctx.Npc.Template;
        var restMinMs = template.Params.Job?.RestMinMs ?? 0;
        var restMaxMs = template.Params.Job?.RestMaxMs ?? 0;
        var restMs = restMinMs + (long)(Random.Shared.NextDouble() * (restMaxMs - restMinMs));
        var restTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(restMs, _ctx.Clock.TickLengthMs);
        _restId = _ctx.Scheduler.Schedule(restTick, GoToWork);
    }
}
