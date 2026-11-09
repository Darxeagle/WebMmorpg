using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Work-shift behavior for a <see cref="JobType.Miner"/> civilian: repeatedly finds the nearest available
/// <see cref="ResourceNodeEntity"/> near <see cref="NpcActor.WorkPos"/> (an Iron Vein or Coal Vein —
/// <see cref="ResourceNodeController.FindNearestAvailable"/> doesn't filter by species, so whichever is
/// closer is gathered next, exactly like a real miner working whatever vein is at hand) and gathers it —
/// via <see cref="NpcBehaviorContext.Interact"/>, the same <see cref="InteractMovementController"/> a
/// player's own gathering goes through (<see cref="GatherController"/>) — carrying the yield rather than
/// dropping it at the vein, until it's carrying at least <see cref="JobParams.CyclesPerShift"/> units
/// total (ore and coal combined). Only then does it walk to a <see cref="JobType.Blacksmith"/> NPC and
/// sell the haul via <see cref="MerchantController.SellFromWorker"/> — same buyer/seller mechanic
/// <see cref="HuntJobBehavior"/> uses to sell loot to the Merchant, just with a different buyer.
/// </summary>
public class MineJobBehavior : INpcBehavior
{
    private NpcBehaviorContext _ctx;

    // templateId -> count, accumulated across every gather this shift.
    private readonly Dictionary<int, int> _carriedMaterials = new();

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
    // Same choice WoodcutJobBehavior.OnDamaged makes.
    public void OnDamaged(IActor attacker, int damage) => _ctx.Return();

    public bool IsTargeting(IActor actor) => false;

    private void Continue()
    {
        if (_carriedMaterials.Values.Sum() >= (_ctx.Npc.Template.Params.Job?.CyclesPerShift ?? 0))
        {
            SellToBlacksmith();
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

        // onUnavailable: lost the race to another miner (or it despawned) while approaching/waiting — go
        // scan for a different node instead of getting stuck.
        _ctx.Interact.Start(_ctx.Npc, node, OnMined, onUnavailable: _ => TryFindNode());
    }

    private void OnMined(IActor actor, IGatherable target)
    {
        var (itemTemplateId, count) = _ctx.Resources.Gather((ResourceNodeEntity)target);
        _carriedMaterials.TryGetValue(itemTemplateId, out var have);
        _carriedMaterials[itemTemplateId] = have + count;
        Continue();
    }

    // No blacksmith on the map (shouldn't happen in production, but tests/partial setups may lack one) —
    // drop the haul rather than get stuck trying to reach somewhere that doesn't exist.
    private void SellToBlacksmith()
    {
        var blacksmith = _ctx.Actors.Npcs.FirstOrDefault(n => !n.Destroyed && n.Template.Params.Job?.Type == JobType.Blacksmith);
        if (blacksmith == null) { _carriedMaterials.Clear(); _ctx.Return(); return; }

        _ctx.Movement.MoveTo(_ctx.Npc, blacksmith.Position, onArrived: _ => Deliver(blacksmith));
    }

    private void Deliver(NpcActor blacksmith)
    {
        foreach (var (templateId, count) in _carriedMaterials)
            _ctx.Merchant.SellFromWorker(_ctx.Npc, blacksmith, templateId, count);

        _carriedMaterials.Clear();
        _ctx.Return();
    }
}
