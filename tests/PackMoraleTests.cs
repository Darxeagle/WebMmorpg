using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Covers Pack Morale, the location-designer's proposed feature for Gallowmoor Den: once a
/// <see cref="PoiSpawnerKind.PackAmbush"/> pack's living ratio drops to/below its authored
/// <see cref="PoiSpawnerParams.PackMoraleThreshold"/>, every surviving member breaks off and flees the
/// last attacker's position for <see cref="PoiSpawnerParams.PackBreakMs"/> — reusing the exact same
/// <see cref="MovementController.ApplyFear"/> a single hit's Fear drives (see
/// <see cref="FearEffectTests"/>/<see cref="CombatController.ApplyOnHitEffects"/>), just triggered here
/// by roster losses (<see cref="PoiSpawnerController"/>) instead of a landed hit. Same synthetic-map isolation as
/// <see cref="PoiSpawnerTests"/>; the pack is a real shipped Hearthfield PackAmbush row that authors a morale threshold.
/// </summary>
[Collection("MapData tests")]
public class PackMoraleTests
{
    // These tests are about respawn timing, which is shorter than the production corpse time (a respawn waits for the corpse): keep the body just long enough to exist.
    private static readonly CorpseConfig ShortCorpse = new() { CorpseMs = 100 };

    private const string MapId = "test_pack_morale";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public PackMoraleTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    /// <summary>A shipped pack that authors a morale threshold (the Eastwood poachers today): its zone name and monster are what the tests pack up; the tuning numbers are each test's own.</summary>
    private static readonly PoiSpawnerTemplate PackRow = HearthData.Poi(PoiSpawnerKind.PackAmbush, p => p.Params.PackMoraleThreshold > 0);
    private static string Zone => PackRow.ZoneName;
    private static NpcTemplate PackMonster => GameData.GetNpc(PackRow.TemplateId);

    private static readonly string GeoJson = $$$"""
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[3000,0],[3000,3000],[0,3000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"{{{PackRow.ZoneName}}}","kind":"MobSpawn"},
           "geometry":{"type":"Polygon","coordinates":[[[100,100],[900,100],[900,900],[100,900],[100,100]]]}}
        ]}
        """;

    private static PlayerActor MakeAttacker(int id, Position pos) =>
        new() { Id = id, Type = EntityType.player, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    /// <summary>Damages without killing — used to move <see cref="PoiSpawnerController"/>'s tracked "last attacker position" without touching AliveCount.</summary>
    private static void Damage(TestServiceBundle bundle, NpcActor target, PlayerActor attacker, int amount) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, amount, target.Behavior.NotifyDamaged);

    private static void Kill(TestServiceBundle bundle, NpcActor target, PlayerActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, target.Behavior.NotifyDamaged);

    [Fact]
    public void LivingRatioAtOrBelowThreshold_FearsAndFleesEverySurvivor_AwayFromTheKillersPosition()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, Zone, PackMonster, packSize: 4, packRespawnMs: 30000, alertRadius: 100,
            moraleThreshold: 0.5, breakMs: 4000);

        var pack = bundle.Entities.Npcs.ToList();
        var attacker = MakeAttacker(1001, pack[0].Position);
        bundle.Entities.AddPlayer(attacker);

        Kill(bundle, pack[0], attacker); // 4/4 -> 3/4 = 0.75, still above threshold
        Assert.True(new[] { pack[1], pack[2], pack[3] }.All(n => !n.Battle.HasStatusEffect(StatusEffectKind.Fear)));

        Kill(bundle, pack[1], attacker); // 3/4 -> 2/4 = 0.5, at threshold: pack breaks

        foreach (var survivor in new[] { pack[2], pack[3] })
        {
            Assert.True(survivor.Battle.HasStatusEffect(StatusEffectKind.Fear));
            // ApplyFear's own flee move heads away from the attacker, not toward it — this also confirms
            // it fled the KILLER's position specifically (Fear's source isn't stored anywhere, see
            // MovementController.ApplyFear's own doc comment — it's only ever used once, synchronously,
            // to compute this same flee direction at the moment of application).
            Assert.True(CombatController.Distance(survivor.Movement.DestPos, attacker.Position) >
                        CombatController.Distance(survivor.Position, attacker.Position));
        }
    }

    [Fact]
    public void LivingRatioAboveThreshold_LeavesSurvivorsUnfeared()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, Zone, PackMonster, packSize: 4, packRespawnMs: 30000, alertRadius: 100,
            moraleThreshold: 0.5, breakMs: 4000);

        var pack = bundle.Entities.Npcs.ToList();
        var attacker = MakeAttacker(1001, pack[0].Position);
        bundle.Entities.AddPlayer(attacker);

        Kill(bundle, pack[0], attacker); // 3/4 = 0.75 > 0.5 — not broken yet

        Assert.All(pack.Skip(1), n => Assert.False(n.Battle.HasStatusEffect(StatusEffectKind.Fear)));
    }

    [Fact]
    public void ZeroThreshold_IsANoOp_PackFightsToTheLastMemberUnfeared()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        // No moraleThreshold/breakMs passed — defaults to 0, same as every pack authored before this feature.
        bundle.Pois.SpawnPackAmbush(MapId, Zone, PackMonster, packSize: 4, packRespawnMs: 30000, alertRadius: 100);

        var pack = bundle.Entities.Npcs.ToList();
        var attacker = MakeAttacker(1001, pack[0].Position);
        bundle.Entities.AddPlayer(attacker);

        Kill(bundle, pack[0], attacker);
        Kill(bundle, pack[1], attacker);
        Kill(bundle, pack[2], attacker); // down to the last member — would be well past any reasonable threshold

        Assert.False(pack[3].Battle.HasStatusEffect(StatusEffectKind.Fear));
    }

    [Fact]
    public void OnceBroken_FurtherKillsDoNotReTriggerOrShiftTheFleeSource()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, Zone, PackMonster, packSize: 4, packRespawnMs: 30000, alertRadius: 100,
            moraleThreshold: 0.75, breakMs: 4000); // breaks on the very first kill: 3/4 = 0.75

        var pack = bundle.Entities.Npcs.ToList();
        var firstAttacker = MakeAttacker(1001, pack[0].Position);
        var secondAttacker = MakeAttacker(1002, pack[1].Position);
        bundle.Entities.AddPlayer(firstAttacker);
        bundle.Entities.AddPlayer(secondAttacker);

        Kill(bundle, pack[0], firstAttacker); // breaks here — survivors flee firstAttacker
        Assert.True(CombatController.Distance(pack[2].Movement.DestPos, firstAttacker.Position) >
                    CombatController.Distance(pack[2].Position, firstAttacker.Position));
        var destAfterFirstBreak2 = pack[2].Movement.DestPos;
        var destAfterFirstBreak3 = pack[3].Movement.DestPos;

        Kill(bundle, pack[1], secondAttacker); // pack already Broken — must not re-flee toward the new killer
        // If TryBreakMorale had incorrectly re-fired, ApplyFear would have interrupted the in-flight flee
        // and issued a brand new one computed from secondAttacker's (different) position — so an
        // unchanged DestPos is exactly what "did not re-trigger" looks like from the outside (Fear's
        // source itself isn't stored anywhere to compare against directly — see MovementController.ApplyFear).
        Assert.Equal(destAfterFirstBreak2, pack[2].Movement.DestPos);
        Assert.Equal(destAfterFirstBreak3, pack[3].Movement.DestPos);
    }

    [Fact]
    public void FullPackWipe_ResetsBroken_SoTheNextGenerationCanBreakAgain()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, Zone, PackMonster, packSize: 2, packRespawnMs: 5000, alertRadius: 100,
            moraleThreshold: 0.5, breakMs: 4000);

        var pack = bundle.Entities.Npcs.ToList();
        var attacker = MakeAttacker(1001, pack[0].Position);
        bundle.Entities.AddPlayer(attacker);

        Kill(bundle, pack[0], attacker); // 1/2 = 0.5 — breaks, pack[1] flees
        Assert.True(pack[1].Battle.HasStatusEffect(StatusEffectKind.Fear));

        Kill(bundle, pack[1], attacker); // whole pack now dead — respawns together after packRespawnMs
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(5000, bundle.Loop.Clock.TickLengthMs) + 2);
        Assert.False(pack[0].IsDead());
        Assert.False(pack[1].IsDead());

        var newAttacker = MakeAttacker(1002, pack[0].Position);
        bundle.Entities.AddPlayer(newAttacker);

        Kill(bundle, pack[0], newAttacker); // new generation, 1/2 = 0.5 again — must break again, not stay silently Broken from the last generation
        Assert.True(pack[1].Battle.HasStatusEffect(StatusEffectKind.Fear));
        // Confirms this generation's break fled the NEW attacker, not a stale source from the last one.
        Assert.True(CombatController.Distance(pack[1].Movement.DestPos, newAttacker.Position) >
                    CombatController.Distance(pack[1].Position, newAttacker.Position));
    }
}
