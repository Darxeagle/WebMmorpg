using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="InteractableController"/>, the same role
/// <see cref="GatherService"/> plays for resource-node gathering: resolves the live player/interactable
/// for their ids via <see cref="EntityRegistry"/> and issues the command against them. One-way: enqueues
/// onto <see cref="GameLoop"/> and returns immediately — the client finds out what happened via the usual
/// <see cref="GameEventBus"/> broadcast (<c>GatherStart</c> on approach-resolved, <c>FixtureInteracted</c>/
/// <c>MachineryToggle</c> on success — the wire packet types stayed named after the old split even though
/// one service/entity now covers both), not a synchronous reply.
/// </summary>
public class InteractableService
{
    private readonly InteractableController _interactables;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public InteractableService(InteractableController interactables, EntityRegistry entities, GameLoop loop)
    {
        _interactables = interactables;
        _entities = entities;
        _loop = loop;
    }

    public Task InteractAsync(int characterId, int objectId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var target = _entities.GetInteractable(objectId);
            if (player != null && target != null) _interactables.TryInteract(player, target);
        });
        return Task.CompletedTask;
    }
}
