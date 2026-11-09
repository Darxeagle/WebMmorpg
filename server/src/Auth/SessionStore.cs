using System.Collections.Concurrent;

public class SessionInfo
{
    public int AccountId { get; set; }
    public long ExpiresAt { get; set; }
}

/// <summary>
/// In-memory session store. Sessions don't survive a server restart — that's fine, every
/// client reconnects (WS and REST) anyway, and simply logs in again to get a fresh sessionId.
/// TTL is enforced lazily on read since there's no external store doing it for us.
/// </summary>
public class SessionStore
{
    private readonly ConcurrentDictionary<string, SessionInfo> _sessions = new();

    public Task StoreSessionAsync(string sessionId, SessionInfo info, TimeSpan ttl)
    {
        info.ExpiresAt = DateTimeOffset.UtcNow.Add(ttl).ToUnixTimeMilliseconds();
        _sessions[sessionId] = info;
        return Task.CompletedTask;
    }

    public Task<SessionInfo> GetSessionAsync(string sessionId)
    {
        if (sessionId == null || !_sessions.TryGetValue(sessionId, out var info))
            return Task.FromResult<SessionInfo>(null);

        if (info.ExpiresAt < DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
        {
            _sessions.TryRemove(sessionId, out _);
            return Task.FromResult<SessionInfo>(null);
        }

        return Task.FromResult(info);
    }

    public Task InvalidateSessionAsync(string sessionId)
    {
        _sessions.TryRemove(sessionId, out _);
        return Task.CompletedTask;
    }
}
