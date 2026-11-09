using System;
using System.Collections.Generic;

/// <summary>
/// Tick-indexed replacement for the old wall-clock <c>SimpleScheduler</c>: schedules a callback to fire
/// once the world reaches a given tick (see <see cref="TickClock"/>/<see cref="TickMath"/>) instead of
/// a wall-clock millisecond deadline. Every caller reaches this only through <see cref="GameLoop"/> (the
/// tick thread in production, inline in test mode), so there's no concurrent access to guard against —
/// plain collections suffice, unlike the old scheduler's <c>ConcurrentDictionary</c>.
/// </summary>
public class TickScheduler
{
    private readonly SortedSet<(long Tick, Guid Id)> _due = new();
    private readonly Dictionary<Guid, (long Tick, Action Action)> _entries = new();

    public Guid Schedule(long targetTick, Action action)
    {
        var id = Guid.NewGuid();
        _entries[id] = (targetTick, action);
        _due.Add((targetTick, id));
        return id;
    }

    public bool Cancel(Guid id)
    {
        if (!_entries.Remove(id, out var entry)) return false;
        _due.Remove((entry.Tick, id));
        return true;
    }

    /// <summary>Fires (and removes) every entry due at or before <paramref name="currentTick"/>, in tick then id order.</summary>
    public void FireDue(long currentTick)
    {
        while (_due.Count > 0)
        {
            var next = _due.Min;
            if (next.Tick > currentTick) break;

            _due.Remove(next);
            if (_entries.Remove(next.Id, out var entry))
                entry.Action();
        }
    }
}
