using System.Collections.Generic;
using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Verifies <see cref="InteractableController"/> — player-clicked world objects, merging the former separate
/// Fixture (<see cref="TriggerSubType.ShowLore"/>) and Machinery (<see cref="TriggerSubType.ToggleHazard"/>)
/// mechanics now that both live as <see cref="TriggerType.Fixture"/> rows in the same table — against a
/// small synthetic map (own private map id, own temp directory, same isolation every predecessor
/// controller's own tests used). Drives <see cref="InteractableController.SpawnInteractable"/> directly with
/// hand-built rows rather than the real synced Google Sheet data, same "call the specific mechanic method
/// directly" approach those took. Uses two players for the ToggleHazard coverage — an "engineer" who
/// operates the valve and an "observer" who just stands in the linked hazard's zone — so toggling the
/// effect on a bystander can be asserted independently of wherever the interacting player ends up.
/// </summary>
[Collection("MapData tests")]
public class InteractableControllerTests
{
    private const string MapId = "test_interactables";

    public InteractableControllerTests()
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
          {"type":"Feature","properties":{"layer":"zone","name":"Steam Vent","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[100,100],[400,100],[400,400],[100,400],[100,100]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Lectern","kind":"Fixture"},
           "geometry":{"type":"Point","coordinates":[500,500]}},
          {"type":"Feature","properties":{"layer":"point","name":"Valve","kind":"Machinery"},
           "geometry":{"type":"Point","coordinates":[700,700]}}
        ]}
        """;

    private static PlayerActor MakePlayer(int id, Position pos) =>
        new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, MovementSpeed = 100_000, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    private static TriggerTemplate ShowLore(string name, string loreText, bool oneShot = false) => new(
        TemplateId: 90201, Name: name, TriggerType: TriggerType.Fixture, SubType: TriggerSubType.ShowLore,
        LocationMapId: MapId, ZoneName: "Lectern", Value: loreText, Params: new TriggerParams(OneShot: oneShot));

    private static readonly TriggerTemplate SteamVentZone = new(TemplateId: 90210, Name: "Steam Vent", TriggerType: TriggerType.Hazard,
        SubType: TriggerSubType.SlowMovement, LocationMapId: MapId, ZoneName: "Steam Vent", Value: "0.6");

    private static TriggerTemplate ToggleHazard(bool startsEnabled) => new(
        TemplateId: 90202, Name: "Pressure Valve", TriggerType: TriggerType.Fixture, SubType: TriggerSubType.ToggleHazard,
        LocationMapId: MapId, ZoneName: "Valve", Value: SteamVentZone.TemplateId.ToString(), Params: new TriggerParams(StartsEnabled: startsEnabled));

    private static List<InteractableLoreRevealed> ListenLore(TestServiceBundle bundle)
    {
        var events = new List<InteractableLoreRevealed>();
        bundle.Events.Subscribe<InteractableLoreRevealed>(events.Add);
        return events;
    }

    [Fact]
    public void SpawnInteractable_ShowLore_PlacesItAtItsAuthoredPoint()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ShowLore("Old Lectern", "Dust-covered pages."));

        var interactable = Assert.Single(bundle.Entities.Interactables);
        Assert.Equal(new Position(500, 500, 0), interactable.Position);
        Assert.False(interactable.Interacted);
        Assert.Equal(EntityType.fixture, interactable.Type);
    }

    [Fact]
    public void SpawnInteractable_UnauthoredPointName_IsANoOp()
    {
        using var bundle = TestServices.Build();
        var row = ShowLore("Ghost Lectern", "Never placed.") with { ZoneName = "Nonexistent Point" };

        bundle.Interactables.SpawnInteractable(row); // must not throw
        Assert.Empty(bundle.Entities.Interactables);
    }

    [Fact]
    public void TryInteract_ShowLore_WhenAlreadyInRange_ResolvesImmediatelyAndPublishesLoreText()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ShowLore("Old Lectern", "Dust-covered pages."));
        var interactable = bundle.Entities.Interactables.Single();

        var player = MakePlayer(1, new Position(520, 500, 0)); // within the 80-unit InteractRange
        bundle.Entities.AddPlayer(player);
        var events = ListenLore(bundle);

        bundle.Interactables.TryInteract(player, interactable);

        var e = Assert.Single(events);
        Assert.Equal("Old Lectern", e.Name);
        Assert.Equal("Dust-covered pages.", e.Text);
        Assert.True(interactable.Interacted);
    }

    [Fact]
    public void TryInteract_ShowLore_WhenOutOfRange_AutoApproachesThenResolves()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ShowLore("Old Lectern", "Dust-covered pages."));
        var interactable = bundle.Entities.Interactables.Single();

        var player = MakePlayer(1, new Position(10, 10, 0)); // far outside InteractRange
        bundle.Entities.AddPlayer(player);
        var events = ListenLore(bundle);

        bundle.Interactables.TryInteract(player, interactable);
        Assert.Empty(events); // still approaching — nothing resolved yet

        bundle.Loop.AdvanceTicks(20); // player.Speed is high enough to have arrived well within this
        Assert.Single(events);
    }

    [Fact]
    public void TryInteract_ShowLore_OneShot_SecondInteractionIsANoOp()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ShowLore("Sealed Reliquary", "A single secret.", oneShot: true));
        var interactable = bundle.Entities.Interactables.Single();

        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);
        var events = ListenLore(bundle);

        bundle.Interactables.TryInteract(player, interactable);
        bundle.Interactables.TryInteract(player, interactable);

        Assert.Single(events); // the second call found CanInteract already false and no-opped
    }

    [Fact]
    public void TryInteract_ShowLore_Repeatable_ResolvesOnEveryInteraction()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ShowLore("Open Ledger", "Same page, every time.", oneShot: false));
        var interactable = bundle.Entities.Interactables.Single();

        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);
        var events = ListenLore(bundle);

        bundle.Interactables.TryInteract(player, interactable);
        bundle.Interactables.TryInteract(player, interactable);

        Assert.Equal(2, events.Count);
    }

    [Fact]
    public void SpawnInteractable_ToggleHazard_UnauthoredPointName_IsANoOp()
    {
        using var bundle = TestServices.Build();
        var row = ToggleHazard(startsEnabled: true) with { ZoneName = "Nonexistent Point" };

        bundle.Interactables.SpawnInteractable(row); // must not throw
        Assert.Empty(bundle.Entities.Interactables);
    }

    [Fact]
    public void SpawnInteractable_ToggleHazard_PushesStartsEnabledOntoLinkedHazardImmediately()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ToggleHazard(startsEnabled: false));

        var interactable = Assert.Single(bundle.Entities.Interactables);
        Assert.False(interactable.Enabled);
        Assert.Equal(EntityType.machinery, interactable.Type);

        var observer = MakePlayer(1, new Position(200, 200, 0)); // inside Steam Vent
        bundle.Entities.AddPlayer(observer);
        bundle.Triggers.SweepTrigger(SteamVentZone);

        Assert.Equal(1.0, MovementController.SlowFactor(observer), 3); // zone started forced off — no slow applied
    }

    [Fact]
    public void TryInteract_ToggleHazard_FlipsTheLinkedHazardsLiveStateForEveryoneStandingInIt()
    {
        using var bundle = TestServices.Build();
        bundle.Interactables.SpawnInteractable(ToggleHazard(startsEnabled: true));
        var machine = bundle.Entities.Interactables.Single();

        var observer = MakePlayer(1, new Position(200, 200, 0)); // inside Steam Vent
        bundle.Entities.AddPlayer(observer);
        var engineer = MakePlayer(2, new Position(720, 700, 0)); // already within the Valve's InteractRange
        bundle.Entities.AddPlayer(engineer);
        var toggled = new List<InteractableToggled>();
        bundle.Events.Subscribe<InteractableToggled>(toggled.Add);

        bundle.Triggers.SweepTrigger(SteamVentZone);
        Assert.Equal(0.6, MovementController.SlowFactor(observer), 3); // enabled by default — the slow applies

        bundle.Interactables.TryInteract(engineer, machine);
        Assert.False(machine.Enabled);
        Assert.Equal(1.0, MovementController.SlowFactor(observer), 3); // SetEnabled(false) clears it immediately — no extra sweep needed
        Assert.Single(toggled);

        bundle.Interactables.TryInteract(engineer, machine);
        Assert.True(machine.Enabled);
        Assert.Equal(0.6, MovementController.SlowFactor(observer), 3); // SetEnabled(true) resumes immediately for the still-standing observer
        Assert.Equal(2, toggled.Count);
    }
}
