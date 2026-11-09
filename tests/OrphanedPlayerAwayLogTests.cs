using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static AutoBattleTestKit;

/// <summary>
/// The away log of an orphan (<see cref="AwayLog"/>), the second half of <see cref="OrphanedPlayerTests"/> (a partial of it, so it shares the world, the characters and the
/// connection helpers): it opens when a hero with Auto-battle on loses its last connection, counts the kills the orphan itself lands, records why and when the driver stopped,
/// is saved through <see cref="AwayLogChanged"/> (kills at most once per <see cref="OrphanConfig.AwayFlushMs"/>, the opening and the stop at once) and is closed when a
/// connection next reaches the hero. The saved columns and <see cref="PlayerService.GetAwayFactsOfAccountAsync"/> are read back from the (in-memory) database. All time is ticks of the
/// manual game loop; the only wall-clock values are the timestamps the log stamps, which the tests bracket.
/// </summary>
public partial class OrphanedPlayerTests
{
    /// <summary>The account <see cref="NewCharacter"/> puts a hero on.</summary>
    private const int HeroAccount = 1;

    private sealed class Counter { public int N; }

    /// <summary>Counts the monsters <paramref name="id"/> lands the killing blow on, whoever the hero is attached to.</summary>
    private static Counter KillsBy(World w, int id)
    {
        var count = new Counter();
        w.Bundle.Events.Subscribe<ActorDamaged>(e => { if (e.TargetDied && e.Target is NpcActor && e.Attacker?.Id == id) count.N++; });
        return count;
    }

    private static List<AwayLogChanged> AwayEvents(World w, int id)
    {
        var events = new List<AwayLogChanged>();
        w.Bundle.Events.Subscribe<AwayLogChanged>(e => { if (e.Owner.Id == id) events.Add(e); });
        return events;
    }

    private static void AssertNoAwayLogSaved(Character row)
    {
        Assert.Null(row.AwaySinceUtc);
        Assert.Null(row.AwayStartLevel);
        Assert.Equal(0, row.AwayKills);
        Assert.Null(row.AwayStopReason);
        Assert.Null(row.AwayStoppedUtc);
        Assert.Null(row.AwayLastLevelUpUtc);
    }

    // ── opening ─────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task AwayLog_OpensWhenAHeroWithAutoBattleOnLeaves_WithTheLevelAtThatMoment_AndIsSaved()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Assert.Null(player.Away);                       // a connected hero has no away log
        player.Level = 3;                               // levelled while it was still connected: the log starts from here
        var before = DateTime.UtcNow;

        await Drop(w, socket, ci);

        var after = DateTime.UtcNow;
        var log = player.Away!;
        Assert.InRange(log.SinceUtc, before, after);
        Assert.Equal(3, log.StartLevel);
        Assert.Equal(0, log.Kills);
        Assert.Null(log.StopReason);
        Assert.Null(log.StoppedUtc);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwaySinceUtc == log.SinceUtc));
        var row = ReadCharacter(w, id);
        Assert.Equal(3, row.AwayStartLevel);
        Assert.Equal(0, row.AwayKills);
        Assert.Null(row.AwayStopReason);
        Assert.Null(row.AwayStoppedUtc);
    }

    [Fact]
    public async Task AwayLog_RecordsWhenAnOrphanLastGainedALevel_SavesItAtOnce_AndNothingForAHeroThatIsStillConnected()
    {
        using var w = new World(new OrphanConfig { AwayFlushMs = 10_000 });
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        w.Bundle.Levels.GrantExp(player, 100);          // 1 -> 2 while connected: there is no log to put it in
        Assert.Equal(2, player.Level);
        Assert.Null(player.Away);
        await Drop(w, socket, ci);
        Assert.Null(player.Away!.LastLevelUpUtc);       // the log opens with no level-up in it
        var events = AwayEvents(w, id);

        var before = DateTime.UtcNow;
        w.Bundle.Levels.GrantExp(player, 175);          // 2 -> 3 as an orphan
        var after = DateTime.UtcNow;

        var up = Assert.Single(events);                  // published at once, not at the next flush
        Assert.InRange(player.Away!.LastLevelUpUtc!.Value, before, after);
        Assert.Equal(player.Away, up.Log);
        Assert.Equal(2, player.Away.StartLevel);         // the starting level stays the level at departure
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayLastLevelUpUtc == player.Away.LastLevelUpUtc));

        var (_, newCi) = Connect(w, "session-2");
        await Select(w, newCi, id);                      // a connection reaches the hero: the whole log is closed, the level-up time with it
        AssertNoAwayLogSaved(ReadCharacter(w, id));
    }

    [Fact]
    public async Task AwayLog_IsNotOpenedWhenTheHeroLeavesWithAutoBattleOff()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var player = await Select(w, ci, id);
        var events = AwayEvents(w, id);
        player.Gold = 5; // saved by the removal's flush: when it has landed, the away columns would have too

        await Drop(w, socket, ci);

        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.Null(player.Away);
        Assert.Empty(events);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).Gold == 5));
        AssertNoAwayLogSaved(ReadCharacter(w, id));
    }

    [Fact]
    public async Task AwayLog_TwoDeparturesInARow_StartAFreshLog_EvenOverAnUnclosedOldOne()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300));
        var first = player.Away!;
        Assert.Equal(1, first.Kills);

        var (socket2, ci2) = Connect(w, "session-2");
        await Select(w, ci2, id);                       // back for a moment...
        player.Level = 2;
        await w.Bundle.Players.PersistAwayLogAsync(id, first with { StopReason = "died", StoppedUtc = first.SinceUtc }); // ...and suppose the close did not stick
        await Drop(w, socket2, ci2);

        var second = player.Away!;
        Assert.True(second.SinceUtc >= first.SinceUtc);
        Assert.Equal(2, second.StartLevel);
        Assert.Equal(0, second.Kills);
        Assert.Null(second.StopReason);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwaySinceUtc == second.SinceUtc));
        var row = ReadCharacter(w, id);
        Assert.Equal((2, 0), (row.AwayStartLevel, row.AwayKills));
        Assert.Null(row.AwayStopReason);                // the old log's stop is gone, not merged
        Assert.Null(row.AwayStoppedUtc);
    }

    // ── counting kills ──────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task AwayLog_CountsTheOrphansOwnKills_NotOnesFromBeforeItLeftNorOnesByOtherPlayers()
    {
        using var w = new World();
        var idA = await NewCharacter(w, "OrphA");
        var idB = await NewCharacter(w, "OrphB", accountId: 2);
        var (socketA, ciA) = Connect(w, "session-a");
        var (_, ciB) = Connect(w, "session-b", accountId: 2);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var killsA = KillsBy(w, idA);
        var a = await SelectWithAutoBattle(w, ciA, idA);
        var b = await Select(w, ciB, idB);
        Assert.True(RunUntil(w.Bundle, () => killsA.N == 1, 300)); // one kill while still connected: not "away"

        Spawn(w.Bundle, Mob(9302, hp: 10), P(1960, 2000));
        Spawn(w.Bundle, Mob(9303, hp: 10), P(2000, 2040));
        await Drop(w, socketA, ciA);
        var farMob = Spawn(w.Bundle, Mob(9304, hp: 10), P(3500, 3500)); // out of A's reach
        CombatController.ApplyDamage(w.Bundle.Events, farMob, b, 1000);  // B (connected) lands a killing blow
        Assert.Equal(0, a.Away!.Kills);                                  // neither the earlier kill nor B's one

        Assert.True(RunUntil(w.Bundle, () => killsA.N == 3, 300));
        Assert.Equal(2, a.Away!.Kills);                                  // only the two the orphan made
        Assert.Null(b.Away);
    }

    [Fact]
    public async Task AwayLog_KillsAreSavedOncePerFlushInterval_NotOnEveryKill()
    {
        using var w = new World(new OrphanConfig { AwayFlushMs = 10_000 });
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        Spawn(w.Bundle, Mob(9302, hp: 10), P(1960, 2000));
        Spawn(w.Bundle, Mob(9303, hp: 10), P(2000, 2040));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwaySinceUtc != null)); // the opening is saved at once
        var events = AwayEvents(w, id);

        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300));
        var flushTick = Now(w.Bundle) + TickMath.ToTicks(10_000, w.Bundle.Loop.Clock.TickLengthMs); // the first unsaved kill schedules the save
        Assert.True(RunUntil(w.Bundle, () => kills.N == 3, 200));
        Assert.True(Now(w.Bundle) < flushTick - 1);
        Ticks(w.Bundle, (int)(flushTick - 1 - Now(w.Bundle)));
        Assert.Empty(events);                                                         // three kills, nothing to save yet
        Assert.Equal(0, ReadCharacter(w, id).AwayKills);

        Ticks(w.Bundle, 1);

        var flush = Assert.Single(events);                                            // one save carries all of them
        Assert.Equal(3, flush.Log.Kills);
        Assert.Null(flush.Log.StopReason);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayKills == 3));
        Assert.Equal(3, player.Away!.Kills);
    }

    // ── how it stops ────────────────────────────────────────────────────────────────────────────────────

    private static async Task AssertStopRecorded(World w, int id, PlayerActor player, string reason, DateTime notBefore, int kills)
    {
        var stop = player.Away!;
        Assert.Equal(reason, stop.StopReason);
        Assert.InRange(stop.StoppedUtc!.Value, notBefore, DateTime.UtcNow);
        Assert.Equal(kills, stop.Kills);

        Ticks(w.Bundle, 1); // the stopped orphan is removed one tick later: the saved stop does not depend on the actor any more
        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayStopReason == reason));
        var row = ReadCharacter(w, id);
        Assert.Equal(stop.SinceUtc, row.AwaySinceUtc);
        Assert.Equal(stop.StartLevel, row.AwayStartLevel);
        Assert.Equal(kills, row.AwayKills);
        Assert.Equal(stop.StoppedUtc, row.AwayStoppedUtc);
    }

    [Fact]
    public async Task AwayLog_Death_RecordsTheReasonTimeAndKillsSoFar_AndIsSavedAlthoughTheActorIsRemoved()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var tough = Spawn(w.Bundle, Mob(9302), P(2000, 2100));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300));
        var events = AwayEvents(w, id);
        var before = DateTime.UtcNow;

        CombatController.ApplyDamage(w.Bundle.Events, player, tough, 1000); // lethal: the driver stops with "died"

        Assert.Equal("died", Assert.Single(events).Log.StopReason);       // published at once, not at the next flush
        await AssertStopRecorded(w, id, player, "died", before, kills: 1);
    }

    [Fact]
    public async Task AwayLog_Find_RecordsTheReasonTimeAndKillsSoFar_AndIsSavedAlthoughTheActorIsRemoved()
    {
        const int stopper = 9300001;
        using var items = new ItemDataOverlay(new ItemTemplate(stopper, "Test Find Stopper", StopsAutoBattle: true));
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300));
        var events = AwayEvents(w, id);
        var before = DateTime.UtcNow;

        w.Bundle.InventoryCtl.AddItem(player, stopper, 1); // the find lands in the orphan's bag: the driver stops with "found"

        Assert.Equal("found", Assert.Single(events).Log.StopReason);      // published at once, not at the next flush
        await AssertStopRecorded(w, id, player, "found", before, kills: 1);
        Assert.True(await WaitFor(() => ReadItems(w, id).Any(i => i.TemplateId == stopper))); // the find itself is saved with the hero
    }

    [Fact]
    public async Task AwayLog_Timeout_RecordsTheReasonAndTime()
    {
        using var w = new World(new OrphanConfig { MaxOrphanMs = 2000 });
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        var before = DateTime.UtcNow;

        Ticks(w.Bundle, 61); // the timeout fires

        await AssertStopRecorded(w, id, player, "timeout", before, kills: 0);
    }

    [Fact]
    public async Task AwayLog_DriverError_RecordsTheReasonAndTime()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        var before = DateTime.UtcNow;

        w.Bundle.AutoBattle.Disable(player, AutoBattleController.ReasonError); // what a failing driver tick does

        await AssertStopRecorded(w, id, player, "error", before, kills: 0);
    }

    // ── closing ─────────────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task AwayLog_IsClearedWhenAConnectionReachesTheOrphan_AndNothingSavesItAgain()
    {
        using var w = new World(new OrphanConfig { AwayFlushMs = 10_000 });
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300)); // a kill whose save is still waiting
        Assert.NotNull(player.AwayFlushId);
        var events = AwayEvents(w, id);

        var (_, newCi) = Connect(w, "session-2");
        await Select(w, newCi, id);                                // no waiting needed: the select returns once the log is closed

        Assert.Null(player.Away);
        Assert.Null(player.AwayFlushId);
        AssertNoAwayLogSaved(ReadCharacter(w, id));
        Ticks(w.Bundle, 800);                                      // well past the interval and the monster's respawn; the hero keeps killing, but as an attached player
        Assert.Empty(events);
        Assert.True(kills.N > 1);
        AssertNoAwayLogSaved(ReadCharacter(w, id));
    }

    [Fact]
    public async Task AwayLog_AnOrphanThatEnded_LeavesItsLogUntilAConnectionComesBack()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var tough = Spawn(w.Bundle, Mob(9302), P(2030, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        CombatController.ApplyDamage(w.Bundle.Events, player, tough, 1000);
        Ticks(w.Bundle, 1);
        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayStopReason == "died"));

        var (_, newCi) = Connect(w, "session-2");
        var loaded = await Select(w, newCi, id); // a fresh actor is loaded from the database

        Assert.NotSame(player, loaded);
        Assert.Null(loaded.Away);
        AssertNoAwayLogSaved(ReadCharacter(w, id));
    }

    // ── reading it back ─────────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task AwayFacts_ShowTheLogTheHeroAndWhetherItFightsRightNow()
    {
        using var w = new World();
        var id = await NewCharacter(w, "Facty");
        var (socket, ci) = Connect(w);
        var tough = Spawn(w.Bundle, Mob(9302), P(2030, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);

        Assert.Null(await w.Bundle.Players.GetAwayFactsOfAccountAsync(HeroAccount)); // an attached hero has no log, so there is nothing to say about its time away

        await Drop(w, socket, ci);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwaySinceUtc != null));
        var away = await w.Bundle.Players.GetAwayFactsOfAccountAsync(HeroAccount);
        Assert.Equal((id, "Facty", 1), (away!.CharacterId, away.HeroName, away.Level));
        Assert.Equal(player.Away, away.Log);
        Assert.True(away.FightingNow);                // the live check: an orphan with Auto-battle on

        CombatController.ApplyDamage(w.Bundle.Events, player, tough, 1000);
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayStopReason == "died"));
        var stopped = await w.Bundle.Players.GetAwayFactsOfAccountAsync(HeroAccount);
        Assert.Equal("died", stopped!.Log!.StopReason);
        Assert.False(stopped.FightingNow);            // stopped, though the actor lingers until the next tick
        Ticks(w.Bundle, 1);
        Assert.False((await w.Bundle.Players.GetAwayFactsOfAccountAsync(HeroAccount))!.FightingNow);

        Assert.Null(await w.Bundle.Players.GetAwayFactsOfAccountAsync(424242));
    }

    [Fact]
    public async Task AwayFacts_AfterARestart_StayReadable_WithNobodyFighting_UntilAConnectionComesBack()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301, hp: 10), P(2040, 2000));
        var kills = KillsBy(w, id);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Assert.True(RunUntil(w.Bundle, () => kills.N == 1, 300));
        w.Bundle.AutoBattle.Disable(player, AutoBattleController.ReasonTimeout); // the last thing saved: kills so far and a stop
        Assert.True(await WaitFor(() => ReadCharacter(w, id).AwayStopReason == "timeout"));

        // A new process: same database, no actors at all (orphans are not restored).
        using var restarted = TestServices.Build(grid: TestServices.MakeGrid(), provider: w.Provider, worldConfig: new WorldConfig { DefaultMapId = Open });
        var facts = await restarted.Players.GetAwayFactsOfAccountAsync(HeroAccount);

        Assert.Equal("timeout", facts!.Log!.StopReason);
        Assert.Equal(1, facts.Log.Kills);
        Assert.False(facts.FightingNow);
        await restarted.Characters.AttachOrCreateAsync(id);
        Assert.Null(await restarted.Players.GetAwayFactsOfAccountAsync(HeroAccount));       // the first connection after the restart closes it: no log, no facts
        AssertNoAwayLogSaved(ReadCharacter(w, id));
    }

    [Fact]
    public async Task AwayFacts_OfAnAccountWithSeveralHeroes_AreThoseOfTheOneThatLeftLast()
    {
        using var w = new World();
        var older = await NewCharacter(w, "Older");
        var newer = await NewCharacter(w, "Newer");
        var noLog = await NewCharacter(w, "NoLog");
        var other = await NewCharacter(w, "Other", accountId: 2);
        var now = DateTime.UtcNow;
        await PlantAwayLogAsync(w, older, new AwayLog(now.AddHours(-9), 2, 5, null, null));
        await PlantAwayLogAsync(w, newer, new AwayLog(now.AddHours(-3), 4, 1, null, null));
        await PlantAwayLogAsync(w, other, new AwayLog(now.AddHours(-1), 1, 0, null, null));

        var facts = await w.Bundle.Players.GetAwayFactsOfAccountAsync(HeroAccount);

        Assert.Equal((newer, "Newer"), (facts!.CharacterId, facts.HeroName));
        Assert.Equal(4, facts.Log!.StartLevel);
        Assert.NotEqual(noLog, facts.CharacterId);
    }

    [Fact]
    public void TheAwayColumns_AreWrittenAndReadAsOneLog_AndClearedWithNull()
    {
        var log = new AwayLog(new DateTime(2026, 11, 5, 8, 0, 0, DateTimeKind.Utc), 3, 17, "died", new DateTime(2026, 11, 5, 9, 0, 0, DateTimeKind.Utc), new DateTime(2026, 11, 5, 8, 30, 0, DateTimeKind.Utc));
        var row = new Character { Level = 7 };
        Assert.False(row.HasAway);
        Assert.Null(row.ReadAway());

        row.WriteAway(log);

        Assert.True(row.HasAway);
        Assert.Equal(log, row.ReadAway());
        Assert.Equal((log.SinceUtc, 3, 17, "died"), (row.AwaySinceUtc, row.AwayStartLevel, row.AwayKills, row.AwayStopReason));

        row.AwayStartLevel = null;                                  // a log saved before the start level was recorded starts at the current level
        Assert.Equal(7, row.ReadAway()!.StartLevel);

        row.WriteAway(null);

        Assert.False(row.HasAway);
        Assert.Null(row.ReadAway());
        Assert.Equal((null, null, 0, null, null, null), (row.AwaySinceUtc, row.AwayStartLevel, row.AwayKills, row.AwayStopReason, row.AwayStoppedUtc, row.AwayLastLevelUpUtc));
    }

    private static async Task PlantAwayLogAsync(World w, int id, AwayLog log)
    {
        using var scope = w.Provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        (await db.Characters.FirstAsync(c => c.Id == id)).WriteAway(log);
        await db.SaveChangesAsync();
    }
}
