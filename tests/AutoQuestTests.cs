using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers the auto quest (<see cref="QuestTemplate.AutoOffer"/>): a quest with no giver that the game offers a hero by itself when its conditions hold. The pure rule
/// (<see cref="QuestController.IsAutoOffered"/>: level, kills OR minutes since creation, "not after quest X", the ordinary prerequisite and not-taken rules), the announcements
/// (<see cref="AutoQuestsOffered"/> on a kill, on the slow tick, on a quest change, and only when the set changed), accepting with no NPC, handing in at the turn-in NPC like any
/// quest, and the <c>AutoQuestOffers</c> packet. The LocationSync side (an id that stays 0, the build check) is in <c>LocationSyncBuildTests</c>.
/// </summary>
/// <remarks>
/// Own synthetic quest ids 9701-9799 and NPC template 7401: <see cref="QuestDataOverlay"/> quests are process-wide and xunit runs classes in parallel, hence the non-parallel
/// collection, and no other class may use these ids.
/// </remarks>
[Collection("GameData overlay tests")]
public class AutoQuestTests
{
    private static readonly NpcTemplate FinisherT = new(TemplateId: 7401, Name: "AutoQuestFinisher", Stats: new Stats { Health = 200, AttackDamage = 0 }, Params: new NpcParams(Kind: NpcKind.Civilian));
    private static readonly NpcTemplate Nettle = new(TemplateId: 7402, Name: "AutoQuestNettle", Level: 1, Stats: new Stats { Health = 10 }, Params: new NpcParams(Harmless: true));
    private static NpcTemplate RealFinisher => HearthData.Npc("Quartermaster Dorn"); // a shipped NPC with a real name, for the packet's turnInNpcName
    private static int KitItemId => HearthData.Item("Short Sword").TemplateId;
    private static Position Here => PlayerController.DefaultSpawnPos;

    private static QuestTemplate Auto(int id, QuestAutoOffer offer, int minLevel = 2, int requires = 0, int turnIn = 0, int[]? kit = null) =>
        new(Id: id, Name: "Auto" + id, Description: "go and report", GiverNpcTemplateId: 0, RequiresQuestId: requires,
            ObjectiveKind: QuestObjectiveKind.None, ObjectiveTemplateId: 0, ObjectiveCount: 0,
            RewardGold: 5, RewardExp: 20, MinLevel: minLevel, Text: "the long text", TurnInNpcTemplateId: turnIn == 0 ? FinisherT.TemplateId : turnIn,
            GrantItemTemplateIds: kit, AutoOffer: offer);

    private static PlayerActor Hero(TestClock clock, int level = 2, int kills = 0, double? ageMinutes = 0) =>
        new() { Level = level, Kills = kills, CreatedUtc = ageMinutes == null ? null : clock.Now.UtcDateTime.AddMinutes(-ageMinutes.Value) };

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildWithPlayer(int level = 1)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1)!;
        player.Level = level;
        return (bundle, player);
    }

    private static void KillNettles(TestServiceBundle bundle, PlayerActor player, int count)
    {
        for (var i = 0; i < count; i++)
        {
            var nettle = bundle.Npcs.Spawn(Nettle, Here);
            CombatController.ApplyDamage(bundle.Events, nettle, player, nettle.Health.MaxHp, onDamaged: nettle.Behavior.NotifyDamaged);
        }
    }

    private static JsonElement Payload(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement.GetProperty("payload");

    // ---- the rule --------------------------------------------------------------------------------------------------

    [Fact]
    public void TheTriggerIsTheKillsOrTheMinutes_AndTheLevelIsAlwaysNeeded()
    {
        using var clock = new TestClock();
        var quest = Auto(9701, new QuestAutoOffer(MinKills: 10, MinMinutes: 3));

        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 10, ageMinutes: 0), quest));     // the kills alone
        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 0, ageMinutes: 3), quest));      // the minutes alone
        Assert.False(QuestController.IsAutoOffered(Hero(clock, kills: 9, ageMinutes: 2.9), quest));   // neither yet
        Assert.False(QuestController.IsAutoOffered(Hero(clock, level: 1, kills: 99, ageMinutes: 99), quest)); // MinLevel 2: both are met, the level is not
        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 0, ageMinutes: null), quest));   // created before the time was stored: old enough
    }

    [Fact]
    public void WithOnlyOneThresholdSetThatOneDecides_AndWithNoneThereIsNoTrigger()
    {
        using var clock = new TestClock();
        var kills = Auto(9701, new QuestAutoOffer(MinKills: 10));
        var minutes = Auto(9702, new QuestAutoOffer(MinMinutes: 3));
        var none = Auto(9703, new QuestAutoOffer());

        Assert.False(QuestController.IsAutoOffered(Hero(clock, kills: 9, ageMinutes: 500), kills));   // time does not count when only kills are asked
        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 10, ageMinutes: 0), kills));
        Assert.False(QuestController.IsAutoOffered(Hero(clock, kills: 500, ageMinutes: 2), minutes)); // kills do not count when only minutes are asked
        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 0, ageMinutes: 3), minutes));
        Assert.True(QuestController.IsAutoOffered(Hero(clock, kills: 0, ageMinutes: 0), none));       // offered as soon as level and the rest hold
        Assert.False(QuestController.IsAutoOffered(Hero(clock, level: 1), none));
    }

    [Fact]
    public void ItIsNotOfferedOnceTheNotAfterQuestIsTaken_NorOnceTakenItself_AndACancelledOneIsOfferedAgain()
    {
        using var clock = new TestClock();
        var quest = Auto(9701, new QuestAutoOffer(MinKills: 1, NotAfterQuestId: 9702));
        var hero = Hero(clock, kills: 1);
        Assert.True(QuestController.IsAutoOffered(hero, quest));

        hero.Quests[9702] = new QuestProgress { State = QuestState.Active };
        Assert.False(QuestController.IsAutoOffered(hero, quest));                    // the other quest is taken: this one is never offered
        hero.Quests[9702].State = QuestState.Completed;
        Assert.False(QuestController.IsAutoOffered(hero, quest));                    // and stays withdrawn once it is done
        hero.Quests.Remove(9702);
        Assert.True(QuestController.IsAutoOffered(hero, quest));

        hero.Quests[9701] = new QuestProgress { State = QuestState.Active };
        Assert.False(QuestController.IsAutoOffered(hero, quest));                    // taken itself
        hero.Quests[9701].State = QuestState.Completed;
        Assert.False(QuestController.IsAutoOffered(hero, quest));                    // never twice
        hero.Quests.Remove(9701);                                                    // what a cancel does to a quest that was never completed
        Assert.True(QuestController.IsAutoOffered(hero, quest));
    }

    [Fact]
    public void ThePrerequisiteOfTheQuestStillApplies_AndAnOrdinaryQuestIsNeverAnAutoOffer()
    {
        using var clock = new TestClock();
        var gated = Auto(9701, new QuestAutoOffer(), requires: 9799);
        var hero = Hero(clock);

        Assert.False(QuestController.IsAutoOffered(hero, gated));
        hero.Quests[9799] = new QuestProgress { State = QuestState.Completed };
        Assert.True(QuestController.IsAutoOffered(hero, gated));

        var ordinary = gated with { AutoOffer = null };
        Assert.False(QuestController.IsAutoOffered(hero, ordinary)); // no AutoOffer: an ordinary quest, which only an NPC offers
        Assert.False(ordinary.IsAuto);
        Assert.True(gated.IsAuto);
    }

    // ---- the announcements -----------------------------------------------------------------------------------------

    [Fact]
    public async Task RealKillsAnnounceTheOfferOnce_AndAcceptingWithdrawsIt()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(MinKills: 3), minLevel: 1));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;
        var announced = new List<HashSet<int>>();
        bundle.Events.Subscribe<AutoQuestsOffered>(e => announced.Add(new HashSet<int>(e.Owner.OfferedAutoQuestIds)));

        KillNettles(bundle, player, 2);
        Assert.Empty(announced);                                   // 2 kills: not yet

        KillNettles(bundle, player, 1);
        Assert.Equal(3, player.Kills);
        Assert.Contains(9701, Assert.Single(announced));            // the third kill's XP event is what re-checks

        KillNettles(bundle, player, 2);
        Assert.Single(announced);                                   // an unchanged offer is not sent again

        Assert.True(bundle.Quests.TryAcceptAutoQuest(player, 9701));
        Assert.Equal(2, announced.Count);
        Assert.DoesNotContain(9701, announced[1]);                  // the accepted quest leaves the list (a quest change re-checks too)
    }

    [Fact]
    public async Task ALevelUpAnnouncesAnOfferThatWasWaitingForTheLevel()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(MinKills: 1), minLevel: 2));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;
        var announced = 0;
        bundle.Events.Subscribe<AutoQuestsOffered>(e => announced++);
        player.Kills = 5;

        bundle.Levels.GrantExp(player, 50);
        Assert.Equal(0, announced);                                // level 1: kills are enough, the level is not

        bundle.Levels.GrantExp(player, 50);                         // 1 -> 2
        Assert.Equal(1, announced);
        Assert.Contains(9701, player.OfferedAutoQuestIds);
    }

    [Fact]
    public async Task TheSlowTickAnnouncesAnOfferWhoseMinutesHaveJustPassed()
    {
        using var clock = new TestClock();
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(MinMinutes: 3), minLevel: 1));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;
        player.CreatedUtc = clock.Now.UtcDateTime;
        var announced = new List<HashSet<int>>();
        bundle.Events.Subscribe<AutoQuestsOffered>(e => announced.Add(new HashSet<int>(e.Owner.OfferedAutoQuestIds)));
        bundle.AutoQuestSweep.Start();
        var interval = TickMath.ToTicks(new AutoQuestConfig().SweepIntervalMs, bundle.Loop.Clock.TickLengthMs);

        bundle.Loop.AdvanceTicks((int)interval + 1);
        Assert.Empty(announced);                                   // the sweep ran, three minutes have not passed

        clock.Now = clock.Now.AddMinutes(3);
        bundle.Loop.AdvanceTicks((int)interval + 1);                // the next sweep sees them, with no kill or login involved

        Assert.Contains(9701, Assert.Single(announced));
    }

    // ---- accepting, turning in -------------------------------------------------------------------------------------

    [Fact]
    public async Task AcceptingNeedsNoNpc_GrantsTheKit_AndTheQuestIsOrdinaryAfterwards()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(MinKills: 1), kit: new[] { KitItemId }));
        var (bundle, player) = await BuildWithPlayer(level: 2);
        using var _ = bundle;
        var logs = 0;
        bundle.Events.Subscribe<PlayerQuestsChanged>(e => logs++);
        player.Kills = 1;
        var quest = GameData.GetQuest(9701)!;

        Assert.True(bundle.Quests.TryAcceptAutoQuest(player, 9701));

        Assert.Equal(QuestState.Active, player.Quests[9701].State);
        Assert.Contains(player.Inventory.Items, i => i.TemplateId == KitItemId);       // the starting kit, as for any accepted quest
        Assert.True(logs >= 1);                                                        // QuestLog goes out
        Assert.True(QuestController.IsReadyToTurnIn(player, quest));                   // a None quest: ready at once
        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 9701));                  // never twice
    }

    [Fact]
    public async Task OnlyAnOfferedAutoQuestCanBeAccepted()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(MinKills: 5)), Auto(9702, new QuestAutoOffer(), minLevel: 3), Auto(9703, new QuestAutoOffer()) with { AutoOffer = null });
        var (bundle, player) = await BuildWithPlayer(level: 2);
        using var _ = bundle;

        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 9701)); // the trigger is not reached
        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 9702)); // below its level
        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 9703)); // an ordinary quest has no way in without its giver
        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 424242)); // unknown
        Assert.Empty(player.Quests);

        player.Kills = 5;
        Assert.True(bundle.Quests.TryAcceptAutoQuest(player, 9701));
    }

    [Fact]
    public async Task TheServiceAcceptsForTheCharacter_AndAnUnknownCharacterChangesNothing()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(), minLevel: 1));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;

        await bundle.QuestSvc.AcceptAutoQuestAsync(404, 9701);
        Assert.Empty(player.Quests);

        await bundle.QuestSvc.AcceptAutoQuestAsync(1, 9701);
        Assert.Equal(QuestState.Active, player.Quests[9701].State);
    }

    [Fact]
    public async Task TurnInWorksAtTheTurnInNpcLikeForAnyQuest_AndNoNpcOffersTheQuest()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(), minLevel: 1));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;
        var finisher = bundle.Npcs.Spawn(FinisherT, Here);
        var quest = GameData.GetQuest(9701)!;
        var gold = player.Gold;

        Assert.DoesNotContain(quest, QuestController.QuestsGivenBy(finisher));                       // no giver
        Assert.DoesNotContain(quest, QuestController.DialogueQuestsFor(player, finisher));           // and not offered at the turn-in NPC before it is taken
        Assert.Equal(QuestIndicator.None, QuestController.GetIndicatorFor(player, finisher));

        Assert.True(bundle.Quests.TryAcceptAutoQuest(player, 9701));

        Assert.Contains(quest, QuestController.DialogueQuestsFor(player, finisher));                 // the turn-in NPC lists it as in progress
        Assert.Equal(QuestIndicator.GoldQuestion, QuestController.GetIndicatorFor(player, finisher));

        Assert.True(bundle.Quests.TryTurnIn(player, finisher, 9701));
        Assert.Equal(QuestState.Completed, player.Quests[9701].State);
        Assert.Equal(gold + 5, player.Gold);
        Assert.Equal(20, player.Exp);                                                                // quest XP as the quest says
        Assert.False(bundle.Quests.TryAcceptAutoQuest(player, 9701));
    }

    // ---- the packet ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task TheOfferPacketHoldsTheWholeCurrentList_InTheOfferShapeOfAnNpcDialogue_AndIsEmptyWhenNothingIsOffered()
    {
        using var overlay = new QuestDataOverlay(Auto(9701, new QuestAutoOffer(), minLevel: 1, turnIn: RealFinisher.TemplateId), Auto(9702, new QuestAutoOffer(MinKills: 50), minLevel: 1));
        var (bundle, player) = await BuildWithPlayer();
        using var _ = bundle;

        Assert.Equal("AutoQuestOffers", JsonDocument.Parse(JsonSerializer.Serialize(PacketFactory.BuildAutoQuestOffersPacket(player))).RootElement.GetProperty("type").GetString());
        var offered = BuildPacket(player).EnumerateArray().Where(q => q.GetProperty("questId").GetInt32() is 9701 or 9702).ToList();
        var entry = Assert.Single(offered);                         // 9702 waits for its 50 kills
        Assert.Equal(9701, entry.GetProperty("questId").GetInt32());
        Assert.Equal("Auto9701", entry.GetProperty("name").GetString());
        Assert.Equal("the long text", entry.GetProperty("text").GetString());
        Assert.Equal("None", entry.GetProperty("objectiveKind").GetString());
        Assert.Equal(RealFinisher.Name, entry.GetProperty("turnInNpcName").GetString());
        Assert.True(entry.GetProperty("meetsLevel").GetBoolean());
        Assert.Equal((5, 20), (entry.GetProperty("rewardGold").GetInt32(), entry.GetProperty("rewardExp").GetInt32()));
        foreach (var key in new[] { "repeatable", "description", "minLevel", "imageLink", "objectiveTargetName", "rewardItemName", "rewardItemIcon", "rewardItemCount", "rewardSkillName" })
            Assert.True(entry.TryGetProperty(key, out var value), $"the offer entry lacks '{key}', which an NpcDialogue offerable[] entry has");

        Assert.True(bundle.Quests.TryAcceptAutoQuest(player, 9701));
        Assert.DoesNotContain(BuildPacket(player).EnumerateArray(), q => q.GetProperty("questId").GetInt32() == 9701); // the whole list again, now without it
    }

    private static JsonElement BuildPacket(PlayerActor player) => Payload(PacketFactory.BuildAutoQuestOffersPacket(player)).GetProperty("quests");
}
