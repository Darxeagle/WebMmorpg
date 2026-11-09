/// <summary>
/// Gameplay-owned policy for a player gathering a <see cref="ResourceNodeEntity"/> — the resource-node-
/// specific layer on top of <see cref="InteractMovementController"/>'s fully generic approach-then-channel
/// mechanism, the same role <see cref="GatherController"/>'s siblings (<see cref="MerchantController"/>,
/// <see cref="QuestController"/>) play as thin domain wrappers. Composes <see cref="ResourceNodeController.Gather"/>
/// (rolls the yield, flips availability, schedules respawn — already fully caller-agnostic, same call NPC
/// job behaviors make) and <see cref="InventoryController.AddItem"/> — a player's gather lands straight in
/// their bag, same as a monster's kill-loot now does, rather than dropping on the ground at the node for a
/// separate pickup step.
/// </summary>
public class GatherController
{
    private readonly InteractMovementController _interact;
    private readonly ResourceNodeController _resources;
    private readonly InventoryController _inventory;
    private readonly GameEventBus _events;

    public GatherController(InteractMovementController interact, ResourceNodeController resources, InventoryController inventory, GameEventBus events)
    {
        _interact = interact;
        _resources = resources;
        _inventory = inventory;
        _events = events;
    }

    /// <summary>Starts (or retargets) gathering <paramref name="node"/> for <paramref name="player"/> — approaches automatically if out of range, same as starting an attack. No-ops if the node isn't currently available (see <see cref="InteractMovementController.Start"/>).</summary>
    public void TryStartGather(PlayerActor player, ResourceNodeEntity node) =>
        _interact.Start(player, node, OnGathered);

    /// <summary>Cancels this player's pending gather, if any. Idempotent.</summary>
    public void CancelGather(PlayerActor player) => _interact.Cancel(player.Id);

    private void OnGathered(IActor actor, IGatherable target)
    {
        var player = (PlayerActor)actor;
        var node = (ResourceNodeEntity)target;

        var (itemTemplateId, count) = _resources.Gather(node);
        _inventory.AddItem(player, itemTemplateId, count);
        _events.Publish(new GatherCompleted(player, node, itemTemplateId, count));
    }
}
