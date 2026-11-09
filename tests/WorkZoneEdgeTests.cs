using System.IO;
using Xunit;

/// <summary>
/// Covers "stop at the work zone's edge instead of walking to its centroid": <see cref="PathfindingService.FindPathToZoneEdge"/>
/// at the geometry level, <see cref="MovementController.MoveToZoneEdge"/> at the movement level, and
/// <see cref="CivilianRoutineBehavior"/>/<see cref="WoodcutJobBehavior"/> end-to-end (the NPC actually
/// starts hunting for work from the edge point, not the zone's center). Own private map id/temp dir, same
/// isolation rationale as <see cref="MapCollisionServiceTests"/>/<see cref="NavMeshTests"/>.
/// </summary>
[Collection("MapData tests")]
public class WorkZoneEdgeTests
{
    private const string MapId = "test_workzone_edge";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public WorkZoneEdgeTests()
    {
        // 2000x2000 open walkable square (no obstacles — the point here is the zone clip, not obstacle
        // routing) with a 1000x1000 "TestZone" occupying the top-right quadrant. The straight diagonal
        // from (0,0) to the zone's centroid (1500,1500) crosses the zone boundary exactly at its near
        // corner (1000,1000), giving a single deterministic expected crossing point.
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[[[0,0],[2000,0],[2000,2000],[0,2000],[0,0]]]}},
              {"type":"Feature","properties":{"layer":"zone","name":"TestZone","kind":"Work"},
               "geometry":{"type":"Polygon","coordinates":[[[1000,1000],[2000,1000],[2000,2000],[1000,2000],[1000,1000]]]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    [Fact]
    public void FindPathToZoneEdge_StraightLineIntoZone_StopsAtBoundaryCrossing()
    {
        var pathfinding = new PathfindingService();
        var zone = MapData.GetZoneByName(MapId, "TestZone");
        Assert.NotNull(zone);

        var path = pathfinding.FindPathToZoneEdge(MapId, new Position(0, 0, 0), new Position(1500, 1500, 0), zone);

        Assert.NotNull(path);
        Assert.Equal(new List<Position> { new(0, 0, 0), new(1000, 1000, 0) }, path);
    }

    [Fact]
    public void FindPathToZoneEdge_AlreadyInsideZone_ReturnsSinglePoint()
    {
        var pathfinding = new PathfindingService();
        var zone = MapData.GetZoneByName(MapId, "TestZone");

        var path = pathfinding.FindPathToZoneEdge(MapId, new Position(1200, 1200, 0), new Position(1500, 1500, 0), zone);

        Assert.Equal(new List<Position> { new(1200, 1200, 0) }, path);
    }

    [Fact]
    public void MoveToZoneEdge_StopsExactlyAtTheBoundary_NotTheDestinationInsideTheZone()
    {
        var loop = GameLoop.CreateManual();
        var events = new GameEventBus();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var grid = TestServices.MakeGrid(events);
        var movement = new MovementController(loop.Scheduler, loop.Clock, events, collision, pathfinding, grid, new BattleContext());
        var zone = MapData.GetZoneByName(MapId, "TestZone");

        var actor = new PlayerActor { Id = 1, MovementSpeed = 100_000, Name = "Tester", MapId = MapId };
        actor.Movement.Pos = new Position(0, 0, 0);

        Position arrivedAt = null;
        movement.MoveToZoneEdge(actor, new Position(1500, 1500, 0), zone, a => arrivedAt = ((PlayerActor)a).Position);
        loop.AdvanceTicks(10);

        Assert.Equal(new Position(1000, 1000, 0), arrivedAt);
    }

    [Fact]
    public void WoodcutterCivilian_GathersATreeNearTheZoneEdgeInsteadOfWalkingToTheCentroid()
    {
        // The tree sits just inside the zone, right at its edge -- close to WorkAnchor once the woodcutter
        // stops there, but far outside WorkRadius of the zone's (distant) centroid. If the job behavior
        // were still scanning from the centroid (the old WorkPos-anchored behavior), this tree would never
        // be found and the shift would stall waiting for a JobScanMs rescan forever.
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        var zone = MapData.GetZoneByName(MapId, "TestZone");
        var template = new NpcTemplate(
            TemplateId: 301, Name: "TestWoodcutter",
            Params: new NpcParams(
                Wander: new WanderParams(Radius: 0, PauseMinMs: 100, PauseMaxMs: 100),
                Kind: NpcKind.Civilian,
                Job: new JobParams(Type: JobType.Woodcutter, WorkRadius: 50, ScanMs: 50, CyclesPerShift: 1,
                    RestMinMs: 60000, RestMaxMs: 60000)),
            Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 100_000 });

        var treeTemplate = new ResourceNodeTemplate(
            // RespawnMs long enough that it can't respawn (and mask a "never found" bug behind a
            // freshly-available node) before this test's own assertions run.
            TemplateId: 302, Name: "TestTree", GatherMs: 50, RespawnMs: 60000,
            YieldItemTemplateId: 1, YieldMinCount: 1, YieldMaxCount: 1);
        var node = bundle.Resources.Place(treeTemplate, new Position(1010, 1010, 0), MapId); // just inside the zone edge

        var home = new Position(0, 0, 0);
        var workPos = new Position(1500, 1500, 0); // zone centroid -- WorkRadius=50 would never reach this tree from there
        var woodcutter = bundle.Npcs.SpawnCivilian(template, home, workPos, zone, MapId);

        bundle.Loop.AdvanceTicks(30); // travel to zone edge, find + chop the nearby tree, walk home, deliver

        Assert.Equal(new Position(1000, 1000, 0), woodcutter.WorkAnchor);
        // With the old centroid-anchored behavior this tree (693 units from WorkPos, WorkRadius 50) would
        // never be found — TryFindNode would keep rescheduling forever and the woodcutter would still be
        // stuck at the zone edge, never delivering. Delivered wood at home proves the scan ran from
        // WorkAnchor (the edge), not the distant WorkPos centroid.
        var dropped = Assert.Single(bundle.Entities.GroundItems);
        Assert.Equal(home, dropped.Position);
        Assert.Equal(home, woodcutter.Position);
    }
}
