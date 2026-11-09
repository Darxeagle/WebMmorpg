using System;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// Covers <see cref="PlayerService"/>'s DB round-trip fidelity for quest progress — the same "shared
/// provider across a reload" pattern <see cref="CharacterServiceTests.Arrival_PositionPersistedToDb"/>
/// already establishes for position, applied here to <see cref="QuestProgress.InteractedNpcIds"/> (see
/// BUGS.md: "A Talk-objective quest's credited progress is silently lost on reconnect").
/// </summary>
[Collection("GameData overlay tests")]
public class PlayerServiceQuestPersistenceTests
{
    private const int OldBarkeepTemplateId = 14;
    private const int ShellshockedDishwasherTemplateId = 20;
    private const int TalkQuestId = 9201; // synthetic, via QuestDataOverlay — the real quest this used to reuse (10) was one of the archived-location rows pruned from quests.json

    private const string TalkProgressLostOnReconnectBug =
        "BUGS.md: 'A Talk-objective quest's credited progress is silently lost on reconnect' — remove Skip " +
        "once PlayerService.PersistQuestsAsync/LoadAsync round-trip QuestProgress.InteractedNpcIds, not just State/Progress.";

    private const int GiverTemplateId = 7403;
    private const int CounterQuestBase = 9870; // synthetic, via QuestDataOverlay
    private static readonly NpcTemplate Giver = new(TemplateId: GiverTemplateId, Name: "PersistGiver", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));

    /// <summary>The persisted <see cref="QuestProgress.Progress"/> counter every counter kind shares (UseSkill, Sell, Buy, Craft, EnterZone) survives a reconnect, and a live Equip quest needs no stored progress at all.</summary>
    [Fact]
    public async Task CounterObjectiveProgress_SurvivesAReconnect_AndAnEquipQuestStaysLive()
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

        var swordId = HearthData.Item("Short Sword").TemplateId;
        QuestTemplate Q(int n, QuestObjectiveKind kind, int objectiveId, int count) => new(Id: CounterQuestBase + n, Name: "n", Description: "d", GiverNpcTemplateId: GiverTemplateId,
            RequiresQuestId: 0, ObjectiveKind: kind, ObjectiveTemplateId: objectiveId, ObjectiveCount: count, RewardGold: 0);
        var quests = new[] { Q(1, QuestObjectiveKind.UseSkill, 5, 3), Q(2, QuestObjectiveKind.EnterZone, 901, 2), Q(3, QuestObjectiveKind.Equip, swordId, 1) };

        using (var bundle = TestServices.Build(provider: provider))
        {
            using var overlay = new QuestDataOverlay(quests);
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            var giver = bundle.Npcs.Spawn(Giver, PlayerController.DefaultSpawnPos);
            foreach (var q in quests) Assert.True(bundle.Quests.TryAcceptQuest(player, giver, q.Id));

            bundle.Events.Publish(new CastResolved(player, GameData.GetSkillCast(5)));
            bundle.Events.Publish(new CastResolved(player, GameData.GetSkillCast(5)));
            bundle.Events.Publish(new TriggerEntered(player, new TriggerTemplate(901, "Z", TriggerType.Trigger, TriggerSubType.ZoneEnter, "m", "Z")));
            Assert.Equal(2, player.Quests[CounterQuestBase + 1].Progress);
            Assert.Equal(1, player.Quests[CounterQuestBase + 2].Progress);

            await Task.Delay(300); // let the fire-and-forget PersistQuestsAsync writes complete
        }

        using var reconnected = TestServices.Build(provider: provider);
        using var reconnectOverlay = new QuestDataOverlay(quests);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloaded = reconnected.Entities.GetPlayer(characterId);

        Assert.Equal(2, reloaded.Quests[CounterQuestBase + 1].Progress);
        Assert.Equal(1, reloaded.Quests[CounterQuestBase + 2].Progress);
        Assert.Equal(0, QuestController.ProgressValue(reloaded, GameData.GetQuest(CounterQuestBase + 3), reloaded.Quests[CounterQuestBase + 3])); // nothing worn
        Assert.False(QuestController.IsObjectiveComplete(reloaded, GameData.GetQuest(CounterQuestBase + 1), reloaded.Quests[CounterQuestBase + 1]));

        // and the counters keep counting from the restored value
        reconnected.Events.Publish(new CastResolved(reloaded, GameData.GetSkillCast(5)));
        Assert.True(QuestController.IsObjectiveComplete(reloaded, GameData.GetQuest(CounterQuestBase + 1), reloaded.Quests[CounterQuestBase + 1]));
    }

    [Fact(Skip = TalkProgressLostOnReconnectBug)]
    public async Task TalkObjective_CreditedThenReconnected_StillReadsAsTurnInReady()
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

        var talkQuest = new QuestTemplate(Id: TalkQuestId, Name: "n", Description: "d", GiverNpcTemplateId: OldBarkeepTemplateId, RequiresQuestId: 0,
            ObjectiveKind: QuestObjectiveKind.Talk, ObjectiveTemplateId: ShellshockedDishwasherTemplateId, ObjectiveCount: 1, RewardGold: 0);

        using (var bundle = TestServices.Build(provider: provider))
        {
            using var overlay = new QuestDataOverlay(talkQuest);
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);

            var barkeep = bundle.Npcs.Spawn(GameData.GetNpc(OldBarkeepTemplateId), PlayerController.DefaultSpawnPos);
            var witness = bundle.Npcs.Spawn(GameData.GetNpc(ShellshockedDishwasherTemplateId), PlayerController.DefaultSpawnPos);
            Assert.True(bundle.Quests.TryAcceptQuest(player, barkeep, questId: TalkQuestId));

            bundle.Quests.OpenDialogue(player, witness); // talking IS the objective for a Talk quest
            var quest = GameData.GetQuest(TalkQuestId);
            Assert.True(QuestController.IsObjectiveComplete(player, quest, player.Quests[TalkQuestId])); // credited in-memory, ready to turn in

            await Task.Delay(300); // let the fire-and-forget PersistQuestsAsync DB write (from TryAcceptQuest + OpenDialogue) complete
        }

        // Reconnect: a fresh bundle/actor loaded straight from the same DB, simulating a disconnect+relogin
        // (or a server restart) that happened before the player ever walked back to the barkeep to turn in.
        // The overlay above is already disposed (real GameData restored) by the time Build() below reloads
        // GameData — so a fresh overlay, created AFTER Build (same ordering requirement as every other use),
        // covers the quest lookups below too.
        using var reconnected = TestServices.Build(provider: provider);
        using var reconnectOverlay = new QuestDataOverlay(talkQuest);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloadedPlayer = reconnected.Entities.GetPlayer(characterId);

        Assert.Equal(QuestState.Active, reloadedPlayer.Quests[TalkQuestId].State); // the quest itself survived the reload
        Assert.True(
            QuestController.IsObjectiveComplete(reloadedPlayer, GameData.GetQuest(TalkQuestId), reloadedPlayer.Quests[TalkQuestId]),
            "the player already talked to the witness before reconnecting — should still read as turn-in-ready, " +
            "not demand talking to them again");
    }
}
