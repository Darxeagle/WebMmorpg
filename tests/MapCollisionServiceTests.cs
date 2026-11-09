using System.IO;
using Xunit;

/// <summary>
/// Exercises <see cref="MapCollisionService"/> against a small synthetic square map loaded under a
/// private map id ("test_boundary_square") so these tests can never collide with — or pollute —
/// other tests that rely on "hearthfield" having no map loaded (see <see cref="MapData"/>'s
/// "no map loaded = unrestricted movement" fallback). <see cref="MapData"/> is a process-wide static,
/// so reusing the real map id here would leak restricted movement into unrelated, concurrently-running
/// test classes.
/// </summary>
[Collection("MapData tests")]
public class MapCollisionServiceTests
{
    private const string MapId = "test_boundary_square";

    public MapCollisionServiceTests()
    {
        // 1000x1000 square, no obstacles — just enough to put a point exactly on the boundary.
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private static MapCollisionService MakeCollision() => new();

    [Fact]
    public void IsPathClear_PointExactlyOnBoundary_IsNotClear()
    {
        var collision = MakeCollision();
        var corner = new Position(0, 0, 0);
        // A degenerate (zero-length) segment sitting exactly on the polygon boundary has no interior
        // of its own, so NTS's strict Contains treats it as outside — this is the root cause behind
        // characters getting permanently stuck after being clipped to a wall (see ClipToNavigable).
        Assert.False(collision.IsPathClear(MapId, corner, corner));
    }

    [Fact]
    public void ClipToNavigable_StartStuckOnBoundary_RecoversToNearbyInteriorPoint()
    {
        var collision = MakeCollision();
        var stuckStart = new Position(0, 0, 0); // exactly on the boundary corner
        var dest = new Position(-500, -500, 0); // straight into the exterior — every step is blocked

        var result = collision.ClipToNavigable(MapId, stuckStart, dest);

        // Before the fix this returned stuckStart unchanged forever (lo never left 0), so every future
        // move from that actor clipped straight back to itself. Now it should recover to some nearby
        // point that actually reads as walkable, giving the actor somewhere valid to move from next.
        Assert.NotEqual(stuckStart, result);
        Assert.True(collision.IsPathClear(MapId, result, result));
    }

    [Fact]
    public void ClipToNavigable_NormalBlockedMove_StillSlidesAlongWall()
    {
        var collision = MakeCollision();
        var start = new Position(500, 500, 0); // solidly interior
        var dest = new Position(500, 2000, 0); // straight out through the top edge

        var result = collision.ClipToNavigable(MapId, start, dest);

        // Regular wall-slide behavior must be untouched by the new recovery branch.
        Assert.True(collision.IsPathClear(MapId, start, result));
        Assert.InRange(result.Y, 900, 1000);
    }
}
