using NetTopologySuite.Geometries;

/// <summary>
/// Thin DI wrapper around a map's <see cref="NavMesh"/> (see <see cref="MapData"/>), mirroring
/// <see cref="MapCollisionService"/>'s role: <see cref="MovementController"/> depends on this injectable
/// service instead of reaching for <see cref="MapData"/> statics directly. Every query takes the target
/// map id explicitly, same as <see cref="MapCollisionService"/> — the server hosts several maps at once.
/// </summary>
public class PathfindingService
{
    private static readonly GeometryFactory Factory = NetTopologySuite.NtsGeometryServices.Instance.CreateGeometryFactory();

    /// <summary>Shortest walkable route from <paramref name="start"/> to <paramref name="dest"/> on <paramref name="mapId"/>, or null if the map has no navmesh (not loaded, or the map failed to triangulate) or there's genuinely no route between the two points.</summary>
    public List<Position>? FindPath(string mapId, Position start, Position dest) => MapData.GetNavMesh(mapId)?.FindPath(start, dest);

    /// <summary>
    /// The route from <paramref name="start"/> toward <paramref name="destInsideZone"/>, truncated at the
    /// point it first crosses into <paramref name="zone"/> — for an NPC that should stop and start working
    /// as soon as it reaches its work zone rather than walking all the way to a fixed interior point. A
    /// single-point result means <paramref name="start"/> is already inside the zone (nothing to walk).
    /// Null under the same conditions as <see cref="FindPath"/>.
    /// </summary>
    public List<Position>? FindPathToZoneEdge(string mapId, Position start, Position destInsideZone, MapZone zone)
    {
        var path = FindPath(mapId, start, destInsideZone);
        return path == null ? null : ClipAtZoneEntry(path, zone.Geometry);
    }

    /// <summary>Walks <paramref name="path"/> leg by leg and truncates it at the first point it enters <paramref name="zone"/>, using NTS's own segment/boundary intersection rather than hand-rolling a line-clip. Returns the untouched full path if it somehow never actually enters the zone (dest not really inside it).</summary>
    private static List<Position> ClipAtZoneEntry(List<Position> path, Geometry zone)
    {
        if (zone.Contains(ToPoint(path[0])))
            return new List<Position> { path[0] };

        var clipped = new List<Position> { path[0] };
        for (var i = 0; i < path.Count - 1; i++)
        {
            var from = path[i];
            var to = path[i + 1];
            if (!zone.Contains(ToPoint(to)))
            {
                clipped.Add(to);
                continue;
            }

            var segment = Factory.CreateLineString([ToCoordinate(from), ToCoordinate(to)]);
            clipped.Add(NearestEntryPoint(segment, zone.Boundary, from) ?? to);
            return clipped;
        }
        return clipped; // dest never actually entered the zone — return the full path rather than crash over it
    }

    /// <summary>The point where <paramref name="segment"/> crosses <paramref name="boundary"/> nearest to <paramref name="from"/> (there can be more than one, e.g. a concave zone) — null if the geometries somehow don't actually intersect (shouldn't happen given the caller already checked one endpoint is inside and the other outside).</summary>
    private static Position? NearestEntryPoint(LineString segment, Geometry boundary, Position from)
    {
        var intersection = segment.Intersection(boundary);
        if (intersection.IsEmpty) return null;

        Coordinate best = null;
        var bestDist = double.MaxValue;
        foreach (var c in intersection.Coordinates)
        {
            var dx = c.X - from.X;
            var dy = c.Y - from.Y;
            var dist = dx * dx + dy * dy;
            if (dist < bestDist) { bestDist = dist; best = c; }
        }
        return best == null ? null : new Position((int)Math.Round(best.X), (int)Math.Round(best.Y), from.Z);
    }

    private static Coordinate ToCoordinate(Position p) => new(p.X, p.Y);
    private static Point ToPoint(Position p) => Factory.CreatePoint(ToCoordinate(p));
}
