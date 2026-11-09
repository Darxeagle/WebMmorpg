using System.IO;
using Xunit;

/// <summary>
/// Regression coverage for a reported bug: routing around a long, thin obstacle ("fence") sometimes
/// went around the far end instead of the much shorter near end. <see cref="NavMeshTests"/>'s square
/// hole is wide relative to its detour distance and, being symmetric, can't catch a corridor-selection
/// bias toward one end over the other — this map is deliberately long and thin, with start/dest placed
/// close to one end only, so a wrong-end detour shows up as a path several times longer than expected.
/// </summary>
[Collection("MapData tests")]
public class NavMeshFenceTests
{
    private const string MapId = "test_navmesh_long_fence";

    public NavMeshFenceTests()
    {
        // 1000x1000 walkable square with an 800x40 fence across the middle (x:100..900, y:480..520),
        // leaving a 100-unit gap at each end (x<100 and x>900).
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[
                 [[0,0],[1000,0],[1000,1000],[0,1000],[0,0]],
                 [[100,480],[100,520],[900,520],[900,480],[100,480]]
               ]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private static PathfindingService MakePathfinding() => new();

    [Fact]
    public void FindPath_NearOneEndOfALongFence_RoutesAroundTheNearEndNotTheFarEnd()
    {
        var pathfinding = MakePathfinding();

        // Both points sit near the fence's left end (x=100) — the near-end detour costs roughly
        // 2*(150-100) plus the direct 200 vertical run, i.e. a few hundred units. Going around the far
        // (right) end instead means walking almost the fence's full 800-unit length twice over.
        var start = new Position(150, 400, 0);
        var dest = new Position(150, 600, 0);

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);

        var length = 0.0;
        for (var i = 0; i < path!.Count - 1; i++)
        {
            var dx = path[i + 1].X - path[i].X;
            var dy = path[i + 1].Y - path[i].Y;
            length += System.Math.Sqrt(dx * dx + dy * dy);
        }

        // The true shortest near-end detour is well under 500; a far-end detour would be >1600.
        Assert.InRange(length, 200, 500);

        // Every waypoint should stay left of the fence's far end — a near-end route never needs to
        // cross x=500 (the fence's midpoint), let alone approach its right end at x=900.
        foreach (var p in path)
            Assert.True(p.X < 500, $"waypoint {p} strayed toward the far end of the fence");
    }
}
