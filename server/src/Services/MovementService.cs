using System;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;

/// <summary>
/// Thin network-facing wrapper around <see cref="MovementController"/>: resolves the live actor for a
/// character id via <see cref="EntityRegistry"/> and issues move/interrupt commands against it. Owns
/// no gameplay state itself and never touches the DB — <see cref="CharacterService"/> is what brings a
/// character's actor into existence for this to move around.
///
/// Mutating commands are one-way: they enqueue onto <see cref="GameLoop"/> and return immediately —
/// the client finds out what happened via the usual <see cref="GameEventBus"/> broadcast
/// (<c>ActorMoveStarted</c>/<c>ActorMoveStopped</c>), not a synchronous reply. <see cref="GetCurrentPosition"/>
/// is the one exception: a plain <see cref="EntityRegistry"/> read with no multi-step invariant, needed
/// synchronously to answer a connecting client's own spawn packet.
/// </summary>
public class MovementService
{
    private readonly EntityRegistry _actors;
    private readonly MovementController _movement;
    private readonly GameLoop _loop;
    private readonly ILogger<MovementService> _logger;

    public MovementService(EntityRegistry actors, MovementController movement, GameLoop loop, ILogger<MovementService> logger)
    {
        _actors = actors;
        _movement = movement;
        _loop = loop;
        _logger = logger;
    }

    /// <summary>Cancels any in-flight movement. Call before any action that needs "stop where you are right now": new move, stop, attack, teleport, etc. No-op if the character has no active actor.</summary>
    public void InterruptMovement(int characterId)
    {
        _loop.Enqueue(() =>
        {
            var actor = _actors.GetActor(characterId);
            if (actor != null) _movement.InterruptMovement(actor);
        });
    }

    public Task HandleMoveRequestAsync(int characterId, Position dest)
        => EnqueueForActor("MoveRequest", characterId, actor => _movement.MoveTo(actor, dest));

    /// <summary>Joystick move: one bounded leg in compass direction <paramref name="dirDeg"/> (see <see cref="MovementController.MoveInDirection"/> — 0° = east, 90° = south, clockwise). The client re-sends while the stick is held; the leg ends on its own if it stops. Same one-way enqueue as <see cref="HandleMoveRequestAsync"/>.</summary>
    public Task HandleMoveDirAsync(int characterId, int dirDeg)
        => EnqueueForActor("MoveDir", characterId, actor => _movement.MoveInDirection(actor, dirDeg));

    /// <summary>Joystick release: stops walking exactly where the character currently is (see <see cref="MovementController.StopMoving"/>; idempotent, and refused while a Root/Fear/Charging effect owns the character's movement).</summary>
    public Task StopMoveAsync(int characterId)
        => EnqueueForActor("StopMove", characterId, actor => _movement.StopMoving(actor));

    public Position? GetCurrentPosition(int characterId) => _actors.GetActor(characterId)?.Position;

    /// <summary>
    /// The one-way "resolve the live actor on the game-loop thread, then act on it" skeleton shared by every
    /// mutating command above: enqueues onto <see cref="GameLoop"/> and returns an already-completed task.
    /// A character with no active actor is logged as a warning (<c>"{label} for character {id} with no active
    /// actor"</c>) and otherwise ignored. (<see cref="InterruptMovement"/> deliberately stays outside this —
    /// its no-actor case is silent, by design.)
    /// </summary>
    private Task EnqueueForActor(string label, int characterId, Action<IActor> action)
    {
        _loop.Enqueue(() =>
        {
            var actor = _actors.GetActor(characterId);
            if (actor == null)
            {
                _logger.LogWarning("{Command} for character {CharacterId} with no active actor", label, characterId);
                return;
            }
            action(actor);
        });
        return Task.CompletedTask;
    }
}
