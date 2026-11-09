using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// The achievement table (<see cref="Achievements.All"/>) evaluated by <see cref="ProgressionController"/>: each row fires once, from its own event
/// (a real kill through <see cref="CombatController.ApplyDamage"/>, <see cref="ItemCrafted"/>, quest completion, <see cref="GameEventBus"/> level-ups through
/// <see cref="LevelController.GrantExp"/>, the Discovery Log being complete), is persisted append-only, and is announced by the
/// <c>AchievementUnlocked</c>/<c>AchievementLog</c> packets. Boss and quest rows use the real Hearthfield ids; the log-complete row uses synthetic places
/// (<see cref="TriggerDataOverlay"/>), hence the "MapData tests" collection (the overlay replaces the process-wide GameData).
/// </summary>
[Collection("MapData tests")]
public class AchievementTests
{
    private const int FirstBlood = 1, GranaryKing = 2, TollMaster = 3, CovenBroken = 4, OathbreakerSlain = 5, Hero = 6, Handiwork = 7, Seasoned = 8, Veteran = 9, Champion = 10, Cartographer = 11;
    private const int OathbreakerQuest = 2000030;
    private const string Map = "achievement_test_map";

    private static async Task<(TestServiceBundle bundle, PlayerActor player, List<AchievementUnlocked> unlocked)> Setup()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var unlocked = new List<AchievementUnlocked>();
        bundle.Events.Subscribe<AchievementUnlocked>(unlocked.Add);
        return (bundle, player, unlocked);
    }

    private static void Kill(TestServiceBundle bundle, int npcTemplateId, IActor attacker)
    {
        var target = bundle.Npcs.Spawn(GameData.GetNpc(npcTemplateId), PlayerController.DefaultSpawnPos);
        CombatController.ApplyDamage(bundle.Events, target, attacker, target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);
    }

    private static IEnumerable<int> Ids(List<AchievementUnlocked> unlocked) => unlocked.Select(u => u.Achievement.Id);

    private static JsonElement Json(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement;

    // ---- the table ------------------------------------------------------------------------------------------------------

    [Fact]
    public void TheTable_HasUniqueIds_NamesAndDescriptions_AndSensibleArguments()
    {
        Assert.Equal(Achievements.All.Count, Achievements.All.Select(a => a.Id).Distinct().Count());
        Assert.All(Achievements.All, a =>
        {
            Assert.False(string.IsNullOrWhiteSpace(a.Name));
            Assert.False(string.IsNullOrWhiteSpace(a.Description));
            Assert.True(a.Title == null || a.Title.Trim().Length > 0);
        });
        Assert.All(Achievements.All.Where(a => a.Condition == AchievementCondition.ReachLevel), a => Assert.InRange(a.Arg, 2, new LevelingConfig().MaxLevel));
        var champion = Achievements.All.Single(a => a.Id == Champion);
        Assert.Equal(AchievementCondition.ReachMaxLevel, champion.Condition); // the cap row follows LevelingConfig.MaxLevel, never a literal
        Assert.DoesNotContain(new LevelingConfig().MaxLevel.ToString(), champion.Description); // and its text states no number either
    }

    [Fact]
    public void TheBossRows_AreTheGuardedBossesOfTheShippedHearthfield_AndTheQuestRowIsTheOathbreakerQuest()
    {
        var bosses = HearthData.Pois.Where(p => p.Kind == PoiSpawnerKind.GuardedBoss).Select(p => p.Params.BossTemplateId).ToHashSet();
        var bossRows = Achievements.All.Where(a => a.Condition == AchievementCondition.KillTemplate).Select(a => a.Arg).ToHashSet();

        Assert.Equal(bosses, bossRows); // a content renumber, or a new boss with no row, fails here
        Assert.Contains(HearthData.Quests, q => q.Id == OathbreakerQuest && q.ObjectiveKind == QuestObjectiveKind.Kill && bosses.Contains(q.ObjectiveTemplateId));
    }

    // ---- kills ----------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task FirstKill_UnlocksFirstBloodOnce()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;

        Kill(bundle, HearthData.AnyMonsterId, player);
        Assert.Equal(new[] { FirstBlood }, Ids(unlocked));
        Assert.Contains((MilestoneKind.Achievement, FirstBlood), player.Milestones);

        Kill(bundle, HearthData.AnyMonsterId, player);
        Assert.Single(unlocked); // once per character, ever
    }

    [Fact]
    public async Task OnlyAPlayersKillingBlowCounts_NotAnNpcKill_NotAMereHit()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;
        var victim = bundle.Npcs.Spawn(GameData.GetNpc(HearthData.AnyMonsterId), PlayerController.DefaultSpawnPos);
        var other = bundle.Npcs.Spawn(GameData.GetNpc(HearthData.AnyMonsterId), PlayerController.DefaultSpawnPos);

        CombatController.ApplyDamage(bundle.Events, victim, player, 1, onDamaged: victim.Behavior.NotifyDamaged); // a hit that does not kill
        CombatController.ApplyDamage(bundle.Events, other, victim, other.Health.MaxHp, onDamaged: other.Behavior.NotifyDamaged); // an NPC killing an NPC

        Assert.Empty(unlocked);
    }

    [Theory]
    [InlineData(2000027, GranaryKing)]
    [InlineData(2000031, TollMaster)]
    [InlineData(2000042, CovenBroken)]
    [InlineData(2000046, OathbreakerSlain)]
    public async Task EachBossKill_UnlocksItsOwnAchievement_AlongsideFirstBlood_AndNoOtherBossRow(int bossTemplateId, int achievementId)
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;

        Kill(bundle, bossTemplateId, player);

        Assert.Equal(new[] { FirstBlood, achievementId }.OrderBy(i => i), Ids(unlocked).OrderBy(i => i));
        Kill(bundle, bossTemplateId, player);
        Assert.Equal(2, unlocked.Count); // the same boss again: nothing new
    }

    // ---- craft / quest / level ------------------------------------------------------------------------------------------

    [Fact]
    public async Task FirstCraft_UnlocksHandiworkOnce()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;
        var swordId = HearthData.Item("Short Sword").TemplateId;

        bundle.Events.Publish(new ItemCrafted(player, 1, swordId, 1));
        Assert.Equal(new[] { Handiwork }, Ids(unlocked));

        bundle.Events.Publish(new ItemCrafted(player, 1, swordId, 1));
        Assert.Single(unlocked);
    }

    [Fact]
    public async Task TheOathbreakerQuest_UnlocksTheHeroOnlyWhenItIsCompleted_NotWhenAcceptedOrOtherQuestsMove()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;

        player.Quests[OathbreakerQuest] = new QuestProgress { State = QuestState.Active };
        bundle.Events.Publish(new PlayerQuestsChanged(player));
        Assert.Empty(unlocked);

        player.Quests[OathbreakerQuest].State = QuestState.Completed;
        bundle.Events.Publish(new PlayerQuestsChanged(player));
        Assert.Equal(new[] { Hero }, Ids(unlocked));

        bundle.Events.Publish(new PlayerQuestsChanged(player)); // every later quest change re-checks: still once
        Assert.Single(unlocked);
    }

    [Fact]
    public async Task TheLevelRows_FireOnReachingTheirLevel_EachOnce_AndAnXpGrantThatCrossesSeveralFiresAllOfThem()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;
        var cfg = new LevelingConfig();
        int XpTo(int level) => Enumerable.Range(1, level - 1).Sum(cfg.ExpToNextLevel);

        bundle.Levels.GrantExp(player, XpTo(4)); // level 4: not yet
        Assert.Empty(unlocked);
        bundle.Levels.GrantExp(player, cfg.ExpToNextLevel(4));
        Assert.Equal(5, player.Level);
        Assert.Equal(new[] { Seasoned }, Ids(unlocked));

        bundle.Levels.GrantExp(player, XpTo(10) - XpTo(5));
        Assert.Equal(10, player.Level);
        Assert.Equal(new[] { Seasoned, Veteran }, Ids(unlocked));

        bundle.Levels.GrantExp(player, XpTo(15) - XpTo(10) + 5000); // to the cap, with XP to spare
        Assert.Equal(15, player.Level);
        Assert.Equal(new[] { Seasoned, Veteran, Champion }, Ids(unlocked));

        bundle.Levels.GrantExp(player, 5000); // capped: nothing more can happen
        Assert.Equal(3, unlocked.Count);
    }

    [Fact]
    public async Task Champion_FollowsTheConfiguredCap_NotALiteralFifteen()
    {
        var bundle = TestServices.Build(levelingConfig: new LevelingConfig { MaxLevel = 6 });
        using var sb = bundle;
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        var unlocked = new List<AchievementUnlocked>();
        bundle.Events.Subscribe<AchievementUnlocked>(unlocked.Add);

        bundle.Levels.GrantExp(player, 100_000);

        Assert.Equal(6, player.Level);
        Assert.Equal(new[] { Seasoned, Champion }, Ids(unlocked)); // the level-6 cap is the Champion level; Veteran (10) is out of reach
    }

    [Fact]
    public async Task OneBigGrantFromLevelOne_FiresEveryLevelRowItCrosses()
    {
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;

        bundle.Levels.GrantExp(player, 100_000);

        Assert.Equal(15, player.Level);
        Assert.Equal(new[] { Seasoned, Veteran, Champion }, Ids(unlocked));
    }

    // ---- the Discovery Log being complete -------------------------------------------------------------------------------

    private static TriggerTemplate Place(int id, string name) => new(id, name, TriggerType.Trigger, TriggerSubType.ZoneEnter, Map, name, Value: "10");

    [Fact]
    public async Task CompletingTheLog_UnlocksCartographer_OnTheLastPlace_Once()
    {
        var a = Place(9401, "Place A");
        var b = Place(9402, "Place B");
        using var overlay = new TriggerDataOverlay(a, b);
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;
        player.MapId = Map;

        bundle.Events.Publish(new TriggerEntered(player, a));
        Assert.Empty(unlocked);
        bundle.Events.Publish(new TriggerEntered(player, b));
        Assert.Equal(new[] { Cartographer }, Ids(unlocked));

        bundle.Events.Publish(new TriggerEntered(player, b)); // re-entry: no discovery event, no second unlock
        Assert.Single(unlocked);
    }

    [Fact]
    public async Task AMapWithNoPlaces_NeverUnlocksCartographer()
    {
        using var overlay = new TriggerDataOverlay(Place(9411, "Place A"));
        var (bundle, player, unlocked) = await Setup();
        using var sb = bundle;
        player.MapId = "achievement_test_empty_map";

        bundle.Events.Publish(new TriggerEntered(player, Place(9411, "Place A"))); // discovered, but the player's map lists nothing
        Assert.Empty(unlocked);
    }

    // ---- persistence ----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task AnAchievement_IsPersisted_SurvivesAReconnect_AndDoesNotFireAgain()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Achiever", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }
        var swordId = HearthData.Item("Short Sword").TemplateId;

        using (var bundle = TestServices.Build(provider: provider))
        {
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            bundle.Events.Publish(new ItemCrafted(player, 1, swordId, 1));

            await WaitFor(provider, db => db.CharacterMilestones.Any(m => m.CharacterId == characterId));
            using var scope = provider.CreateScope();
            var row = Assert.Single(scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterMilestones.Where(m => m.CharacterId == characterId).ToList());
            Assert.Equal((MilestoneKind.Achievement, Handiwork), (row.Kind, row.RefId));
        }

        using var reconnected = TestServices.Build(provider: provider);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloaded = reconnected.Entities.GetPlayer(characterId);
        var again = new List<AchievementUnlocked>();
        reconnected.Events.Subscribe<AchievementUnlocked>(again.Add);
        Assert.Contains((MilestoneKind.Achievement, Handiwork), reloaded.Milestones);

        reconnected.Events.Publish(new ItemCrafted(reloaded, 1, swordId, 1));
        Assert.Empty(again);
    }

    private static async Task WaitFor(IServiceProvider provider, Func<GameDbContext, bool> condition)
    {
        for (var i = 0; i < 100; i++)
        {
            using (var scope = provider.CreateScope())
                if (condition(scope.ServiceProvider.GetRequiredService<GameDbContext>())) return;
            await Task.Delay(20);
        }
        Assert.Fail("the awaited DB write never arrived");
    }

    // ---- packets --------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task AchievementUnlockedPacket_CarriesIdNameAndTitle_InExactJson()
    {
        var (bundle, player, _) = await Setup();
        using var sb = bundle;
        var granary = Achievements.All.Single(a => a.Id == GranaryKing);
        var firstBlood = Achievements.All.Single(a => a.Id == FirstBlood);

        Assert.Equal("{\"type\":\"AchievementUnlocked\",\"payload\":{\"id\":2,\"name\":\"Granary King Slain\",\"title\":\"Rat Catcher\"}}",
            JsonSerializer.Serialize(PacketFactory.BuildAchievementUnlockedPacket(new AchievementUnlocked(player, granary))));
        Assert.Equal("{\"type\":\"AchievementUnlocked\",\"payload\":{\"id\":1,\"name\":\"First Blood\",\"title\":null}}",
            JsonSerializer.Serialize(PacketFactory.BuildAchievementUnlockedPacket(new AchievementUnlocked(player, firstBlood))));
    }

    [Fact]
    public async Task AchievementLogPacket_ListsTheWholeTable_WithTheUnlockedFlags_InExactJson()
    {
        var (bundle, player, _) = await Setup();
        using var sb = bundle;

        var entries = Json(PacketFactory.BuildAchievementLogPacket(player)).GetProperty("payload").GetProperty("entries").EnumerateArray().ToList();
        Assert.Equal(Achievements.All.Select(a => a.Id), entries.Select(x => x.GetProperty("id").GetInt32()));
        Assert.All(entries, x => Assert.False(x.GetProperty("unlocked").GetBoolean()));

        Kill(bundle, HearthData.AnyMonsterId, player);
        var json = JsonSerializer.Serialize(PacketFactory.BuildAchievementLogPacket(player));
        // descriptions are Russian now (System.Text.Json escapes them as \uXXXX), so the expected text is the table's own, serialized
        string Quoted(string text) => JsonSerializer.Serialize(text);
        Assert.StartsWith("{\"type\":\"AchievementLog\",\"payload\":{\"entries\":[" +
                          "{\"id\":1,\"name\":\"First Blood\",\"description\":" + Quoted(Achievements.All[0].Description) + ",\"unlocked\":true,\"title\":null}," +
                          "{\"id\":2,\"name\":\"Granary King Slain\",\"description\":" + Quoted(Achievements.All[1].Description) + ",\"unlocked\":false,\"title\":\"Rat Catcher\"},", json);
        Assert.Equal("Победить первого монстра.", Achievements.All[0].Description);
        Assert.EndsWith("]}}", json);
    }
}
