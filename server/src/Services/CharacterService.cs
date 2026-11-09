using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

/// <summary>Row shown on the character-select screen — never the full DB entity.</summary>
public record CharacterSummary(int Id, string Name, int Level);

/// <summary>Outcome of <see cref="CharacterService.CreateCharacterAsync"/>: either the new character, or why it was rejected.</summary>
public class CreateCharacterResult
{
    public bool Success { get; init; }
    public string Message { get; init; }
    public CharacterSummary Character { get; init; }

    public static CreateCharacterResult Ok(CharacterSummary character) => new() { Success = true, Character = character };
    public static CreateCharacterResult Fail(string message) => new() { Success = false, Message = message };
}

/// <summary>
/// Owns a character's lifecycle on a connection: which character a connection should use, whether it's
/// allowed to use it, and bringing it into/out of the live world. Async bridge between the network
/// layer, the DB (<see cref="PlayerService"/>), and the Gameplay-owned <see cref="PlayerController"/> —
/// it never touches gameplay state directly, only registers/unregisters actors with the controller that owns it.
///
/// <b>Connection ↔ actor.</b> The two ends of a connection's life with a character live here, on top of the
/// <see cref="ConnectionManager"/> routing table, so the whole hand-over logic is one testable unit instead of glue in
/// <see cref="WebSocketHandler"/>: <see cref="SelectAsync"/> (SelectCharacter: let the old character go, route the new one,
/// take it over from any other connection holding it, attach to its existing actor or load one) and
/// <see cref="DisconnectAsync"/> (the socket is gone: forget the connection and — only if it still owned the route —
/// detach the actor, which a running Auto-battle turns into an orphan instead of a removal).
/// </summary>
public class CharacterService
{
    private const int MaxCharactersPerAccount = 7;

    /// <summary>The level every new character starts at.</summary>
    public const int StartLevel = 1;

    private static readonly Regex NamePattern = new("^[A-Za-z0-9_]{3,16}$", RegexOptions.Compiled);

    private readonly IServiceScopeFactory _scopeFactory;
    private readonly PlayerController _playerController;
    private readonly PlayerService _players;
    private readonly EntityRegistry _entities;
    private readonly GameLoop _loop;
    private readonly ConnectionManager _connections;
    private readonly double _movementSpeed; // units per second, given to freshly-loaded actors

    public CharacterService(
        IServiceScopeFactory scopeFactory,
        PlayerController playerController,
        PlayerService players,
        GameLoop loop,
        EntityRegistry entities,
        ConnectionManager connections,
        double movementSpeed = 100.0)
    {
        _scopeFactory     = scopeFactory;
        _playerController = playerController;
        _players          = players;
        _loop             = loop;
        _movementSpeed    = movementSpeed;
        _entities         = entities;
        _connections      = connections;
    }

    /// <summary>The account's characters for the character-select screen, oldest first.</summary>
    public async Task<IReadOnlyList<CharacterSummary>> ListCharactersAsync(int accountId)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Characters
            .Where(c => c.AccountId == accountId)
            .OrderBy(c => c.Id)
            .Select(c => new CharacterSummary(c.Id, c.Name, c.Level))
            .ToListAsync();
    }

    /// <summary>The one rule for a character's name: 3-16 letters, digits or underscores. Used by character creation and by the engagement hero-name generator.</summary>
    public static bool IsValidName(string name) => name != null && NamePattern.IsMatch(name);

    /// <summary>Whether a character already has this name, ignoring case (<see cref="CreateCharacterAsync"/> itself only refuses an exact match).</summary>
    public async Task<bool> IsNameTakenAsync(string name)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var lower = name.ToLowerInvariant();
        return await db.Characters.AnyAsync(c => c.Name.ToLower() == lower);
    }

    /// <summary>
    /// Validates and inserts a new character row for the account, at <paramref name="startPosition"/> or, without one, the default map's authored spawn point. Does not touch the live
    /// world — a character only becomes an actor via <see cref="AttachOrCreateAsync"/> (SelectCharacter).
    /// </summary>
    public async Task<CreateCharacterResult> CreateCharacterAsync(int accountId, string name, Position? startPosition = null)
    {
        name = name?.Trim();
        if (string.IsNullOrEmpty(name) || !IsValidName(name))
            return CreateCharacterResult.Fail("name must be 3-16 letters, digits or underscores");

        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();

        var existingCount = await db.Characters.CountAsync(c => c.AccountId == accountId);
        if (existingCount >= MaxCharactersPerAccount)
            return CreateCharacterResult.Fail($"maximum of {MaxCharactersPerAccount} characters reached");

        if (await db.Characters.AnyAsync(c => c.Name == name))
            return CreateCharacterResult.Fail("name is already taken");

        // A new character starts on the default map's own authored "Spawn" point rather than some other fixed
        // coordinate, falling back to PlayerController.DefaultSpawnPos if the map has no such point.
        var spawnPos = startPosition ?? MapData.GetSpawnPosition(WorldConfig.DefaultMap, PlayerController.DefaultSpawnPos);
        var character = new Character { AccountId = accountId, Name = name, Level = StartLevel, X = spawnPos.X, Y = spawnPos.Y, Z = spawnPos.Z, MapId = WorldConfig.DefaultMap, CreatedUtc = WallClock.UtcNow().UtcDateTime };
        db.Characters.Add(character);
        await db.SaveChangesAsync();

        return CreateCharacterResult.Ok(new CharacterSummary(character.Id, character.Name, character.Level));
    }

    /// <summary>Whether the given character belongs to the given account — checked before letting a connection act as it.</summary>
    public async Task<bool> ValidateCharacterOwnershipAsync(int characterId, int accountId)
    {
        using var scope = _scopeFactory.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Characters.AnyAsync(c => c.Id == characterId && c.AccountId == accountId);
    }

    /// <summary>
    /// Brings a character into play for a connection that has just been routed to it (SelectCharacter) and awaits
    /// that actually having happened on the tick thread before returning. One of two things, decided on the tick thread:
    /// <list type="bullet">
    /// <item><b>The character already has an actor</b> — an ORPHAN (its socket dropped while Auto-battle was on, see
    /// <see cref="PlayerActor.Orphaned"/>), or one still live on another connection (the caller takes the route over
    /// from that connection; see <see cref="ConnectionManager.SetActiveCharacter"/>). The connection is attached to that
    /// very actor (<see cref="PlayerController.Attach"/>): no DB load, no second <see cref="EntityRegistry.AddPlayer"/> —
    /// that would overwrite the entry while <see cref="SpatialGridController"/> keeps the old object in its cell, leaving a
    /// stale ghost for NPC aggro to chase.</item>
    /// <item><b>It has none</b> — it is loaded via <see cref="PlayerService"/> (real DB I/O — awaited normally) and
    /// registered as the active actor.</item>
    /// </list>
    /// The existence check is repeated inside the tick-thread step: two connections selecting the same absent character at
    /// once both load it, the first to run registers its actor and the second discards its copy and attaches to that one
    /// (exactly one actor per id, always). If the actor we meant to attach to vanished between the first check and the tick
    /// step (an orphan ending at that very moment), the loop goes around and loads. Either way the hero's saved away log (<see cref="AwayLog"/>) is
    /// cleared before this returns: an orphan reclaimed here, and an orphan that already ended (its log is all that is left, even across a server restart), are both over. Unlike other Gameplay commands here this
    /// can't be fire-and-forget: the caller sends CharacterSelectResult right after, and the client replies with "Spawned"
    /// immediately — <see cref="MovementService.GetCurrentPosition"/> needs the actor to already be in
    /// <see cref="EntityRegistry"/> by then, or that self-spawn packet silently never gets sent. Returns the actor the
    /// connection is now attached to.
    /// </summary>
    public async Task<PlayerActor> AttachOrCreateAsync(int characterId)
    {
        while (true)
        {
            var loaded = _entities.GetPlayer(characterId) == null
                ? await _players.LoadAsync(characterId, _movementSpeed, PlayerController.DefaultSpawnPos)
                : null;

            var actor = await RunOnTickAsync(() =>
            {
                var existing = _entities.GetPlayer(characterId);
                if (existing != null)
                {
                    _playerController.Attach(existing);
                    return existing;
                }
                if (loaded == null) return null; // the actor we planned to attach to is gone: go around and load one
                _entities.AddPlayer(loaded);
                return loaded;
            });
            if (actor == null) continue;

            await _players.ClearAwayLogAsync(characterId); // somebody has reached the hero, so its away period is over (it queues behind every save of that log)
            return actor;
        }
    }

    /// <summary>
    /// The SelectCharacter hand-over for <paramref name="connection"/> (ownership of the character already validated by the
    /// caller): in order — (1) the connection's previous character, if any and a different one, is let go
    /// (<see cref="ConnectionManager.ReleaseCharacter"/>; when this connection no longer owned its route, because another one
    /// took that character over, the actor is not ours to touch, otherwise <see cref="DetachPlayer"/> keeps it as an orphan or
    /// removes it); (2) <paramref name="characterId"/> is routed to the connection FIRST, so everything the attach announces
    /// reaches it; (3) whichever other connection still held the character is closed, and told <c>SessionReplaced</c> unless it
    /// shares the new connection's session id, i.e. is the same client reconnecting
    /// (<see cref="ConnectionManager.NotifyReplacedAsync"/>, fire-and-forget — a half-open peer can take seconds to give up) and
    /// its own later cleanup becomes a no-op; (4) <see cref="AttachOrCreateAsync"/> brings the character in. Returns the actor
    /// the connection is now playing.
    /// </summary>
    public async Task<PlayerActor> SelectAsync(ConnectionInfo connection, int characterId)
    {
        var previousId = connection.CharacterId;
        if (previousId != 0 && previousId != characterId && _connections.ReleaseCharacter(connection))
            DetachPlayer(previousId);

        var superseded = _connections.SetActiveCharacter(connection, characterId);
        if (superseded != null) _ = _connections.NotifyReplacedAsync(superseded, connection);

        return await AttachOrCreateAsync(characterId);
    }

    /// <summary>
    /// <paramref name="connection"/>'s socket is gone (closed, or broke): forgets it (<see cref="ConnectionManager.UnregisterSocket"/>)
    /// and, ONLY if it was still the owner of its character's route, detaches the actor (<see cref="DetachPlayer"/>). A connection
    /// that was superseded — taken over by a newer one, which for a client that re-uses its session id on auto-reconnect is the
    /// common case, not a corner — or that never selected a character leaves every actor strictly alone. Never throws.
    /// </summary>
    public async Task DisconnectAsync(WebSocket socket, ConnectionInfo connection)
    {
        var characterId = connection.CharacterId;
        var wasOwner = _connections.UnregisterSocket(socket, connection);
        if (wasOwner && characterId != 0) DetachPlayer(characterId); // queued BEFORE the close below: the orphan must not wait on a peer that may never answer
        await _connections.CloseAsync(socket, WebSocketCloseStatus.NormalClosure, "closing");
    }

    /// <summary>
    /// The connection behind <paramref name="characterId"/> is gone (socket closed, or its player switched to another
    /// character): hands the decision to <see cref="PlayerController.Detach"/> on the tick thread — an actor whose Auto-battle
    /// is on is kept as an orphan and keeps playing, any other is removed (publishing its despawn, which flushes it to the DB).
    /// One-way: enqueues onto the game loop. Being enqueued on the same FIFO as the connection's earlier packets, a
    /// preceding <c>SetAutoBattle(false)</c> always takes effect first. The route is re-checked on the tick thread right before
    /// detaching: if a connection has been routed to the character in the meantime (a reconnect that selected it before this
    /// late detach ran), that connection owns the actor now and must not have it orphaned or removed under it, so the detach is dropped.
    /// </summary>
    public void DetachPlayer(int characterId)
    {
        _loop.Enqueue(() =>
        {
            if (_connections.TryGetByCharacterId(characterId, out _)) return;
            _playerController.Detach(characterId);
        });
    }

    /// <summary>Runs <paramref name="work"/> on the tick thread and awaits its result (an exception in it is rethrown to the awaiter instead of stranding it). The continuation never runs on the tick thread itself.</summary>
    private Task<T> RunOnTickAsync<T>(Func<T> work)
    {
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        _loop.Enqueue(() =>
        {
            try { tcs.SetResult(work()); }
            catch (Exception ex) { tcs.SetException(ex); }
        });
        return tcs.Task;
    }
}
