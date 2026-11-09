using System.Collections.Generic;
using System.Threading.Tasks;

/// <summary>
/// Thin network-facing wrapper around <see cref="AutoBattleController"/>, the same one-way/fire-and-forget shape as
/// <see cref="SkillService"/>: resolves the live player via <see cref="EntityRegistry"/>, enqueues onto
/// <see cref="GameLoop"/> (so the controller only ever runs on the tick thread) and returns immediately. The client
/// finds out what happened via the owner-only <see cref="AutoBattleChanged"/> broadcast ("AutoBattleStatus"), never
/// a synchronous reply — which is why <see cref="SetAutoBattleAsync"/> carries the request's ack through to it.
/// A character with no live actor is silently ignored here (the packet handler answers that case itself, before it
/// ever gets this far).
/// </summary>
public class AutoBattleService
{
    private readonly AutoBattleController _autoBattle;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;

    public AutoBattleService(AutoBattleController autoBattle, EntityRegistry entities, GameLoop loop)
    {
        _autoBattle = autoBattle;
        _entities = entities;
        _loop = loop;
    }

    /// <summary>
    /// The <c>SetAutoBattle</c> packet: switches the driver on (<see cref="AutoBattleController.Enable"/>, with
    /// <paramref name="skills"/> — null keeps the previous rotation, empty means basic attack only) or off
    /// (<see cref="AutoBattleController.Disable"/>; the rotation is not touched). Idempotent both ways, and always
    /// answered with exactly one <see cref="AutoBattleChanged"/> carrying <paramref name="ack"/>, the request's
    /// <c>clientTime</c> (null if it had none).
    /// </summary>
    public Task SetAutoBattleAsync(int characterId, bool enabled, IReadOnlyList<int> skills, long? ack = null)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player == null) return;

            var reply = new AutoBattleReply(ack);
            if (enabled) _autoBattle.Enable(player, skills, reply);
            else _autoBattle.Disable(player, reply: reply);
        });
        return Task.CompletedTask;
    }

    /// <summary>
    /// The network layer's pre-dispatch hook for every packet that means "the player is doing something by hand" (see
    /// <see cref="AutoBattleController.NoteManualAction"/> and the packet map in <see cref="WebSocketHandler"/>). Must be
    /// called BEFORE the packet's own handling: both go through <see cref="GameLoop.Enqueue"/>, so the single-threaded
    /// FIFO runs the hook first and the driver is already paused when the packet's cancels/commands and the next
    /// driver tick run.
    /// </summary>
    public void NoteManualAction(int characterId, ManualActionKind kind)
    {
        _loop.Enqueue(() =>
        {
            var player = _entities.GetPlayer(characterId);
            if (player != null) _autoBattle.NoteManualAction(player, kind);
        });
    }
}
