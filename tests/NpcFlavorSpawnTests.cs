using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Verifies <see cref="NpcController.SpawnFlavorNpcs"/> — the sole, fully data-driven placement mechanism
/// for every Civilian/Merchant/Guard template in the game (see <see cref="MapDrivenSpawnTests"/> for the
/// resolution/throw-on-missing mechanics in isolation). Runs against the real synced Data/config/npcs.json
/// (same as <see cref="PoiSpawnerTests"/> does for poispawners.json) AND the real compiled map of the default location
/// (own private temp copy) — a real map load is required because civilians author a real
/// <see cref="JobParams.WorkZone"/> and <see cref="NpcParams.SpawnPoint"/>. Expectations are derived from the
/// loaded templates, never from a hardcoded roster, so the content can change without touching this file.
/// </summary>
[Collection("MapData tests")]
public class NpcFlavorSpawnTests
{
    private const string MapId = GameMaps.Default;

    public NpcFlavorSpawnTests()
    {
        TestMaps.LoadRealMap(MapId, "webrpg_test_maps_npc_flavor_spawn");
    }

    [Fact]
    public void AMonsterOfSpeedZeroIsAPlacedProp_UnlessItIsHarmless()
    {
        var still = new NpcTemplate(TemplateId: 901, Name: "Prop", Stats: new Stats { Health = 10, MovementSpeed = 0 });

        Assert.True(NpcController.IsFlavorSpawnCandidate(still));
        Assert.False(NpcController.IsFlavorSpawnCandidate(still with { Params = new NpcParams(Harmless: true) })); // a harmless monster comes from its spawner, speed 0 or not
        Assert.False(NpcController.IsFlavorSpawnCandidate(still with { Stats = new Stats { Health = 10, MovementSpeed = 60 } }));
    }

    [Fact]
    public void SpawnFlavorNpcs_PlacesEveryCivilianAndMerchantTemplate()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        var expected = GameData.GetNpcs()
            .Where(t => t.Params.Kind is NpcKind.Civilian or NpcKind.Merchant)
            .Select(t => t.Name).OrderBy(n => n).ToList();
        var placed = bundle.Entities.Npcs
            .Where(n => n.Template.Params.Kind is NpcKind.Civilian or NpcKind.Merchant)
            .Select(n => n.Template.Name).OrderBy(n => n).ToList();

        Assert.NotEmpty(expected);
        Assert.Equal(expected, placed);
    }

    /// <summary>A Civilian with an authored <see cref="JobParams.WorkZone"/> must come out with a zone that actually resolves to a real position on the live map, not just a name string somewhere in Sheet data.</summary>
    [Fact]
    public void SpawnFlavorNpcs_GivesAWorkZoneCivilianARealWorkZone()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        var workers = bundle.Entities.Npcs.Where(n => !string.IsNullOrWhiteSpace(n.Template.Params.Job?.WorkZone)).ToList();
        Assert.All(workers, w =>
        {
            Assert.NotNull(w.HomePos);
            Assert.NotNull(w.WorkPos);
            Assert.NotNull(w.WorkZone);
        });
    }

    /// <summary>A Civilian with a Job but no authored WorkZone crafts in place — still needs HomePos==WorkPos so NpcBehaviorController grants it CivilianRoutineBehavior at all.</summary>
    [Fact]
    public void SpawnFlavorNpcs_GivesAnInPlaceJobCivilian_HomeEqualsWork()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        var inPlace = bundle.Entities.Npcs.Where(n => n.Template.Params.Kind == NpcKind.Civilian && n.Template.Params.Job != null && string.IsNullOrWhiteSpace(n.Template.Params.Job.WorkZone)).ToList();
        Assert.All(inPlace, n =>
        {
            Assert.NotNull(n.HomePos);
            Assert.Equal(n.HomePos, n.WorkPos);
        });
    }

    /// <summary>Guard-kind spawns one instance per real <c>"GateGuard"</c>-kind point on the map — self-consistent against MapData rather than a hardcoded count, since how many gate posts the map authors is a content decision, not this test's concern.</summary>
    [Fact]
    public void SpawnFlavorNpcs_PlacesOneGuardPerAuthoredGateGuardPoint()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        var guards = bundle.Entities.Npcs.Where(n => n.Template.Params.Kind == NpcKind.Guard).ToList();
        var gatePoints = MapData.GetPointsByKind(MapId, "GateGuard");

        Assert.Equal(gatePoints.Count, guards.Count);
        Assert.Equal(gatePoints.Select(p => p.Position).ToHashSet(), guards.Select(g => g.Position).ToHashSet());
    }

    /// <summary>Calling SpawnFlavorNpcs twice must not double-spawn anything — the only guard this method has against re-entry.</summary>
    [Fact]
    public void SpawnFlavorNpcs_CalledTwice_DoesNotDoubleSpawnAnything()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();
        var firstCount = bundle.Entities.Npcs.Count;

        bundle.Npcs.SpawnFlavorNpcs();

        Assert.Equal(firstCount, bundle.Entities.Npcs.Count);
    }

    /// <summary>
    /// A real fighting Monster must never come along for the ride — only Civilian/Merchant/Guard, plus the one
    /// narrow exception: a completely stationary (Speed == 0) Monster-kind prop like an aura-granting flower,
    /// which is placed the same passive point-based way a Civilian is (see <see cref="NpcController.IsFlavorSpawnCandidate"/>).
    /// </summary>
    [Fact]
    public void SpawnFlavorNpcs_IgnoresWanderingMonsterTemplates()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        Assert.All(bundle.Entities.Npcs, n => Assert.True(
            n.Template.Params.Kind is NpcKind.Civilian or NpcKind.Merchant or NpcKind.Guard ||
            (n.Template.Params.Kind == NpcKind.Monster && n.Template.EffectiveStats.MovementSpeed == 0)));
    }
}
