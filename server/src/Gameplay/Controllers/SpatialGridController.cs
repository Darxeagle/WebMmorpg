using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;

public class SpatialGridOptions
{
    /// <summary>World units per grid cell.</summary>
    public int CellSize { get; set; } = 200;

    /// <summary>
    /// Visibility radius in cells (square).
    /// A receiver gets the event if its cell differs by at most this many cells
    /// in both X and Y from the sender's cell.
    /// </summary>
    public int ViewRadiusCells { get; set; } = 3;
}

/// <summary>
/// Thread-safe 2-D spatial grid: tracks which entity (player or NPC) is in which cell and answers
/// "who's nearby" queries by id. Gameplay-owned — movement, visibility, and NPC aggro/wander all key
/// off this; the network layer only reads it (radius, nearby ids) to decide who to send packets to.
/// <see cref="Update"/> also raises visibility changes (<see cref="ActorBecameVisible"/>/
/// <see cref="ActorBecameHidden"/>) for the moved entity in one synchronous pass — snapshotting who was
/// nearby *before* the cell bookkeeping mutates, so the before/after diff is correct.
/// </summary>
public class SpatialGridController
{
    private readonly SpatialGridOptions _opts;
    private readonly GameEventBus _events;

    // (mapId, cellX, cellY) -> entities in that cell, keyed by entity id. A ConcurrentBag was used here
    // originally, but ConcurrentBag.TryTake removes an *arbitrary* item, not a specific one — with
    // several entities sharing a cell, removing/moving one could evict a *different* entity's bag
    // entry instead, leaving the real target behind as a stale duplicate next time it's re-added
    // elsewhere (surfaces later as a duplicate-id crash in ToDictionary below). Keying by id makes
    // removal exact and makes a same-id duplicate structurally impossible. The mapId is part of the
    // cell key (not a separate dimension) so that moving an entity to a different map is structurally
    // "moved to a different cell" — the before/after nearby-diff below then naturally despawns the old
    // map's neighbors and spawns the new map's, with no separate multi-map resync path needed.
    private readonly ConcurrentDictionary<(string, int, int), ConcurrentDictionary<int, IEntity>> _cells = new();
    // entityId -> current cell
    private readonly ConcurrentDictionary<int, (string, int, int)> _positions = new();

    public SpatialGridController(SpatialGridOptions opts, GameEventBus events)
    {
        _opts = opts;
        _events = events;
    }

    private (string mapId, int cx, int cy) ToCell(string mapId, Position pos) =>
        (mapId,
         Math.DivRem(pos.X, _opts.CellSize, out _),
         Math.DivRem(pos.Y, _opts.CellSize, out _));

    /// <summary>Moves <paramref name="entity"/> to the cell containing <paramref name="pos"/> (on <paramref name="entity"/>'s own <see cref="IEntity.MapId"/>) and raises visibility events for whoever newly entered/left its view square as a result.</summary>
    public void Update(IEntity entity, Position pos)
    {
        var newCell = ToCell(entity.MapId, pos);
        var hadOldCell = _positions.TryGetValue(entity.Id, out var oldCell);
        if (hadOldCell && oldCell == newCell) return;

        // Snapshot "who was nearby" before mutating cell bookkeeping below.
        var oldNearby = (hadOldCell ? GetNearbyEntitiesByCell(oldCell) : Enumerable.Empty<IEntity>())
            .Where(e => e.Id != entity.Id).ToDictionary(e => e.Id);

        MoveCell(entity, oldCell, hadOldCell, newCell);

        var newNearby = GetNearbyEntitiesByCell(newCell).Where(e => e.Id != entity.Id).ToDictionary(e => e.Id);

        foreach (var other in newNearby.Values.Where(o => !oldNearby.ContainsKey(o.Id)))
        {
            _events.Publish(new ActorBecameVisible(other, entity));
            _events.Publish(new ActorBecameVisible(entity, other));
        }

        foreach (var other in oldNearby.Values.Where(o => !newNearby.ContainsKey(o.Id)))
        {
            _events.Publish(new ActorBecameHidden(other, entity));
            _events.Publish(new ActorBecameHidden(entity, other));
        }
    }

    /// <summary>
    /// Raises <see cref="ActorBecameVisible"/> once more for everything currently in <paramref name="viewer"/>'s view
    /// square, viewer-side only — what <see cref="Update"/> raised when the viewer first entered the grid, replayed for
    /// a viewer that did not move but got a NEW connection (an orphaned actor being re-attached — see
    /// <see cref="PlayerController.Attach"/>): everything the world told its previous connection is gone with it, and
    /// the cell-diff in <see cref="Update"/> would never fire again for an actor standing still. No-op for an entity
    /// that is not in the grid.
    /// </summary>
    public void RepublishVisibility(IEntity viewer)
    {
        if (!_positions.TryGetValue(viewer.Id, out var cell)) return;
        foreach (var other in GetNearbyEntitiesByCell(cell).Where(e => e.Id != viewer.Id).ToList())
            _events.Publish(new ActorBecameVisible(viewer, other));
    }

    private void MoveCell(IEntity entity, (string, int, int) oldCell, bool hadOldCell, (string, int, int) newCell)
    {
        if (hadOldCell && _cells.TryGetValue(oldCell, out var prevSet))
            prevSet.TryRemove(entity.Id, out _);

        var set = _cells.GetOrAdd(newCell, _ => new ConcurrentDictionary<int, IEntity>());
        set[entity.Id] = entity;
        _positions[entity.Id] = newCell;
    }

    public void Remove(IEntity entity)
    {
        if (_positions.TryRemove(entity.Id, out var cell) &&
            _cells.TryGetValue(cell, out var set))
        {
            set.TryRemove(entity.Id, out _);
        }
    }

    /// <summary>Returns the ids of all entities within a square of radius <see cref="SpatialGridOptions.ViewRadiusCells"/> centred on the cell containing <paramref name="pos"/> on <paramref name="mapId"/>.</summary>
    public IEnumerable<IEntity> GetNearby(string mapId, Position pos) => GetNearbyEntitiesByCell(ToCell(mapId, pos));

    /// <summary>Yields the live entities within view radius of <paramref name="cell"/>.</summary>
    private IEnumerable<IEntity> GetNearbyEntitiesByCell((string mapId, int cx, int cy) cell)
    {
        int r = _opts.ViewRadiusCells;

        for (int dx = -r; dx <= r; dx++)
        for (int dy = -r; dy <= r; dy++)
        {
            if (_cells.TryGetValue((cell.mapId, cell.cx + dx, cell.cy + dy), out var set))
                foreach (var entity in set.Values)
                    yield return entity;
        }
    }
}
