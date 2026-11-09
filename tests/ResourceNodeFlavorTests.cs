using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Verifies <see cref="ResourceNodeController.ScatterNodes"/>/<see cref="ResourceNodeController.SpawnFlavorNodes"/>
/// — the generic fallback that lets a new location's own gatherable (e.g. Gallowmoor Den's Silver Vein)
/// get placed without any <see cref="ResourceNodeController"/> code change, mirroring
/// <see cref="PoiSpawnerController.SpawnScatter"/> for ambient monsters and
/// <see cref="NpcController.SpawnFlavorNpcs"/> for civilians/merchants. Same synthetic-map isolation
/// <see cref="PoiSpawnerTests"/> uses to avoid polluting <see cref="MapData"/>'s process-wide static state
/// for unrelated tests.
/// </summary>
[Collection("MapData tests")]
public class ResourceNodeFlavorTests
{
    private const string MapId = "test_resourcenode_zones";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public ResourceNodeFlavorTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), BuildGeoJson());
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // Defines a zone for every ZoneName the real shipped resourcenodes.json authors (one 800x800 square each, laid out
    // on a grid inside a 3000x3000 walkable area), plus the "Moor Approach" zone the synthetic-vein tests use, so
    // SpawnFlavorNodes(MapId) can be tested end-to-end against the real authored data without hard-coding its zone names.
    private static string BuildGeoJson()
    {
        var zoneNames = HearthData.Nodes.Select(n => n.ZoneName).Where(z => !string.IsNullOrWhiteSpace(z))
            .Append("Moor Approach").Distinct().OrderBy(z => z, System.StringComparer.Ordinal).ToList();
        var sb = new System.Text.StringBuilder();
        sb.Append("{\"type\":\"FeatureCollection\",\"features\":[");
        sb.Append("{\"type\":\"Feature\",\"properties\":{\"layer\":\"walkable\"},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[3000,0],[3000,3000],[0,3000],[0,0]]]}}");
        for (var i = 0; i < zoneNames.Count; i++)
        {
            int x = 100 + (i % 3) * 950, y = 100 + (i / 3) * 950;
            sb.Append(",{\"type\":\"Feature\",\"properties\":{\"layer\":\"zone\",\"name\":" + System.Text.Json.JsonSerializer.Serialize(zoneNames[i]) + ",\"kind\":\"Scatter\"},");
            sb.Append($"\"geometry\":{{\"type\":\"Polygon\",\"coordinates\":[[[{x},{y}],[{x + 800},{y}],[{x + 800},{y + 800}],[{x},{y + 800}],[{x},{y}]]]}}}}");
        }
        sb.Append("]}");
        return sb.ToString();
    }

    private static readonly ResourceNodeTemplate SyntheticVein = new(
        TemplateId: 501, Name: "Test Vein", GatherMs: 1000, RespawnMs: 5000,
        YieldItemTemplateId: 1, YieldMinCount: 1, YieldMaxCount: 1,
        LocationMapId: MapId, ZoneName: "Moor Approach", Population: 4);

    /// <summary><see cref="ResourceNodeController.ScatterNodes"/> places independent copies with no shared roster or respawn-linkage between them — each is a standalone node, same as <see cref="PoiSpawnerController.SpawnScatter"/>'s ambient monsters.</summary>
    [Fact]
    public void ScatterNodes_PlacesPopulationIndependentCopies()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        bundle.Resources.ScatterNodes(MapId, "Moor Approach", SyntheticVein, population: 4);

        Assert.Equal(4, bundle.Resources.Nodes.Count);
        Assert.All(bundle.Resources.Nodes, n => Assert.Same(SyntheticVein, n.Template));
        Assert.All(bundle.Resources.Nodes, n => Assert.Equal(MapId, n.MapId));
    }

    /// <summary>An unauthored zone name is a no-op (logs a warning), same as every <see cref="PoiSpawnerController"/> spawn method — never crashes startup over one bad row.</summary>
    [Fact]
    public void ScatterNodes_UnknownZoneIsANoOp()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        bundle.Resources.ScatterNodes(MapId, "Nonexistent Zone", SyntheticVein, population: 3);

        Assert.Empty(bundle.Resources.Nodes);
    }

    /// <summary>
    /// Which template gets scattered where (and how many) is authored in the "ResourceNodes" Google Sheet
    /// tab's ZoneName/Population columns, not hardcoded in <see cref="ResourceNodeController"/> — this
    /// proves <see cref="ResourceNodeController.SpawnFlavorNodes"/> actually reads
    /// <see cref="GameData.GetResourceNodes"/> (loaded from the real synced
    /// <c>Data/config/resourcenodes.json</c>, same as <see cref="PoiSpawnerTests"/>'s
    /// SpawnPointsOfInterest_BuildsEveryCampAuthoredInGameData does for poispawners.json) rather than a
    /// fixed in-code roster — called with no fixed routine run first, so every one of the real
    /// templates (every shipped template that carries a ZoneName+Population) gets scattered.
    /// </summary>
    [Fact]
    public void SpawnFlavorNodes_ScattersEveryTemplateAuthoredInGameData()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig);
        bundle.Resources.SpawnFlavorNodes(MapId);

        var byName = bundle.Resources.Nodes.GroupBy(n => n.Template.Name).ToDictionary(g => g.Key, g => g.Count());
        var authored = HearthData.Nodes.Where(n => !string.IsNullOrWhiteSpace(n.ZoneName) && n.Population > 0).ToList();
        Assert.NotEmpty(authored);
        foreach (var template in authored)
            Assert.Equal(template.Population, byName.GetValueOrDefault(template.Name));
        Assert.Equal(authored.Sum(t => t.Population), bundle.Resources.Nodes.Count);
    }
}
