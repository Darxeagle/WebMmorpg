using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// A monster a <see cref="PoiSpawnerController"/> placed in a zone only wanders inside that zone (<see cref="NpcActor.SpawnZone"/>): its idle
/// destinations are drawn from the wander radius around its spawn point, so a radius wider than the zone would otherwise carry it out.
/// A monster spawned without a zone keeps the old behaviour. Own private map id, same isolation as <see cref="PoiSpawnerTests"/>.
/// </summary>
[Collection("MapData tests")]
public class ZoneBoundWanderTests
{
    private const string MapId = "test_zone_bound_wander";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public ZoneBoundWanderTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // 3000x3000 walkable square with one 400x400 zone, "Pen", in the middle (1300..1700).
    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[3000,0],[3000,3000],[0,3000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Pen","kind":"MobSpawn"},
           "geometry":{"type":"Polygon","coordinates":[[[1300,1300],[1700,1300],[1700,1700],[1300,1700],[1300,1300]]]}}
        ]}
        """;

    // The wander radius (1000) is far wider than the zone, so a free wanderer leaves it within a few legs.
    private static readonly NpcTemplate Roamer = new(
        TemplateId: 602, Name: "Roamer", LocationMapId: MapId,
        Params: new NpcParams(Kind: NpcKind.Monster, Wander: new WanderParams(Radius: 1000, PauseMinMs: 100, PauseMaxMs: 100)),
        Stats: new Stats { Health = 100, AttackDamage = 1, MovementSpeed = 200 });

    // a few units of slack: positions are whole numbers and a leg that ends on the edge may round to just past it
    private static bool InPen(Position p) => p.X >= 1295 && p.X <= 1705 && p.Y >= 1295 && p.Y <= 1705;

    [Fact]
    public void ScatterMonster_NeverWandersOutOfItsZone()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        bundle.Pois.SpawnScatter(MapId, "Pen", Roamer, population: 6, respawnMs: 20000);
        var npcs = bundle.Entities.Npcs.Where(n => n.Template.TemplateId == Roamer.TemplateId).ToList();
        Assert.Equal(6, npcs.Count);

        for (var i = 0; i < 60; i++)
        {
            bundle.Loop.AdvanceTicks(20);
            foreach (var n in npcs)
                Assert.True(InPen(n.Position), $"wandered out of its zone to {n.Position.X},{n.Position.Y}");
        }
    }

    [Fact]
    public void MonsterSpawnedWithoutAZone_StillWandersFreely()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        var npc = bundle.Npcs.Spawn(Roamer, new Position(1500, 1500, 0), MapId);

        var leftThePen = false;
        for (var i = 0; i < 60 && !leftThePen; i++)
        {
            bundle.Loop.AdvanceTicks(20);
            leftThePen = !InPen(npc.Position);
        }
        Assert.True(leftThePen, "a monster with no zone should roam the whole wander radius");
    }
}
