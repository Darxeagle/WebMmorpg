using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Joystick movement: <see cref="MovementController.MoveInDirection"/> (one bounded, obstacle-clipped leg per
/// request), <see cref="MovementController.StopMoving"/> (the single "interrupt + publish ActorMoveStopped"
/// helper) and the <see cref="MovementService.HandleMoveDirAsync"/>/<see cref="MovementService.StopMoveAsync"/>
/// wrappers the <c>MoveDir</c>/<c>StopMove</c> packets land on. The packet parsing in
/// <c>WebSocketHandler</c> has no test harness and is deliberately kept to a few lines.
///
/// One big open walkable square with a single rectangular obstacle (a hole) east of the free-field start
/// point. Walking happens against real wall-clock time (<see cref="MovementMath.Interpolate"/>) while
/// arrivals fire on the manual tick loop, so tests that need an actor "half way along its leg" move the
/// leg's start/arrival timestamps back instead of sleeping, and compare with a small tolerance.
/// </summary>
[Collection("MapData tests")]
public class MoveInDirectionTests
{
    private const string MapId = "test_move_in_direction";

    // Free-field start: far from every wall, so a 100-120 px leg in any direction is unobstructed.
    private static readonly Position Start = new(1000, 2000, 0);

    // The obstacle is x 2150..2400, y 1500..2500; this start sits 100 px west of its west face.
    private static readonly Position NearWall = new(2100, 2000, 0);

    // 1 px west of the west face (x = 2149 reads walkable, x = 2150 is the boundary).
    private static readonly Position PressedAgainstWall = new(2149, 2000, 0);

    public MoveInDirectionTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps_move_in_direction", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps_move_in_direction"));
    }

    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[
             [[0,0],[4000,0],[4000,4000],[0,4000],[0,0]],
             [[2150,1500],[2150,2500],[2400,2500],[2400,1500],[2150,1500]]
           ]}}
        ]}
        """;

    private static PlayerActor MakePlayer(TestServiceBundle bundle, int id, Position pos, double movementSpeed = 100)
    {
        var player = new PlayerActor { Id = id, Type = EntityType.player, MapId = MapId, MovementSpeed = movementSpeed, Movement = new MovementState { Pos = pos }, Health = new HealthState { Hp = 100, MaxHp = 100 } };
        bundle.Entities.AddPlayer(player);
        return player;
    }

    private sealed class Recorder
    {
        public readonly List<ActorMoveStarted> Starts = new();
        public readonly List<ActorMoveStopped> Stops = new();
    }

    private static Recorder Record(TestServiceBundle bundle, int actorId)
    {
        var r = new Recorder();
        bundle.Events.Subscribe<ActorMoveStarted>(e => { if (e.Actor.Id == actorId) r.Starts.Add(e); });
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == actorId) r.Stops.Add(e); });
        return r;
    }

    /// <summary>Makes the actor's current walk look <paramref name="ms"/> older without waiting — the interpolated position moves along the leg, the tick-scheduled arrival is untouched.</summary>
    private static void AgeCurrentWalk(PlayerActor player, long ms)
    {
        player.Movement.StartTimeMs -= ms;
        player.Movement.ArrivalTimeMs -= ms;
    }

    private static void ApplyBuff(TestServiceBundle bundle, PlayerActor player, string buffId)
    {
        player.Battle.ApplyEffectSingle(new BuffEffect { BuffId = buffId, Duration = new StatValue(60f), Power = new StatValue(1) }, 1f, bundle.BattleCtx);
    }

    // ── free-field leg geometry ─────────────────────────────────────────────

    // Compass: 0 = east (+X), 90 = south (+Y), clockwise — MovementController.Displace's convention.
    // Expected points are speed(100) * LegMs(1s) = 100 px away, rounded to whole px.
    [Theory]
    [InlineData(0, 1100, 2000)]
    [InlineData(90, 1000, 2100)]
    [InlineData(180, 900, 2000)]
    [InlineData(270, 1000, 1900)]
    [InlineData(45, 1071, 2071)]
    [InlineData(135, 929, 2071)]
    [InlineData(225, 929, 1929)]
    [InlineData(315, 1071, 1929)]
    [InlineData(30, 1087, 2050)]
    [InlineData(359, 1100, 1998)]
    [InlineData(450, 1000, 2100)]   // wraps: 450 == 90
    [InlineData(-90, 1000, 1900)]   // wraps: -90 == 270
    public void FreeField_LegEndsOneLegMsOfWalkingAwayInTheCompassDirection_WithExactlyOneMoveStart(double deg, int expectedX, int expectedY)
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, deg);

        Assert.True(player.Movement.IsMoving);
        var expected = new Position(expectedX, expectedY, 0);
        Assert.Equal(expected, player.Movement.DestPos);
        var started = Assert.Single(rec.Starts);
        Assert.Equal(Start, started.Start);
        Assert.Equal(expected, started.Dest);
        Assert.Equal(expected, started.FinalDest); // a single direct leg, not a pathfound multi-hop walk
        Assert.Empty(rec.Stops);

        bundle.Loop.AdvanceTicks(40); // 1000 ms = 31 ticks

        Assert.False(player.Movement.IsMoving);
        Assert.Equal(expected, player.Position);
        var stopped = Assert.Single(rec.Stops);
        Assert.Equal(expected, stopped.Pos);
        Assert.Single(rec.Starts); // arrival of a leg never starts another one by itself
    }

    [Fact]
    public void FreeField_LegTakesAboutLegMs_WhateverTheSpeed()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start, movementSpeed: 250);

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.Equal(new Position(1250, 2000, 0), player.Movement.DestPos); // 250 px/s * 1 s
        Assert.InRange(player.Movement.ArrivalTimeMs - player.Movement.StartTimeMs, MovementController.LegMs, MovementController.LegMs + 5);
    }

    [Fact]
    public void FreeField_SlowShortensTheLeg_SoItStillTakesAboutLegMs()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        bundle.Effects.ApplyBuffByDuration(player, player, "hazard_slow", durationMs: 60000, power: -50); // half speed

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.Equal(new Position(1050, 2000, 0), player.Movement.DestPos); // 50 px/s * 1 s, not 100
        Assert.InRange(player.Movement.ArrivalTimeMs - player.Movement.StartTimeMs, MovementController.LegMs, MovementController.LegMs + 5);
    }

    [Fact]
    public void FreeField_MoveSpeedBonusLengthensTheLeg()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        bundle.Effects.ApplyBuffByDuration(player, player, "pixies_grace", durationMs: 60000); // +20 move speed (skills.json)

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.Equal(new Position(1120, 2000, 0), player.Movement.DestPos);
    }

    [Fact]
    public void SlowAppliedMidLeg_ReanchorsTheSameDestination_OnTheExistingMechanism()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        bundle.MovementCtl.MoveInDirection(player, 0);
        var dest = player.Movement.DestPos;
        var arrival = player.Movement.ArrivalTimeMs;

        bundle.Effects.ApplyBuffByDuration(player, player, "hazard_slow", durationMs: 60000, power: -50);

        Assert.True(player.Movement.IsMoving);
        Assert.Equal(dest, player.Movement.DestPos); // same end point, just reached later — RecalculateSpeed needs no direction-specific handling
        Assert.True(player.Movement.ArrivalTimeMs > arrival);
    }

    // ── obstacles ───────────────────────────────────────────────────────────

    [Fact]
    public void TowardAnObstacle_LegIsClippedAtItNotDetoured_WithExactlyOneMoveStart()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, NearWall);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 0); // 100 px east would end inside the 2150..2400 obstacle

        var started = Assert.Single(rec.Starts);
        Assert.Equal(NearWall, started.Start);
        Assert.Equal(new Position(2149, 2000, 0), started.Dest); // 1 px short of the 2150 face (never ON the edge — see StopShortOfEdge), not at 2200 and not routed around the block
        Assert.Equal(started.Dest, started.FinalDest);

        bundle.Loop.AdvanceTicks(40);

        Assert.Single(rec.Starts); // a detour would have chained several legs; clipping is one
        var stopped = Assert.Single(rec.Stops);
        Assert.Equal(started.Dest, stopped.Pos);
        Assert.False(player.Movement.IsMoving);
    }

    [Fact]
    public void BlockedWhileIdle_PublishesNothingAtAll()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, PressedAgainstWall);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 0);
        bundle.MovementCtl.MoveInDirection(player, 0); // a held stick keeps re-sending: still nothing
        bundle.Loop.AdvanceTicks(10);

        Assert.False(player.Movement.IsMoving);
        Assert.Equal(PressedAgainstWall, player.Position);
        Assert.Empty(rec.Starts);
        Assert.Empty(rec.Stops);
    }

    // Regression for the wall-shuffle: the walkable-area test accepts a segment that ENDS on its boundary but
    // rejects one that STARTS there, so a leg that came to rest exactly on an edge made the next request take
    // ClipToNavigable's "start is not walkable" hop and the one after that step back onto the edge — a
    // MoveStart/MoveStop pair (plus a player DB write) per keepalive for as long as the stick was held.
    [Theory]
    [InlineData(0)]    // straight into the wall
    [InlineData(20)]   // at a slant
    [InlineData(340)]
    [InlineData(45)]
    [InlineData(315)]
    public void StickHeldIntoAWall_SettlesInSilence_NeverShufflingOnAndOffTheEdge(double deg)
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, NearWall);
        var rec = Record(bundle, 1);

        for (var press = 0; press < 20; press++) // ~2.5 Hz keepalive for 8 s; each leg runs its course before the next press
        {
            bundle.MovementCtl.MoveInDirection(player, deg);
            bundle.Loop.AdvanceTicks(40);
        }

        var settledAt = player.Position;
        Assert.InRange(settledAt.X, 2100, 2149);                 // never on or past the 2150 face
        var eventsWhileSettling = rec.Starts.Count + rec.Stops.Count;

        for (var press = 0; press < 10; press++)
        {
            bundle.MovementCtl.MoveInDirection(player, deg);
            bundle.Loop.AdvanceTicks(40);
        }

        Assert.Equal(settledAt, player.Position);
        Assert.Equal(eventsWhileSettling, rec.Starts.Count + rec.Stops.Count); // pressed against the wall: nothing published at all
    }

    [Fact]
    public void RawLegEndExactlyOnTheMapEdge_StopsOnePixelShort_SoTheNextPressIsSilent()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, new Position(1000, 3900, 0));
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 90); // 100 px south: the raw end (1000,4000) IS the map's boundary, which reads "clear" as a segment end
        bundle.Loop.AdvanceTicks(40);

        Assert.Equal(new Position(1000, 3999, 0), player.Position); // strictly inside, not on the edge
        var eventsAfterFirstLeg = rec.Starts.Count + rec.Stops.Count;

        bundle.MovementCtl.MoveInDirection(player, 90);
        bundle.Loop.AdvanceTicks(40);

        Assert.Equal(new Position(1000, 3999, 0), player.Position);
        Assert.Equal(eventsAfterFirstLeg, rec.Starts.Count + rec.Stops.Count);
    }

    [Fact]
    public void BlockedWhileAlreadyWalking_PublishesAStopAtTheInterpolatedPosition_AndCancelsTheOldArrival()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, PressedAgainstWall);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 270); // north along the wall face: free for 100 px
        AgeCurrentWalk(player, 500);                     // now about half way: (2149, ~1950)
        bundle.MovementCtl.MoveInDirection(player, 0);   // east: straight into the wall

        Assert.False(player.Movement.IsMoving);
        Assert.Single(rec.Starts);                       // the blocked request itself starts nothing
        var stopped = Assert.Single(rec.Stops);
        Assert.Equal(2149, stopped.Pos.X);
        Assert.InRange(stopped.Pos.Y, 1940, 1960);       // where the actor really was, not the abandoned destination
        Assert.Equal(stopped.Pos, player.Position);

        bundle.Loop.AdvanceTicks(40);                    // the abandoned leg's arrival must not fire
        Assert.Single(rec.Stops);
        Assert.Equal(stopped.Pos, player.Position);
    }

    // ── movement-control claims ─────────────────────────────────────────────

    [Fact]
    public void Rooted_IsRefused_NothingStartsOrPublishes()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        ApplyBuff(bundle, player, "root");
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.False(player.Movement.IsMoving);
        Assert.Equal(Start, player.Position);
        Assert.Empty(rec.Starts);
        Assert.Empty(rec.Stops);
    }

    [Fact]
    public void Feared_IsRefused()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        ApplyBuff(bundle, player, "fear");
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.False(player.Movement.IsMoving);
        Assert.Empty(rec.Starts);
    }

    [Fact]
    public void FearFleeInFlight_IsLeftUntouched()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        ApplyBuff(bundle, player, "fear");
        bundle.MovementCtl.StartFleeFrom(player, new Position(900, 2000, 0)); // flees east
        var flee = player.Movement.DestPos;
        var scheduled = player.Movement.ScheduledId;
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 180);

        Assert.True(player.Movement.IsMoving);
        Assert.Equal(flee, player.Movement.DestPos);
        Assert.Equal(scheduled, player.Movement.ScheduledId);
        Assert.Empty(rec.Starts);
        Assert.Empty(rec.Stops);
    }

    [Fact]
    public void ChargingDashInFlight_IsNotStranded_AndStillLandsAndFiresItsArrival()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var arrived = 0;
        bundle.MovementCtl.ChargeTo(player, new Position(1000, 2300, 0), speed: 300, a => arrived++); // 300 px at 300 px/s
        var dashDest = player.Movement.DestPos;
        var scheduled = player.Movement.ScheduledId;
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 0);

        Assert.True(player.Movement.IsMoving);
        Assert.Equal(dashDest, player.Movement.DestPos);
        Assert.Equal(scheduled, player.Movement.ScheduledId);
        Assert.Empty(rec.Starts);
        Assert.Empty(rec.Stops);

        bundle.Loop.AdvanceTicks(40);

        Assert.Equal(1, arrived);                       // the dash's own onArrived (its hit) was not lost
        Assert.Equal(dashDest, player.Position);
        Assert.False(player.Battle.HasStatusEffect(StatusEffectKind.Charging));
        var stopped = Assert.Single(rec.Stops);
        Assert.Equal(dashDest, stopped.Pos);
    }

    // ── retarget ────────────────────────────────────────────────────────────

    [Fact]
    public void SecondMoveDirBeforeArrival_RetargetsFromTheInterpolatedPosition_WithNoStrayStop()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.MoveInDirection(player, 90); // south: (1000,2000) -> (1000,2100), arrival at tick 31
        bundle.Loop.AdvanceTicks(15);
        AgeCurrentWalk(player, 500);                    // about half way: (1000, ~2050)
        bundle.MovementCtl.MoveInDirection(player, 0);  // turn east, arrival at tick 15 + 31 = 46

        Assert.Equal(2, rec.Starts.Count);              // one MoveStart per request, nothing else yet
        var second = rec.Starts[1];
        Assert.Equal(1000, second.Start.X);
        Assert.InRange(second.Start.Y, 2040, 2065);     // started from where it really was, not from (1000,2000) nor (1000,2100)
        Assert.Equal(new Position(second.Start.X + 100, second.Start.Y, 0), second.Dest);

        bundle.Loop.AdvanceTicks(18);                   // tick 33: past the REPLACED leg's arrival tick (31)
        Assert.Empty(rec.Stops);                        // that arrival was cancelled — no stray ActorMoveStopped
        Assert.True(player.Movement.IsMoving);

        bundle.Loop.AdvanceTicks(15);                   // tick 48: past the live leg's arrival
        var stopped = Assert.Single(rec.Stops);
        Assert.Equal(second.Dest, stopped.Pos);
        Assert.Equal(second.Dest, player.Position);
        Assert.False(player.Movement.IsMoving);
    }

    [Fact]
    public void KeepaliveWithTheSameDirection_ExtendsTheWalk_AndOnlyTheLastLegArrives()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var rec = Record(bundle, 1);

        // The client re-sends about every 400 ms (12 ticks) while the stick is held: legs overlap and each
        // one replaces the last, so the walk is continuous and ends only after the final leg runs out.
        for (var i = 0; i < 4; i++)
        {
            bundle.MovementCtl.MoveInDirection(player, 0);
            bundle.Loop.AdvanceTicks(12);
        }

        Assert.Equal(4, rec.Starts.Count);
        Assert.Empty(rec.Stops);                        // never reached an arrival while "held"
        Assert.True(player.Movement.IsMoving);

        bundle.Loop.AdvanceTicks(40);                   // stick released / client gone: the last leg simply runs out
        Assert.Single(rec.Stops);
        Assert.False(player.Movement.IsMoving);
    }

    // ── StopMoving ──────────────────────────────────────────────────────────

    [Fact]
    public void StopMoving_PublishesAtTheInterpolatedPosition_AndCancelsTheArrival()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        bundle.MovementCtl.MoveInDirection(player, 0); // (1000,2000) -> (1100,2000)
        AgeCurrentWalk(player, 500);                   // about half way
        var rec = Record(bundle, 1);

        bundle.MovementCtl.StopMoving(player);

        var stopped = Assert.Single(rec.Stops);
        Assert.InRange(stopped.Pos.X, 1040, 1065);
        Assert.Equal(2000, stopped.Pos.Y);
        Assert.Equal(stopped.Pos, player.Position);
        Assert.False(player.Movement.IsMoving);
        Assert.Null(player.Movement.ScheduledId);

        bundle.Loop.AdvanceTicks(40);                  // the cancelled arrival must not fire (it would publish a second stop at (1100,2000))
        Assert.Single(rec.Stops);
        Assert.Equal(stopped.Pos, player.Position);
    }

    [Fact]
    public void StopMoving_IsIdempotent_AnIdleActorPublishesNothing()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var rec = Record(bundle, 1);

        bundle.MovementCtl.StopMoving(player); // never moved
        Assert.Empty(rec.Stops);

        bundle.MovementCtl.MoveInDirection(player, 0);
        bundle.MovementCtl.StopMoving(player);
        bundle.MovementCtl.StopMoving(player); // already stopped
        bundle.MovementCtl.StopMoving(player);
        Assert.Single(rec.Stops);

        bundle.Loop.AdvanceTicks(40);
        Assert.Single(rec.Stops);
    }

    [Fact]
    public void StopMoving_IsRefusedDuringADash_ButIgnoreMovementClaimStillStopsIt()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 1, Start);
        var arrived = 0;
        bundle.MovementCtl.ChargeTo(player, new Position(1000, 2300, 0), speed: 300, a => arrived++);
        var dashDest = player.Movement.DestPos;
        var rec = Record(bundle, 1);

        bundle.MovementCtl.StopMoving(player);

        Assert.True(player.Movement.IsMoving);          // a release of the stick must not strand the dash
        Assert.Equal(dashDest, player.Movement.DestPos);
        Assert.Empty(rec.Stops);

        // The two SkillsController call sites keep their pre-refactor behavior (they never deferred to a
        // claim) by passing this flag: it still interrupts and publishes.
        bundle.MovementCtl.StopMoving(player, ignoreMovementClaim: true);

        Assert.False(player.Movement.IsMoving);
        Assert.Single(rec.Stops);
        bundle.Loop.AdvanceTicks(40);
        Assert.Equal(0, arrived);                       // the stranded dash never reports its arrival, exactly as before
    }

    // ── MovementService wrappers (what the packets call) ────────────────────

    [Fact]
    public async Task Service_HandleMoveDirAsync_WalksTheActor_AndStopMoveAsyncStopsIt()
    {
        using var bundle = TestServices.Build();
        var player = MakePlayer(bundle, 7, Start);
        var rec = Record(bundle, 7);

        await bundle.Movement.HandleMoveDirAsync(7, 90);
        Assert.True(player.Movement.IsMoving);
        Assert.Equal(new Position(1000, 2100, 0), player.Movement.DestPos);

        AgeCurrentWalk(player, 500);
        await bundle.Movement.StopMoveAsync(7);

        Assert.False(player.Movement.IsMoving);
        var stopped = Assert.Single(rec.Stops);
        Assert.InRange(stopped.Pos.Y, 2040, 2065);
    }

    [Fact]
    public async Task Service_NoActiveActor_IsALoggedNoOp_NotAnException()
    {
        using var bundle = TestServices.Build();

        await bundle.Movement.HandleMoveDirAsync(404, 0);
        await bundle.Movement.StopMoveAsync(404);
    }
}

/// <summary>
/// The third former hand-copied "InterruptMovement + ActorMoveStopped" pair, in
/// <see cref="SkillsController"/>'s plant-before-casting branch (a skill with no approach phase). Its two
/// siblings are covered by <c>ApproachControllerTests.AlreadyInRange_StopsAnInFlightMove_...</c> and
/// <c>SwingCombatTests.EngageRequest_QueuedOnCooldown_StopsAnyInFlightMovement_...</c>.
/// </summary>
public class PlantBeforeCastingStopTests
{
    private const int WhirlwindSlash = 2; // self-centred AoE: no target, no ground point, so no approach

    [Fact]
    public async Task SelfCastWhileWalking_PlantsTheCaster_AndPublishesExactlyOneStopAtItsPosition()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var stops = new List<ActorMoveStopped>();
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == 1) stops.Add(e); });

        await bundle.Movement.HandleMoveRequestAsync(1, new Position(player.Position.X + 1000, player.Position.Y, 0));
        Assert.True(player.Movement.IsMoving);

        await bundle.Skills.HandleCastStartAsync(1, WhirlwindSlash, null, null);

        Assert.False(player.Movement.IsMoving);
        var stopped = Assert.Single(stops);
        Assert.Equal(player.Position, stopped.Pos);
        Assert.Null(player.Movement.ScheduledId);
    }

    [Fact]
    public async Task SelfCastWhileStanding_PublishesNoStop()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var stopCount = 0;
        bundle.Events.Subscribe<ActorMoveStopped>(e => { if (e.Actor.Id == 1) stopCount++; });

        await bundle.Skills.HandleCastStartAsync(1, WhirlwindSlash, null, null);

        Assert.Equal(0, stopCount); // idempotent: a standing caster has nothing to stop
    }
}
