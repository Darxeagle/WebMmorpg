using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Verifies <see cref="TriggerController"/> — the only remaining periodic sweep of the former six-controller
/// family (HazardZones/WindZones/Triggers/Fixtures/Machinery/TrackSigns, now one consolidated <c>Triggers</c>
/// Sheet tab) — as pure geometry/proximity detection, independent of any effect. Drives
/// <see cref="TriggerController.SweepTrigger"/> directly with hand-built <see cref="TriggerTemplate"/> rows
/// rather than the real synced Google Sheet data, same "call the specific mechanic method directly" approach
/// every predecessor controller's own tests used — this works unmodified here specifically because
/// <see cref="TriggerEntered"/>/<see cref="TriggerExited"/>/<see cref="TriggerFired"/> now carry the row
/// itself, not just its id, so a hand-built row never needs registering in <see cref="GameData"/>.
/// <see cref="HazardController"/>'s own effect-execution behavior (DamageOverTime/SlowMovement/WindZone/
/// SpawnAmbush/DamageBurst) is covered separately in <see cref="HazardControllerTests"/>.
/// </summary>
[Collection("MapData tests")]
public class TriggerControllerTests
{
    private const string MapId = "test_triggers";

    public TriggerControllerTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Trap Room","kind":"Trigger"},
           "geometry":{"type":"Polygon","coordinates":[[[100,100],[400,100],[400,400],[100,400],[100,100]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Trap Spot","kind":"Trigger"},
           "geometry":{"type":"Point","coordinates":[500,500]}}
        ]}
        """;

    private static PlayerActor MakePlayer(int id, Position pos) =>
        new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    private static TriggerTemplate PointTrigger(long cooldownMs = 0) => new(
        TemplateId: 1, Name: "Tripwire", TriggerType: TriggerType.Trigger, SubType: TriggerSubType.PointTrigger,
        LocationMapId: MapId, ZoneName: "Trap Spot", Radius: 100, Params: new TriggerParams(CooldownMs: cooldownMs));

    private static TriggerTemplate ZoneTrigger(long cooldownMs = 0) => new(
        TemplateId: 2, Name: "Room Trap", TriggerType: TriggerType.Trigger, SubType: TriggerSubType.ZoneTrigger,
        LocationMapId: MapId, ZoneName: "Trap Room", Params: new TriggerParams(CooldownMs: cooldownMs));

    private static TriggerTemplate PointEnter() => new(
        TemplateId: 3, Name: "Approach Sensor", TriggerType: TriggerType.Trigger, SubType: TriggerSubType.PointEnter,
        LocationMapId: MapId, ZoneName: "Trap Spot", Radius: 100);

    private static TriggerTemplate ZoneEnter() => new(
        TemplateId: 4, Name: "Room Sensor", TriggerType: TriggerType.Trigger, SubType: TriggerSubType.ZoneEnter,
        LocationMapId: MapId, ZoneName: "Trap Room");

    [Fact]
    public void SweepTrigger_UnauthoredZoneOrPointName_IsANoOp()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(500, 500, 0));
        bundle.Entities.AddPlayer(player);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        var ghostPoint = PointTrigger() with { ZoneName = "Nonexistent Point" };
        var ghostZone = ZoneTrigger() with { ZoneName = "Nonexistent Zone" };

        bundle.Triggers.SweepTrigger(ghostPoint); // must not throw
        bundle.Triggers.SweepTrigger(ghostZone);
        Assert.Empty(fired);
    }

    [Fact]
    public void SweepTrigger_OneShotPoint_OutOfRadius_DoesNotFire()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(10, 10, 0)); // far from (500,500)
        bundle.Entities.AddPlayer(player);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        bundle.Triggers.SweepTrigger(PointTrigger());
        Assert.Empty(fired);
    }

    [Fact]
    public void SweepTrigger_OneShotPoint_FiresOnceThenNeverAgain_WhenCooldownIsZero()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0)); // within the 100-unit radius
        bundle.Entities.AddPlayer(player);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        var trigger = PointTrigger(cooldownMs: 0);
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger); // still standing right there

        var e = Assert.Single(fired); // one-shot — already spent, never fires again
        Assert.Equal(player, e.Player);
        Assert.Same(trigger, e.Row);
    }

    [Fact]
    public void SweepTrigger_OneShotPoint_CooldownRearmsAfterDelayElapses()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        var trigger = PointTrigger(cooldownMs: 330);
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger); // immediately again — still cooling down
        Assert.Single(fired);

        bundle.Loop.AdvanceTicks(11); // 363ms — cooldown has elapsed
        bundle.Triggers.SweepTrigger(trigger);
        Assert.Equal(2, fired.Count);
    }

    [Fact]
    public void SweepTrigger_OneShotZone_BehavesTheSameAsOneShotPoint()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(200, 200, 0)); // inside Trap Room
        bundle.Entities.AddPlayer(player);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        var trigger = ZoneTrigger(cooldownMs: 0);
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger);

        Assert.Single(fired);
    }

    [Fact]
    public void SweepTrigger_PointEnter_FiresOnceOnFreshEntry_NotOnSubsequentSweepsWhileLingering()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0)); // within the 100-unit radius
        bundle.Entities.AddPlayer(player);
        var entered = new List<TriggerEntered>();
        bundle.Events.Subscribe<TriggerEntered>(entered.Add);

        var trigger = PointEnter();
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger);

        var e = Assert.Single(entered); // three sweeps, still standing there — only the first counted
        Assert.Equal(player, e.Player);
    }

    [Fact]
    public void SweepTrigger_PointEnter_ExitPublishesOnLeaving_ReentryFiresAgain()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);
        var entered = new List<TriggerEntered>();
        var exited = new List<TriggerExited>();
        bundle.Events.Subscribe<TriggerEntered>(entered.Add);
        bundle.Events.Subscribe<TriggerExited>(exited.Add);

        var trigger = PointEnter();
        bundle.Triggers.SweepTrigger(trigger);
        Assert.Single(entered);
        Assert.Empty(exited);

        player.Movement.Pos = new Position(900, 900, 0); // well outside the radius
        bundle.Triggers.SweepTrigger(trigger);
        Assert.Single(exited);

        player.Movement.Pos = new Position(520, 500, 0); // back in range
        bundle.Triggers.SweepTrigger(trigger);
        Assert.Equal(2, entered.Count);
    }

    [Fact]
    public void SweepTrigger_ZoneEnter_BehavesTheSameAsPointEnter()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(200, 200, 0)); // inside Trap Room
        bundle.Entities.AddPlayer(player);
        var entered = new List<TriggerEntered>();
        bundle.Events.Subscribe<TriggerEntered>(entered.Add);

        var trigger = ZoneEnter();
        bundle.Triggers.SweepTrigger(trigger);
        bundle.Triggers.SweepTrigger(trigger);

        Assert.Single(entered);
    }

    /// <summary>
    /// Bug fix: a player who disconnects while standing inside a continuous zone (never walks out, so
    /// there's no TriggerExited to naturally clear <see cref="TriggerController"/>'s own "already inside"
    /// membership) used to come back from a reconnect at the same position and get silently ignored — the
    /// original report was a swamp's SlowMovement debuff not showing up on login, but this affects every
    /// continuous SubType the same way, so it's verified here at the geometry layer rather than against any
    /// one Hazard effect (see HazardControllerTests for the SlowMovement/DamageOverTime-specific versions).
    /// </summary>
    [Fact]
    public void SweepTrigger_ZoneEnter_ReconnectingInsideTheSameZone_FiresEnteredAgain_NotSuppressedByStaleMembership()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(200, 200, 0)); // inside Trap Room
        bundle.Entities.AddPlayer(player);
        var entered = new List<TriggerEntered>();
        bundle.Events.Subscribe<TriggerEntered>(entered.Add);

        var trigger = ZoneEnter();
        bundle.Triggers.SweepTrigger(trigger);
        Assert.Single(entered); // first entry, as usual

        // Real disconnect (PlayerController.RemoveActor, which publishes ActorDespawned) while still
        // standing inside the zone.
        bundle.PlayerCtl.RemoveActor(player.Id);
        Assert.Null(bundle.Entities.GetPlayer(player.Id));

        // Reconnects as the same characterId, at the same position, still inside the zone.
        var reconnected = MakePlayer(player.Id, new Position(200, 200, 0));
        bundle.Entities.AddPlayer(reconnected);
        bundle.Triggers.SweepTrigger(trigger);

        Assert.Equal(2, entered.Count); // must fire again, not stay silently suppressed by the stale entry
    }

    [Fact]
    public void SweepTrigger_OneShot_FiresAgainstWhicheverInRangePlayerIsFoundFirst_NotEveryoneAtOnce()
    {
        using var bundle = TestServices.Build();
        var a = MakePlayer(1, new Position(520, 500, 0));
        var b = MakePlayer(2, new Position(480, 500, 0));
        bundle.Entities.AddPlayer(a);
        bundle.Entities.AddPlayer(b);
        var fired = new List<TriggerFired>();
        bundle.Events.Subscribe<TriggerFired>(fired.Add);

        bundle.Triggers.SweepTrigger(PointTrigger(cooldownMs: 0));

        Assert.Single(fired); // not one event per in-range player
    }
}
