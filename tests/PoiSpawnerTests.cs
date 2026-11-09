using System.IO;
using System.Linq;
using Xunit;

/// <summary>
/// Verifies each POI camp's distinct mechanic end to end against a small synthetic map (own private map
/// id, own temp directory — same isolation <see cref="MapDrivenSpawnTests"/> uses to avoid polluting
/// <see cref="MapData"/>'s process-wide static state for unrelated tests). Deaths are simulated the same
/// way <see cref="ProjectileController"/> resolves a hit — via the static
/// <see cref="CombatController.ApplyDamage"/> overload — rather than driving a full swing through
/// <see cref="CombatService"/>, since these tests care about spawner policy, not swing timing.
/// </summary>
[Collection("MapData tests")]
public class PoiSpawnerTests
{
    // These tests are about respawn timing, which is shorter than the production corpse time (a respawn waits for the corpse): keep the body just long enough to exist.
    private static readonly CorpseConfig ShortCorpse = new() { CorpseMs = 100 };

    private const string MapId = "test_poi_zones";
    private static readonly WorldConfig TestWorldConfig = new() { DefaultMapId = MapId };

    public PoiSpawnerTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // One shipped Hearthfield POI row per mechanic (poispawners.json, picked by Kind, lowest id first): the tests spawn that
    // row's real zone name and monster template(s) but pass their own tuning numbers, so each test controls its roster sizes.
    private static readonly PoiSpawnerTemplate ScatterRow = HearthData.Poi(PoiSpawnerKind.Scatter);
    private static readonly PoiSpawnerTemplate WaveRow = HearthData.Poi(PoiSpawnerKind.WaveCamp);
    private static readonly PoiSpawnerTemplate PackRow = HearthData.Poi(PoiSpawnerKind.PackAmbush);
    private static readonly PoiSpawnerTemplate BossRow = HearthData.Poi(PoiSpawnerKind.GuardedBoss);

    private static NpcTemplate Npc(int templateId) => GameData.GetNpc(templateId);

    // 3000x3000 walkable square with one 700x700 MobSpawn zone per distinct zone name the shipped poispawners.json authors
    // (laid out on a 4x4 grid), so SpawnPointsOfInterest(MapId) can route EVERY real row onto this synthetic map by name and
    // each single-mechanic test can use its row's own zone.
    private static readonly string GeoJson = BuildGeoJson();

    private static string BuildGeoJson()
    {
        var zones = HearthData.Pois.Select(p => p.ZoneName).Distinct().OrderBy(z => z).ToList();
        var features = new System.Text.StringBuilder(
            """{"type":"Feature","properties":{"layer":"walkable"},"geometry":{"type":"Polygon","coordinates":[[[0,0],[3000,0],[3000,3000],[0,3000],[0,0]]]}}""");
        for (var i = 0; i < zones.Count; i++)
        {
            int x0 = 100 + (i % 4) * 750, y0 = 100 + (i / 4) * 750, x1 = x0 + 700, y1 = y0 + 700;
            features.Append(",{\"type\":\"Feature\",\"properties\":{\"layer\":\"zone\",\"name\":\"" + zones[i] + "\",\"kind\":\"MobSpawn\"},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[["
                + $"{x0},{y0}],[{x1},{y0}],[{x1},{y1}],[{x0},{y1}],[{x0},{y0}]]]}}}}");
        }
        return "{\"type\":\"FeatureCollection\",\"features\":[" + features + "]}";
    }

    private static void Kill(TestServiceBundle bundle, NpcActor target) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker: null, damage: target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    /// <summary><see cref="PoiSpawnerKind.Scatter"/> — ambient wildlife with no shared roster, unlike the other three kinds: it just scatters <c>population</c> independent copies of the template. Each still gets its own <see cref="NpcActor.SpawnerId"/> (unlike a plain camp-less monster) purely so it respawns on this row's own <c>respawnMs</c> instead of <see cref="NpcController"/>'s fixed default — see <see cref="Scatter_ADeadMemberRespawnsOnItsOwnRowsRespawnDelay"/>.</summary>
    [Fact]
    public void Scatter_PlacesPopulationIndependentCopies()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnScatter(MapId, ScatterRow.ZoneName, Npc(ScatterRow.TemplateId), population: 4, respawnMs: 20000);

        var members = bundle.Entities.Npcs.ToList();
        Assert.Equal(4, members.Count);
        Assert.All(members, n => Assert.NotNull(n.SpawnerId)); // solo-respawn tracking, not a shared camp — no wave/pack/boss mechanic reacts to any of them
    }

    /// <summary>A dead scattered monster respawns on this row's own <c>respawnMs</c> (<see cref="PoiSpawnerController.OnSoloMemberDied"/>) — not <see cref="NpcController"/>'s fixed default, and no wave/pack/boss mechanic reacts to it either.</summary>
    [Fact]
    public void Scatter_ADeadMemberRespawnsOnItsOwnRowsRespawnDelay()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        const long respawnMs = 20000;
        bundle.Pois.SpawnScatter(MapId, ScatterRow.ZoneName, Npc(ScatterRow.TemplateId), population: 1, respawnMs: respawnMs);

        var member = bundle.Entities.Npcs.Single();
        Kill(bundle, member);
        Assert.True(member.IsDead());

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(respawnMs, bundle.Loop.Clock.TickLengthMs) + 2);
        Assert.False(member.IsDead());
    }

    /// <summary>An unauthored zone name is a no-op (logs a warning), same as every other <see cref="PoiSpawnerController"/> spawn method — never crashes startup over one bad row.</summary>
    [Fact]
    public void Scatter_UnknownZoneIsANoOp()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnScatter(MapId, "Nonexistent Zone", Npc(ScatterRow.TemplateId), population: 3, respawnMs: 20000);

        Assert.Empty(bundle.Entities.Npcs);
    }

    /// <summary>
    /// Which zone gets which mechanic (and its tuning numbers) is authored in the "PointsOfInterest"
    /// Google Sheet tab, not hardcoded in <see cref="PoiSpawnerController"/> — this proves
    /// <see cref="PoiSpawnerController.SpawnPointsOfInterest"/> actually reads <see cref="GameData.GetPoiSpawners"/>
    /// (loaded from the real synced <c>Data/config/poispawners.json</c>, same as every other test's
    /// <see cref="GameData.Load"/> call) rather than a fixed in-code roster. The synthetic map carries a zone for every
    /// zone name the shipped Hearthfield rows author (see <see cref="GeoJson"/>), so every row is built; the expected
    /// roster per monster template is derived from those same rows (wave/scatter Population, pack PackSize, boss camp
    /// GuardCount guards + 1 boss), per the mechanic each row's Kind dispatches to.
    /// </summary>
    [Fact]
    public void SpawnPointsOfInterest_BuildsEveryCampAuthoredInGameData()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPointsOfInterest(MapId);

        var expected = new System.Collections.Generic.Dictionary<int, int>();
        void Add(int templateId, int count) => expected[templateId] = expected.GetValueOrDefault(templateId) + count;
        foreach (var row in HearthData.Pois)
        {
            switch (row.Kind)
            {
                case PoiSpawnerKind.WaveCamp:
                case PoiSpawnerKind.Scatter: Add(row.TemplateId, row.Params.Population); break;
                case PoiSpawnerKind.PackAmbush: Add(row.TemplateId, row.Params.PackSize); break;
                case PoiSpawnerKind.GuardedBoss: Add(row.TemplateId, row.Params.GuardCount); Add(row.Params.BossTemplateId, 1); break;
            }
        }
        Assert.Equal(4, HearthData.Pois.Select(p => p.Kind).Distinct().Count()); // the shipped content exercises all four mechanics

        var actual = bundle.Entities.Npcs.GroupBy(n => n.Template.TemplateId).ToDictionary(g => g.Key, g => g.Count());
        Assert.Equal(expected.OrderBy(kv => kv.Key), actual.OrderBy(kv => kv.Key));
    }

    [Fact]
    public void WaveCamp_KillingAMemberSchedulesItsOwnReinforcementAfterTheDelay()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        // killsPerSurge kept unreachable (99) so this test isolates the plain per-member reinforcement path.
        bundle.Pois.SpawnWaveCamp(MapId, WaveRow.ZoneName, Npc(WaveRow.TemplateId), population: 3, surgeSize: 2, killsPerSurge: 99, reinforcementDelayMs: 5000);

        var members = bundle.Entities.Npcs.ToList();
        Assert.Equal(3, members.Count);

        Kill(bundle, members[0]);
        Assert.True(members[0].IsDead());
        Assert.Equal(3, bundle.Entities.Npcs.Count); // the dead member's own instance stays in the registry — reused in place, never removed

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(5000, bundle.Loop.Clock.TickLengthMs) + 2);
        Assert.False(members[0].IsDead()); // reinforced back in place
    }

    [Fact]
    public void WaveCamp_EveryNthKillRushesOtherDeadMembersBackImmediately_AheadOfTheirOwnTimer()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        // reinforcementDelayMs kept far beyond what this test advances, so the only way a dead member
        // comes back within it is via the surge rushing it early.
        bundle.Pois.SpawnWaveCamp(MapId, WaveRow.ZoneName, Npc(WaveRow.TemplateId), population: 4, surgeSize: 2, killsPerSurge: 2, reinforcementDelayMs: 60000);

        var members = bundle.Entities.Npcs.ToList();
        var a = members[0];
        var b = members[1];
        var c = members[2];
        var d = members[3];

        Kill(bundle, a); // 1st kill camp-wide: below killsPerSurge=2, no surge yet
        Assert.True(a.IsDead());

        Kill(bundle, b); // 2nd kill: reaches killsPerSurge=2 — surges up to 2 *other* dead members (only `a` qualifies) back immediately
        Assert.True(a.IsDead()); // ...but a's body is still lying there: the rush waits for the corpse, not for its 60s reinforcement timer
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(200, bundle.Loop.Clock.TickLengthMs));
        Assert.False(a.IsDead()); // rushed back as soon as the corpse was gone, well before its own 60s reinforcement timer
        Assert.True(b.IsDead());  // b's own reinforcement is merely scheduled, not yet fired
        Assert.False(c.IsDead());
        Assert.False(d.IsDead());

        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(60000, bundle.Loop.Clock.TickLengthMs) + 2);
        Assert.False(b.IsDead()); // b's own delayed reinforcement has now fired too
    }

    // See BUGS.md: "PoiSpawnerController.OnWaveMemberDied's per-death reinforcement schedule uses IsDead()
    // as its only staleness guard, so a member resurrected early by a surge and then killed again gets
    // woken up by its FIRST death's now-stale schedule instead of waiting out its second death's own fresh timer."
    private const string StaleWaveReinforcementBug =
        "BUGS.md: 'A wave-camp member rushed back early by a surge, then killed again, gets resurrected by its " +
        "first death's stale reinforcement schedule instead of its own fresh timer' — remove Skip once " +
        "PoiSpawnerController.OnWaveMemberDied's scheduled callback can tell its own death apart from a later one.";

    [Fact(Skip = StaleWaveReinforcementBug)]
    public void WaveCamp_ARushedMemberKilledAgain_IsResurrectedByAStaleScheduleFromItsFirstDeath_InsteadOfItsOwnFreshTimer()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnWaveCamp(MapId, WaveRow.ZoneName, Npc(WaveRow.TemplateId), population: 4, surgeSize: 2, killsPerSurge: 2, reinforcementDelayMs: 60000);

        var members = bundle.Entities.Npcs.ToList();
        var a = members[0];
        var b = members[1];

        Kill(bundle, a); // 1st kill: schedules a's own reinforcement at t=60000 -- this becomes the stale schedule
        Kill(bundle, b); // 2nd kill: reaches killsPerSurge -- surges `a` back immediately at t=0
        Assert.False(a.IsDead());

        // 5s later, kill `a` again -- this should start a's own fresh 60s reinforcement clock, due at t=65000.
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(5000, bundle.Loop.Clock.TickLengthMs));
        Kill(bundle, a);
        Assert.True(a.IsDead());

        // Advance to t=60000 -- the FIRST death's now-stale schedule fires here. `a`'s real reinforcement
        // (from its 2nd death) isn't due for another ~5s, so it should still be dead.
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(60000 - 5000, bundle.Loop.Clock.TickLengthMs) + 2);
        Assert.True(a.IsDead()); // actually false: the stale schedule from the 1st death resurrects it 5s early
    }

    [Fact]
    public void PackAmbush_DamagingOneMemberAlertsIdlePackmates_ButNotAnAlreadyFightingOne()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, PackRow.ZoneName, Npc(PackRow.TemplateId), packSize: 3, packRespawnMs: 30000, alertRadius: 99999);

        var pack = bundle.Entities.Npcs.ToList();
        Assert.Equal(3, pack.Count);

        var attacker = new PlayerActor { Id = 1001, Type = EntityType.player, Movement = new MovementState { Pos = pack[0].Position }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        var otherAttacker = new PlayerActor { Id = 1002, Type = EntityType.player, Movement = new MovementState { Pos = pack[1].Position }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(attacker);
        bundle.Entities.AddPlayer(otherAttacker);

        // One packmate is already mid-fight against a different attacker — pack alert must leave it alone
        // rather than yanking it onto the new attacker (which would strand its current AttackBehavior on
        // the stack forever, see NpcBehaviorStack.IsFighting's doc comment).
        var busyMate = pack[1];
        busyMate.BehaviorCtx.Delegate(new AttackBehavior(otherAttacker));
        Assert.True(busyMate.Behavior.IsFighting);

        var idleMate = pack[2];
        Assert.False(idleMate.Behavior.IsFighting);

        CombatController.ApplyDamage(bundle.Events, pack[0], attacker, damage: 1, onDamaged: pack[0].Behavior.NotifyDamaged);

        Assert.True(idleMate.Behavior.IsFighting); // alerted onto `attacker`
        Assert.True(idleMate.Behavior.IsTargeting(attacker));
        Assert.True(busyMate.Behavior.IsTargeting(otherAttacker)); // untouched by the alert
    }

    [Fact]
    public void PackAmbush_OnlyRespawnsTheWholePackTogetherOnceEveryMemberIsDead()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnPackAmbush(MapId, PackRow.ZoneName, Npc(PackRow.TemplateId), packSize: 3, packRespawnMs: 5000, alertRadius: 100);

        var pack = bundle.Entities.Npcs.ToList();
        var delayTicks = (int)TickMath.ToTicks(5000, bundle.Loop.Clock.TickLengthMs) + 2;

        Kill(bundle, pack[0]);
        bundle.Loop.AdvanceTicks(delayTicks);
        Assert.Equal(2, bundle.Entities.Npcs.Count(n => !n.IsDead())); // survivors stay dead-member-down, no partial respawn

        Kill(bundle, pack[1]);
        bundle.Loop.AdvanceTicks(delayTicks / 2); // mid-timer — pack respawn is whole-pack-only, nothing should come back yet
        Assert.Equal(1, bundle.Entities.Npcs.Count(n => !n.IsDead()));

        Kill(bundle, pack[2]); // last member down — whole pack should come back together after packRespawnMs
        bundle.Loop.AdvanceTicks(delayTicks);
        Assert.Equal(3, bundle.Entities.Npcs.Count(n => !n.IsDead()));
    }

    [Fact]
    public void GuardedBoss_GuardsStopRespawningOnceTheBossDies_AndRepopulateWhenItReturns()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        bundle.Pois.SpawnGuardedBoss(MapId, BossRow.ZoneName, Npc(BossRow.TemplateId), guardCount: 2, bossTemplate: Npc(BossRow.Params.BossTemplateId), guardRespawnMs: 3000, bossRespawnMs: 20000);

        var all = bundle.Entities.Npcs.ToList();
        var boss = all.Single(n => n.Template.TemplateId == BossRow.Params.BossTemplateId);
        var guards = all.Where(n => n.Template.TemplateId == BossRow.TemplateId).ToList();
        Assert.Equal(2, guards.Count);

        var guardDelayTicks = (int)TickMath.ToTicks(3000, bundle.Loop.Clock.TickLengthMs) + 2;

        // Boss alive: a dead guard respawns on its own short timer.
        Kill(bundle, guards[0]);
        bundle.Loop.AdvanceTicks(guardDelayTicks);
        Assert.False(guards[0].IsDead());

        // Boss dies: the other guard, once killed, must NOT respawn on its own timer while the boss is down.
        Kill(bundle, boss);
        Kill(bundle, guards[1]);
        bundle.Loop.AdvanceTicks(guardDelayTicks * 5);
        Assert.True(guards[1].IsDead());

        // Boss respawns (its own long per-template timer — simulate it directly rather than waiting out
        // the boss's real multi-minute RespawnMs): the camp should immediately repopulate any dead guard.
        bundle.Npcs.Respawn(boss.Id);
        Assert.False(guards[1].IsDead());
    }

    private const string GuardRespawnStaleCallbackBug =
        "BUGS.md: 'PoiSpawnerController.OnGuardDied's scheduled callback re-checks lair.BossAlive but never " +
        "guard.IsDead(), unlike every sibling respawn path' — remove Skip once it also skips a guard that's " +
        "already alive by the time its own callback fires.";

    [Fact(Skip = GuardRespawnStaleCallbackBug)]
    public void GuardedBoss_AGuardsOwnStaleRespawnCallback_SnapsAnAlreadyAliveGuardBackToSpawn()
    {
        using var bundle = TestServices.Build(worldConfig: TestWorldConfig, corpseConfig: ShortCorpse);
        // guardRespawnMs deliberately much longer than bossRespawnMs, so the boss's own return revives the
        // guard well ahead of the guard's own originally-scheduled callback below.
        bundle.Pois.SpawnGuardedBoss(MapId, BossRow.ZoneName, Npc(BossRow.TemplateId), guardCount: 1, bossTemplate: Npc(BossRow.Params.BossTemplateId), guardRespawnMs: 20000, bossRespawnMs: 3000);

        var all = bundle.Entities.Npcs.ToList();
        var boss = all.Single(n => n.Template.TemplateId == BossRow.Params.BossTemplateId);
        var guard = all.Single(n => n.Template.TemplateId == BossRow.TemplateId);
        var guardSpawnPos = guard.Position;

        // Guard dies first — schedules its own respawn 20s out (OnGuardDied). Boss dies right after —
        // schedules its own respawn 3s out and marks BossAlive false.
        Kill(bundle, guard);
        Kill(bundle, boss);

        // Boss comes back (simulated directly, same as the sibling test above): OnActorRespawned
        // immediately repopulates every currently-dead guard, well ahead of the guard's own pending
        // 20s callback.
        bundle.Npcs.Respawn(boss.Id);
        Assert.False(guard.IsDead());

        // The guard is genuinely alive now — move it away from its spawn point, same as any live NPC
        // that wandered off or gave chase after coming back.
        var awayFromSpawn = new Position(guardSpawnPos.X + 300, guardSpawnPos.Y, guardSpawnPos.Z);
        guard.Movement.Pos = awayFromSpawn;

        // The guard's own ORIGINAL scheduled callback (from its first death, above) still fires at its
        // original 20s mark. OnGuardDied's closure only re-checks lair.BossAlive ("the boss may have died
        // again while this was pending" — true, but not the only thing that can have changed) — never
        // whether the guard itself is still actually dead, unlike every sibling respawn path
        // (OnWaveMemberDied/OnSoloMemberDied both gate on GetNpc(id)?.IsDead() == true first). Expected: a
        // no-op, since the guard never needed reviving a second time. Actual: it silently teleports the
        // already-alive guard straight back to its spawn point.
        bundle.Loop.AdvanceTicks((int)TickMath.ToTicks(20000, bundle.Loop.Clock.TickLengthMs) + 2);

        Assert.Equal(awayFromSpawn, guard.Position);
    }
}
