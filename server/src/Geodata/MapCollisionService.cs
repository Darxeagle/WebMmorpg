using NetTopologySuite.Geometries;
using NetTopologySuite.Operation.Distance;

/// <summary>
/// Movement collision + line-of-sight queries over a map's compiled geometry (see
/// <see cref="MapData"/>). DI singleton like <see cref="MovementController"/>/<see cref="CombatController"/>,
/// so those controllers depend on an injectable service rather than reaching for statics directly.
/// Every query takes the target map id explicitly (the caller's actor's own <see cref="IEntity.MapId"/>)
/// rather than caching one — the server hosts several maps at once. All the actual geometry work
/// (spatial indexing, point/segment-in-polygon-with-holes) is NetTopologySuite's — see MapData's doc
/// comment for why that beats hand-rolling it.
/// </summary>
public class MapCollisionService
{
    private static readonly GeometryFactory Factory = NetTopologySuite.NtsGeometryServices.Instance.CreateGeometryFactory();

    /// <summary>
    /// True if the straight segment start->dest lies fully within <paramref name="mapId"/>'s walkable
    /// area (already padded away from obstacles/edges at compile time — see compileMap.js). No map
    /// loaded (e.g. tests with no Data/config/maps) means unrestricted movement, not "everything blocked".
    /// </summary>
    public bool IsPathClear(string mapId, Position start, Position dest)
    {
        var walkable = MapData.GetWalkable(mapId);
        if (walkable == null) return true;
        return walkable.Contains(Segment(start, dest));
    }

    /// <summary>
    /// Clips <paramref name="dest"/> to the furthest point along start->dest that's still inside
    /// navigable space (slide-to-wall), rather than hard-rejecting the move. Binary-searches along
    /// the segment since walkable-area membership isn't cheap to invert analytically.
    /// </summary>
    public Position ClipToNavigable(string mapId, Position start, Position dest)
    {
        if (IsPathClear(mapId, start, dest)) return dest;

        var lo = 0.0; // last known-clear fraction
        var hi = 1.0; // first known-blocked fraction
        for (var iter = 0; iter < 12; iter++)
        {
            var mid = (lo + hi) / 2;
            var candidate = Lerp(start, dest, mid);
            if (IsPathClear(mapId, start, candidate)) lo = mid;
            else hi = mid;
        }
        var clipped = Lerp(start, dest, lo);

        // lo never left 0 because start itself doesn't pass IsPathClear — the strict Contains
        // check behind it treats a point sitting exactly on the walkable boundary as outside
        // (e.g. an actor that got clipped to a wall repeatedly and landed on the edge to the
        // last unit of rounding). Recover by sliding start to the nearest point that actually
        // reads as walkable, so the next move has somewhere valid to start from.
        if (clipped == start && !IsPathClear(mapId, start, start))
            return NearestWalkablePoint(mapId, start);

        return clipped;
    }

    /// <summary>
    /// Returns <paramref name="dest"/> unchanged if it's already walkable, otherwise the nearest walkable
    /// point to it. Callers must run every requested destination (e.g. a raw mouse click) through this
    /// before handing it to <see cref="PathfindingService.FindPath"/> — the navmesh's triangle lookup
    /// always resolves to *some* triangle even for a point inside an obstacle hole (nearest-triangle
    /// fallback), so an unclamped destination inside a wall gets faithfully pathed to, not rejected.
    /// Deliberately uses <c>Intersects</c> rather than <see cref="IsPathClear"/>'s strict degenerate-segment
    /// <c>Contains</c> check: a point sitting exactly on the walkable boundary (e.g. a map-corner home
    /// position) is a perfectly reachable destination, just not one whose zero-length segment is "contained"
    /// by NTS's stricter definition — only a point genuinely outside the walkable area (inside a hole) should
    /// get clamped here.
    /// </summary>
    public Position ClampToWalkable(string mapId, Position dest)
    {
        var walkable = MapData.GetWalkable(mapId);
        if (walkable == null) return dest;
        return walkable.Intersects(Factory.CreatePoint(new Coordinate(dest.X, dest.Y))) ? dest : NearestWalkablePoint(mapId, dest);
    }

    /// <summary>
    /// Nearest point to <paramref name="pos"/> that itself passes <see cref="IsPathClear"/> (i.e. sits
    /// in the walkable interior, not just on its boundary). Finds the closest boundary point via NTS
    /// distance, then probes an expanding ring of small offsets around it — cheaper and more robust
    /// than reasoning about which side of the boundary is "inward" (irrelevant near holes/corners).
    /// Falls back to <paramref name="pos"/> unchanged if nothing nearby clears (fully enclosed point).
    /// </summary>
    private Position NearestWalkablePoint(string mapId, Position pos)
    {
        var walkable = MapData.GetWalkable(mapId);
        // IsEmpty, not just null: a degenerate compiled map (e.g. a stale server.geojson whose "walkable"
        // layer baked to zero polygons — see BUGS.md's startup-crash entry) still loads as a real, non-null
        // IPreparedGeometry, just an empty one. NetTopologySuite's DistanceOp.NearestPoints throws a bare
        // NullReferenceException on an empty geometry instead of returning "no nearest point", which used
        // to take the whole server process down at startup. Same "nothing nearby clears" fallback the
        // method's own doc comment already promises for a fully-enclosed point — an empty walkable area is
        // just the total-enclosure case taken to its limit.
        if (walkable == null || walkable.Geometry.IsEmpty) return pos;

        var point = Factory.CreatePoint(new Coordinate(pos.X, pos.Y));
        var nearest = DistanceOp.NearestPoints(walkable.Geometry, point)[0];

        for (var radius = 1; radius <= 16; radius *= 2)
        {
            for (var i = 0; i < 16; i++)
            {
                var angle = 2 * Math.PI * i / 16;
                var candidate = new Position(
                    (int)Math.Round(nearest.X + radius * Math.Cos(angle)),
                    (int)Math.Round(nearest.Y + radius * Math.Sin(angle)),
                    pos.Z);
                if (IsPathClear(mapId, candidate, candidate)) return candidate;
            }
        }
        return pos;
    }

    /// <summary>
    /// True if no obstacle blocks the line of sight between a and b (ranged attacks/aggro checks).
    /// Uses the raw (unpadded) merged obstacle mesh, not the walkable area — unlike movement, LOS
    /// shouldn't be blocked just because a point sits within movement's clearance padding of a wall.
    /// </summary>
    public bool HasLineOfSight(string mapId, Position a, Position b)
    {
        var obstacles = MapData.GetObstacles(mapId);
        if (obstacles == null) return true;
        return !obstacles.Intersects(Segment(a, b));
    }

    private static LineString Segment(Position a, Position b) =>
        Factory.CreateLineString([new Coordinate(a.X, a.Y), new Coordinate(b.X, b.Y)]);

    private static Position Lerp(Position a, Position b, double t) =>
        new((int)(a.X + (b.X - a.X) * t), (int)(a.Y + (b.Y - a.Y) * t), a.Z);
}
