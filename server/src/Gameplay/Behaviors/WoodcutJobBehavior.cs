using System;

/// <summary>
/// Work-shift behavior for a <see cref="JobType.Woodcutter"/> civilian: repeatedly finds the nearest
/// available <see cref="ResourceNodeEntity"/> near <see cref="NpcActor.WorkPos"/> and gathers it — via
/// <see cref="NpcBehaviorContext.Interact"/>, the same <see cref="InteractMovementController"/> a player's
/// own gathering goes through (<see cref="GatherController"/>) — carrying the yield rather than dropping
/// it at the tree, until it's carrying at least <see cref="JobParams.CyclesPerShift"/> logs (reused
/// here as a log-count target, not an action count). Only then does it walk home and actually drop the
/// haul (<see cref="ResourceNodeController.DeliverYield"/>) before handing control back.
/// </summary>
public class WoodcutJobBehavior : INpcBehavior
{
    private NpcBehaviorContext _ctx;
    private int _logsCarried;
    private int _carriedItemTemplateId;
    private Guid? _scanId;

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        Continue();
    }

    public void Exit()
    {
        if (_scanId.HasValue) _ctx.Scheduler.Cancel(_scanId.Value);
        _ctx.Interact.Cancel(_ctx.Npc.Id);
        _ctx.Movement.InterruptMovement(_ctx.Npc);
    }

    // Not combat-capable — abandon this shift and flee straight home empty-handed (whatever's been
    // gathered so far is dropped in the scramble, not carried out) rather than trying to still deliver.
    public void OnDamaged(IActor attacker, int damage) => _ctx.Return();

    public bool IsTargeting(IActor actor) => false;

    private void Continue()
    {
        if (_logsCarried >= (_ctx.Npc.Template.Params.Job?.CyclesPerShift ?? 0))
        {
            GoHomeAndDeliver();
            return;
        }

        TryFindNode();
    }

    private void TryFindNode()
    {
        var template = _ctx.Npc.Template;
        var node = _ctx.Resources.FindNearestAvailable(_ctx.Npc.WorkAnchor, template.Params.Job?.WorkRadius ?? 0);
        if (node == null)
        {
            var scanTick = _ctx.Clock.CurrentTick + TickMath.ToTicks(template.Params.Job?.ScanMs ?? 800, _ctx.Clock.TickLengthMs);
            _scanId = _ctx.Scheduler.Schedule(scanTick, TryFindNode);
            return;
        }

        // onUnavailable: lost the race to another gatherer (or it despawned) while approaching/waiting —
        // go scan for a different node instead of getting stuck.
        _ctx.Interact.Start(_ctx.Npc, node, OnChopped, onUnavailable: _ => TryFindNode());
    }

    private void OnChopped(IActor actor, IGatherable target)
    {
        var (itemTemplateId, count) = _ctx.Resources.Gather((ResourceNodeEntity)target);
        _carriedItemTemplateId = itemTemplateId; // stable across a shift — every node here yields the same species
        _logsCarried += count;
        Continue();
    }

    private void GoHomeAndDeliver() =>
        _ctx.Movement.MoveTo(_ctx.Npc, _ctx.Npc.HomePos, onArrived: _ => Deliver());

    private void Deliver()
    {
        _ctx.Resources.DeliverYield(_carriedItemTemplateId, _logsCarried, _ctx.Npc.HomePos, _ctx.Npc.MapId);
        _logsCarried = 0;
        _ctx.Return();
    }
}
