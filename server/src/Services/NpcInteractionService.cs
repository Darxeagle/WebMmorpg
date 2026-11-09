using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="NpcInteractionController"/>, the same role
/// <see cref="QuestService"/> plays for <see cref="QuestController"/>: resolves the live actors for the
/// given ids via <see cref="EntityRegistry"/> and issues the command against them. One-way like every
/// other mutating Service here: enqueues onto <see cref="GameLoop"/> and returns immediately — the client
/// finds out what happened via the usual <see cref="GameEventBus"/> broadcast ("NpcDialogue"/"ShopOpen"/
/// "NpcGossip", whichever <see cref="NpcInteractionController.Interact"/> decides to fire),
/// not a synchronous reply.
/// </summary>
public class NpcInteractionService
{
    private readonly NpcInteractionController _interactions;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public NpcInteractionService(NpcInteractionController interactions, EntityRegistry entities, GameLoop loop)
    {
        _interactions = interactions;
        _entities = entities;
        _loop = loop;
    }

    public Task InteractAsync(int characterId, int npcId)
    {
        _loop.Enqueue(() =>
        {
            var viewer = _entities.GetPlayer(characterId);
            var npc = _entities.GetNpc(npcId);
            if (viewer != null && npc != null)
                _interactions.Interact(viewer, npc);
        });
        return Task.CompletedTask;
    }
}
