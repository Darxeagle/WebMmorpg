using System;
using System.Collections.Concurrent;
using System.Collections.Generic;

/// <summary>Marker for domain events published by the gameplay core.</summary>
public interface IGameEvent { }

/// <summary>
/// In-process pub/sub bus decoupling gameplay (movement/combat/NPC AI) from whatever consumes its
/// state changes. Gameplay code publishes plain data events here and never references the network
/// layer directly. Fully synchronous — a subscriber that needs to do real async work (network I/O,
/// DB writes) fires it off itself (e.g. <c>_ = SomeAsyncMethod()</c>) rather than the bus awaiting it,
/// so one slow/failing subscriber can never block another or block the publisher.
/// </summary>
public class GameEventBus
{
    private readonly ConcurrentDictionary<Type, List<Action<IGameEvent>>> _handlers = new();

    public void Subscribe<TEvent>(Action<TEvent> handler) where TEvent : IGameEvent
    {
        var list = _handlers.GetOrAdd(typeof(TEvent), _ => new List<Action<IGameEvent>>());
        lock (list) list.Add(evt => handler((TEvent)evt));
    }

    public void Publish(IGameEvent evt)
    {
        if (!_handlers.TryGetValue(evt.GetType(), out var list)) return;

        Action<IGameEvent>[] snapshot;
        lock (list) snapshot = list.ToArray();

        foreach (var handler in snapshot)
            handler(evt);
    }
}
