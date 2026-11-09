using System.Collections.Generic;

/// <summary>Tunable chat numbers, injected the same way <see cref="LootConfig"/> is.</summary>
public class ChatConfig
{
    public int MaxMessageLength { get; init; } = 200;

    /// <summary>Minimum time between one player's own consecutive messages — a flat per-sender cooldown (not a token bucket), same "simple tunable constant" treatment every other per-actor cooldown in this codebase gets (e.g. <see cref="SkillsController"/>'s per-skill cooldown).</summary>
    public long CooldownMs { get; init; } = 500;
}

/// <summary>
/// Gameplay-owned policy for proximity chat: validates and rate-limits a message, then publishes
/// <see cref="ChatMessageSent"/> for <see cref="GameEventBroadcaster"/> to deliver — only to players within
/// the spatial grid's view square of the sender at send time (<see cref="ConnectionManager.SendToNearbyJsonAsync"/>),
/// never a global channel. Same three-tier Config/Controller/Service shape as <see cref="LootController"/>/
/// <see cref="GatherController"/>. Doesn't touch the network layer or <see cref="EntityRegistry"/> itself —
/// resolving a character id to its live <see cref="PlayerActor"/> is <see cref="ChatService"/>'s job, same
/// split every other Controller/Service pair in this codebase keeps.
/// </summary>
public class ChatController
{
    private readonly GameEventBus _events;
    private readonly TickClock _clock;
    private readonly ChatConfig _config;

    // Per-sender next-allowed-tick — the same cooldown-by-tick shape SkillsController's own per-caster
    // cooldown tracking uses, keyed by PlayerActor.Id (== CharacterId) since a chat cooldown is per
    // character, not global across every player.
    private readonly Dictionary<int, long> _nextAllowedTick = new();

    public ChatController(GameEventBus events, TickClock clock, ChatConfig config)
    {
        _events = events;
        _clock = clock;
        _config = config;
    }

    /// <summary>Trims and length-clamps <paramref name="text"/>, then publishes <see cref="ChatMessageSent"/> — false (no-op, nothing published) for a blank/whitespace-only message or one still within this sender's own cooldown from their last message.</summary>
    public bool Send(PlayerActor sender, string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return false;
        if (_nextAllowedTick.TryGetValue(sender.Id, out var readyTick) && readyTick > _clock.CurrentTick) return false;

        var trimmed = text.Trim();
        if (trimmed.Length > _config.MaxMessageLength) trimmed = trimmed[.._config.MaxMessageLength];

        _nextAllowedTick[sender.Id] = _clock.CurrentTick + TickMath.ToTicks(_config.CooldownMs, _clock.TickLengthMs);
        _events.Publish(new ChatMessageSent(sender, trimmed));
        return true;
    }
}
