using System;
using System.IO;

/// <summary>
/// Fixtures shared by the tests that drive the server-side Auto-battle driver on private maps
/// (<see cref="AutoBattleControllerTests"/>, <see cref="OrphanedPlayerTests"/>): flat private maps written to a temp directory so the
/// real hearthfield geometry never matters, stationary harmless monsters with their AI parked, and the tick helpers of the manual
/// game loop (all time is ticks; nothing here depends on wall-clock). Import with <c>using static AutoBattleTestKit;</c>.
/// Tests using <see cref="LoadMaps"/> belong to the "MapData tests" collection (<see cref="MapDataTestCollection"/>): it replaces the
/// process-wide <see cref="MapData"/>.
/// </summary>
public static class AutoBattleTestKit
{
    public static Position P(int x, int y) => new(x, y, 0);

    /// <summary>
    /// Writes one flat 4000x4000 walkable map per entry under <c>%TEMP%\<paramref name="rootName"/></c> — each with a "Spawn" point at
    /// <c>SpawnJson</c> (e.g. <c>"[3000,3000]"</c>) and, optionally, more GeoJSON features (leading comma included, e.g. a thin
    /// obstacle wall) — and loads them all into <see cref="MapData"/>.
    /// </summary>
    public static void LoadMaps(string rootName, params (string Id, string SpawnJson, string ExtraFeaturesJson)[] maps)
    {
        var root = Path.Combine(Path.GetTempPath(), rootName);
        foreach (var (id, spawn, extra) in maps)
        {
            var dir = Path.Combine(root, id);
            Directory.CreateDirectory(dir);
            File.WriteAllText(Path.Combine(dir, $"{id}.server.geojson"),
                "{\"type\":\"FeatureCollection\",\"features\":[" +
                "{\"type\":\"Feature\",\"properties\":{\"layer\":\"walkable\"},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[4000,0],[4000,4000],[0,4000],[0,0]]]}}," +
                "{\"type\":\"Feature\",\"properties\":{\"layer\":\"point\",\"name\":\"Spawn\",\"kind\":\"Spawn\"},\"geometry\":{\"type\":\"Point\",\"coordinates\":" + spawn + "}}" +
                extra + "]}");
        }
        MapData.Load(root);
    }

    /// <summary>A harmless (<c>AttackDamage</c> 0), tough (huge HP) monster template on <paramref name="mapId"/> — stationary unless <paramref name="speed"/> says otherwise.</summary>
    public static NpcTemplate Mob(string mapId, int id, int hp = 100000, int speed = 0, LootEntry[] loot = null) =>
        new(TemplateId: id, Name: "Mob" + id, LocationMapId: mapId, Loot: loot,
            Stats: new Stats { Health = hp, AttackDamage = 0, MovementSpeed = speed });

    /// <summary>Spawns the NPC (on <paramref name="mapId"/>, default the template's own <see cref="NpcTemplate.LocationMapId"/>) and immediately parks its AI (the stack is emptied, as on death): a fixture monster neither wanders back to its spawn point after a test moves it nor fights back when hit, so every position and every hp in a test is exactly what the test put there. Tests that need a monster fighting the player set <see cref="AttackBehavior"/> on it explicitly.</summary>
    public static NpcActor Spawn(TestServiceBundle bundle, NpcTemplate template, Position pos, string mapId = null)
    {
        var npc = bundle.Npcs.Spawn(template, pos, mapId ?? template.LocationMapId);
        npc.Behavior.Stop();
        return npc;
    }

    public static void Ticks(TestServiceBundle bundle, int n) => bundle.Loop.AdvanceTicks(n);

    public static long Now(TestServiceBundle bundle) => bundle.Loop.Clock.CurrentTick;

    /// <summary>Ticks the game loop until <paramref name="done"/> holds (checked before every tick) or <paramref name="maxTicks"/> have passed; returns whether it holds.</summary>
    public static bool RunUntil(TestServiceBundle bundle, Func<bool> done, int maxTicks)
    {
        for (var i = 0; i < maxTicks; i++)
        {
            if (done()) return true;
            bundle.Loop.Tick();
        }
        return done();
    }

    /// <summary>Whether <paramref name="player"/> has any cast active (auto-attack, a skill, mid-approach included).</summary>
    public static bool Casting(TestServiceBundle bundle, PlayerActor player) => bundle.SkillCtl.HasActiveCast(player);
}
