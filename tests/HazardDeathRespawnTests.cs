using System.IO;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Probes a gap in <see cref="HazardController.StartPeriodicTask"/>'s own re-validation: its <c>Tick()</c>
/// closure only stops itself on <c>player.Destroyed || player.MapId != row.LocationMapId</c> (see that
/// method's own doc comment: "re-validate the actor is still alive and still on the row's map before every
/// application") — it never re-checks the player's actual current *position* against the zone, relying
/// entirely on <see cref="TriggerController"/>'s own independently-scheduled sweep to eventually notice
/// they've left and publish <see cref="TriggerExited"/>. An ordinary death teleports the player to the
/// map's "Spawn" point (<see cref="PlayerController.HandleDeath"/>) — same <c>MapId</c>, not
/// <c>Destroyed</c> — so neither guard trips. This is a distinct trigger for the same missing check from
/// BUGS.md's already-filed "IActor.Destroyed is never set" entry: that one requires a disconnect; this one
/// fires on any ordinary in-zone death, including dying to the hazard's own damage tick, with no disconnect
/// involved at all.
/// </summary>
[Collection("MapData tests")]
public class HazardDeathRespawnTests
{
    private const string MapId = "test_hazard_respawn";

    public HazardDeathRespawnTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // 1000x1000 walkable square: a DamageOverTime "Death Zone" in one corner, and a "Spawn" point clear on
    // the opposite side of the map — nowhere near the zone's footprint.
    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Death Zone","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[100,100],[400,100],[400,400],[100,400],[100,100]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Spawn"},
           "geometry":{"type":"Point","coordinates":[700,700]}}
        ]}
        """;

    private static PlayerActor MakePlayer(int id, Position pos) =>
        new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    private static TriggerTemplate DamageOverTime(string zoneName, string value, long tickMs, long graceMs) => new(
        TemplateId: 90201, Name: zoneName, TriggerType: TriggerType.Hazard, SubType: TriggerSubType.DamageOverTime,
        LocationMapId: MapId, ZoneName: zoneName, Value: value, Params: new TriggerParams(TickMs: tickMs, GraceMs: graceMs));

    private const string KnownBug = "BUGS.md: 'A hazard's periodic DamageOverTime/WindZone task ignores an in-zone death, keeps firing on the respawned player at their new position' — remove Skip once HazardController.StartPeriodicTask's Tick() also stops/re-validates on death or ActorTeleported, not just Destroyed/MapId.";

    [Fact(Skip = KnownBug)]
    public async Task DamageOverTime_KeepsTickingAPlayerWhoDiedAndRespawnedElsewhere_OnTheSameMap()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(200, 200, 0)); // inside Death Zone
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Death Zone", value: "5", tickMs: 330, graceMs: 330);
        bundle.Triggers.SweepTrigger(row); // fresh entry — starts the periodic task, first tick due at 330ms

        bundle.Loop.AdvanceTicks(11); // 363ms — first tick lands, same margin HazardControllerTests' own DamageOverTime cases use
        Assert.Equal(95, player.Health.Hp); // sanity: the task is genuinely running

        // Die from something else entirely (a lethal hit, nothing to do with the hazard) while still
        // standing in the zone. PlayerController.HandleDeath teleports to the map's "Spawn" point — clear
        // across the map from Death Zone — and fully heals. Same MapId throughout, never Destroyed.
        var result = await bundle.Combat.ApplyDamageAsync(attackerId: 999, characterId: player.Id, damage: 1000);
        Assert.True(result!.Value.isDead);
        Assert.Equal(100, bundle.Combat.GetHp(player.Id)); // instant respawn, full HP
        Assert.Equal(new Position(700, 700, 0), player.Position); // relocated to Spawn, well outside Death Zone

        // Nothing has told HazardController the player left the zone — TriggerController's own sweep is
        // independently scheduled and hasn't run since the respawn. Advance exactly one more DoT tick
        // interval: the periodic task's Tick() closure only checks Destroyed/MapId, both unchanged by an
        // ordinary same-map respawn, so it re-fires regardless of where the player actually is now.
        bundle.Loop.AdvanceTicks(11); // another 363ms — the task's next self-rescheduled tick comes due

        // Expected: a player standing at the map's Spawn point, nowhere near Death Zone, shouldn't take any
        // further damage from it. Actual (the bug): the stale periodic task fires again anyway.
        Assert.Equal(100, player.Health.Hp);
    }
}
