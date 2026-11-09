using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="GatherController"/>, the same role <see cref="LootService"/>
/// plays for ground-item pickup: resolves the live player/node for their ids via <see cref="EntityRegistry"/>
/// and issues the command against them. One-way: enqueues onto <see cref="GameLoop"/> and returns
/// immediately — the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast
/// (<c>GatherStart</c> on channel begin, <c>ResourceNodeUpdate</c>/<c>Inventory</c> on success), not a
/// synchronous reply.
/// </summary>
public class GatherService
{
    private readonly GatherController _gather;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public GatherService(GatherController gather, EntityRegistry entities, GameLoop loop)
    {
        _gather = gather;
        _entities = entities;
        _loop = loop;
    }

    public Task GatherStartAsync(int characterId, int nodeId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var node = _entities.GetResourceNode(nodeId);
            if (player != null && node != null) _gather.TryStartGather(player, node);
        });
        return Task.CompletedTask;
    }

    /// <summary>Not async — enqueues and returns immediately, same shape as <see cref="CombatService.CancelAttack"/>, since callers (WebSocketHandler's defensive cancels on MoveRequest/TeleportTo/AttackStart) never need to await it.</summary>
    public void CancelGather(int characterId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null) _gather.CancelGather(player);
        });
    }
}
