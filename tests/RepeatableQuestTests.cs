using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// Repeatable quests (the bounty-board mechanism): <see cref="QuestTemplate.Repeat"/>, the UTC-day rule in
/// <see cref="QuestController.IsOfferable"/> / accept / turn-in, the pure <see cref="BountyBoard"/> slate, persistence of
/// <see cref="QuestProgress.CompletedDay"/> / <see cref="QuestProgress.TimesCompleted"/>, the LocationSync validation guards and the wire
/// flags. Day rollover is driven through the one clock seam, <see cref="WallClock.UtcNow"/> (a <see cref="TestClock"/> installed per test and restored in <see cref="Dispose"/>;
/// the class sits in the non-parallel "GameData overlay tests" collection so the fake clock never leaks into a test running beside it). The boards are synthetic civilians
/// with their own template ids (so every board has a pool of its own) and the quests are <see cref="QuestDataOverlay"/> rows, ids 9881 and up.
/// </summary>
[Collection("GameData overlay tests")]
public class RepeatableQuestTests : IDisposable
{
    private const int BoardA = 7611;
    private const int BoardB = 7612;
    private static int RatId => HearthData.Npc("Field Rat").TemplateId; // a real monster template, never a quest giver

    private static NpcTemplate BoardTemplate(int id) =>
        new(TemplateId: id, Name: "Board " + id, Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));

    private static QuestTemplate Bounty(int id, int giver, QuestRepeat repeat, int gold = 10, int requires = 0) =>
        new(Id: id, Name: "Bounty " + id, Description: "d", GiverNpcTemplateId: giver, RequiresQuestId: requires,
            ObjectiveKind: QuestObjectiveKind.Kill, ObjectiveTemplateId: RatId, ObjectiveCount: 1, RewardGold: gold, Repeat: repeat);

    private TestClock _installed;

    /// <summary>Puts the real wall clock back after every test (xunit disposes the instance per test).</summary>
    public void Dispose() => _installed?.Dispose();

    private async Task<(TestServiceBundle bundle, PlayerActor player, NpcActor board, TestClock clock)> Setup(int boardId = BoardA)
    {
        var clock = _installed = new TestClock();
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        return (bundle, player, bundle.Npcs.Spawn(BoardTemplate(boardId), PlayerController.DefaultSpawnPos), clock);
    }

    private static void KillRat(TestServiceBundle bundle, PlayerActor killer)
    {
        var rat = bundle.Npcs.Spawn(GameData.GetNpc(RatId), PlayerController.DefaultSpawnPos);
        CombatController.ApplyDamage(bundle.Events, rat, killer, rat.Health.MaxHp, onDamaged: rat.Behavior.NotifyDamaged);
    }

    /// <summary>Accepts the quest, kills the one rat it wants and hands it in - all asserted to succeed.</summary>
    private static void CompleteOnce(TestServiceBundle bundle, PlayerActor player, NpcActor board, int questId)
    {
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, questId));
        KillRat(bundle, player);
        Assert.True(bundle.Quests.TryTurnIn(player, board, questId));
    }

    private static bool OfferedToday(PlayerActor player, int questId) =>
        QuestController.IsOfferable(player, GameData.GetQuest(questId)); // judged by the installed clock

    // ---- the day clock ----

    [Fact]
    public void DayIndex_RollsOverAtUtcMidnight_AndTheDefaultClockIsTheRealOne()
    {
        Assert.Equal(0, QuestController.DayIndex(DateTimeOffset.UnixEpoch));
        var lastSecond = new DateTimeOffset(2026, 10, 27, 23, 59, 59, TimeSpan.Zero);
        Assert.Equal(QuestController.DayIndex(lastSecond) + 1, QuestController.DayIndex(lastSecond.AddSeconds(1)));
        // an offset instant counts by its UTC day, not its local one: 01:00 at +02:00 is still the previous UTC day
        Assert.Equal(QuestController.DayIndex(new DateTimeOffset(2026, 10, 26, 23, 0, 0, TimeSpan.Zero)), QuestController.DayIndex(new DateTimeOffset(2026, 10, 27, 1, 0, 0, TimeSpan.FromHours(2))));

        WallClock.Reset(); // nothing installed: the seam is the real clock
        Assert.InRange(QuestController.TodayUtc() - QuestController.DayIndex(DateTimeOffset.UtcNow), 0, 1); // allow a midnight in between
        using (var fake = new TestClock { Now = new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero) })
            Assert.Equal(QuestController.DayIndex(fake.Now), QuestController.TodayUtc()); // the one seam: installing a clock moves "today"
        Assert.NotEqual(QuestController.DayIndex(new DateTimeOffset(2020, 1, 1, 0, 0, 0, TimeSpan.Zero)), QuestController.TodayUtc()); // and disposing it restores the real clock
    }

    // ---- the slate (pure) ----

    [Fact]
    public void Slate_IsConsecutiveFromDayTimesCount_Wraps_AndIsStable()
    {
        var pool = Enumerable.Range(1, 5).Select(i => Bounty(i, BoardA, QuestRepeat.Rotating)).ToList(); // ids 1..5, N = 5
        int[] Ids(int day) => BountyBoard.Slate(pool, day).Select(q => q.Id).ToArray();

        Assert.Equal(new[] { 1, 2, 3 }, Ids(0));   // start (0*3)%5 = 0
        Assert.Equal(new[] { 4, 5, 1 }, Ids(1));   // start 3, wraps past the end
        Assert.Equal(new[] { 2, 3, 4 }, Ids(2));   // start 6%5 = 1
        Assert.Equal(new[] { 5, 1, 2 }, Ids(3));   // start 9%5 = 4
        Assert.Equal(Ids(1), Ids(1));               // a pure function of the day
        Assert.Equal(Ids(0), Ids(5));               // 15 % 5 = 0: the cycle repeats every N days here
        Assert.Equal(new[] { 1, 2 }, BountyBoard.Slate(pool, 0, count: 2).Select(q => q.Id).ToArray());

        Assert.Equal(pool.Take(3), BountyBoard.Slate(pool.Take(3).ToList(), 7));  // a pool of count or fewer is returned whole
        Assert.Empty(BountyBoard.Slate(new List<QuestTemplate>(), 3));          // no pool, no slate
        Assert.Equal(3, Enumerable.Range(0, 400).Select(d => BountyBoard.Slate(pool, 20000 + d).Count).Distinct().Single());
    }

    [Fact]
    public async Task Pool_IsTheRotatingQuestsOfOneBoardNpc_SoEachBoardHasItsOwnSlate()
    {
        var (bundle, _, _, clock) = await Setup();
        using var _b = bundle;
        var a = Enumerable.Range(0, 5).Select(i => Bounty(9881 + i, BoardA, QuestRepeat.Rotating)).ToArray();
        var b = Enumerable.Range(0, 4).Select(i => Bounty(9886 + i, BoardB, QuestRepeat.Rotating)).ToArray();
        var daily = Bounty(9890, BoardA, QuestRepeat.Daily);   // not Rotating: never part of the pool
        var plain = Bounty(9891, BoardA, QuestRepeat.None);
        using var overlay = new QuestDataOverlay(a.Concat(b).Concat(new[] { daily, plain }).ToArray());

        Assert.Equal(a.Select(q => q.Id), BountyBoard.Pool(BoardA).Select(q => q.Id));
        Assert.Equal(b.Select(q => q.Id), BountyBoard.Pool(BoardB).Select(q => q.Id));
        for (var d = 0; d < 8; d++)
        {
            Assert.All(BountyBoard.Slate(BountyBoard.Pool(BoardA), clock.Day + d), q => Assert.Equal(BoardA, q.GiverNpcTemplateId));
            Assert.All(BountyBoard.Slate(BountyBoard.Pool(BoardB), clock.Day + d), q => Assert.Equal(BoardB, q.GiverNpcTemplateId));
        }
        // the same day, a different board: different quests, same player
        Assert.Empty(BountyBoard.Slate(BountyBoard.Pool(BoardA), clock.Day).Select(q => q.Id).Intersect(BountyBoard.Slate(BountyBoard.Pool(BoardB), clock.Day).Select(q => q.Id)));
    }

    // ---- Daily ----

    [Fact]
    public async Task Daily_IsOfferedOncePerUtcDay_AndTimesCompletedCounts()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        using var overlay = new QuestDataOverlay(Bounty(9881, BoardA, QuestRepeat.Daily));

        Assert.True(OfferedToday(player, 9881));
        CompleteOnce(bundle, player, board, 9881);
        var entry = player.Quests[9881];
        Assert.Equal(QuestState.Completed, entry.State);
        Assert.Equal(clock.Day, entry.CompletedDay);
        Assert.Equal(1, entry.TimesCompleted);

        // the same day: not offered, and a second accept is refused without touching the entry
        Assert.False(OfferedToday(player, 9881));
        Assert.False(bundle.Quests.TryAcceptQuest(player, board, 9881));
        Assert.Equal(QuestState.Completed, player.Quests[9881].State);
        clock.Now = new DateTimeOffset(2026, 10, 27, 23, 59, 59, TimeSpan.Zero);
        Assert.False(bundle.Quests.TryAcceptQuest(player, board, 9881)); // still the same UTC day one second before midnight

        // one second later it is the next UTC day: offered again, the re-accept keeps the history
        clock.Now = clock.Now.AddSeconds(1);
        Assert.True(OfferedToday(player, 9881));
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9881));
        Assert.Equal(QuestState.Active, player.Quests[9881].State);
        Assert.Equal(0, player.Quests[9881].Progress);
        Assert.Equal(1, player.Quests[9881].TimesCompleted);
        Assert.False(OfferedToday(player, 9881)); // in progress: not offered
        Assert.False(bundle.Quests.TryAcceptQuest(player, board, 9881));

        KillRat(bundle, player);
        var goldBefore = player.Gold;
        Assert.True(bundle.Quests.TryTurnIn(player, board, 9881));
        Assert.Equal(goldBefore + 10, player.Gold); // paid again
        Assert.Equal(2, player.Quests[9881].TimesCompleted);
        Assert.Equal(clock.Day, player.Quests[9881].CompletedDay);
        Assert.False(OfferedToday(player, 9881));
    }

    [Fact]
    public async Task Cancel_OfARepeatableThatWasCompletedBefore_PutsTheCompletedEntryBack()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        using var overlay = new QuestDataOverlay(Bounty(9881, BoardA, QuestRepeat.Daily), Bounty(9882, BoardA, QuestRepeat.Daily));

        CompleteOnce(bundle, player, board, 9881);
        clock.NextDay();
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9881));
        Assert.True(bundle.Quests.TryCancelQuest(player, 9881));
        var entry = player.Quests[9881];
        Assert.Equal(QuestState.Completed, entry.State); // history kept, offered again today as before the accept
        Assert.Equal(1, entry.TimesCompleted);
        Assert.True(OfferedToday(player, 9881));

        // a repeatable never completed has no history: cancelling removes the entry like any quest
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9882));
        Assert.True(bundle.Quests.TryCancelQuest(player, 9882));
        Assert.False(player.Quests.ContainsKey(9882));
    }

    // ---- Rotating ----

    [Fact]
    public async Task Rotating_IsOfferedOnlyOnItsBoardsSlate_TheFirstTimeIncluded_AndAcceptIsRefusedOffSlate()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        var quests = Enumerable.Range(0, 6).Select(i => Bounty(9881 + i, BoardA, QuestRepeat.Rotating)).ToArray();
        using var overlay = new QuestDataOverlay(quests);
        var first = quests[0];
        bool OnSlate(int day) => BountyBoard.Slate(BountyBoard.Pool(BoardA), day).Any(q => q.Id == first.Id);

        clock.AdvanceUntil(d => !OnSlate(d));
        Assert.False(OfferedToday(player, first.Id));
        Assert.False(bundle.Quests.TryAcceptQuest(player, board, first.Id));
        Assert.False(player.Quests.ContainsKey(first.Id));
        Assert.Equal(3, quests.Count(q => OfferedToday(player, q.Id))); // today's slate has three OTHER bounties
        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, board));

        clock.AdvanceUntil(OnSlate);
        Assert.True(OfferedToday(player, first.Id));
        Assert.Equal(3, quests.Count(q => OfferedToday(player, q.Id))); // exactly the three of today's slate
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, first.Id));
    }

    [Fact]
    public async Task Rotating_CompletedEarlier_IsOfferedAgainOnlyOnADayItIsOnTheSlate()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        var quests = Enumerable.Range(0, 6).Select(i => Bounty(9881 + i, BoardA, QuestRepeat.Rotating)).ToArray();
        using var overlay = new QuestDataOverlay(quests);
        var q = quests[0];
        bool OnSlate(int day) => BountyBoard.Slate(BountyBoard.Pool(BoardA), day).Any(x => x.Id == q.Id);

        clock.AdvanceUntil(OnSlate);
        CompleteOnce(bundle, player, board, q.Id);
        Assert.False(OfferedToday(player, q.Id)); // same day

        clock.NextDay();
        Assert.Equal(OnSlate(clock.Day), OfferedToday(player, q.Id)); // a later day: offered exactly when it is on that day's slate
        clock.AdvanceUntil(d => !OnSlate(d));
        Assert.False(OfferedToday(player, q.Id));
        Assert.False(bundle.Quests.TryAcceptQuest(player, board, q.Id));
        clock.AdvanceUntil(OnSlate);
        Assert.True(OfferedToday(player, q.Id));
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, q.Id));
        Assert.Equal(1, player.Quests[q.Id].TimesCompleted);
    }

    [Fact]
    public async Task AnAcceptedRepeatable_StaysActiveAcrossMidnight_AndCanBeHandedInOffTheSlate()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        var quests = Enumerable.Range(0, 6).Select(i => Bounty(9881 + i, BoardA, QuestRepeat.Rotating)).ToArray();
        using var overlay = new QuestDataOverlay(quests);
        var q = quests[0];
        bool OnSlate(int day) => BountyBoard.Slate(BountyBoard.Pool(BoardA), day).Any(x => x.Id == q.Id);

        clock.AdvanceUntil(OnSlate);
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, q.Id));
        KillRat(bundle, player);
        clock.AdvanceUntil(d => !OnSlate(d)); // the bounty left the board while the player was away
        Assert.True(QuestController.IsActive(player, q));
        Assert.True(QuestController.IsReadyToTurnIn(player, q));
        Assert.True(bundle.Quests.TryTurnIn(player, board, q.Id));
        Assert.Equal(clock.Day, player.Quests[q.Id].CompletedDay); // stamped with the day it was handed in
    }

    // ---- ordinary quests are unchanged ----

    [Fact]
    public async Task AnOrdinaryQuest_IsNeverOfferedAgain_WhateverTheDay_ButStillStampsTheDayAndCount()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        using var overlay = new QuestDataOverlay(Bounty(9881, BoardA, QuestRepeat.None));

        CompleteOnce(bundle, player, board, 9881);
        Assert.Equal(1, player.Quests[9881].TimesCompleted);
        Assert.Equal(clock.Day, player.Quests[9881].CompletedDay);
        for (var i = 0; i < 3; i++)
        {
            clock.NextDay();
            Assert.False(OfferedToday(player, 9881));
            Assert.False(bundle.Quests.TryAcceptQuest(player, board, 9881));
            Assert.Equal(QuestState.Completed, player.Quests[9881].State);
        }
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, board));
    }

    // ---- persistence ----

    [Fact]
    public async Task SnapshotQuests_CopiesTheDayAndTheCount()
    {
        var (bundle, player, _, _) = await Setup();
        using var _b = bundle;
        player.Quests[5] = new QuestProgress { State = QuestState.Completed, CompletedDay = 20_000, TimesCompleted = 4 };
        var copy = PlayerService.SnapshotQuests(player)[5];
        Assert.Equal(20_000, copy.CompletedDay);
        Assert.Equal(4, copy.TimesCompleted);
    }

    [Fact]
    public async Task TheDayAndTheCount_SurviveAReload_AndTheNextDayStillReoffers()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Test", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        var clock = _installed = new TestClock();
        var quest = Bounty(9881, BoardA, QuestRepeat.Daily);
        var completedDay = clock.Day;
        using (var bundle = TestServices.Build(provider: provider))
        {
            using var overlay = new QuestDataOverlay(quest);
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            CompleteOnce(bundle, player, bundle.Npcs.Spawn(BoardTemplate(BoardA), PlayerController.DefaultSpawnPos), quest.Id);
            await Task.Delay(300); // let the fire-and-forget persists settle,
            await bundle.Players.PersistQuestsAsync(characterId, PlayerService.SnapshotQuests(player)); // then one deterministic wholesale replace
        }

        using var reconnected = TestServices.Build(provider: provider);
        using var reconnectOverlay = new QuestDataOverlay(quest);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloaded = reconnected.Entities.GetPlayer(characterId);
        var entry = reloaded.Quests[quest.Id];
        Assert.Equal(QuestState.Completed, entry.State);
        Assert.Equal(completedDay, entry.CompletedDay);
        Assert.Equal(1, entry.TimesCompleted);
        Assert.False(OfferedToday(reloaded, quest.Id));   // still "done today" after the reload

        clock.NextDay();
        var board = reconnected.Npcs.Spawn(BoardTemplate(BoardA), PlayerController.DefaultSpawnPos);
        Assert.True(reconnected.Quests.TryAcceptQuest(reloaded, board, quest.Id));
        Assert.Equal(1, reloaded.Quests[quest.Id].TimesCompleted);
        KillRat(reconnected, reloaded);
        Assert.True(reconnected.Quests.TryTurnIn(reloaded, board, quest.Id));
        Assert.Equal(2, reloaded.Quests[quest.Id].TimesCompleted);
    }

    // ---- LocationSync validation ----

    private static QuestTemplate Q(int id, QuestRepeat repeat = QuestRepeat.None, int requires = 0, int[] extra = null) =>
        new(id, "q" + id, "d", 1, requires, QuestObjectiveKind.Kill, 2, 1, 0, ExtraRequiresQuestIds: extra, Repeat: repeat);

    /// <summary>The validation errors of a tiny location: a Civilian giver (1), a Rat (2), a Merchant (3) with <paramref name="stock"/>, and <paramref name="quests"/>.</summary>
    private static List<string> Validate(QuestTemplate[] quests, List<MerchantStockEntry> stock = null)
    {
        var npcs = new List<NpcTemplate>
        {
            new(1, "Giver", Params: new NpcParams(Kind: NpcKind.Civilian)),
            new(2, "Rat", Params: new NpcParams(Kind: NpcKind.Monster)),
            new(3, "Smith", Params: new NpcParams(Kind: NpcKind.Merchant)),
        };
        var data = new LocationData(7, "tiny", "Tiny", Npcs: npcs, Quests: quests.ToList(), Items: new() { new ItemTemplate(1, "Blade") }, MerchantStock: stock);
        return ConfigBuilder.Validate(ConfigBuilder.Build(new[] { data }));
    }

    [Fact]
    public void Validate_ARepeatableQuest_MayNotBeAPrerequisite_PrimaryOrExtra()
    {
        Assert.Empty(Validate(new[] { Q(1, QuestRepeat.Daily), Q(2, QuestRepeat.Rotating), Q(3) }));                  // repeatables on their own are fine
        Assert.Empty(Validate(new[] { Q(1, QuestRepeat.Daily, requires: 3), Q(3) }));                                  // a repeatable may REQUIRE an ordinary quest

        Assert.Contains(Validate(new[] { Q(1, QuestRepeat.Daily), Q(3, requires: 1) }), e => e.Contains("Quest 7000003") && e.Contains("prerequisite 7000001 is repeatable"));
        Assert.Contains(Validate(new[] { Q(2, QuestRepeat.Rotating), Q(3, extra: new[] { 2 }) }), e => e.Contains("Quest 7000003") && e.Contains("prerequisite 7000002 is repeatable"));
    }

    [Fact]
    public void Validate_ARepeatableQuest_MayNotGateAVendorItem()
    {
        Assert.Empty(Validate(new[] { Q(3) }, new List<MerchantStockEntry> { new(3, 1, 5, RequiresQuestId: 3) }));   // an ordinary gate is fine
        Assert.Contains(Validate(new[] { Q(1, QuestRepeat.Daily) }, new List<MerchantStockEntry> { new(3, 1, 5, RequiresQuestId: 1) }), e => e.Contains("shop gate quest 7000001 is repeatable"));
    }

    [Fact]
    public void Build_KeepsTheRepeatFlag()
    {
        var built = ConfigBuilder.Build(new[] { new LocationData(7, "tiny", "Tiny", Npcs: new() { new(1, "Giver", Params: new NpcParams(Kind: NpcKind.Civilian)) }, Quests: new() { Q(1, QuestRepeat.Rotating) }) });
        Assert.Equal(QuestRepeat.Rotating, built.Quests.Single().Repeat);
        Assert.Equal(QuestRepeat.Daily, Enum.Parse<QuestRepeat>("Daily")); // what the Sheet cell / GameDataSync / TableSchemas.Quests.FromRow do
        Assert.Equal(0, (int)QuestRepeat.None);
    }

    // ---- wire ----

    private static JsonElement Json(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement.GetProperty("payload");

    [Fact]
    public async Task DialogueAndQuestLog_CarryTheRepeatableFlag_AndTheLogTheTimesCompleted()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        using var overlay = new QuestDataOverlay(Bounty(9881, BoardA, QuestRepeat.Daily), Bounty(9882, BoardA, QuestRepeat.None));

        // offerable[]: both quests, the flag tells them apart
        var offered = Json(PacketFactory.BuildDialoguePacket(board, player)).GetProperty("offerable").EnumerateArray().ToDictionary(e => e.GetProperty("questId").GetInt32());
        Assert.True(offered[9881].GetProperty("repeatable").GetBoolean());
        Assert.False(offered[9882].GetProperty("repeatable").GetBoolean());

        // active[]
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9881));
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9882));
        var active = Json(PacketFactory.BuildDialoguePacket(board, player)).GetProperty("active").EnumerateArray().ToDictionary(e => e.GetProperty("questId").GetInt32());
        Assert.True(active[9881].GetProperty("repeatable").GetBoolean());
        Assert.False(active[9882].GetProperty("repeatable").GetBoolean());

        // QuestLog: a completed repeatable stays as "Completed" with its count; an ordinary one carries the flag false
        KillRat(bundle, player);
        Assert.True(bundle.Quests.TryTurnIn(player, board, 9881));
        var log = Json(PacketFactory.BuildQuestLogPacket(player)).GetProperty("quests").EnumerateArray().ToDictionary(e => e.GetProperty("questId").GetInt32());
        Assert.Equal("Completed", log[9881].GetProperty("state").GetString());
        Assert.True(log[9881].GetProperty("repeatable").GetBoolean());
        Assert.Equal(1, log[9881].GetProperty("timesCompleted").GetInt32());
        Assert.False(log[9882].GetProperty("repeatable").GetBoolean());
        Assert.Equal(0, log[9882].GetProperty("timesCompleted").GetInt32());

        // the completed repeatable is not offered on the same day, and is again the next
        Assert.DoesNotContain(Json(PacketFactory.BuildDialoguePacket(board, player)).GetProperty("offerable").EnumerateArray(), e => e.GetProperty("questId").GetInt32() == 9881);
        clock.NextDay();
        Assert.Contains(Json(PacketFactory.BuildDialoguePacket(board, player)).GetProperty("offerable").EnumerateArray(), e => e.GetProperty("questId").GetInt32() == 9881);
    }

    // ---- indicator ----

    [Fact]
    public async Task TheBoardNpc_ShowsAGoldExclamationWhenABountyIsOfferable_AndAgainTheNextDay()
    {
        var (bundle, player, board, clock) = await Setup();
        using var _b = bundle;
        using var overlay = new QuestDataOverlay(Bounty(9881, BoardA, QuestRepeat.Daily));
        var fired = new List<NpcQuestIndicatorChanged>();
        bundle.Events.Subscribe<NpcQuestIndicatorChanged>(e => fired.Add(e));

        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, board));
        Assert.True(bundle.Quests.TryAcceptQuest(player, board, 9881));
        Assert.Equal(QuestIndicator.GrayQuestion, QuestController.GetIndicatorFor(player, board));
        KillRat(bundle, player);
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, board));
        Assert.True(bundle.Quests.TryTurnIn(player, board, 9881));
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, board)); // done today: nothing to show
        Assert.Equal(QuestIndicator.None, fired.Last(e => e.Npc.Id == board.Id).Indicator);          // and the pushed icon agrees

        clock.NextDay();
        Assert.Equal(QuestIndicator.GoldExclamation, QuestController.GetIndicatorFor(player, board));
        Assert.Equal(new[] { 9881 }, QuestController.DialogueQuestsFor(player, board).Select(q => q.Id));
        bundle.Events.Publish(new PlayerQuestsChanged(player)); // any quest change re-pushes the nearby icons on the controller's own clock
        Assert.Equal(QuestIndicator.GoldExclamation, fired.Last(e => e.Npc.Id == board.Id).Indicator);
    }
}
