using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Exercises <see cref="MovementController.MoveTo"/>'s navmesh integration end-to-end: when the direct
/// line to a destination is blocked, it should silently route around the obstacle via
/// <see cref="PathfindingService"/> instead of sliding the actor into the wall
/// (<see cref="MapCollisionService.ClipToNavigable"/>'s old behavior for every blocked move). Builds the
/// same object graph as <see cref="TestServices"/> but scoped down to just the movement pieces, since
/// this only needs a bare <see cref="PlayerActor"/>, not a full character/DB round-trip.
/// </summary>
[Collection("MapData tests")]
public class MovementControllerPathfindingTests
{
    private const string MapId = "test_movement_pathfinding_square_with_hole";

    public MovementControllerPathfindingTests()
    {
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

    [Fact]
    public void MoveTo_DestinationBlockedByObstacle_ArrivesAtExactDestinationViaDetour()
    {
        var loop = GameLoop.CreateManual();
        var events = new GameEventBus();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var grid = TestServices.MakeGrid(events);
        var movement = new MovementController(loop.Scheduler, loop.Clock, events, collision, pathfinding, grid, new BattleContext());

        var actor = new PlayerActor { Id = 1, MovementSpeed = 100_000, Name = "Tester", MapId = MapId };
        actor.Movement.Pos = new Position(100, 500, 0);

        var dest = new Position(900, 500, 0); // straight line cuts through the obstacle at 300..700
        var arrivedCount = 0;
        Position? arrivedAt = null;
        movement.MoveTo(actor, dest, a =>
        {
            arrivedCount++;
            arrivedAt = ((PlayerActor)a).Position;
        });

        // Ceiling-rounded tick scheduling (see TickMath.ToTicks) means each leg takes at least one tick
        // to resolve, and the next leg is only scheduled once the previous one's arrival fires — advance
        // enough ticks to drain the whole multi-leg path regardless of how many corners it has.
        loop.AdvanceTicks(20);

        Assert.Equal(1, arrivedCount); // onArrived must fire once for the whole path, not once per leg
        Assert.Equal(dest, arrivedAt);
    }

    [Fact]
    public void MoveTo_DestinationInsideObstacle_ClampsToNearbyWalkablePointInstead()
    {
        // Regression test: clicking directly on an obstacle used to build a navmesh path straight into
        // it — Locate()'s nearest-triangle fallback never rejects a point inside a hole, and Funnel()
        // substituted the raw (blocked) dest back in as the final waypoint. MoveTo must now clamp the
        // destination to the nearest walkable point before pathfinding ever sees it.
        var loop = GameLoop.CreateManual();
        var events = new GameEventBus();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var grid = TestServices.MakeGrid(events);
        var movement = new MovementController(loop.Scheduler, loop.Clock, events, collision, pathfinding, grid, new BattleContext());

        var actor = new PlayerActor { Id = 3, MovementSpeed = 100_000, Name = "Tester3", MapId = MapId };
        actor.Movement.Pos = new Position(100, 500, 0);

        var dest = new Position(500, 500, 0); // dead center of the 300..700 hole
        Position? arrivedAt = null;
        movement.MoveTo(actor, dest, a => arrivedAt = ((PlayerActor)a).Position);

        loop.AdvanceTicks(20);

        Assert.NotNull(arrivedAt);
        Assert.NotEqual(dest, arrivedAt); // must not have arrived inside the obstacle
        Assert.True(collision.IsPathClear(MapId, arrivedAt!, arrivedAt), "final position must be walkable");
    }

    [Fact]
    public void MoveTo_ArrivalUpdatesSpatialGrid_ActorBecomesNearbyItsNewPosition()
    {
        // Regression test: an actor's spatial-grid cell used to only ever get set once, at spawn/teleport
        // (EntityRegistry.AddPlayer/AddNpc) — MoveTo/MoveToZoneEdge never refreshed it, so an actor that
        // walked far from its spawn point (e.g. a civilian NPC job-walking to a work zone) stayed
        // registered as "near its old spot" forever: nobody standing near where it actually ended up ever
        // received its NpcSpawn/MoveStart packets (GameEventBroadcaster routes purely off SpatialGridController.GetNearby).
        var loop = GameLoop.CreateManual();
        var events = new GameEventBus();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var grid = TestServices.MakeGrid(events);
        var movement = new MovementController(loop.Scheduler, loop.Clock, events, collision, pathfinding, grid, new BattleContext());

        var actor = new PlayerActor { Id = 4, MovementSpeed = 100_000, Name = "Tester4", MapId = MapId };
        actor.Movement.Pos = new Position(100, 500, 0);
        grid.Update(actor, actor.Movement.Pos); // simulate EntityRegistry.AddNpc's initial placement

        var dest = new Position(900, 500, 0); // far cell, straight line cuts through the obstacle
        movement.MoveTo(actor, dest);
        loop.AdvanceTicks(20);

        var nearbyDest = grid.GetNearby(MapId, dest).Select(e => e.Id).ToList();
        Assert.Contains(actor.Id, nearbyDest);
    }

    [Fact]
    public void MoveTo_CornerWaypointsSitExactlyOnObstacleBoundary_EachLegReachesItsFullWaypoint()
    {
        // Regression test: every corner the funnel algorithm emits sits exactly on the padded walkable
        // boundary (it's hugging an obstacle's edge by construction). StartMove's own IsPathClear/
        // ClipToNavigable check treats a segment starting exactly on that boundary as blocked (strict NTS
        // Contains — see MapCollisionServiceTests), which used to re-clip each corridor leg right back
        // near its own start instead of letting it travel to the intended next waypoint — the NPC would
        // visibly stall at the corner for several unproductive legs before the chain finally ran out.
        var loop = GameLoop.CreateManual();
        var events = new GameEventBus();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var grid = TestServices.MakeGrid(events);
        var movement = new MovementController(loop.Scheduler, loop.Clock, events, collision, pathfinding, grid, new BattleContext());

        var start = new Position(100, 500, 0);
        var dest = new Position(900, 500, 0);
        var expectedWaypoints = pathfinding.FindPath(MapId, start, dest);
        Assert.True(expectedWaypoints is { Count: > 2 }, "test setup expects a detour with at least one corner");

        var legs = new List<(Position From, Position To)>();
        events.Subscribe<ActorMoveStarted>(e => legs.Add((e.Start, e.Dest)));

        var actor = new PlayerActor { Id = 2, MovementSpeed = 100_000, Name = "Tester2", MapId = MapId };
        actor.Movement.Pos = start;
        movement.MoveTo(actor, dest);
        loop.AdvanceTicks(20);

        // Every leg the controller actually scheduled must travel the full distance to its intended
        // waypoint — none of them should have been silently clipped short of it.
        Assert.Equal(expectedWaypoints!.Count - 1, legs.Count);
        for (var i = 0; i < legs.Count; i++)
        {
            Assert.Equal(expectedWaypoints[i], legs[i].From);
            Assert.Equal(expectedWaypoints[i + 1], legs[i].To);
        }
    }
}
