using System;
using System.Collections.Generic;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// A minimal no-op <see cref="WebSocket"/> stub — enough to satisfy <see cref="ConnectionManager"/>'s
/// dictionary-keying/close-on-unregister needs without a real network connection. Only the members
/// <see cref="ConnectionManager"/> actually touches in these tests (<see cref="State"/>, <see cref="CloseAsync"/>)
/// do anything meaningful; the rest exist only because <see cref="WebSocket"/> is abstract.
/// </summary>
public class FakeWebSocket : WebSocket
{
    public override WebSocketCloseStatus? CloseStatus => null;
    public override string CloseStatusDescription => null;
    public override WebSocketState State => WebSocketState.Open;
    public override string SubProtocol => null;
    public override void Abort() { }
    public override Task CloseAsync(WebSocketCloseStatus closeStatus, string statusDescription, CancellationToken cancellationToken) => Task.CompletedTask;
    public override Task CloseOutputAsync(WebSocketCloseStatus closeStatus, string statusDescription, CancellationToken cancellationToken) => Task.CompletedTask;
    public override void Dispose() { }
    public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken) => throw new NotImplementedException();
    public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken) => Task.CompletedTask;
}

/// <summary>A <see cref="FakeWebSocket"/> that remembers what was sent to it and how it was closed; <paramref name="closeNeverCompletes"/> models a half-open connection that never answers the close handshake (the close only ends when its token is cancelled).</summary>
public class RecordingWebSocket : FakeWebSocket
{
    private readonly bool _closeNeverCompletes;
    public RecordingWebSocket(bool closeNeverCompletes = false) { _closeNeverCompletes = closeNeverCompletes; }

    public List<string> Sent { get; } = new();
    public int CloseCalls { get; private set; }
    public WebSocketCloseStatus? LastCloseStatus { get; private set; }
    public bool Aborted { get; private set; }

    public override void Abort() { Aborted = true; }

    public override Task SendAsync(ArraySegment<byte> buffer, WebSocketMessageType messageType, bool endOfMessage, CancellationToken cancellationToken)
    {
        lock (Sent) Sent.Add(Encoding.UTF8.GetString(buffer.Array!, buffer.Offset, buffer.Count));
        return Task.CompletedTask;
    }

    public override async Task CloseAsync(WebSocketCloseStatus closeStatus, string statusDescription, CancellationToken cancellationToken)
    {
        CloseCalls++;
        LastCloseStatus = closeStatus;
        if (_closeNeverCompletes) await Task.Delay(Timeout.Infinite, cancellationToken);
    }
}

/// <summary>
/// The routing half of "a character id is an exclusive resource": the character → connection route is held BY REFERENCE
/// and every removal is conditional on that reference still being the stored one (BUGS.md "A second connection selecting an
/// already-active character silently replaces the live actor..."). That is what lets a superseded connection's belated cleanup
/// be a no-op — including the case that matters most in practice, a client whose auto-reconnect re-uses its session id.
/// </summary>
public class ConnectionManagerTests
{
    private static (ConnectionManager manager, ConnectionInfo info, RecordingWebSocket socket) Connect(ConnectionManager manager, string sessionId, int accountId = 1, bool closeNeverCompletes = false)
    {
        var socket = new RecordingWebSocket(closeNeverCompletes);
        var info = new ConnectionInfo { Socket = socket, AccountId = accountId, CharacterId = 0, SessionId = sessionId };
        manager.Register(info);
        return (manager, info, socket);
    }

    private static ConnectionManager NewManager(TimeSpan? closeTimeout = null) => new(TestServices.MakeGrid(), closeTimeout);

    [Fact]
    public void IsAccountConnected_IsTrueWhileTheAccountHasAnyConnection_WithOrWithoutACharacter()
    {
        var connections = NewManager();
        Assert.False(connections.IsAccountConnected(7));

        var (_, lobby, lobbySocket) = Connect(connections, "lobby", accountId: 7);
        Assert.True(connections.IsAccountConnected(7)); // account level, no character selected
        Assert.False(connections.IsAccountConnected(8));

        connections.SetActiveCharacter(lobby, 42);
        Assert.True(connections.IsAccountConnected(7));

        connections.UnregisterSocket(lobbySocket, lobby);
        Assert.False(connections.IsAccountConnected(7));
    }

    [Fact]
    public void UnregisterSocket_ForAConnectionThatLostARaceToSelectTheSameCharacter_LeavesTheWinningConnectionsRoutingAlone()
    {
        var connections = NewManager();
        var (_, ciA, socketA) = Connect(connections, "sessionA");
        var (_, ciB, socketB) = Connect(connections, "sessionB");

        // Two independent connections for the same account (e.g. two browser tabs, or a stale connection
        // the server hasn't yet noticed is dead) both select the same character.
        Assert.Null(connections.SetActiveCharacter(ciA, 42));
        var previous = connections.SetActiveCharacter(ciB, 42);

        // B won the route; A was handed back as the superseded owner.
        Assert.Same(ciA, previous);
        Assert.True(connections.IsSuperseded(ciA));
        Assert.False(connections.IsSuperseded(ciB));
        Assert.True(connections.TryGetByCharacterId(42, out var routedTo));
        Assert.Same(ciB, routedTo);

        // A eventually disconnects, long after B took over. This must only ever tear down A's own, already-superseded entries.
        var aWasOwner = connections.UnregisterSocket(socketA, ciA);

        Assert.False(aWasOwner); // the caller must leave the actor alone: B owns it
        Assert.True(connections.TryGetByCharacterId(42, out routedTo));
        Assert.Same(ciB, routedTo);
        Assert.True(connections.TryGetBySocket(socketB, out _));
        Assert.False(connections.TryGetBySocket(socketA, out _));
    }

    [Fact]
    public void UnregisterSocket_OfTheOwner_ClearsItsRoute_AndSaysItWasTheOwner()
    {
        var connections = NewManager();
        var (_, ci, socket) = Connect(connections, "s1");
        connections.SetActiveCharacter(ci, 7);

        var wasOwner = connections.UnregisterSocket(socket, ci);

        Assert.True(wasOwner);
        Assert.False(connections.TryGetByCharacterId(7, out _)); // no route: the character is now absent from the table, as an orphan is
        Assert.False(connections.TryGetBySocket(socket, out _));
    }

    [Fact]
    public async Task Close_UsesTheHandshake_AndAbortsASocketThatNeverAnswers()
    {
        var connections = NewManager(closeTimeout: TimeSpan.FromMilliseconds(50));
        var (_, _, polite) = Connect(connections, "polite");
        var (_, _, halfOpen) = Connect(connections, "half-open", closeNeverCompletes: true);

        await connections.CloseAsync(polite, WebSocketCloseStatus.NormalClosure, "closing");
        await connections.CloseAsync(halfOpen, WebSocketCloseStatus.NormalClosure, "closing"); // returns instead of hanging

        Assert.Equal(1, polite.CloseCalls);
        Assert.False(polite.Aborted);
        Assert.Equal(1, halfOpen.CloseCalls);
        Assert.True(halfOpen.Aborted);
    }

    [Fact]
    public void UnregisterSocket_OfAConnectionWithNoCharacterSelected_IsNotAnOwner()
    {
        var connections = NewManager();
        var (_, ci, socket) = Connect(connections, "lobby");

        Assert.False(connections.UnregisterSocket(socket, ci));
        Assert.False(connections.TryGetBySocket(socket, out _));
    }

    [Fact]
    public void Reconnect_WithTheSameSessionId_OldSocketsLateCleanup_NeverRemovesTheNewConnection()
    {
        // The Godot client re-uses its sessionId when it auto-reconnects (a new one is minted only on REST login), so the new
        // socket registers under the very same session id while the old socket's handler is still unwinding.
        var connections = NewManager();
        var (_, oldCi, oldSocket) = Connect(connections, "shared-session");
        connections.SetActiveCharacter(oldCi, 42);

        var (_, newCi, newSocket) = Connect(connections, "shared-session");

        // Case 1: the old socket's cleanup runs BEFORE the new connection selected the character. It was the owner, so it
        // releases the route and reports so (the caller then detaches the actor: orphaned or removed) — but the NEW
        // connection stays registered: nothing is keyed by session id.
        var oldWasOwner = connections.UnregisterSocket(oldSocket, oldCi);
        Assert.True(oldWasOwner);
        Assert.False(connections.TryGetByCharacterId(42, out _));
        Assert.True(connections.TryGetBySocket(newSocket, out var registered));
        Assert.Same(newCi, registered);

        // ...and the new connection then reclaims the character normally.
        Assert.Null(connections.SetActiveCharacter(newCi, 42));
        Assert.True(connections.TryGetByCharacterId(42, out var routed));
        Assert.Same(newCi, routed);
    }

    [Fact]
    public void Reconnect_WithTheSameSessionId_NewConnectionSelectsFirst_OldSocketsLateCleanupIsANoOp()
    {
        var connections = NewManager();
        var (_, oldCi, oldSocket) = Connect(connections, "shared-session");
        connections.SetActiveCharacter(oldCi, 42);
        var (_, newCi, newSocket) = Connect(connections, "shared-session");

        // Case 2 (the common one): the new connection selects the character while the old (possibly half-open) one is still
        // registered — a takeover — and only THEN does the old socket's cleanup run.
        var superseded = connections.SetActiveCharacter(newCi, 42);
        Assert.Same(oldCi, superseded);

        var oldWasOwner = connections.UnregisterSocket(oldSocket, oldCi);

        Assert.False(oldWasOwner);
        Assert.True(connections.TryGetByCharacterId(42, out var routed));
        Assert.Same(newCi, routed);
        Assert.True(connections.TryGetBySocket(newSocket, out _));
        Assert.False(connections.TryGetBySocket(oldSocket, out _));
    }

    [Fact]
    public void SetActiveCharacter_ReturnsThePreviousOwnerOnlyForADifferentConnection()
    {
        var connections = NewManager();
        var (_, a, _) = Connect(connections, "a");
        var (_, b, _) = Connect(connections, "b");

        Assert.Null(connections.SetActiveCharacter(a, 5));   // nobody had it (a fresh login, or an orphan being reclaimed)
        Assert.Null(connections.SetActiveCharacter(a, 5));   // the same connection selecting it again
        Assert.False(connections.IsSuperseded(a));

        Assert.Same(a, connections.SetActiveCharacter(b, 5)); // takeover
        Assert.True(connections.IsSuperseded(a));
        Assert.False(connections.IsSuperseded(b));
    }

    [Fact]
    public void IsSuperseded_IsDerivedFromTheRoute_SoItCannotDisagreeWithWhoOwnsTheCharacter()
    {
        var connections = NewManager();
        var (_, lobby, _) = Connect(connections, "lobby");
        var (_, a, socketA) = Connect(connections, "a");
        var (_, b, socketB) = Connect(connections, "b");

        Assert.False(connections.IsSuperseded(lobby)); // no character selected: nothing to lose

        connections.SetActiveCharacter(a, 5);
        Assert.False(connections.IsSuperseded(a));

        connections.SetActiveCharacter(b, 5);          // takeover
        Assert.True(connections.IsSuperseded(a));

        connections.UnregisterSocket(socketB, b);      // the new owner leaves; nobody is routed to character 5 any more...
        Assert.True(connections.IsSuperseded(a));      // ...and the old connection is still not its owner

        connections.UnregisterSocket(socketA, a);
        Assert.False(connections.ReleaseCharacter(a)); // released, it is simply a connection with no character again
        Assert.False(connections.IsSuperseded(a));
    }

    [Fact]
    public void ReleaseCharacter_DropsTheRouteOnlyIfThisConnectionStillOwnsIt()
    {
        var connections = NewManager();
        var (_, a, _) = Connect(connections, "a");
        var (_, b, _) = Connect(connections, "b");
        connections.SetActiveCharacter(a, 5);

        Assert.True(connections.ReleaseCharacter(a));
        Assert.Equal(0, a.CharacterId);
        Assert.False(connections.TryGetByCharacterId(5, out _));
        Assert.False(connections.ReleaseCharacter(a)); // nothing left to release

        // Taken over meanwhile: releasing is a no-op for the loser and must not disturb the winner.
        connections.SetActiveCharacter(a, 6);
        connections.SetActiveCharacter(b, 6);
        Assert.False(connections.ReleaseCharacter(a));
        Assert.True(connections.TryGetByCharacterId(6, out var routed));
        Assert.Same(b, routed);
    }

    [Fact]
    public async Task NotifyReplaced_ForADifferentSession_SendsSessionReplaced_ThenClosesTheSupersededConnection()
    {
        var connections = NewManager();
        var (_, a, socketA) = Connect(connections, "session-a");
        var (_, b, _) = Connect(connections, "session-b"); // a second device / login

        await connections.NotifyReplacedAsync(a, b);

        var sent = Assert.Single(socketA.Sent);
        using var doc = JsonDocument.Parse(sent);
        Assert.Equal("SessionReplaced", doc.RootElement.GetProperty("type").GetString());
        Assert.False(string.IsNullOrWhiteSpace(doc.RootElement.GetProperty("payload").GetProperty("reason").GetString()));
        Assert.Equal(1, socketA.CloseCalls);
        Assert.Equal(WebSocketCloseStatus.PolicyViolation, socketA.LastCloseStatus);
        Assert.False(socketA.Aborted);
    }

    [Fact]
    public async Task NotifyReplaced_ForTheSameSessionId_ClosesTheOldSocket_ButSendsNoSessionReplaced()
    {
        // The same client reconnecting with its re-used session id: the old socket is its own abandoned one. It is closed, but a
        // "replaced" notice there could make a client that still listens to it stop auto-reconnecting.
        var connections = NewManager();
        var (_, oldCi, oldSocket) = Connect(connections, "shared-session");
        var (_, newCi, newSocket) = Connect(connections, "shared-session");

        await connections.NotifyReplacedAsync(oldCi, newCi);

        Assert.Empty(oldSocket.Sent);
        Assert.Equal(1, oldSocket.CloseCalls);
        Assert.Equal(WebSocketCloseStatus.PolicyViolation, oldSocket.LastCloseStatus);
        Assert.False(oldSocket.Aborted);
        Assert.Empty(newSocket.Sent);
        Assert.Equal(0, newSocket.CloseCalls);
    }

    [Fact]
    public async Task NotifyReplaced_AbortsAHalfOpenConnection_ThatNeverAnswersTheCloseHandshake()
    {
        var connections = NewManager(closeTimeout: TimeSpan.FromMilliseconds(50));
        var (_, a, socketA) = Connect(connections, "session-a", closeNeverCompletes: true);
        var (_, b, _) = Connect(connections, "session-b");

        await connections.NotifyReplacedAsync(a, b); // returns (does not hang) once the bounded close gives up

        Assert.True(socketA.Aborted); // abort is also what unblocks the half-open connection's receive loop so its cleanup can run
        Assert.Single(socketA.Sent);
    }

    [Fact]
    public async Task NotifyReplaced_AbortsAHalfOpenConnectionOfTheSameSession_Too()
    {
        var connections = NewManager(closeTimeout: TimeSpan.FromMilliseconds(50));
        var (_, oldCi, oldSocket) = Connect(connections, "shared-session", closeNeverCompletes: true);
        var (_, newCi, _) = Connect(connections, "shared-session");

        await connections.NotifyReplacedAsync(oldCi, newCi);

        Assert.True(oldSocket.Aborted);
        Assert.Empty(oldSocket.Sent);
    }

    [Fact]
    public async Task SendToCharacter_WithNoRoute_IsASilentNoOp_AsForAnOrphanedActor()
    {
        var connections = NewManager();
        var (_, ci, socket) = Connect(connections, "a");
        connections.SetActiveCharacter(ci, 9);
        connections.UnregisterSocket(socket, ci);

        await connections.SendToCharacterJsonAsync(9, new { type = "X" }); // no route: nobody to send to, no exception

        Assert.Empty(socket.Sent);
    }

    [Fact]
    public void SessionReplacedPacket_HasTheDocumentedShape()
    {
        Assert.Equal("""{"type":"SessionReplaced","payload":{"reason":"character taken over by another connection"}}""",
            JsonSerializer.Serialize(PacketFactory.BuildSessionReplacedPacket("character taken over by another connection")));
    }
}
