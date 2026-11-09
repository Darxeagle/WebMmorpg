using System.IO;
using Xunit;

/// <summary>
/// Verifies that a move already in flight actually reflects a Slow/MoveSpeedBonus-carrying buff change
/// instead of only affecting the NEXT move command — see <see cref="MovementController.RecalculateSpeed"/>'s
/// own doc comment for the bug this fixes (a swamp/hazard Slow applied or removed mid-walk previously had
/// zero effect on the walk already under way). Uses a single big open walkable square — plenty of room for
/// a long, slow-enough move that there's time to mutate a buff mid-flight before it arrives.
/// </summary>
[Collection("MapData tests")]
public class MovementRecalculationTests
{
    private const string MapId = "test_movement_recalc";

    public MovementRecalculationTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps_movement_recalc", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps_movement_recalc"));
    }

    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[2000,0],[2000,2000],[0,2000],[0,0]]]}}
        ]}
        """;

    private static PlayerActor MakePlayer(int id, Position pos, double movementSpeed = 100) =>
        new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, MovementSpeed = movementSpeed, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    [Fact]
    public void ApplyingASlowMidFlight_ExtendsTheAlreadyStartedMovesArrivalTime()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(0, 0, 0));
        bundle.Entities.AddPlayer(player);

        bundle.MovementCtl.MoveTo(player, new Position(1000, 0, 0)); // 1000 units @ 100/s = 10s, plenty of room to mutate mid-flight
        var originalArrival = player.Movement.ArrivalTimeMs;
        Assert.True(player.Movement.IsMoving);

        bundle.Effects.ApplyBuffByDuration(player, player, "hazard_slow", durationMs: 5000, power: -50); // half speed
        Assert.True(player.Movement.IsMoving); // still in flight, just re-anchored
        Assert.True(player.Movement.ArrivalTimeMs > originalArrival); // slower now -> takes longer from here
    }

    [Fact]
    public void RemovingASlowMidFlight_ShortensTheAlreadyStartedMovesArrivalTime_AndPublishesBuffExpired()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(0, 0, 0));
        bundle.Entities.AddPlayer(player);

        bundle.Effects.ApplyBuffByDuration(player, player, "hazard_slow", durationMs: 60000, power: -50);
        bundle.MovementCtl.MoveTo(player, new Position(1000, 0, 0)); // starts already-slowed
        var slowedArrival = player.Movement.ArrivalTimeMs;

        BuffExpired expired = null;
        bundle.Events.Subscribe<BuffExpired>(e => expired = e);

        bundle.Effects.RemoveBuff(player, "hazard_slow");

        Assert.NotNull(expired); // BuffExpired must fire — see EffectsController.RemoveBuff's own doc comment
        Assert.Equal("hazard_slow", expired.BuffId);
        Assert.True(player.Movement.IsMoving);
        Assert.True(player.Movement.ArrivalTimeMs < slowedArrival); // back to full speed -> arrives sooner from here
    }

    [Fact]
    public void RemovingABuffThatWasNeverActive_PublishesNothing()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(0, 0, 0));
        bundle.Entities.AddPlayer(player);

        var published = false;
        bundle.Events.Subscribe<BuffExpired>(_ => published = true);

        bundle.Effects.RemoveBuff(player, "hazard_slow"); // never applied

        Assert.False(published);
    }

    [Fact]
    public void ApplyingAMoveSpeedBonusMidFlight_ShortensTheAlreadyStartedMovesArrivalTime()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(0, 0, 0));
        bundle.Entities.AddPlayer(player);

        bundle.MovementCtl.MoveTo(player, new Position(1000, 0, 0));
        var originalArrival = player.Movement.ArrivalTimeMs;

        bundle.Effects.ApplyBuffByDuration(player, player, "pixies_grace", durationMs: 60000); // pixies_grace: +20 move speed bonus (skills.json)

        Assert.True(player.Movement.ArrivalTimeMs < originalArrival); // faster now -> arrives sooner from here
    }

    [Fact]
    public void RecalculatingSpeed_WhileNotMoving_IsANoOp()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(0, 0, 0));
        bundle.Entities.AddPlayer(player);

        bundle.MovementCtl.RecalculateSpeed(player); // never started a move
        Assert.False(player.Movement.IsMoving);
    }
}
