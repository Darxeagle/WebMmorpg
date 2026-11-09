using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static AutoBattleTestKit;

/// <summary>
/// The offline-surviving actor: a character whose Auto-battle is ENABLED when its connection goes away stays in the world as an
/// ORPHAN (<see cref="PlayerActor.Orphaned"/>) — fighting, earning and persisting exactly like a connected player, just with no
/// route for the owner-only packets — until it dies, changes map, times out, or a returning client attaches to it
/// (<see cref="CharacterService.SelectAsync"/>: the SAME actor object, never a rebuild). These tests drive the two entry points
/// <c>WebSocketHandler</c> calls — <see cref="CharacterService.SelectAsync"/> on SelectCharacter and
/// <see cref="CharacterService.DisconnectAsync"/> when the socket is gone — with real <see cref="ConnectionInfo"/>s registered in a
/// real <see cref="ConnectionManager"/> (fake sockets), so the routing, the takeover and the orphan lifecycle are exercised together,
/// in the very orders the handler produces them. The handler itself has no test harness (nothing in this repo drives a real socket);
/// what is left in it is packet parsing and the two calls above.
///
/// Everything runs on the manual game loop, so all time is ticks (33 ms each). Characters live in a real (in-memory) DB so the
/// persistence half — the final flush and what an orphan earns — can be read back. Private maps keep the real geometry out of it,
/// hence the "MapData tests" collection (<see cref="MapDataTestCollection"/>).
/// </summary>
[Collection("MapData tests")]
public partial class OrphanedPlayerTests
{
    private const string Open = "test_orph_open";
    private const string Other = "test_orph_other";

    private static readonly Position Home = P(2000, 2000);

    public OrphanedPlayerTests()
    {
        LoadMaps("webrpg_test_maps_orphans", (Open, "[3000,3000]", ""), (Other, "[500,500]", ""));
    }

    // ── fixtures (the shared ones — maps, Mob/Spawn, tick helpers — live in AutoBattleTestKit) ──────────

    private sealed class World : IDisposable
    {
        public TestServiceBundle Bundle { get; }
        public ServiceProvider Provider { get; }
        /// <summary>The bus the spatial grid publishes its visibility events on (TestServices.Build gives the controllers a separate bus of their own; in production they are one).</summary>
        public GameEventBus GridEvents { get; } = new();
        public World(OrphanConfig orphanConfig = null)
        {
            var dbName = Guid.NewGuid().ToString(); // captured once: the options lambda runs per DbContext, and every scope must see the same database
            var services = new ServiceCollection();
            services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
            Provider = services.BuildServiceProvider();
            Bundle = TestServices.Build(grid: TestServices.MakeGrid(GridEvents), provider: Provider, combatConfig: new CombatConfig { MinDamage = 10, MaxDamage = 10 }, orphanConfig: orphanConfig, worldConfig: new WorldConfig { DefaultMapId = Open });
        }
        public void Dispose() { Bundle.Dispose(); Provider.Dispose(); }
    }

    private static async Task<int> NewCharacter(World w, string name = "Orph", int accountId = 1)
    {
        using var scope = w.Provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var ch = new Character { AccountId = accountId, Name = name, Level = 1, X = Home.X, Y = Home.Y, Z = 0, MapId = Open };
        db.Characters.Add(ch);
        await db.SaveChangesAsync();
        return ch.Id;
    }

    private static Character ReadCharacter(World w, int id)
    {
        using var scope = w.Provider.CreateScope();
        return scope.ServiceProvider.GetRequiredService<GameDbContext>().Characters.AsNoTracking().First(c => c.Id == id);
    }

    private static List<CharacterItem> ReadItems(World w, int id)
    {
        using var scope = w.Provider.CreateScope();
        return scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterItems.AsNoTracking().Where(i => i.CharacterId == id).ToList();
    }

    private static List<CharacterQuest> ReadQuests(World w, int id)
    {
        using var scope = w.Provider.CreateScope();
        return scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterQuests.AsNoTracking().Where(q => q.CharacterId == id).ToList();
    }

    private static async Task<bool> WaitFor(Func<bool> condition, int timeoutMs = 3000)
    {
        for (var waited = 0; waited < timeoutMs; waited += 20)
        {
            if (condition()) return true;
            await Task.Delay(20);
        }
        return condition();
    }

    private static NpcTemplate Mob(int id, int hp = 100000, int speed = 0, LootEntry[] loot = null) => AutoBattleTestKit.Mob(Open, id, hp, speed, loot);

    /// <summary>A freshly authenticated connection (no character selected yet), registered the way the handler does after Auth.</summary>
    private static (RecordingWebSocket socket, ConnectionInfo ci) Connect(World w, string sessionId = "session-1", int accountId = 1)
    {
        var socket = new RecordingWebSocket();
        var ci = new ConnectionInfo { Socket = socket, AccountId = accountId, CharacterId = 0, SessionId = sessionId };
        w.Bundle.Connections.Register(ci);
        return (socket, ci);
    }

    private static Task<PlayerActor> Select(World w, ConnectionInfo ci, int characterId) => w.Bundle.Characters.SelectAsync(ci, characterId);

    /// <summary>SelectCharacter, then the client switches Auto-battle on.</summary>
    private static async Task<PlayerActor> SelectWithAutoBattle(World w, ConnectionInfo ci, int characterId, params int[] skills)
    {
        var player = await Select(w, ci, characterId);
        w.Bundle.AutoBattle.Enable(player, skills);
        Assert.True(player.AutoBattle.Enabled);
        return player;
    }

    /// <summary>The socket is gone: what the handler's <c>finally</c> does.</summary>
    private static Task Drop(World w, RecordingWebSocket socket, ConnectionInfo ci) => w.Bundle.Characters.DisconnectAsync(socket, ci);

    // ── the socket closes: kept or removed ──────────────────────────────────────────────────────────────

    [Fact]
    public async Task SocketClose_WithAutoBattleOff_RemovesTheActor_PublishesTheDespawn_AndFlushesEverything()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var player = await Select(w, ci, id);
        var despawns = new List<ActorDespawned>();
        w.Bundle.Events.Subscribe<ActorDespawned>(despawns.Add);

        // In-memory-only progress that no change event has saved yet: only a FULL flush on the way out can persist it.
        player.Movement.Pos = P(2100, 2050);
        player.Gold = 77;
        player.Level = 2;
        player.Exp = 5;
        player.Inventory.Items.Add(new ItemInstance { Id = 501, TemplateId = 1, Count = 3 });
        player.Quests[7] = new QuestProgress { State = QuestState.Active, Progress = 2 };

        await Drop(w, socket, ci); // Auto-battle was never on

        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.Equal(id, ((PlayerActor)Assert.Single(despawns).Entity).CharacterId);
        Assert.False(w.Bundle.Connections.TryGetByCharacterId(id, out _));
        Assert.True(await WaitFor(() => ReadQuests(w, id).Count == 1 && ReadItems(w, id).Count == 1 && ReadCharacter(w, id).Gold == 77));
        var row = ReadCharacter(w, id);
        Assert.Equal((2100, 2050, Open), (row.X, row.Y, row.MapId));
        Assert.Equal((2, 5, 77), (row.Level, row.Experience, row.Gold));
        var item = ReadItems(w, id).Single();
        Assert.Equal((501, 1, 3), (item.InstanceId, item.TemplateId, item.Count));
        var quest = ReadQuests(w, id).Single();
        Assert.Equal((7, (int)QuestState.Active, 2), (quest.QuestId, quest.State, quest.Progress));
    }

    [Fact]
    public async Task SocketClose_WithAutoBattleOn_KeepsTheActorFighting_NoDespawn_NoCancels_NoRoute()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Ticks(w.Bundle, 3);
        Assert.True(Casting(w.Bundle, player));
        var despawns = new List<ActorDespawned>();
        var interrupts = new List<CastInterrupted>();
        w.Bundle.Events.Subscribe<ActorDespawned>(despawns.Add);
        w.Bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == id) interrupts.Add(e); });

        await Drop(w, socket, ci);

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.True(player.Orphaned);
        Assert.True(player.AutoBattle.Enabled);            // invariant: Orphaned => AutoBattle.Enabled
        Assert.NotNull(player.OrphanTimeoutId);
        Assert.False(w.Bundle.Connections.TryGetByCharacterId(id, out _)); // ORPHANED = actor, no route
        Assert.True(Casting(w.Bundle, player));            // nothing was cancelled
        Assert.Empty(despawns);
        Assert.Empty(interrupts);
        Assert.Same(player, w.Bundle.Grid.GetNearby(Open, player.Position).Single(e => e.Id == id)); // still in the grid, as the very same object

        var hp = monster.Health.Hp;
        Ticks(w.Bundle, 120);
        Assert.True(monster.Health.Hp < hp);               // it keeps hitting with nobody connected
        Assert.Equal("fighting", player.AutoBattle.PublishedStatus);
        Assert.Empty(despawns);
        await w.Bundle.Connections.SendToCharacterJsonAsync(id, new { type = "X" }); // every owner-only send finds no route and is skipped
        Assert.Empty(socket.Sent);
    }

    [Fact]
    public async Task SocketClose_AfterAnExplicitAutoBattleOff_RemovesTheActor()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Ticks(w.Bundle, 3);

        // The client sends SetAutoBattle(false) and then closes: one FIFO queue orders the off before the detach.
        await w.Bundle.AutoBattleSvc.SetAutoBattleAsync(id, false, null);
        await Drop(w, socket, ci);

        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.False(Casting(w.Bundle, player));
    }

    [Fact]
    public async Task SocketClose_OfAConnectionWithNoCharacter_TouchesNoActor()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (_, ci) = Connect(w, "session-a");
        var (lobbySocket, lobby) = Connect(w, "session-b");
        var player = await SelectWithAutoBattle(w, ci, id);

        await Drop(w, lobbySocket, lobby); // the account-level connection that never picked anyone

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(id, out var routed));
        Assert.Same(ci, routed);
    }

    [Fact]
    public async Task DetachPlayer_WhileAConnectionIsRouted_IsDropped()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (_, ci) = Connect(w);
        var player = await SelectWithAutoBattle(w, ci, id);

        // A late detach queued by a superseded connection runs after a newer one was routed: it must not touch the actor.
        w.Bundle.Characters.DetachPlayer(id);

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
    }

    [Fact]
    public async Task Detach_OfAnAlreadyOrphanedActor_ChangesNothing_AndDetachOfNobodyIsHarmless()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        var timer = player.OrphanTimeoutId;

        w.Bundle.Characters.DetachPlayer(id);
        w.Bundle.Characters.DetachPlayer(424242);

        Assert.True(player.Orphaned);
        Assert.Equal(timer, player.OrphanTimeoutId); // not re-armed
        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
    }

    // ── what an orphan does ─────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task Orphan_KeepsKilling_CreditsExpAndLoot_AndPersistsThemToTheDb()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var potion = HearthData.Item("Health Potion").TemplateId;
        var loot = new[] { new LootEntry(TemplateId: potion, Chance: 1.0) }; // one Health Potion per kill
        Spawn(w.Bundle, Mob(9301, hp: 10, loot: loot), P(2040, 2000));
        Spawn(w.Bundle, Mob(9302, hp: 10, loot: loot), P(1960, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci); // goes offline before the first swing
        Assert.True(player.Orphaned);

        var kills = 0;
        w.Bundle.Events.Subscribe<ActorDamaged>(e => { if (e.TargetDied && e.Attacker?.Id == id) kills++; });
        Assert.True(RunUntil(w.Bundle, () => kills == 2, 300));

        Assert.Equal(2, w.Bundle.Inventory.GetItems(id).Where(i => i.TemplateId == potion).Sum(i => i.Count)); // straight into the bag
        Assert.True(player.Exp > 0 || player.Level > 1);
        Assert.True(player.Orphaned);                                                                      // still an orphan: the hunt is just out of targets

        // ...and it is on disk: no connection is needed for the event-driven saves.
        Assert.True(await WaitFor(() => ReadItems(w, id).Where(i => i.TemplateId == potion).Sum(i => i.Count) == 2));
        Assert.True(await WaitFor(() => { var row = ReadCharacter(w, id); return (row.Level, row.Experience) == (player.Level, player.Exp) && (row.Experience > 0 || row.Level > 1); }));
    }

    [Fact]
    public async Task TwoOrphans_OfDifferentCharacters_FightIndependently()
    {
        using var w = new World();
        var idA = await NewCharacter(w, "OrphA");
        var idB = await NewCharacter(w, "OrphB");
        var (socketA, ciA) = Connect(w, "session-a");
        var (socketB, ciB) = Connect(w, "session-b");
        var mobA = Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var a = await SelectWithAutoBattle(w, ciA, idA);
        var b = await Select(w, ciB, idB);
        b.Movement.Pos = P(1000, 1000); // park B far from A with a monster of its own
        w.Bundle.Grid.Update(b, b.Position);
        var mobB = Spawn(w.Bundle, Mob(9302), P(1040, 1000));
        w.Bundle.AutoBattle.Enable(b);
        Assert.True(b.AutoBattle.Enabled);

        await Drop(w, socketA, ciA);
        await Drop(w, socketB, ciB);
        Ticks(w.Bundle, 100);

        Assert.True(a.Orphaned && b.Orphaned);
        Assert.Equal(mobA.Id, a.AutoBattle.TargetId);
        Assert.Equal(mobB.Id, b.AutoBattle.TargetId);
        Assert.True(mobA.Health.Hp < mobA.Health.MaxHp);
        Assert.True(mobB.Health.Hp < mobB.Health.MaxHp);
    }

    // ── how an orphan ends ──────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task Orphan_Dies_IsRemovedOneTickLater_WithAFlush_AndNoEventAfterItsDespawn()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2030, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Ticks(w.Bundle, 3);
        await Drop(w, socket, ci);
        player.Gold = 31; // unsaved by any change event: proves the flush
        var order = new List<string>();
        w.Bundle.Events.Subscribe<ActorRespawned>(e => { if (e.Actor.Id == id) order.Add("respawned"); });
        w.Bundle.Events.Subscribe<ActorTeleported>(e => { if (e.Actor.Id == id) order.Add("teleported"); });
        w.Bundle.Events.Subscribe<AutoBattleChanged>(e => { if (e.Owner.Id == id) order.Add($"auto:{e.Status}:{e.Reason}"); });
        w.Bundle.Events.Subscribe<ActorDespawned>(e => { if (e.Entity.Id == id) order.Add("despawned"); });

        CombatController.ApplyDamage(w.Bundle.Events, player, monster, 1000); // lethal: instant respawn at the map's Spawn point

        // The driver stopped ("died") from inside the respawn's own event publishing; the actor must outlive the rest of it.
        Assert.Equal(new[] { "auto:stopped:died", "respawned", "teleported" }, order); // the respawn's full event run, and no despawn yet
        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.True(player.Orphaned);
        Assert.False(player.AutoBattle.Enabled);

        Ticks(w.Bundle, 1);

        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.Equal("despawned", order.Last());                      // the despawn is the LAST word: no teleport/spawn broadcast can resurrect a ghost
        Assert.Equal(1, order.Count(s => s == "despawned"));
        Assert.True(await WaitFor(() => ReadCharacter(w, id).Gold == 31));
        var row = ReadCharacter(w, id);
        Assert.Equal((3000, 3000), (row.X, row.Y));                   // flushed at the respawn point
    }

    [Fact]
    public async Task Orphan_TimesOut_AfterTheConfiguredDuration_StoppingWithTimeout_AndFlushing()
    {
        using var w = new World(new OrphanConfig { MaxOrphanMs = 2000 }); // 61 ticks
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Ticks(w.Bundle, 3);
        var detachTick = w.Bundle.Loop.Clock.CurrentTick;
        await Drop(w, socket, ci);
        player.Gold = 12;
        var statuses = new List<AutoBattleChanged>();
        w.Bundle.Events.Subscribe<AutoBattleChanged>(e => { if (e.Owner.Id == id) statuses.Add(e); });

        Ticks(w.Bundle, 60);
        Assert.True(player.Orphaned);                                 // one tick short of the deadline
        Assert.True(player.AutoBattle.Enabled);

        Ticks(w.Bundle, 1);                                           // detach + 61 ticks: the timer fires
        Assert.Equal(detachTick + 61, w.Bundle.Loop.Clock.CurrentTick);
        var stop = statuses.Last();
        Assert.False(stop.Enabled);
        Assert.Equal("stopped", stop.Status);
        Assert.Equal("timeout", stop.Reason);
        Assert.False(player.AutoBattle.Enabled);
        Assert.False(Casting(w.Bundle, player));                      // the swing the orphan owned is cancelled too
        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));         // removal is one tick behind the stop

        Ticks(w.Bundle, 1);
        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.True(await WaitFor(() => ReadCharacter(w, id).Gold == 12));
    }

    [Fact]
    public void DefaultOrphanTimeout_IsSevenDays()
    {
        Assert.Equal(7L * 24 * 60 * 60 * 1000, new OrphanConfig().MaxOrphanMs);
        // ...and as a tick count at the production tick length (33 ms) it is nowhere near overflowing a long.
        Assert.Equal(18_327_273, TickMath.ToTicks(new OrphanConfig().MaxOrphanMs, 33));
    }

    // ── a client coming back ────────────────────────────────────────────────────────────────────────────

    [Fact]
    public async Task Reconnect_AfterTheOldSocketClosed_AttachesToTheOrphan_ReusingTheSameActor_AndCancelsTheTimeout()
    {
        using var w = new World(new OrphanConfig { MaxOrphanMs = 2000 });
        var id = await NewCharacter(w);
        var (oldSocket, oldCi) = Connect(w, "shared-session");
        var monster = Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, oldCi, id, 1);
        Ticks(w.Bundle, 3);
        await Drop(w, oldSocket, oldCi);
        Ticks(w.Bundle, 30);
        player.Health.Hp = 42; // live-only state a DB reload would reset to full
        var despawns = new List<ActorDespawned>();
        w.Bundle.Events.Subscribe<ActorDespawned>(despawns.Add);

        var (newSocket, newCi) = Connect(w, "shared-session"); // the Godot client re-uses its session id on auto-reconnect
        var attached = await Select(w, newCi, id);              // ...and selects its character again

        Assert.Same(player, attached);
        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.Null(player.OrphanTimeoutId);
        Assert.Equal(42, player.Health.Hp);
        Assert.True(player.AutoBattle.Enabled);                        // still hunting: the client learns it from the status in its burst
        Assert.Equal("fighting", player.AutoBattle.PublishedStatus);
        Assert.Equal(new[] { 1 }, player.AutoBattle.SkillIds.ToArray());
        Assert.Single(w.Bundle.Entities.Players);
        Assert.Empty(despawns);
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(id, out var routed));
        Assert.Same(newCi, routed);
        Assert.Empty(oldSocket.Sent);                                  // nobody was kicked: the old socket was already gone
        Assert.Empty(newSocket.Sent);

        // The old deadline (61 ticks after the detach) passes: nothing happens to an attached player.
        Ticks(w.Bundle, 100);
        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.True(player.AutoBattle.Enabled);
        Assert.True(monster.Health.Hp < monster.Health.MaxHp);
    }

    [Fact]
    public async Task Reconnect_NewConnectionSelectsBeforeTheOldSocketIsNoticedDead_TakesTheLiveActorOver_AndTheLateCleanupIsANoOp()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (oldSocket, oldCi) = Connect(w, "shared-session");
        var monster = Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var player = await SelectWithAutoBattle(w, oldCi, id);
        Ticks(w.Bundle, 3);
        player.Health.Hp = 7;

        // The new socket comes up and selects while the old (half-open) one is still registered and never closed.
        var (_, newCi) = Connect(w, "shared-session");
        var attached = await Select(w, newCi, id);

        Assert.Same(player, attached);                                  // one actor, never rebuilt
        Assert.Equal(7, player.Health.Hp);
        Assert.False(player.Orphaned);
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(id, out var routed));
        Assert.Same(newCi, routed);
        Assert.True(w.Bundle.Connections.IsSuperseded(oldCi));
        Assert.True(await WaitFor(() => oldSocket.CloseCalls == 1));    // the superseded connection is closed...
        Assert.Empty(oldSocket.Sent);                                    // ...but NOT told SessionReplaced: same session id = the same client reconnecting

        // Its receive loop finally unwinds and its cleanup runs: it is not the owner any more, so the actor is left alone.
        await Drop(w, oldSocket, oldCi);

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);                                   // NOT orphaned, NOT removed: it belongs to the new connection
        Assert.True(player.AutoBattle.Enabled);
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(id, out routed));
        Assert.Same(newCi, routed);
        var hp = monster.Health.Hp;
        Ticks(w.Bundle, 60);
        Assert.True(monster.Health.Hp < hp);                             // and it plays on
    }

    [Fact]
    public async Task Reconnect_ToAnAutoBattleOffActor_AlsoTakesItOver_WithoutAnyReload()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (oldSocket, oldCi) = Connect(w, "tab-1");
        var first = await Select(w, oldCi, id);
        first.Health.Hp = 7;

        var (_, newCi) = Connect(w, "tab-2"); // a second tab
        var second = await Select(w, newCi, id);
        await Drop(w, oldSocket, oldCi);      // the first tab goes away afterwards

        Assert.Same(first, second);
        Assert.Equal(7, second.Health.Hp);
        Assert.Same(first, w.Bundle.Entities.GetPlayer(id)); // the dropped tab did not remove it from under the new one
        Assert.True(await WaitFor(() => oldSocket.CloseCalls >= 1));
        using var doc = JsonDocument.Parse(Assert.Single(oldSocket.Sent)); // a different session id = a second device: that one IS told
        Assert.Equal("SessionReplaced", doc.RootElement.GetProperty("type").GetString());
        Assert.Single(w.Bundle.Entities.Players);
    }

    [Fact]
    public async Task Reconnect_LateDetachFromTheOldConnection_AfterTheNewOneWasRouted_LeavesTheActorAlone()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (oldSocket, oldCi) = Connect(w, "shared-session");
        var player = await SelectWithAutoBattle(w, oldCi, id);

        // The old socket's cleanup removed its route (it was the owner)...
        Assert.True(w.Bundle.Connections.UnregisterSocket(oldSocket, oldCi));
        // ...then the reconnected client selected the character before the detach the cleanup queued got to run.
        var (_, newCi) = Connect(w, "shared-session");
        await Select(w, newCi, id);
        w.Bundle.Characters.DetachPlayer(id); // the queued detach finally runs

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));
        Assert.False(player.Orphaned);
        Assert.True(player.AutoBattle.Enabled);
    }

    [Fact]
    public async Task Reconnect_AnnouncesEverythingInViewToTheNewConnection()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var farMonster = Spawn(w.Bundle, Mob(9302), P(2000, 3900)); // far outside the 3-cell (600 px) view square
        var tree = w.Bundle.Resources.Place(new ResourceNodeTemplate(TemplateId: 9370, Name: "OrphTree", GatherMs: 300, RespawnMs: 5000, YieldItemTemplateId: 1), P(2200, 2100), Open);
        await SelectWithAutoBattle(w, ci, id);
        await Drop(w, socket, ci);
        Ticks(w.Bundle, 10);
        var seen = new List<IEntity>();
        w.GridEvents.Subscribe<ActorBecameVisible>(e => { if (e.Viewer.Id == id) seen.Add(e.Entity); });

        var (_, newCi) = Connect(w, "session-2");
        await Select(w, newCi, id);

        // The grid's own cell diff never fires for an actor that stands still, and everything the world said to its previous
        // connection died with it: a re-attach replays "became visible" for the viewer — monsters AND nodes, not just actors.
        Assert.Contains(seen, e => e.Id == monster.Id);
        Assert.Contains(seen, e => e.Id == tree.Id);
        Assert.DoesNotContain(seen, e => e.Id == farMonster.Id);
        Assert.DoesNotContain(seen, e => e.Id == id);
    }

    [Fact]
    public async Task Reconnect_BetweenTheDriverStoppingAndTheRemoval_RescuesTheActor_AndReportsTheStop()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2030, 2000));
        var player = await SelectWithAutoBattle(w, ci, id);
        Ticks(w.Bundle, 3);
        await Drop(w, socket, ci);
        CombatController.ApplyDamage(w.Bundle.Events, player, monster, 1000); // dies: driver stops ("died"), removal is queued for the next tick
        Assert.True(player.Orphaned);
        Assert.False(player.AutoBattle.Enabled);

        var (_, newCi) = Connect(w, "session-2");
        await Select(w, newCi, id); // the player logs back in within that very tick
        Ticks(w.Bundle, 5);

        Assert.Same(player, w.Bundle.Entities.GetPlayer(id));      // an ordinary connected player now: the pending removal backs off
        Assert.False(player.Orphaned);
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":false,"status":"stopped","reason":"died","skills":[]}}""",
            JsonSerializer.Serialize(PacketFactory.BuildAutoBattlePacket(player))); // what its spawn burst tells the client
    }

    // ── the spawn burst's status packet ─────────────────────────────────────────────────────────────────

    [Fact]
    public async Task SpawnBurstStatus_IsOffForAFreshSpawn_AndTheRunningStateForAnAttachedOrphan()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2040, 2000));

        var fresh = await Select(w, ci, id);
        Assert.Equal("""{"type":"AutoBattleStatus","payload":{"enabled":false,"status":"stopped","reason":"","skills":[]}}""",
            JsonSerializer.Serialize(PacketFactory.BuildAutoBattlePacket(fresh))); // explicit OFF, never "no packet"

        w.Bundle.AutoBattle.Enable(fresh, new[] { 1, 6 });
        Ticks(w.Bundle, 3);
        await Drop(w, socket, ci);
        var (_, newCi) = Connect(w, "session-2");
        var attached = await Select(w, newCi, id);

        Assert.Equal($$$"""{"type":"AutoBattleStatus","payload":{"enabled":true,"status":"fighting","reason":"","targetId":{{{monster.Id}}},"skills":[1,6]}}""",
            JsonSerializer.Serialize(PacketFactory.BuildAutoBattlePacket(attached)));
    }

    // ── switching characters / re-selecting ─────────────────────────────────────────────────────────────

    [Fact]
    public async Task SwitchCharacter_WithAutoBattleOn_LeavesTheOldOneRunningAsAnOrphan_AndLoadsTheNewOne()
    {
        using var w = new World();
        var idA = await NewCharacter(w, "OrphA");
        var idB = await NewCharacter(w, "OrphB");
        var (_, ci) = Connect(w);
        Spawn(w.Bundle, Mob(9301), P(2040, 2000));
        var a = await SelectWithAutoBattle(w, ci, idA);
        Ticks(w.Bundle, 3);

        var b = await Select(w, ci, idB); // the same connection picks another character (the client sends nothing about Auto-battle)

        Assert.NotSame(a, b);
        Assert.True(a.Orphaned);
        Assert.True(Casting(w.Bundle, a));
        Assert.Same(a, w.Bundle.Entities.GetPlayer(idA));
        Assert.False(w.Bundle.Connections.TryGetByCharacterId(idA, out _));
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(idB, out var routed));
        Assert.Same(ci, routed);
        Assert.Equal(idB, ci.CharacterId);
        Assert.False(b.AutoBattle.Enabled);
        Assert.False(b.Orphaned);
    }

    [Fact]
    public async Task SwitchCharacter_WithAutoBattleOff_RemovesTheOldOne()
    {
        using var w = new World();
        var idA = await NewCharacter(w, "OrphA");
        var idB = await NewCharacter(w, "OrphB");
        var (_, ci) = Connect(w);
        var a = await Select(w, ci, idA);

        await Select(w, ci, idB);

        Assert.Null(w.Bundle.Entities.GetPlayer(idA));
        Assert.False(a.Orphaned);
        Assert.NotNull(w.Bundle.Entities.GetPlayer(idB));
    }

    [Fact]
    public async Task SwitchCharacter_AfterTheOldOneWasTakenOverElsewhere_LeavesThatActorToItsNewOwner()
    {
        using var w = new World();
        var idA = await NewCharacter(w, "OrphA");
        var idB = await NewCharacter(w, "OrphB");
        var (_, oldCi) = Connect(w, "tab-1");
        var a = await Select(w, oldCi, idA);
        var (_, newCi) = Connect(w, "tab-2");
        await Select(w, newCi, idA); // tab-2 takes A over; tab-1 has not been closed yet

        await Select(w, oldCi, idB); // ...and tab-1, still running, picks another character

        Assert.Same(a, w.Bundle.Entities.GetPlayer(idA)); // A was NOT removed from under tab-2
        Assert.True(w.Bundle.Connections.TryGetByCharacterId(idA, out var routed));
        Assert.Same(newCi, routed);
    }

    [Fact]
    public async Task ReSelectingTheSameCharacterOnTheSameConnection_KeepsTheLiveActor()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (socket, ci) = Connect(w);
        var player = await Select(w, ci, id);
        player.Health.Hp = 33;

        var again = await Select(w, ci, id);

        Assert.Same(player, again);
        Assert.Equal(33, again.Health.Hp);
        Assert.False(w.Bundle.Connections.IsSuperseded(ci));
        Assert.Empty(socket.Sent); // a connection is never "replaced" by itself
    }

    // ── removal always stops what is in flight ──────────────────────────────────────────────────────────

    [Fact]
    public async Task Removal_CancelsAttackCastAndGather_BeforeTheActorDisappears()
    {
        using var w = new World();
        var id = await NewCharacter(w);
        var (_, ci) = Connect(w);
        var monster = Spawn(w.Bundle, Mob(9301), P(2400, 2000));
        var tree = w.Bundle.Resources.Place(new ResourceNodeTemplate(TemplateId: 9371, Name: "OrphTree2", GatherMs: 3000, RespawnMs: 5000, YieldItemTemplateId: 1), P(1700, 2000), Open);
        var player = await Select(w, ci, id);
        await w.Bundle.Combat.HandleAttackStartAsync(id, monster.Id); // pursuing a monster 400 px away
        w.Bundle.GatherCtl.TryStartGather(player, tree);             // ...and, on top, walking to a tree
        Assert.True(Casting(w.Bundle, player));
        Assert.NotNull(w.Bundle.Interact.ActiveIntentTarget(id));
        var interrupted = new List<CastInterrupted>();
        w.Bundle.Events.Subscribe<CastInterrupted>(e => { if (e.Caster.Id == id) interrupted.Add(e); });

        w.Bundle.PlayerCtl.RemoveActor(id);

        Assert.Null(w.Bundle.Entities.GetPlayer(id));
        Assert.False(Casting(w.Bundle, player));
        Assert.Null(w.Bundle.Interact.ActiveIntentTarget(id)); // the gather the old socket-close path never cancelled
        Assert.NotEmpty(interrupted);
        Ticks(w.Bundle, 200); // nothing left running against the removed actor
        Assert.False(Casting(w.Bundle, player));
    }
}
