using System;
using System.Linq;
using System.Collections.Generic;

/// <summary>
/// Work-shift behavior for a <see cref="JobType.Hunter"/> civilian: patrols near <see cref="NpcActor.WorkPos"/>
/// (same step/pause shape as <see cref="WanderBehavior.Step"/>, reusing the template's <see cref="NpcParams.Wander"/>
/// tuning but anchored at the workplace instead of the spawn point — note this reuse happens regardless of
/// <see cref="NpcParams.CanWander"/>, since a working Civilian's root behavior is <see cref="CivilianRoutineBehavior"/>,
/// never <see cref="WanderBehavior"/>, so that flag is never itself checked here) while periodically scanning
/// for a live monster NPC to fight, delegating the actual fight to the existing <see cref="AttackBehavior"/>
/// unchanged — same combat loop a player or a wandering monster uses. Each kill's loot is credited straight
/// to this hunter (see <see cref="OnLootReceived"/>, reached via <see cref="LootController.SpawnDrop"/>/
/// <see cref="NpcBehaviorStack.NotifyLoot"/> since <see cref="AttackBehavior"/>, not this behavior, is on top
/// of the stack when the kill actually lands) rather than dropping on the ground for it to walk over and
/// pick up — see <see cref="_carriedLoot"/>. Counts work cycles (hunt attempts, win or lose) toward
/// <see cref="JobParams.CyclesPerShift"/>; once the shift is used up, walks whatever it's carrying over to a
/// <see cref="NpcKind.Merchant"/> NPC to sell before handing control back to <see cref="CivilianRoutineBehavior"/>.
/// </summary>
public class HuntJobBehavior : INpcBehavior
{
    // Below this fraction of MaxHp, the hunter breaks off its shift (win or lose, mid-patrol or just
    // hit) and heads home to heal instead of risking another fight — CivilianRoutineBehavior.GoHome
    // heals to full on arrival, so this is what actually sends a hurt worker home to regenerate.
    private const double LowHpFraction = 0.3;

    private NpcBehaviorContext _ctx;
    private int _cycles;
    private Guid? _scanId;
    private Guid? _patrolId;

    // templateId -> count, accumulated across every kill this shift (via OnLootReceived), delivered to a
    // Merchant NPC (see SellToMerchant) once the shift ends. Fresh per shift: CivilianRoutineBehavior.StartJob
    // constructs a brand-new HuntJobBehavior every time it delegates, so nothing needs to reset this explicitly.
    private readonly Dictionary<int, int> _carriedLoot = new();

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        ContinueOrFinish();
    }

    /// <summary>A kill this shift just landed (see the class doc comment for why this fires here rather than on <see cref="AttackBehavior"/>) — fold it into the running haul, sold off once the shift ends.</summary>
    public void OnLootReceived(int templateId, int count)
    {
        _carriedLoot.TryGetValue(templateId, out var have);
        _carriedLoot[templateId] = have + count;
    }

    public void Exit()
    {
        if (_scanId.HasValue) _ctx.Scheduler.Cancel(_scanId.Value);
        if (_patrolId.HasValue) _ctx.Scheduler.Cancel(_patrolId.Value);
        _ctx.Movement.InterruptMovement(_ctx.Npc);
    }

    // Attacked while patrolling/scanning (not already fighting — AttackBehavior is Current then, and
    // no-ops OnDamaged itself) — fight back rather than flee, same escalation WanderBehavior uses,
    // unless that hit dropped HP below the low-HP threshold: then bail and head home instead. An
    // emergency bail like this drops whatever's currently carried rather than detouring to sell it
    // first — same "abandon and flee" choice WoodcutJobBehavior.OnDamaged makes for its carried logs.
    public void OnDamaged(IActor attacker, int damage)
    {
        if (IsLowHp()) { _ctx.Return(); return; }
        _ctx.Delegate(new AttackBehavior(attacker));
    }

    public bool IsTargeting(IActor actor) => false;

    private bool IsLowHp() => _ctx.Npc.Health.Hp <= _ctx.Npc.Health.MaxHp * LowHpFraction;

    private void Patrol()
    {
        var template = _ctx.Npc.Template;
        var anchor = _ctx.Npc.WorkAnchor;
        var angle = Random.Shared.NextDouble() * Math.PI * 2;
        var radius = Random.Shared.NextDouble() * (template.Params.Wander?.Radius ?? 0);
        var dest = new Position(
            anchor.X + (int)Math.Round(Math.Cos(angle) * radius),
            anchor.Y + (int)Math.Round(Math.Sin(angle) * radius),
            anchor.Z);

        _ctx.Movement.MoveTo(_ctx.Npc, dest, onArrived: _ => OnPatrolArrived());
    }

    private void OnPatrolArrived()
    {
        var template = _ctx.Npc.Template;
        var pauseMinMs = template.Params.Wander?.PauseMinMs ?? 0;
        var pauseMaxMs = template.Params.Wander?.PauseMaxMs ?? 0;
        var pauseMs = pauseMinMs + (long)(Random.Shared.NextDouble() * (pauseMaxMs - pauseMinMs));
        var stepTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(pauseMs, _ctx.Clock.TickLengthMs);
        _patrolId = _ctx.Scheduler.Schedule(stepTick, Patrol);
    }

    private void ScheduleScan()
    {
        var scanMs = _ctx.Npc.Template.Params.Job?.ScanMs ?? 800;
        var scanTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(scanMs, _ctx.Clock.TickLengthMs);
        _scanId = _ctx.Scheduler.Schedule(scanTick, Scan);
    }

    private void Scan()
    {
        var template = _ctx.Npc.Template;
        var anchor = _ctx.Npc.WorkAnchor;

        var target = _ctx.Aggro.FindNearbyTarget(_ctx.Npc.MapId, anchor, template.Params.Job?.WorkRadius ?? 0, IsValidTarget);
        if (target != null)
        {
            _cycles++; // counts the attempt (win or lose) so a shift always ends
            _ctx.Delegate(new AttackBehavior(target.AsActor()));
            return;
        }

        ScheduleScan();
    }

    private static bool IsValidTarget(IEntity other) =>
        other.Type == EntityType.npc && other.AsNpc().Template.Params.Kind == NpcKind.Monster && !other.AsNpc().IsDead();

    private void ContinueOrFinish()
    {
        if (_cycles >= (_ctx.Npc.Template.Params.Job?.CyclesPerShift ?? 0) || IsLowHp())
        {
            FinishShift();
            return;
        }

        Patrol();
        ScheduleScan();
    }

    private void FinishShift()
    {
        if (_carriedLoot.Count > 0) { SellToMerchant(); return; }
        _ctx.Return();
    }

    // No merchant on the map (shouldn't happen in production, but tests/partial setups may lack one) —
    // drop the haul rather than get stuck trying to reach somewhere that doesn't exist.
    private void SellToMerchant()
    {
        var merchant = _ctx.Actors.Npcs.FirstOrDefault(n => !n.Destroyed && n.Template.Params.Kind == NpcKind.Merchant);
        if (merchant == null) { _carriedLoot.Clear(); _ctx.Return(); return; }

        _ctx.Movement.MoveTo(_ctx.Npc, merchant.Position, onArrived: _ => DeliverToMerchant(merchant));
    }

    private void DeliverToMerchant(NpcActor merchant)
    {
        foreach (var (templateId, count) in _carriedLoot)
            _ctx.Merchant.SellFromWorker(_ctx.Npc, merchant, templateId, count);

        _carriedLoot.Clear();
        _ctx.Return();
    }
}
