using System.IO;
using Xunit;

/// <summary>
/// A big roaming zone may cover trees, rocks and water: <see cref="MapData.RandomPointInZone"/> must only return WALKABLE ground inside it
/// (the walkable layer here has a square hole in the middle of the zone). Own private map id, see <see cref="MapDataTests"/> for why.
/// </summary>
[Collection("MapData tests")]
public class MapDataRoamingZoneTests
{
    private const string MapId = "test_mapdata_roaming_zone";

    public MapDataRoamingZoneTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[
                 [[0,0],[1000,0],[1000,1000],[0,1000],[0,0]],
                 [[200,200],[800,200],[800,800],[200,800],[200,200]]]}},
              {"type":"Feature","properties":{"layer":"zone","name":"Wide","kind":"Test"},
               "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    [Fact]
    public void RandomPointInZone_OnlyReturnsWalkableGround_EvenWhenTheZoneCoversAnObstacle()
    {
        for (var i = 0; i < 300; i++)
        {
            var pos = MapData.RandomPointInZone(MapId, "Wide")!;
            Assert.True(MapData.IsWalkable(MapId, pos), $"({pos.X},{pos.Y}) is inside the obstacle");
        }
    }
}
