using System.IO;
using Xunit;

/// <summary>
/// Exercises <see cref="MapData"/>'s own zone helpers directly — chosen as a fresh area (no existing test
/// file owned <see cref="MapData"/>'s static methods themselves; <see cref="NavMeshTests"/>/
/// <see cref="MapCollisionServiceTests"/> exercise the pathfinding/collision side, not the zone-query side).
/// Uses a private map id, same isolation rationale as those siblings (<see cref="MapData"/> is a
/// process-wide static, and every test class here writes its own map file into the shared
/// <c>%TEMP%\webrpg_test_maps\</c> directory — see <see cref="MapDataTestCollection"/> for why this file's
/// class is in the "MapData tests" collection).
/// </summary>
[Collection("MapData tests")]
public class MapDataTests
{
    private const string MapId = "test_mapdata_thin_zone";

    public MapDataTests()
    {
        // A deliberately thin zone: x spans [0, 0.4], y spans [0, 100]. Any point
        // MapData.RandomPointInZone accepts must have been sampled with 0 < x < 0.4 (x=0/x=0.4 sit exactly
        // on the boundary, which NetTopologySuite's Contains() excludes — see RandomPointInZone's own
        // rejection-sampling loop). Since 0.4 < 0.5, EVERY accepted x rounds to exactly 0 under
        // Math.Round, which is the zone's own left edge — so this reproduces the rounding bug below
        // deterministically on every single call, not just probabilistically.
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"),
            """
            {"type":"FeatureCollection","features":[
              {"type":"Feature","properties":{"layer":"walkable"},
               "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}},
              {"type":"Feature","properties":{"layer":"zone","name":"Sliver","kind":"Test"},
               "geometry":{"type":"Polygon","coordinates":[[[0,0],[0.4,0],[0.4,100],[0,100],[0,0]]]}}
            ]}
            """);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    /// <summary>
    /// BUG: RandomPointInZone validates containment against the pre-rounded float sample, then rounds the
    /// coordinates to build the returned <see cref="Position"/> without re-validating that the ROUNDED
    /// point is still inside the zone. For any sample within 0.5 units of a zone edge, rounding can push
    /// the returned point onto (or past) the boundary — and NetTopologySuite's Contains() treats a point
    /// exactly on a polygon's boundary as NOT contained, so the zone's own geometry then rejects the exact
    /// point RandomPointInZone just promised was inside it. See BUGS.md for the live-content consequence
    /// (a measured ~0.1-0.5% of ambient-scatter NPCs placed via PoiSpawnerController.SpawnScatter land
    /// outside the zone they were scattered into).
    /// </summary>
    [Fact(Skip = "BUG: MapData.RandomPointInZone rounds the validated float sample without re-checking " +
                 "containment, so a point within 0.5 units of a zone edge can round onto/past the " +
                 "boundary and fail the zone's own Contains check — see BUGS.md")]
    public void RandomPointInZone_EveryAcceptedSampleRoundsOntoTheLeftEdge_SoTheReturnedPointFallsOutsideItsOwnZone()
    {
        var zone = MapData.GetZoneByName(MapId, "Sliver")!;

        for (var i = 0; i < 20; i++)
        {
            var pos = MapData.RandomPointInZone(MapId, "Sliver")!;

            // Reproduces the bug: RandomPointInZone promises a point inside "Sliver", but the point it
            // actually hands back (rounded to X=0, the zone's own left edge) fails the zone's own
            // containment check.
            Assert.True(
                zone.Geometry.Contains(new NetTopologySuite.Geometries.Point(new NetTopologySuite.Geometries.Coordinate(pos.X, pos.Y))),
                $"RandomPointInZone returned {pos}, which is not actually contained by the zone it was sampled from (rounding pushed it onto the boundary)");
        }
    }
}
