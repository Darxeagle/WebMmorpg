using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

public class ConnectionInfo
{
    public WebSocket Socket { get; init; }
    public int AccountId { get; set; }
    public int CharacterId { get; set; }
    public string SessionId { get; set; }
    public long LastSeenMs { get; set; }

    /// <summary>Guards <see cref="Socket"/> against concurrent <c>SendAsync</c> calls — the WebSocket
    /// type doesn't support them (throws and aborts the socket). Every write to this connection, whether
    /// from a broadcast or a direct reply, must go through <see cref="ConnectionManager.SendToConnectionAsync{T}"/>
    /// so they're all serialized through this one lock.</summary>
    public SemaphoreSlim SendLock { get; } = new(1, 1);
}

/// <summary>
/// Central hub for WebSocket connections and spatial message routing.
/// All outgoing messages go through here; proximity filtering is applied
/// via the injected <see cref="SpatialGridController"/>. Routing keys everything by
/// the connection's active CharacterId, not its AccountId — an account can
/// have several characters, but only one is active (and visible in-game) per connection.
///
/// <b>Ownership by reference.</b> The character → connection route holds the <see cref="ConnectionInfo"/> itself, not a
/// session id string, and every removal is conditional on that reference still being the one stored. A session id is
/// NOT a connection identity: the Godot client's auto-reconnect re-uses its session id on the new socket, so a
/// session-keyed table would let the old socket's late cleanup delete the new connection's entries. With references, a
/// superseded connection's cleanup is a no-op (<see cref="UnregisterSocket"/> says so by returning false), and a
/// character that is currently NOT routed to anyone (an orphaned actor — see <see cref="PlayerActor.Orphaned"/>) is
/// simply absent from the table: every owner-only send to it finds no route and is skipped.
/// </summary>
public class ConnectionManager
{
    /// <summary>How long a closing connection gets to answer the close handshake, or a superseded one to take its SessionReplaced packet, before its socket is aborted - a half-open connection never answers.</summary>
    private static readonly TimeSpan DefaultCloseTimeout = TimeSpan.FromSeconds(2);

    private readonly SpatialGridController _grid;
    private readonly TimeSpan _closeTimeout;
    private readonly ConcurrentDictionary<WebSocket, ConnectionInfo> _bySocket = new();
    private readonly ConcurrentDictionary<int, ConnectionInfo> _byCharacter = new();
    private readonly object _routeLock = new(); // makes the compound "read the owner, then re-point the route" steps below atomic; plain lookups stay lock-free

    public ConnectionManager(SpatialGridController grid, TimeSpan? closeTimeout = null)
    {
        _grid = grid;
        _closeTimeout = closeTimeout ?? DefaultCloseTimeout;
    }

    /// <summary>Registers a freshly authenticated connection: <see cref="ConnectionInfo.CharacterId"/> 0 means "no character
    /// selected yet" (account-level lobby state), and several connections can sit there simultaneously. A character is routed
    /// only by <see cref="SetActiveCharacter"/>, once the connection picks one. A reconnecting client's new connection may carry
    /// the same session id as its old one — that is fine, nothing here is keyed by session id; the old connection stays registered
    /// under its own socket (and keeps its character route) until its cleanup or a takeover removes it.</summary>
    public void Register(ConnectionInfo info)
    {
        _bySocket[info.Socket] = info;
    }

    /// <summary>
    /// Routes <paramref name="characterId"/> to <paramref name="info"/> (a connection that has just selected it) and
    /// returns the connection that owned the route before, if that was a DIFFERENT live connection — the takeover case: the
    /// character is already in play on another connection (possibly a half-open one nobody noticed is dead). The caller
    /// must hand that connection to <see cref="NotifyReplacedAsync"/>; it now reads as <see cref="IsSuperseded"/>, and its own
    /// later cleanup will find it is no longer the owner and do nothing. Returns null when nobody owned the route (a fresh
    /// login, or an orphan being reclaimed) or <paramref name="info"/> already did. The connection must not still hold another
    /// character's route: a character switch goes through <see cref="ReleaseCharacter"/> first (see <see cref="CharacterService.SelectAsync"/>).
    /// </summary>
    public ConnectionInfo SetActiveCharacter(ConnectionInfo info, int characterId)
    {
        lock (_routeLock)
        {
            info.CharacterId = characterId;
            _byCharacter.TryGetValue(characterId, out var previous);
            _byCharacter[characterId] = info;

            return previous == null || ReferenceEquals(previous, info) ? null : previous;
        }
    }

    /// <summary>
    /// The connection stops playing its current character without closing (the player is switching characters): drops the
    /// route if — and only if — this connection still owns it, and resets <see cref="ConnectionInfo.CharacterId"/> to 0.
    /// Returns whether it was the owner, i.e. whether the caller is the one who should now detach the character's actor;
    /// false means another connection has taken the character over and the actor is not this connection's to touch.
    /// </summary>
    public bool ReleaseCharacter(ConnectionInfo info)
    {
        lock (_routeLock)
        {
            var wasOwner = ReleaseRoute(info);
            info.CharacterId = 0;
            return wasOwner;
        }
    }

    /// <summary>
    /// Whether another connection has taken over the character this connection selected: it has a character, and the route for it
    /// is no longer (or never again will be) this connection's. Such a connection is being closed and must stop acting on the
    /// world — its receive loop checks this after every packet. Derived from the route itself, so it cannot disagree with who
    /// actually owns the character; false for a connection with no character selected.
    /// </summary>
    public bool IsSuperseded(ConnectionInfo info) =>
        info.CharacterId != 0 && !(_byCharacter.TryGetValue(info.CharacterId, out var owner) && ReferenceEquals(owner, info));

    /// <summary>The one place a route is dropped: removes the character → connection entry only if it still points at <paramref name="info"/>. Returns whether it did. Caller holds <see cref="_routeLock"/>.</summary>
    private bool ReleaseRoute(ConnectionInfo info) =>
        info.CharacterId != 0 && _byCharacter.TryRemove(new KeyValuePair<int, ConnectionInfo>(info.CharacterId, info));

    public bool TryGetBySocket(WebSocket socket, out ConnectionInfo info) =>
        _bySocket.TryGetValue(socket, out info);

    public bool TryGetByCharacterId(int characterId, out ConnectionInfo info) =>
        _byCharacter.TryGetValue(characterId, out info);

    public IEnumerable<ConnectionInfo> GetAll() => _bySocket.Values;

    /// <summary>Whether the account has at least one live connection, with or without a selected character (an orphaned character does not count: nobody is connected to it).</summary>
    public bool IsAccountConnected(int accountId) => _bySocket.Values.Any(c => c.AccountId == accountId);

    /// <summary>Nearby entity ids (players and NPCs share the same grid; NPCs use negative ids). Read-only — the grid is owned and mutated by gameplay code (<see cref="MovementController"/>, <see cref="PlayerController"/>, <see cref="NpcController"/>).</summary>
    public IEnumerable<int> GetNearbyCharacterIds(string mapId, Position pos) => _grid.GetNearby(mapId, pos).Select(e => e.Id);

    // ── Send helpers ──────────────────────────────────────────────────────────

    /// <summary>Send to all connected clients (no spatial filtering).</summary>
    public async Task BroadcastJsonAsync<T>(T message, CancellationToken ct = default)
    {
        var (bytes, segment) = Serialize(message);
        var tasks = _bySocket.Values
            .Where(c => c.Socket.State == WebSocketState.Open)
            .Select(c => SendLockedAsync(c, segment, ct));
        await Task.WhenAll(tasks);
    }

    /// <summary>
    /// Send to all characters whose grid cell is within the visibility square of <paramref name="pos"/>
    /// on <paramref name="mapId"/>. The sender (at <paramref name="pos"/>) is included because they are
    /// in their own cell. A character with no route (an orphaned actor) is skipped.
    /// </summary>
    public async Task SendToNearbyJsonAsync<T>(string mapId, Position pos, T message, CancellationToken ct = default)
    {
        var (bytes, segment) = Serialize(message);
        var tasks = new List<Task>();
        foreach (var entity in _grid.GetNearby(mapId, pos))
        {
            if (TryGetByCharacterId(entity.Id, out var ci) && ci.Socket.State == WebSocketState.Open)
                tasks.Add(SendLockedAsync(ci, segment, ct));
        }
        await Task.WhenAll(tasks);
    }

    /// <summary>Send directly to one character's socket, if connected — silently nothing for a character with no route (an orphaned actor).</summary>
    public async Task SendToCharacterJsonAsync<T>(int characterId, T message, CancellationToken ct = default)
    {
        if (TryGetByCharacterId(characterId, out var ci) && ci.Socket.State == WebSocketState.Open)
        {
            var (bytes, segment) = Serialize(message);
            await SendLockedAsync(ci, segment, ct);
        }
    }

    /// <summary>Send directly to an already-resolved connection (e.g. a reply to the message it just sent
    /// in <see cref="WebSocketHandler"/>) — goes through the same per-connection <see cref="ConnectionInfo.SendLock"/>
    /// as every broadcast, so a reply can never race a nearby-broadcast onto the same socket.</summary>
    public async Task SendToConnectionAsync<T>(ConnectionInfo ci, T message, CancellationToken ct = default)
    {
        if (ci.Socket.State != WebSocketState.Open) return;
        var (bytes, segment) = Serialize(message);
        await SendLockedAsync(ci, segment, ct);
    }

    /// <summary>Serializes every write to <paramref name="ci"/>'s socket through its <see cref="ConnectionInfo.SendLock"/> —
    /// <see cref="WebSocket.SendAsync"/> throws (and aborts the socket) if two calls overlap on the same instance.</summary>
    private static async Task SendLockedAsync(ConnectionInfo ci, ArraySegment<byte> segment, CancellationToken ct)
    {
        await ci.SendLock.WaitAsync(ct);
        try { await ci.Socket.SendAsync(segment, WebSocketMessageType.Text, true, ct); }
        finally { ci.SendLock.Release(); }
    }

    /// <summary>
    /// A connection's cleanup (its socket closed or broke): forgets <paramref name="info"/>, each entry only if it is still
    /// THIS connection's — a newer connection that took the character over keeps its route.
    /// Returns whether <paramref name="info"/> was still the owner of its character's route: true means the caller is
    /// responsible for the character's actor (detach it, see <see cref="CharacterService.DetachPlayer"/>); false means the
    /// character is not this connection's any more (taken over, released by a character switch, or none selected) and the
    /// caller must leave the actor alone. Pure bookkeeping — synchronous, no I/O, cannot throw — so the caller can act on the
    /// answer BEFORE the (possibly slow) <see cref="CloseAsync"/> of the socket.
    /// </summary>
    public bool UnregisterSocket(WebSocket socket, ConnectionInfo info)
    {
        lock (_routeLock)
        {
            _bySocket.TryRemove(new KeyValuePair<WebSocket, ConnectionInfo>(socket, info));
            return ReleaseRoute(info);
        }
    }

    /// <summary>
    /// Closes <paramref name="socket"/> with the close handshake, but never waits for the peer forever: a half-open connection
    /// never answers, so after the close timeout (2 s) the socket is aborted instead — which also unblocks a receive loop still
    /// parked on it. Best effort, never throws (an already-closed socket is simply a failed close).
    /// </summary>
    public async Task CloseAsync(WebSocket socket, WebSocketCloseStatus status, string description)
    {
        try
        {
            using var cts = new CancellationTokenSource(_closeTimeout);
            await socket.CloseAsync(status, description, cts.Token);
        }
        catch
        {
            try { socket.Abort(); } catch { }
        }
    }

    /// <summary>
    /// Retires a connection that lost its character to a takeover (<see cref="SetActiveCharacter"/>'s return value, with
    /// <paramref name="newOwner"/> the connection that took it): tells it so with a <c>SessionReplaced</c> packet — but ONLY when
    /// the two connections have different session ids, i.e. a second device/login. An equal session id means the same client
    /// reconnecting with its re-used id; the old socket is its own abandoned one, and a "replaced" notice there would wrongly make a
    /// client that still listens to it stop auto-reconnecting. Either way the old socket is closed (<see cref="CloseAsync"/>).
    /// The send is bounded as well: a half-open peer can leave a previous write holding the connection's send lock forever, and the
    /// close must not wait behind it. Never throws; callers fire and forget.
    /// </summary>
    public async Task NotifyReplacedAsync(ConnectionInfo replaced, ConnectionInfo newOwner)
    {
        var sameClient = replaced.SessionId != null && replaced.SessionId == newOwner.SessionId;
        if (!sameClient)
        {
            try
            {
                using var cts = new CancellationTokenSource(_closeTimeout);
                await SendToConnectionAsync(replaced, PacketFactory.BuildSessionReplacedPacket("character taken over by another connection"), cts.Token);
            }
            catch { }
        }

        await CloseAsync(replaced.Socket, WebSocketCloseStatus.PolicyViolation, "session replaced");
    }

    private static (byte[] bytes, ArraySegment<byte> segment) Serialize<T>(T message)
    {
        var json = JsonSerializer.Serialize(message, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase });
        var bytes = Encoding.UTF8.GetBytes(json);
        return (bytes, new ArraySegment<byte>(bytes));
    }
}
