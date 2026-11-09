using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="ChatController"/>, the same role <see cref="GatherService"/>
/// plays for <see cref="GatherController"/>: resolves the live sender for their character id via
/// <see cref="EntityRegistry"/> and issues the command against them. One-way — enqueues onto
/// <see cref="GameLoop"/> and returns immediately; the sender (and everyone nearby) finds out via the usual
/// <see cref="GameEventBus"/> broadcast (<c>ChatReceived</c>), not a synchronous reply.
/// </summary>
public class ChatService
{
    private readonly ChatController _chat;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public ChatService(ChatController chat, EntityRegistry entities, GameLoop loop)
    {
        _chat = chat;
        _entities = entities;
        _loop = loop;
    }

    public Task SendMessageAsync(int characterId, string text)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null) _chat.Send(player, text);
        });
        return Task.CompletedTask;
    }
}
