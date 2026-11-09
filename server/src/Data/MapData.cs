using System.Linq;
using NetTopologySuite.Features;
using NetTopologySuite.Geometries;
using NetTopologySuite.Geometries.Prepared;
using NetTopologySuite.IO;

/// <summary>Static definition of an authored zone (e.g. Town Plaza, kind "Spawn") — <see cref="Geometry"/> is a plain, unprepared polygon since zones are only ever queried a handful of times at startup, not on any hot path.</summary>
public record MapZone(string Name, string Kind, Geometry Geometry)
{
    /// <summary>Whether <paramref name="pos"/> lies inside the zone's polygon.</summary>
    public bool Contains(Position pos) => Geometry.Contains(Geometry.Factory.CreatePoint(new Coordinate(pos.X, pos.Y)));
}

/// <summary>Static definition of an authored single-location marker (e.g. an NPC's home, kind "Home") — placed via the map editor's Point tool.</summary>
public record MapPoint(string Name, string Kind, Position Position);

/// <summary>
/// Static loader for world maps, mirroring <see cref="GameData"/>'s role for items/npcs/equipment:
/// <see cref="Load"/> reads every compiled map GeoJSON once at startup (see <c>Program.cs</c>) —
/// the runtime-ready artifact the map editor's "Compile" button produces (see
/// tools/map-editor/src/navmesh/compileMap.js), not the human-editable map JSON. Walkable/obstacle
/// geometry is kept as <see cref="IPreparedGeometry"/> (NetTopologySuite), which indexes its own
/// segments internally, so <see cref="MapCollisionService"/>'s repeated Contains/Intersects queries
/// against a single large, complex map stay cheap without any hand-rolled spatial index. Zones/points
/// are plain (unprepared) — they're only ever read a handful of times at spawn-table setup, not a hot path.
/// Maps live under shared/maps/&lt;mapId&gt;/ (outside server/src — the same source feeds the editor
/// and the client-facing compile too), one subfolder per map, each containing that map's editable
/// JSON plus its compiled *.server.geojson; <see cref="Load"/> searches recursively and only looks
/// at the *.server.geojson files, except anything under shared/maps/archive/ — retired locations kept
/// on disk but deliberately never loaded.
/// </summary>
public static class MapData
{
    private sealed class MapEntry
    {
        public string Name = null!;
        public IPreparedGeometry Walkable = null!;
        public IPreparedGeometry Obstacles = null!;
        public NavMesh? NavMesh;
        public List<MapZone> Zones = new();
        public List<MapPoint> Points = new();
    }

    private static readonly GeoJsonReader Reader = new();
    private static readonly GeometryFactory Factory = NetTopologySuite.NtsGeometryServices.Instance.CreateGeometryFactory();
    private static Dictionary<string, MapEntry> _maps = new();

    public static void Load(string mapsDir)
    {
        var maps = new Dictionary<string, MapEntry>();

        if (Directory.Exists(mapsDir))
        {
            foreach (var file in Directory.GetFiles(mapsDir, "*.server.geojson", SearchOption.AllDirectories))
            {
                // shared/maps/archive/<mapId>/ holds retired locations (moved there instead of deleted, so
                // the content survives if it's ever brought back) — skip so they never load.
                var relative = Path.GetRelativePath(mapsDir, file);
                var firstSegment = relative.Split(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)[0];
                if (string.Equals(firstSegment, "archive", StringComparison.OrdinalIgnoreCase)) continue;

                var fc = Reader.Read<FeatureCollection>(File.ReadAllText(file));

                Geometry? walkable = null;
                Geometry? obstacles = null;
                var zones = new List<MapZone>();
                var points = new List<MapPoint>();
                var mapId = Path.GetFileName(file).Replace(".server.geojson", "", StringComparison.OrdinalIgnoreCase);
                var name = mapId;

                foreach (var feature in fc)
                {
                    var layer = feature.Attributes?.Exists("layer") == true ? feature.Attributes["layer"] as string : null;
                    switch (layer)
                    {
                        case "walkable": walkable = feature.Geometry; break;
                        case "obstacles": obstacles = feature.Geometry; break;
                        case "zone":
                            var zoneName = feature.Attributes?.Exists("name") == true ? feature.Attributes["name"] as string : null;
                            var zoneKind = feature.Attributes?.Exists("kind") == true ? feature.Attributes["kind"] as string : null;
                            if (zoneName != null) zones.Add(new MapZone(zoneName, zoneKind ?? "", feature.Geometry));
                            break;
                        case "point":
                            var pointName = feature.Attributes?.Exists("name") == true ? feature.Attributes["name"] as string : null;
                            var pointKind = feature.Attributes?.Exists("kind") == true ? feature.Attributes["kind"] as string : null;
                            if (pointName != null && feature.Geometry is Point p)
                                points.Add(new MapPoint(pointName, pointKind ?? "", new Position((int)Math.Round(p.X), (int)Math.Round(p.Y), 0)));
                            break;
                        case "meta":
                            if (feature.Attributes?.Exists("mapId") == true && feature.Attributes["mapId"] is string id)
                                mapId = id;
                            if (feature.Attributes?.Exists("name") == true && feature.Attributes["name"] is string metaName)
                                name = metaName;
                            break;
                    }
                }

                if (walkable == null) continue; // not a valid compiled map — skip rather than crash startup over one bad file

                NavMesh? navMesh = null;
                try
                {
                    navMesh = new NavMesh(walkable);
                }
                catch (Exception)
                {
                    // Degenerate/unwalkable-area geometry (e.g. an empty map) shouldn't take the server
                    // down at startup — pathfinding just falls back to MovementController's existing
                    // clip-to-wall behavior for this map, same as if no navmesh existed at all.
                }

                maps[mapId] = new MapEntry
                {
                    Name = name,
                    Walkable = PreparedGeometryFactory.Prepare(walkable),
                    Obstacles = PreparedGeometryFactory.Prepare(obstacles ?? walkable.Factory.CreateMultiPolygon()),
                    NavMesh = navMesh,
                    Zones = zones,
                    Points = points,
                };
            }
        }

        _maps = maps;
    }

    public static bool HasMap(string mapId) => _maps.ContainsKey(mapId);

    public static IPreparedGeometry? GetWalkable(string mapId) => _maps.TryGetValue(mapId, out var e) ? e.Walkable : null;
    /// <summary>True if <paramref name="pos"/> lies on the map's walkable ground, or if the map is not loaded (no map means unrestricted, as in <see cref="MapCollisionService"/>).</summary>
    public static bool IsWalkable(string mapId, Position pos)
    {
        var walkable = GetWalkable(mapId);
        if (walkable == null || walkable.Geometry.IsEmpty) return true;
        return walkable.Intersects(walkable.Geometry.Factory.CreatePoint(new Coordinate(pos.X, pos.Y)));
    }

    public static IPreparedGeometry? GetObstacles(string mapId) => _maps.TryGetValue(mapId, out var e) ? e.Obstacles : null;
    public static NavMesh? GetNavMesh(string mapId) => _maps.TryGetValue(mapId, out var e) ? e.NavMesh : null;

    /// <summary>The authored zone with this exact name (e.g. "Northern Forest"), or null if the map isn't loaded or has no such zone.</summary>
    public static MapZone? GetZoneByName(string mapId, string name) =>
        _maps.TryGetValue(mapId, out var e) ? e.Zones.FirstOrDefault(z => z.Name == name) : null;

    /// <summary>The authored point with this exact name (e.g. "Hunter Home"), or null if the map isn't loaded or has no such point.</summary>
    public static MapPoint? GetPointByName(string mapId, string name) =>
        _maps.TryGetValue(mapId, out var e) ? e.Points.FirstOrDefault(p => p.Name == name) : null;

    /// <summary>The map's authored "Spawn" point, or <paramref name="fallback"/> if the map is not loaded or has none: where a new, dead or stranded character is placed.</summary>
    public static Position GetSpawnPosition(string mapId, Position fallback) => GetPointByName(mapId, "Spawn")?.Position ?? fallback;

    /// <summary>Every authored point of the given <c>kind</c> on this map (e.g. every <c>"GateGuard"</c>-kind point) — the many-per-map counterpart to <see cref="GetPointByName"/>'s exact single-name lookup. Empty (not null) if the map isn't loaded or has none of that kind.</summary>
    public static IReadOnlyList<MapPoint> GetPointsByKind(string mapId, string kind) =>
        _maps.TryGetValue(mapId, out var e) ? e.Points.Where(p => p.Kind == kind).ToList() : Array.Empty<MapPoint>();

    /// <summary>
    /// A random point inside the named zone's polygon — rejection-samples the zone's bounding box
    /// (cheap and simple; zones are low-vertex authored shapes, not worth a smarter sampler) on the map's walkable ground and
    /// falls back to the zone's centroid if nothing landed inside after enough tries (e.g. an
    /// unusually thin/concave zone). Null only if the zone itself doesn't exist.
    /// </summary>
    public static Position? RandomPointInZone(string mapId, string zoneName)
    {
        var zone = GetZoneByName(mapId, zoneName);
        if (zone == null) return null;

        var geom = zone.Geometry;
        var env = geom.EnvelopeInternal;
        var walkable = GetWalkable(mapId) is { Geometry.IsEmpty: false } w ? w : null; // a big roaming zone may cover trees, rocks and water: only walkable ground counts
        for (var attempt = 0; attempt < 200; attempt++)
        {
            var x = env.MinX + Random.Shared.NextDouble() * env.Width;
            var y = env.MinY + Random.Shared.NextDouble() * env.Height;
            var point = Factory.CreatePoint(new Coordinate(x, y));
            if (geom.Contains(point) && (walkable == null || walkable.Intersects(point)))
                return new Position((int)Math.Round(x), (int)Math.Round(y), 0);
        }

        var c = geom.Centroid;
        return new Position((int)Math.Round(c.X), (int)Math.Round(c.Y), 0);
    }

    /// <summary>The named zone's centroid — a stable "center of the area" point (e.g. for an NPC's workplace, so it's roughly equidistant from anything scattered around the zone), as opposed to <see cref="RandomPointInZone"/>'s scattered sampling. Null only if the zone itself doesn't exist.</summary>
    public static Position? GetZoneCentroid(string mapId, string zoneName)
    {
        var zone = GetZoneByName(mapId, zoneName);
        if (zone == null) return null;
        var c = zone.Geometry.Centroid;
        return new Position((int)Math.Round(c.X), (int)Math.Round(c.Y), 0);
    }
}
