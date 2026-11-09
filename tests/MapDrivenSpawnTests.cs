using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Verifies the fully data-driven NPC placement mechanism that replaced NpcController's old hardcoded
/// SpawnDefaults/SpawnVillagers (which used to spawn Keltir/Pixie/Guards/Woodcutter/Merchant/Miner/
/// Blacksmith at fixed zone/point names baked into C#, falling back to tiny hardcoded coordinates when
/// those names didn't resolve — removed entirely once that fallback started landing inside the live
/// old map's own house cluster after that map's Voronoi rebuild, see LESSONS.md/BUGS.md for
/// the incident). The replacement has no fallback at all: <see cref="NpcParams.SpawnPoint"/>/
/// <see cref="JobParams.WorkZone"/>, if authored, must resolve to a real point/zone or
/// <see cref="NpcController.SpawnFlavorNpcs"/> throws — a real authoring mistake deserves a loud startup
/// failure, not a silent stand-in position. Guard-kind NPCs spawn one-per-<c>"GateGuard"</c>-kind point
/// instead of a fixed post count. Same private-map-id isolation <see cref="MapCollisionServiceTests"/>
/// uses to avoid polluting <see cref="MapData"/>'s process-wide static state for unrelated tests.
/// </summary>
[Collection("MapData tests")]
public class MapDrivenSpawnTests
{
    private const string MapId = "test_spawn_point_zones";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public MapDrivenSpawnTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // A "Custom Spawn" point (for SpawnPoint resolution), a "Woodcutter Home" point (for the older
    // name-derived cascade, proven still intact), a "Work Zone" 1000x1000 zone (for WorkZone resolution,
    // exact center (1500,1500)), and three "GateGuard"-kind points (for SpawnGateGuards).
    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[5000,0],[5000,5000],[0,5000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Custom Spawn","kind":"Home"},
           "geometry":{"type":"Point","coordinates":[700,800]}},
          {"type":"Feature","properties":{"layer":"point","name":"Woodcutter Home","kind":"Home"},
           "geometry":{"type":"Point","coordinates":[900,900]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Work Zone","kind":"MobSpawn"},
           "geometry":{"type":"Polygon","coordinates":[[[1000,1000],[2000,1000],[2000,2000],[1000,2000],[1000,1000]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Gate A","kind":"GateGuard"},
           "geometry":{"type":"Point","coordinates":[100,100]}},
          {"type":"Feature","properties":{"layer":"point","name":"Gate B","kind":"GateGuard"},
           "geometry":{"type":"Point","coordinates":[200,100]}},
          {"type":"Feature","properties":{"layer":"point","name":"Gate C","kind":"GateGuard"},
           "geometry":{"type":"Point","coordinates":[300,100]}}
        ]}
        """;

    private static NpcTemplate Template(string spawnPoint = null, string name = "Custom Npc", JobParams job = null) =>
        new(TemplateId: 501, Name: name, LocationMapId: MapId,
            Params: new NpcParams(Kind: NpcKind.Civilian, Job: job, SpawnPoint: spawnPoint));

    [Fact]
    public void ResolveSpawnPosition_UsesSpawnPointWhenAuthored()
    {
        var pos = NpcController.ResolveSpawnPosition(Template(spawnPoint: "Custom Spawn"));
        Assert.Equal(new Position(700, 800, 0), pos);
    }

    [Fact]
    public void ResolveSpawnPosition_ThrowsWhenSpawnPointAuthoredButUnresolvable()
    {
        var ex = Assert.Throws<InvalidOperationException>(() =>
            NpcController.ResolveSpawnPosition(Template(spawnPoint: "Nonexistent Point")));
        Assert.Contains("Nonexistent Point", ex.Message);
    }

    /// <summary>The older "&lt;Name&gt; Home" convention is untouched when SpawnPoint isn't authored — every existing location's own quest-giver/vendor roster keeps working unchanged.</summary>
    [Fact]
    public void ResolveSpawnPosition_FallsBackToNameHomeConventionWhenSpawnPointNotAuthored()
    {
        var pos = NpcController.ResolveSpawnPosition(Template(name: "Woodcutter"));
        Assert.Equal(new Position(900, 900, 0), pos);
    }

    [Fact]
    public void ResolveWorkZone_ReturnsNullWhenJobHasNoWorkZoneAuthored()
    {
        Assert.Null(NpcController.ResolveWorkZone(Template(job: new JobParams(JobType.Woodcutter))));
        Assert.Null(NpcController.ResolveWorkZone(Template(job: null)));
    }

    [Fact]
    public void ResolveWorkZone_ResolvesTheZoneAndItsCentroidWhenAuthored()
    {
        var resolved = NpcController.ResolveWorkZone(Template(job: new JobParams(JobType.Woodcutter, WorkZone: "Work Zone")));

        Assert.NotNull(resolved);
        Assert.Equal("Work Zone", resolved.Value.Zone.Name);
        Assert.Equal(new Position(1500, 1500, 0), resolved.Value.Centroid); // the square zone's exact center
    }

    [Fact]
    public void ResolveWorkZone_ThrowsWhenAuthoredButUnresolvable()
    {
        var ex = Assert.Throws<InvalidOperationException>(() =>
            NpcController.ResolveWorkZone(Template(job: new JobParams(JobType.Woodcutter, WorkZone: "Nonexistent Zone"))));
        Assert.Contains("Nonexistent Zone", ex.Message);
    }

    [Fact]
    public void SpawnGateGuards_PlacesOneGuardPerGateGuardKindPoint()
    {
        TestConfig.Reload(); // the shipped Guard template, deterministic even in isolation
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        bundle.Npcs.SpawnGateGuards(MapId);

        var guards = bundle.Entities.Npcs.Where(n => n.Template.Params.Kind == NpcKind.Guard).ToList();
        Assert.Equal(3, guards.Count);
        Assert.Equal(new HashSet<Position> { new(100, 100, 0), new(200, 100, 0), new(300, 100, 0) },
            guards.Select(g => g.Position).ToHashSet());
        // Stationary sentries, not job-driven civilians — plain Spawn, so no HomePos/WorkPos.
        Assert.All(guards, g => Assert.Null(g.HomePos));
        Assert.All(guards, g => Assert.Null(g.WorkPos));
    }

    [Fact]
    public void SpawnGateGuards_ZeroGateGuardPointsOnTheMapIsNotAnError()
    {
        TestConfig.Reload(); // the shipped Guard template, deterministic even in isolation
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", "test_no_gates");
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, "test_no_gates.server.geojson"),
            """{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"layer":"walkable"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[100,0],[100,100],[0,100],[0,0]]]}}]}""");
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));

        using var bundle = TestServices.Build(worldConfig: new WorldConfig { DefaultMapId = "test_no_gates" });
        bundle.Npcs.SpawnGateGuards("test_no_gates");

        Assert.DoesNotContain(bundle.Entities.Npcs, n => n.Template.Params.Kind == NpcKind.Guard);
    }
}
