using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Verifies <see cref="HazardController"/> — reacts to <see cref="TriggerController"/>'s sweep events for
/// every <see cref="TriggerType.Hazard"/> row, executing DamageOverTime/SlowMovement/WindZone/SpawnAmbush/
/// DamageBurst (see <see cref="TriggerSubType"/>'s doc comment) — against a small synthetic map (own private
/// map id, own temp directory, same isolation every predecessor controller's own tests used). Drives
/// <see cref="TriggerController.SweepTrigger"/> with hand-built rows to fire the events this class reacts
/// to, same "call the specific mechanic method directly" approach those predecessors took, now one step
/// removed since the effect only runs in response to the geometry publisher's event.
/// </summary>
[Collection("MapData tests")]
public class HazardControllerTests
{
    private const string MapId = "test_hazards";

    public HazardControllerTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    // 1000x1000 walkable square: a DamageOverTime corridor, two overlapping SlowMovement zones (a large
    // "Wide Slick" containing a smaller "Deep Slick") for the most-restrictive-wins test, an "Updraft" push
    // zone, and a "Trap Spot" point for the one-shot SpawnAmbush/DamageBurst rows.
    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[1000,0],[1000,1000],[0,1000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Frozen Corridor","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[100,100],[400,100],[400,400],[100,400],[100,100]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Wide Slick","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[100,600],[900,600],[900,900],[100,900],[100,600]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Deep Slick","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[400,650],[600,650],[600,850],[400,850],[400,650]]]}},
          {"type":"Feature","properties":{"layer":"zone","name":"Updraft","kind":"Hazard"},
           "geometry":{"type":"Polygon","coordinates":[[[600,100],[900,100],[900,400],[600,400],[600,100]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Trap Spot","kind":"Hazard"},
           "geometry":{"type":"Point","coordinates":[500,500]}}
        ]}
        """;

    private static PlayerActor MakePlayer(int id, Position pos) =>
        new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };

    private static TriggerTemplate DamageOverTime(string zoneName, string value = "5", long tickMs = 330, long graceMs = 330) => new(
        TemplateId: 90101, Name: zoneName, TriggerType: TriggerType.Hazard, SubType: TriggerSubType.DamageOverTime,
        LocationMapId: MapId, ZoneName: zoneName, Value: value, Params: new TriggerParams(TickMs: tickMs, GraceMs: graceMs));

    [Fact]
    public void DamageOverTime_WaitsOutGraceThenTicksOnItsOwnCadence()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(2, new Position(200, 200, 0)); // inside Frozen Corridor
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Frozen Corridor");
        bundle.Triggers.SweepTrigger(row); // fresh entry — starts the task, first apply due at max(grace,tick)=330ms
        Assert.Equal(100, player.Health.Hp);

        bundle.Loop.AdvanceTicks(5); // 165ms — still short of 330ms
        Assert.Equal(100, player.Health.Hp);

        bundle.Loop.AdvanceTicks(6); // 363ms total — first tick fires
        Assert.Equal(95, player.Health.Hp);

        bundle.Loop.AdvanceTicks(5); // only 165ms since the last hit — not due yet
        Assert.Equal(95, player.Health.Hp);

        bundle.Loop.AdvanceTicks(5); // 330ms since the last hit — due again
        Assert.Equal(90, player.Health.Hp);
    }

    [Fact]
    public void DamageOverTime_FirstApplyWaitsForTheLongerOfGraceOrTick_NotGraceAlone()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(200, 200, 0));
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Frozen Corridor", tickMs: 3000, graceMs: 1000); // TickMs > GraceMs
        bundle.Triggers.SweepTrigger(row);

        bundle.Loop.AdvanceTicks((int)(1200 / bundle.Loop.Clock.TickLengthMs)); // past GraceMs alone, short of TickMs
        Assert.Equal(100, player.Health.Hp); // must not fire on grace alone

        bundle.Loop.AdvanceTicks((int)((3000 - 1200) / bundle.Loop.Clock.TickLengthMs) + 2); // past max(grace,tick)=3000ms total
        Assert.Equal(95, player.Health.Hp);
    }

    [Fact]
    public void DamageOverTime_LeavingAndReenteringResetsTheGracePeriod()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(3, new Position(200, 200, 0));
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Frozen Corridor");
        bundle.Triggers.SweepTrigger(row);
        bundle.Loop.AdvanceTicks(11); // 363ms — one hit lands
        Assert.Equal(95, player.Health.Hp);

        player.Movement.Pos = new Position(950, 950, 0); // steps outside every authored zone
        bundle.Triggers.SweepTrigger(row); // publishes TriggerExited — stops the task

        player.Movement.Pos = new Position(200, 200, 0); // back inside
        bundle.Triggers.SweepTrigger(row); // fresh entry — grace restarts
        bundle.Loop.AdvanceTicks(6); // would have been due under the old timer, not under a freshly-restarted one
        Assert.Equal(95, player.Health.Hp); // no second hit yet — still inside the new grace window
    }

    [Fact]
    public void SlowMovement_AppliesOnEntryAndClearsOnExit()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(4, new Position(700, 200, 0)); // inside Updraft's footprint, reused as a plain slow zone here — see next test for the real Slick zones
        bundle.Entities.AddPlayer(player);

        var row = new TriggerTemplate(TemplateId: 90102, Name: "Icy Patch", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Updraft", Value: "0.5");

        Assert.Equal(1.0, MovementController.SlowFactor(player), 3);
        bundle.Triggers.SweepTrigger(row);
        Assert.Equal(0.5, MovementController.SlowFactor(player), 3); // applies the instant it's noticed — no grace for footing

        player.Movement.Pos = new Position(950, 950, 0);
        bundle.Triggers.SweepTrigger(row);
        Assert.Equal(1.0, MovementController.SlowFactor(player), 3);
    }

    /// <summary>
    /// Bug fix (the originally-reported symptom: "the swamp debuff doesn't show when you log in already
    /// standing in it"): a player who disconnects mid-zone and reconnects at the same position (persisted
    /// position, never actually walked out) used to never get the hazard_slow buff back — TriggerController's
    /// own "already inside" membership survived the disconnect, so the fresh TriggerEntered a returning
    /// player needs never fired. StartEffect/RecomputeSlowBuff always operate on the live actor the event
    /// carries, not a stored reference, so once TriggerController fires again this "just works" — nothing
    /// HazardController-specific needed fixing for this particular case (see the DamageOverTime test below
    /// for the case that did).
    /// </summary>
    [Fact]
    public void SlowMovement_ReconnectingInsideTheSameZone_ReappliesTheSlow_NotSuppressedByStaleMembership()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(7, new Position(700, 200, 0)); // inside Updraft, reused as a plain slow zone here
        bundle.Entities.AddPlayer(player);

        var row = new TriggerTemplate(TemplateId: 90105, Name: "Icy Patch", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Updraft", Value: "0.5");

        bundle.Triggers.SweepTrigger(row);
        Assert.Equal(0.5, MovementController.SlowFactor(player), 3);

        // Real disconnect (publishes ActorDespawned) while still standing in the zone — never walks out.
        bundle.PlayerCtl.RemoveActor(player.Id);
        Assert.Null(bundle.Entities.GetPlayer(player.Id));

        // Reconnects as the same characterId, still standing in the same zone.
        var reconnected = MakePlayer(7, new Position(700, 200, 0));
        bundle.Entities.AddPlayer(reconnected);
        bundle.Triggers.SweepTrigger(row);

        Assert.Equal(0.5, MovementController.SlowFactor(reconnected), 3); // must reapply on login
    }

    /// <summary>
    /// Sibling of the still-open, still-Skipped
    /// <see cref="DamageOverTime_KeepsTickingADisconnectedPlayer_BecauseDestroyedIsNeverActuallySet"/> below:
    /// that test simulates disconnect via the raw <see cref="EntityRegistry.RemovePlayer"/> call (bypassing
    /// events entirely) specifically to isolate BUGS.md's still-open "Destroyed never set" defect. This test
    /// goes through the real removal path instead (<see cref="PlayerController.RemoveActor"/>, which publishes <see cref="ActorDespawned"/>) and confirms
    /// the fix for THIS bug hunt: <see cref="HazardController"/> now cancels the periodic task outright on
    /// that event, rather than leaning on the player.Destroyed guard the sibling test shows is dead code.
    /// </summary>
    [Fact]
    public void DamageOverTime_StopsTickingAfterARealDisconnect_ViaTheActorDespawnedEvent()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(9, new Position(200, 200, 0)); // inside Frozen Corridor
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Frozen Corridor");
        bundle.Triggers.SweepTrigger(row); // fresh entry — first apply due at 330ms
        bundle.Loop.AdvanceTicks(11); // 363ms — first hit lands
        Assert.Equal(95, player.Health.Hp);

        bundle.PlayerCtl.RemoveActor(player.Id);
        Assert.Null(bundle.Entities.GetPlayer(player.Id));

        bundle.Loop.AdvanceTicks(9); // one more full 330ms tick interval elapses
        Assert.Equal(95, player.Health.Hp); // no further damage against the disconnected actor
    }

    [Fact]
    public void SlowMovement_OverlappingZones_MostRestrictiveMagnitudeWins()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(5, new Position(500, 750, 0)); // inside both Wide Slick and Deep Slick
        bundle.Entities.AddPlayer(player);

        var wide = new TriggerTemplate(TemplateId: 90103, Name: "Wide Slick", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Wide Slick", Value: "0.7");
        var deep = new TriggerTemplate(TemplateId: 90104, Name: "Deep Slick", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Deep Slick", Value: "0.4");

        bundle.Triggers.SweepTrigger(wide);
        bundle.Triggers.SweepTrigger(deep);
        Assert.Equal(0.4, MovementController.SlowFactor(player), 3); // Deep Slick is the more restrictive of the two

        player.Movement.Pos = new Position(150, 650, 0); // still inside Wide Slick, outside Deep Slick
        bundle.Triggers.SweepTrigger(wide);
        bundle.Triggers.SweepTrigger(deep);
        Assert.Equal(0.7, MovementController.SlowFactor(player), 3); // only Wide Slick remains active
    }

    [Fact]
    public void WindZone_PushesImmediatelyOnEntry_ThenWaitsOutItsOwnCadence()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(700, 200, 0)); // inside Updraft
        bundle.Entities.AddPlayer(player);
        var startPos = player.Position;

        var row = new TriggerTemplate(TemplateId: 90105, Name: "Updraft", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.WindZone,
            LocationMapId: MapId, ZoneName: "Updraft", Value: "20", Params: new TriggerParams(Direction: 0, TickMs: 330)); // 0° = east (+X)

        bundle.Triggers.SweepTrigger(row);
        Assert.True(player.Position.X > startPos.X); // pushed east immediately on entry
        var afterFirstPush = player.Position;

        bundle.Loop.AdvanceTicks(5); // 165ms — still cooling down
        Assert.Equal(afterFirstPush, player.Position);

        bundle.Loop.AdvanceTicks(6); // 363ms total — cadence elapsed, task fires again
        Assert.True(player.Position.X > afterFirstPush.X);
    }

    [Fact]
    public void WindZone_LeavingStopsThePush_ReenteringPushesImmediatelyAgain()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(700, 200, 0));
        bundle.Entities.AddPlayer(player);

        var row = new TriggerTemplate(TemplateId: 90105, Name: "Updraft", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.WindZone,
            LocationMapId: MapId, ZoneName: "Updraft", Value: "20", Params: new TriggerParams(Direction: 0, TickMs: 10000)); // long cadence — the point is leave/reenter bypasses it

        bundle.Triggers.SweepTrigger(row);
        var afterFirstPush = player.Position;

        player.Movement.Pos = new Position(900, 900, 0); // outside the zone
        bundle.Triggers.SweepTrigger(row); // stops the task

        player.Movement.Pos = new Position(700, 200, 0); // back inside, well within the 10s cadence
        bundle.Triggers.SweepTrigger(row);
        Assert.True(player.Position.X > 700); // fresh entry — pushed immediately, cadence didn't block it
    }

    /// <summary>
    /// See BUGS.md ("BuffZone is entirely non-functional — TriggerController never classifies it as
    /// zone-shaped or continuous, so it never reaches HazardController.StartEffect/StopEffect at all") for
    /// the full write-up — now fixed: TriggerController.IsZoneShaped/IsContinuous both include BuffZone, and
    /// HazardController.StopEffect's BuffZone case unconditionally removes EnterBuffId before applying
    /// ExitBuffId (previously only removed it when ExitBuffId was absent, leaving both stacked otherwise).
    /// A BuffZone row authored exactly like every other zone-continuous Hazard SubType (SlowMovement/
    /// DamageOverTime/WindZone all reuse "Updraft" the same way above) applies
    /// <see cref="TriggerParams.EnterBuffId"/> on entry and swaps to <see cref="TriggerParams.ExitBuffId"/> on exit.
    /// </summary>
    [Fact]
    public void BuffZone_AppliesEnterBuffOnEntry_AndSwapsToExitBuffOnExit()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(700, 200, 0)); // inside Updraft, reused as a plain BuffZone here
        bundle.Entities.AddPlayer(player);

        var row = new TriggerTemplate(TemplateId: 90108, Name: "Updraft", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.BuffZone,
            LocationMapId: MapId, ZoneName: "Updraft", Params: new TriggerParams(EnterBuffId: "root", ExitBuffId: "fear"));

        bundle.Triggers.SweepTrigger(row); // fresh entry
        Assert.True(player.Battle.GetBuffStacks("root") > 0); // Actual: still 0 — never reaches StartEffect at all

        player.Movement.Pos = new Position(950, 950, 0); // outside the zone
        bundle.Triggers.SweepTrigger(row);
        Assert.True(player.Battle.GetBuffStacks("fear") > 0); // exit buff applied
        Assert.Equal(0, player.Battle.GetBuffStacks("root")); // and the entry buff is gone, not left stacked forever
    }

    /// <summary>
    /// NPC-actor coverage: <see cref="TriggerController"/>'s sweep is otherwise player-only, but a Hazard-typed
    /// row (BuffZone here) also gets swept against every live NPC (see <see cref="TriggerEnteredNpc"/>/
    /// <see cref="TriggerExitedNpc"/>'s own doc comments) — added so a location can author a flower-style
    /// stationary NPC whose small aura buffs nearby monsters (e.g. a Pixie), not just players. Same
    /// enter/apply, exit/swap shape as the player-side test above, just against an <see cref="NpcActor"/>.
    /// </summary>
    [Fact]
    public void BuffZone_AlsoAppliesToNpcActors_NotJustPlayers()
    {
        using var bundle = TestServices.Build();
        var npc = bundle.Npcs.Spawn(GameData.GetNpc(HearthData.AnyMonsterId), new Position(700, 200, 0), MapId); // any shipped monster, used purely as a generic NpcActor

        var row = new TriggerTemplate(TemplateId: 90110, Name: "Updraft", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.BuffZone,
            LocationMapId: MapId, ZoneName: "Updraft", Params: new TriggerParams(EnterBuffId: "root", ExitBuffId: "fear"));

        bundle.Triggers.SweepTrigger(row); // fresh entry
        Assert.True(npc.Battle.GetBuffStacks("root") > 0);

        npc.Movement.Pos = new Position(950, 950, 0); // outside the zone
        bundle.Triggers.SweepTrigger(row);
        Assert.True(npc.Battle.GetBuffStacks("fear") > 0);
        Assert.Equal(0, npc.Battle.GetBuffStacks("root")); // entry buff removed, not left stacked alongside the exit one

        // A player standing in the same zone is unaffected by the NPC's own entry/exit above — the two are
        // tracked independently (TriggerController's separate _insideNpc set).
        var player = MakePlayer(1, new Position(950, 950, 0));
        bundle.Entities.AddPlayer(player);
        bundle.Triggers.SweepTrigger(row);
        Assert.Equal(0, player.Battle.GetBuffStacks("root"));
        Assert.Equal(0, player.Battle.GetBuffStacks("fear"));
    }

    [Fact]
    public void SpawnAmbush_SpawnsConfiguredNpcCountAtThePoint()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);

        var ambushNpcId = HearthData.AnyMonsterId;
        var row = new TriggerTemplate(TemplateId: 90106, Name: "Hidden Ambush", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SpawnAmbush,
            LocationMapId: MapId, ZoneName: "Trap Spot", Radius: 100, Value: ambushNpcId.ToString(), Params: new TriggerParams(Count: 3, CooldownMs: 0));

        bundle.Triggers.SweepTrigger(row);

        var spawned = bundle.Entities.Npcs.ToList();
        Assert.Equal(3, spawned.Count);
        Assert.All(spawned, n => Assert.Equal(ambushNpcId, n.Template.TemplateId));
        Assert.All(spawned, n => Assert.Equal(new Position(500, 500, 0), n.SpawnPos));
    }

    [Fact]
    public void DamageBurst_AppliesFlatInstantDamage()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(520, 500, 0));
        bundle.Entities.AddPlayer(player);

        var row = new TriggerTemplate(TemplateId: 90107, Name: "Snap Trap", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.DamageBurst,
            LocationMapId: MapId, ZoneName: "Trap Spot", Radius: 100, Value: "10", Params: new TriggerParams(CooldownMs: 0));

        bundle.Triggers.SweepTrigger(row);
        Assert.Equal(90, player.Health.Hp);
    }

    [Fact]
    public void SetEnabled_False_StopsAnActiveEffectForEveryoneStandingInIt()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(500, 750, 0)); // inside Wide Slick
        bundle.Entities.AddPlayer(player);

        var wide = new TriggerTemplate(TemplateId: 90103, Name: "Wide Slick", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Wide Slick", Value: "0.7");

        bundle.Triggers.SweepTrigger(wide);
        Assert.Equal(0.7, MovementController.SlowFactor(player), 3);

        bundle.Hazards.SetEnabled(90103, false);
        Assert.Equal(1.0, MovementController.SlowFactor(player), 3); // shut off immediately — not "on the next sweep"
    }

    /// <summary>
    /// The behavioral gap the task-based redesign has to explicitly guard against: since
    /// <see cref="TriggerController"/>'s membership tracking is independent of <see cref="HazardController"/>'s
    /// enabled flag, a player who never physically left the zone would never get a fresh
    /// <see cref="TriggerEntered"/> for <see cref="HazardController.SetEnabled"/> to resume from — unlike the
    /// old always-polling sweep, which re-noticed a still-standing bystander for free on its very next pass.
    /// </summary>
    [Fact]
    public void SetEnabled_True_ResumesImmediatelyForABystanderWhoNeverLeft()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(1, new Position(500, 750, 0)); // inside Wide Slick
        bundle.Entities.AddPlayer(player);

        var wide = new TriggerTemplate(TemplateId: 90103, Name: "Wide Slick", TriggerType: TriggerType.Hazard, SubType: TriggerSubType.SlowMovement,
            LocationMapId: MapId, ZoneName: "Wide Slick", Value: "0.7");

        bundle.Triggers.SweepTrigger(wide); // enters — effect active
        bundle.Hazards.SetEnabled(90103, false); // disabled — effect cleared, but player is still tracked as trigger-side-inside
        Assert.Equal(1.0, MovementController.SlowFactor(player), 3);

        bundle.Hazards.SetEnabled(90103, true); // re-enabled — must resume for the still-standing bystander right here, no extra sweep needed
        Assert.Equal(0.7, MovementController.SlowFactor(player), 3);
    }

    /// <summary>
    /// See BUGS.md ("IActor.Destroyed is declared and checked everywhere but never actually set to true,
    /// so a disconnected actor's stale object reference is never recognized as gone") for the full
    /// write-up. <see cref="EntityRegistry.RemovePlayer"/> — the real disconnect/character-switch path,
    /// via <see cref="PlayerController.RemoveActor"/> — fully evicts the actor from the registry/spatial
    /// grid but never sets <c>Destroyed = true</c> on the actor object itself, so anything still holding a
    /// direct reference (like this periodic task's own closure) never notices. Remove the Skip once
    /// something in <c>server/src</c> actually marks a removed actor <c>Destroyed</c> to confirm the fix.
    /// </summary>
    [Fact(Skip = "BUGS.md: 'IActor.Destroyed is never actually set to true anywhere' — remove Skip once EntityRegistry.RemovePlayer (or PlayerController.RemoveActor) marks the removed actor Destroyed.")]
    public void DamageOverTime_KeepsTickingADisconnectedPlayer_BecauseDestroyedIsNeverActuallySet()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(6, new Position(200, 200, 0)); // inside Frozen Corridor
        bundle.Entities.AddPlayer(player);

        var row = DamageOverTime("Frozen Corridor");
        bundle.Triggers.SweepTrigger(row); // fresh entry — starts the periodic task, first apply due at 330ms
        bundle.Loop.AdvanceTicks(11); // 363ms — first hit lands
        Assert.Equal(95, player.Health.Hp);

        // Simulate a real disconnect mid-hazard — exactly what EntityRegistry.RemovePlayer (called from
        // PlayerController.RemoveActor on logout/character-switch) does: the actor is fully evicted from
        // the registry (no longer reachable via GetPlayer/Players/the spatial grid) but the object itself
        // is never marked Destroyed. No TriggerExited ever fires either, since TriggerController's own
        // sweep iterates _entities.Players and simply never sees a removed player again — it has no way to
        // know they "left" a zone they're no longer even tracked for.
        bundle.Entities.RemovePlayer(player.Id);
        Assert.Null(bundle.Entities.GetPlayer(player.Id)); // confirms they're genuinely gone from the registry

        bundle.Loop.AdvanceTicks(9); // one more full 330ms tick interval elapses
        // Expected (once fixed): the periodic task's own liveness guard (`player.Destroyed || player.MapId
        // != row.LocationMapId`) should have stopped it — no further damage against an orphaned object.
        // Actual: `player.Destroyed` is still false (nothing ever sets it), so the task keeps firing
        // forever — HP keeps draining on a character nobody can see anymore, and this is a *permanent*
        // per-connection leak (StartPeriodicTask's own scheduled callback is never cancelled either).
        Assert.Equal(95, player.Health.Hp);
    }
}
