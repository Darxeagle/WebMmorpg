using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="QuestController"/>, the same role
/// <see cref="MerchantService"/> plays for <see cref="MerchantController"/>: resolves the live actors for
/// the given ids via <see cref="EntityRegistry"/> and issues the command against them. One-way like every
/// other mutating Service here: enqueues onto <see cref="GameLoop"/> and returns immediately — the client
/// finds out what happened via the usual <see cref="GameEventBus"/> broadcast ("NpcDialogue"/"QuestLog"),
/// not a synchronous reply.
/// </summary>
public class QuestService
{
    private readonly QuestController _quests;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public QuestService(QuestController quests, EntityRegistry entities, GameLoop loop)
    {
        _quests = quests;
        _entities = entities;
        _loop = loop;
    }

    public Task TalkToNpcAsync(int characterId, int npcId, int? focusQuestId = null)
    {
        _loop.Enqueue(() =>
        {
            var viewer = _entities.GetPlayer(characterId);
            var npc = _entities.GetNpc(npcId);
            if (viewer != null && npc != null)
                _quests.OpenDialogue(viewer, npc, focusQuestId);
        });
        return Task.CompletedTask;
    }

    public Task AcceptQuestAsync(int characterId, int npcId, int questId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var npc = _entities.GetNpc(npcId);
            if (player != null && npc != null)
                _quests.TryAcceptQuest(player, npc, questId);
        });
        return Task.CompletedTask;
    }

    public Task AcceptAutoQuestAsync(int characterId, int questId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null)
                _quests.TryAcceptAutoQuest(player, questId);
        });
        return Task.CompletedTask;
    }

    public Task TurnInQuestAsync(int characterId, int npcId, int questId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            var npc = _entities.GetNpc(npcId);
            if (player != null && npc != null)
                _quests.TryTurnIn(player, npc, questId);
        });
        return Task.CompletedTask;
    }

    public Task CancelQuestAsync(int characterId, int questId)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null)
                _quests.TryCancelQuest(player, questId);
        });
        return Task.CompletedTask;
    }
}
