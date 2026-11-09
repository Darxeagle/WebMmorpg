using System;
using System.Collections.Generic;
using System.Linq;

/// <summary>
/// Work-shift behavior for a <see cref="JobType.Blacksmith"/> civilian — stationary (spawned with
/// home == work, see <see cref="NpcController.SpawnFlavorNpcs"/>), so there's no patrolling/gathering step:
/// each shift it just checks its own <see cref="NpcActor.ItemStock"/> (ore/coal bought from a Miner via
/// <see cref="MerchantController.SellFromWorker"/>) for a <see cref="RecipeTemplate"/> it can currently
/// afford, crafts it (spending <see cref="RecipeTemplate.CraftMs"/>, same channel-then-resolve shape
/// <see cref="WoodcutJobBehavior.Chop"/>/<see cref="MineJobBehavior.Mine"/> use), and repeats until either
/// nothing's affordable or <see cref="JobParams.CyclesPerShift"/> crafts are done. Whatever it
/// crafted is then walked over to a <see cref="NpcKind.Merchant"/> and sold — the same buyer/seller
/// mechanic every other worker uses to hand off its output.
/// </summary>
public class BlacksmithJobBehavior : INpcBehavior
{
    // Must match the "Iron Ore"/"Coal" rows in the Items sheet (server/src/Data/config/items.json) —
    // a recipe's OreCost/CoalCost are always against these two specific materials, not an arbitrary
    // ingredient list, so there's nothing to look up generically here.
    private const int OreItemTemplateId = 15;
    private const int CoalItemTemplateId = 16;

    private NpcBehaviorContext _ctx;
    private int _cycles;
    private Guid? _craftId;

    // templateId -> count, accumulated across every craft this shift, delivered to the Merchant once
    // the shift ends (see SellToMerchant).
    private readonly Dictionary<int, int> _carriedCrafted = new();

    public void Enter(NpcBehaviorContext ctx)
    {
        _ctx = ctx;
        Continue();
    }

    public void Exit()
    {
        if (_craftId.HasValue) _ctx.Scheduler.Cancel(_craftId.Value);
        _ctx.Movement.InterruptMovement(_ctx.Npc);
    }

    // Not combat-capable — abandon this shift (whatever's mid-craft is simply not finished, nothing
    // carried is lost since a finished item is only added to _carriedCrafted on actual completion) and
    // flee straight home. Same choice WoodcutJobBehavior/MineJobBehavior make.
    public void OnDamaged(IActor attacker, int damage) => _ctx.Return();

    public bool IsTargeting(IActor actor) => false;

    private void Continue()
    {
        if (_cycles >= (_ctx.Npc.Template.Params.Job?.CyclesPerShift ?? 0)) { FinishShift(); return; }

        var recipe = FindAffordableRecipe();
        if (recipe == null) { FinishShift(); return; }

        var tick = _ctx.Clock.CurrentTick + TickMath.ToTicks(recipe.CraftMs, _ctx.Clock.TickLengthMs);
        _craftId = _ctx.Scheduler.Schedule(tick, () => FinishCraft(recipe));
    }

    private RecipeTemplate FindAffordableRecipe()
    {
        var stock = _ctx.Npc.ItemStock;
        stock.TryGetValue(OreItemTemplateId, out var ore);
        stock.TryGetValue(CoalItemTemplateId, out var coal);
        // Player recipes (Ingredients set) carry no ore/coal cost; the Blacksmith NPC never crafts them.
        return GameData.GetRecipes().FirstOrDefault(r => !r.IsPlayerCraftable && ore >= r.OreCost && coal >= r.CoalCost);
    }

    private void FinishCraft(RecipeTemplate recipe)
    {
        var stock = _ctx.Npc.ItemStock;
        stock.TryGetValue(OreItemTemplateId, out var ore);
        stock.TryGetValue(CoalItemTemplateId, out var coal);
        SetStock(stock, OreItemTemplateId, ore - recipe.OreCost);
        SetStock(stock, CoalItemTemplateId, coal - recipe.CoalCost);

        _carriedCrafted.TryGetValue(recipe.ResultItemTemplateId, out var have);
        _carriedCrafted[recipe.ResultItemTemplateId] = have + 1;
        _cycles++;
        Continue();
    }

    // A cost of 0 for a future recipe (e.g. a coal-only or ore-only craft) would otherwise leave a
    // dangling zero-count entry (or, via the raw indexer, throw for a material never stocked at all) —
    // this keeps ItemStock's "has key => has some" invariant intact regardless of recipe shape.
    private static void SetStock(Dictionary<int, int> stock, int templateId, int newCount)
    {
        if (newCount > 0) stock[templateId] = newCount;
        else stock.Remove(templateId);
    }

    private void FinishShift()
    {
        if (_carriedCrafted.Count > 0) { SellToMerchant(); return; }
        _ctx.Return();
    }

    // No merchant on the map (shouldn't happen in production, but tests/partial setups may lack one) —
    // drop the haul rather than get stuck trying to reach somewhere that doesn't exist.
    private void SellToMerchant()
    {
        var merchant = _ctx.Actors.Npcs.FirstOrDefault(n => !n.Destroyed && n.Template.Params.Kind == NpcKind.Merchant);
        if (merchant == null) { _carriedCrafted.Clear(); _ctx.Return(); return; }

        _ctx.Movement.MoveTo(_ctx.Npc, merchant.Position, onArrived: _ => Deliver(merchant));
    }

    private void Deliver(NpcActor merchant)
    {
        foreach (var (templateId, count) in _carriedCrafted)
            _ctx.Merchant.SellFromWorker(_ctx.Npc, merchant, templateId, count);

        _carriedCrafted.Clear();
        _ctx.Return();
    }
}
