using System;
using System.IO;
using Xunit;

/// <summary>
/// Same "wrong end of the obstacle" family of regressions as <see cref="NavMeshFenceTests"/> and
/// <see cref="NavMeshSmallObstacleTests"/>, but with a ROTATED house-sized obstacle: the synthetic obstacles in
/// those two are axis-aligned, while every house of a built map is a rotated rect (with navmesh clearance padding
/// baked in via a miter join, see tools/map-editor/src/navmesh/bakeNavMesh.js), which they do not exercise. The
/// obstacle here is a synthetic copy of such a house (a 48.81x45.45 rect rotated -62.28 degrees), so the test does
/// not depend on any real map's geometry. Uses its own map id so it cannot disturb the other tests'
/// assumption that "hearthfield" itself has no map loaded.
/// </summary>
[Collection("MapData tests")]
public class NavMeshRotatedHouseTests
{
    private const string MapId = "test_navmesh_rotated_house";

    public NavMeshRotatedHouseTests()
    {
        // 2000x2000 walkable square with a rotated house-sized hole. Hole corners (rectToPolygon of an obstacleRect
        // centered on (1117.40, 838.42), 48.81x45.45, rotated -62.28 degrees):
        // A(1085.93, 849.45), B(1108.63, 806.24), C(1148.87, 827.38), D(1126.16, 870.59).
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[
                 [[0,0],[2000,0],[2000,2000],[0,2000],[0,0]],
                 [[1085.93,849.45],[1108.63,806.24],[1148.87,827.38],[1126.16,870.59],[1085.93,849.45]]
               ]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private static PathfindingService MakePathfinding() => new();

    [Fact]
    public void FindPath_AroundTheRotatedHouse_StaysCloseToTheDirectDistance()
    {
        var pathfinding = MakePathfinding();

        // Both points sit close to the house — a wrong-corridor pick would swing most of the way around
        // it (tens of units of pure overhead on a ~49x45 footprint); the true shortest detour barely
        // exceeds the straight-line distance.
        var start = new Position(1054, 824, 0);
        var dest = new Position(1165, 883, 0);

        var path = pathfinding.FindPath(MapId, start, dest);
        Assert.NotNull(path);

        var length = 0.0;
        for (var i = 0; i < path!.Count - 1; i++)
        {
            var dx = path[i + 1].X - path[i].X;
            var dy = path[i + 1].Y - path[i].Y;
            length += Math.Sqrt(dx * dx + dy * dy);
        }
        var direct = Math.Sqrt(Math.Pow(dest.X - start.X, 2) + Math.Pow(dest.Y - start.Y, 2));

        // The near-side detour is a small fraction of the direct distance; routing around the wrong side
        // of the house would roughly double the total (running most of its ~49-unit width twice over).
        Assert.InRange(length, direct, direct * 1.3);
    }
}
