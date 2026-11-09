using System.IO;
using Xunit;

/// <summary>
/// Exercises <see cref="PathfindingService"/>/<see cref="NavMesh"/> against a synthetic map with a
/// single square obstacle in the middle — big enough to force a real detour, small enough that the
/// expected route is easy to reason about by hand. Uses a private map id, same isolation rationale as
/// <see cref="MapCollisionServiceTests"/> (<see cref="MapData"/> is a process-wide static).
/// </summary>
[Collection("MapData tests")]
public class NavMeshTests
{
    private const string MapId = "test_navmesh_square_with_hole";

    public NavMeshTests()
    {
        // 1000x1000 walkable square with a 400x400 obstacle carved out of its center (300..700).
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[
                 [[0,0],[1000,0],[1000,1000],[0,1000],[0,0]],
                 [[300,300],[300,700],[700,700],[700,300],[300,300]]
               ]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private static PathfindingService MakePathfinding() => new();

    [Fact]
    public void FindPath_SameTriangle_ReturnsDirectTwoPointPath()
    {
        var pathfinding = MakePathfinding();
        var start = new Position(10, 10, 0);
        var dest = new Position(20, 20, 0);

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);
        Assert.Equal(new List<Position> { start, dest }, path);
    }

    [Fact]
    public void FindPath_StraightLineBlockedByObstacle_RoutesAroundIt()
    {
        var pathfinding = MakePathfinding();
        var start = new Position(100, 500, 0); // west of the hole
        var dest = new Position(900, 500, 0);  // east of the hole — straight line cuts through it

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);
        Assert.Equal(start, path[0]);
        Assert.Equal(dest, path[^1]);
        // A path that actually detours has at least one corner between start and dest.
        Assert.True(path.Count > 2, "expected at least one corner waypoint routing around the obstacle");

        // No waypoint should land inside the carved-out hole.
        foreach (var p in path)
            Assert.False(p.X > 300 && p.X < 700 && p.Y > 300 && p.Y < 700, $"waypoint {p} lies inside the obstacle");

        // The route should be longer than the blocked straight line (800) but not wildly so — it only
        // needs to skirt one corner of a 400-unit-wide hole, not traverse the whole map.
        var length = 0.0;
        for (var i = 0; i < path.Count - 1; i++)
        {
            var dx = path[i + 1].X - path[i].X;
            var dy = path[i + 1].Y - path[i].Y;
            length += System.Math.Sqrt(dx * dx + dy * dy);
        }
        Assert.InRange(length, 800, 1200);
    }

    [Fact]
    public void FindPath_SymmetricDetours_ProduceEqualLengthRoutes()
    {
        var pathfinding = MakePathfinding();

        // Straight vertical crossing through the hole's center column, offset to either side by the same
        // amount — the shortest route around a symmetric square obstacle should cost the same either way.
        var pathA = pathfinding.FindPath(MapId, new Position(450, 100, 0), new Position(550, 900, 0));
        var pathB = pathfinding.FindPath(MapId, new Position(550, 100, 0), new Position(450, 900, 0));

        Assert.NotNull(pathA);
        Assert.NotNull(pathB);

        double Length(List<Position> path)
        {
            var len = 0.0;
            for (var i = 0; i < path.Count - 1; i++)
            {
                var dx = path[i + 1].X - path[i].X;
                var dy = path[i + 1].Y - path[i].Y;
                len += System.Math.Sqrt(dx * dx + dy * dy);
            }
            return len;
        }

        Assert.Equal(Length(pathA!), Length(pathB!), precision: 6);
    }

    [Fact]
    public void FindPath_NoNavMeshLoaded_ReturnsNull()
    {
        var pathfinding = new PathfindingService();

        var path = pathfinding.FindPath("no_such_map", new Position(0, 0, 0), new Position(10, 10, 0));

        Assert.Null(path);
    }

    // BUG (see BUGS.md "PathfindingService.FindPath splices a raw obstacle-interior start/dest straight
    // onto the corridor..."): Locate's nearest-triangle fallback finds *a* real, walkable triangle for an
    // off-mesh point, but FindPath/Funnel then use the caller's raw (unclamped) coordinate as the actual
    // path endpoint anyway — so the final (or first) leg is a straight line from a real navmesh corner
    // straight into the obstacle's interior, not a route that stays outside it. Callers are supposed to
    // run every destination through MapCollisionService.ClampToWalkable first (its own doc comment already
    // warns about this), but nothing stops a caller from skipping that, and PathfindingService.FindPath's
    // own doc comment makes no mention of this failure mode at all.
    [Fact(Skip = "BUG: FindPath doesn't clamp/reject an obstacle-interior dest — see BUGS.md")]
    public void FindPath_DestInsideTheObstacle_LastLegCutsStraightThroughItInsteadOfStayingOutside()
    {
        var pathfinding = MakePathfinding();
        var start = new Position(100, 100, 0); // far corner — forces a real multi-triangle corridor
        var dest = new Position(500, 500, 0);  // dead center of the 300..700 hole — genuinely unwalkable

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);
        // Expected: every leg of the route should stay outside the obstacle (mirroring
        // FindPath_StraightLineBlockedByObstacle_RoutesAroundIt's own "no waypoint inside the hole"
        // check) — a well-formed path can't have a *destination* the mesh itself calls unwalkable, so
        // either the path should be clamped to the obstacle's boundary or FindPath should reject it
        // outright. Actual: the returned path is (100,100) -> (300,300) -> (500,500) — its own final
        // corner (300,300) sits exactly on the hole's boundary, then jumps straight to the raw, unwalkable
        // dest at the hole's dead center, a segment that never leaves the obstacle's interior.
        for (var i = 0; i < path!.Count - 1; i++)
        {
            var midX = (path[i].X + path[i + 1].X) / 2.0;
            var midY = (path[i].Y + path[i + 1].Y) / 2.0;
            Assert.False(midX > 300 && midX < 700 && midY > 300 && midY < 700,
                $"leg {path[i]} -> {path[i + 1]} runs through the obstacle");
        }
    }

    [Fact(Skip = "BUG: FindPath doesn't clamp/reject an obstacle-interior start — see BUGS.md")]
    public void FindPath_StartInsideTheObstacle_FirstLegCutsStraightThroughItInsteadOfStayingOutside()
    {
        var pathfinding = MakePathfinding();
        var start = new Position(500, 500, 0); // dead center of the 300..700 hole — genuinely unwalkable
        var dest = new Position(900, 500, 0);  // east of the hole

        var path = pathfinding.FindPath(MapId, start, dest);

        Assert.NotNull(path);
        // Actual: the returned path is (500,500) -> (300,700) -> (700,700) -> (900,500) — its very first
        // leg runs from the raw, unwalkable start (the hole's dead center) to (300,700), a corner of the
        // SAME hole, a segment that never leaves the obstacle's interior either.
        for (var i = 0; i < path!.Count - 1; i++)
        {
            var midX = (path[i].X + path[i + 1].X) / 2.0;
            var midY = (path[i].Y + path[i + 1].Y) / 2.0;
            Assert.False(midX > 300 && midX < 700 && midY > 300 && midY < 700,
                $"leg {path[i]} -> {path[i + 1]} runs through the obstacle");
        }
    }
}
