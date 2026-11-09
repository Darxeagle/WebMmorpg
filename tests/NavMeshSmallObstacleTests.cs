using System.IO;
using Xunit;

/// <summary>
/// Same "wrong end of the obstacle" regression as <see cref="NavMeshFenceTests"/>, but at the scale of
/// a small building footprint (~60x50, matching the town houses added alongside the "House" obstacle
/// kind) rather than a map-spanning fence — the triangulation around a small obstacle has far fewer
/// candidate triangles, so a corridor-selection bug that a large fence masks (or that only shows up
/// statistically) can be more pronounced here.
/// </summary>
[Collection("MapData tests")]
public class NavMeshSmallObstacleTests
{
    private const string MapId = "test_navmesh_small_obstacle";

    public NavMeshSmallObstacleTests()
    {
        // 400x400 walkable square with a 60x50 obstacle near its center (x:170..230, y:175..225).
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[
                 [[0,0],[400,0],[400,400],[0,400],[0,0]],
                 [[170,175],[170,225],[230,225],[230,175],[170,175]]
               ]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private static PathfindingService MakePathfinding() => new();

    [Fact]
    public void FindPath_NearOneEndOfASmallObstacle_RoutesAroundTheNearEndNotTheFarEnd()
    {
        var pathfinding = MakePathfinding();

        // Both points sit close to the obstacle's left edge (x=170) — the near-end (left) detour costs
        // roughly 2*(180-170) + the direct 100 vertical run. The far-end (right) detour, around x=230,
        // costs roughly 2*(230-180) more — clearly longer, but only by ~1.7x at this small scale, unlike
        // the 8x gap in NavMeshFenceTests, which is the point: this has to catch a subtler bias too.
        var start = new Position(180, 150, 0);
        var dest = new Position(180, 250, 0);

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);

        var length = 0.0;
        for (var i = 0; i < path!.Count - 1; i++)
        {
            var dx = path[i + 1].X - path[i].X;
            var dy = path[i + 1].Y - path[i].Y;
            length += System.Math.Sqrt(dx * dx + dy * dy);
        }

        // Near-end detour is ~120; far-end would be ~200+. Draw the line well below the far-end cost.
        Assert.InRange(length, 100, 160);

        foreach (var p in path)
            Assert.True(p.X < 200, $"waypoint {p} strayed toward the far (right) end of the obstacle");
    }
}
