using System.IO;
using System.Threading.Tasks;
using Xunit;

/// <summary>
/// Covers <see cref="QuestObjectiveKind.Track"/> — the one <see cref="QuestController"/> objective kind
/// <see cref="QuestTests"/> never exercises at all, since it's the only kind whose progress is credited via
/// <see cref="TriggerController"/>'s <see cref="TriggerEntered"/> sweep (a <see cref="TriggerSubType.Discover"/>
/// row) rather than a plain combat/inventory/dialogue event, and so needs a real (or, here, hand-built) map
/// with named points — the same reason <see cref="TriggerControllerTests"/> is its own file in the "MapData
/// tests" collection rather than folded into <see cref="HazardControllerTests"/>, despite both ultimately
/// depending on the same sweep. No real quest has a <see cref="QuestObjectiveKind.Track"/> objective anymore
/// (the one that used to, quest 86 "Тропа сквозь туман", was one of the archived-location rows pruned from
/// <c>quests.json</c>), so this uses a <see cref="QuestDataOverlay"/>-synthesized quest (GroupId 4,
/// ObjectiveCount 3, real giver NpcTemplateId 145 — the giver NPC row itself wasn't deleted, only its old
/// quest), plus hand-built <see cref="TriggerTemplate"/> Discover rows on a synthetic temp map (matching
/// that quest's GroupId/PointOrder) so the three clue points can be placed at exact, test-controlled
/// coordinates instead of depending on a real map's authored distances.
/// </summary>
[Collection("MapData tests")]
public class QuestTrackObjectiveTests
{
    private const string MapId = "test_track_quest";
    private const int TrackQuestId = 9300; // synthetic, via QuestDataOverlay: GroupId(ObjectiveTemplateId) 4, ObjectiveCount 3, RewardGold 55, no item reward
    // The giver of the first shipped Track quest - used purely as a spawnable turn-in target, its own real quests are unrelated
    private static int WardenTemplateId => HearthData.Quest(q => q.ObjectiveKind == QuestObjectiveKind.Track, "Track quest").GiverNpcTemplateId;

    public QuestTrackObjectiveTests()
    {
        var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_maps", MapId);
        Directory.CreateDirectory(dir);
        File.WriteAllText(Path.Combine(dir, $"{MapId}.server.geojson"), GeoJson);
        MapData.Load(Path.Combine(Path.GetTempPath(), "webrpg_test_maps"));
    }

    private const string GeoJson = """
        {"type":"FeatureCollection","features":[
          {"type":"Feature","properties":{"layer":"walkable"},
           "geometry":{"type":"Polygon","coordinates":[[[0,0],[2000,0],[2000,2000],[0,2000],[0,0]]]}},
          {"type":"Feature","properties":{"layer":"point","name":"Sign1","kind":"Clue"},
           "geometry":{"type":"Point","coordinates":[100,100]}},
          {"type":"Feature","properties":{"layer":"point","name":"Sign2","kind":"Clue"},
           "geometry":{"type":"Point","coordinates":[900,900]}},
          {"type":"Feature","properties":{"layer":"point","name":"Sign3","kind":"Clue"},
           "geometry":{"type":"Point","coordinates":[1500,1500]}}
        ]}
        """;

    private static readonly Position Pos1 = new(100, 100, 0);
    private static readonly Position Pos2 = new(900, 900, 0);
    private static readonly Position Pos3 = new(1500, 1500, 0);

    private static QuestTemplate TrackQuest() => new(Id: TrackQuestId, Name: "n", Description: "d",
        GiverNpcTemplateId: WardenTemplateId, RequiresQuestId: 0, ObjectiveKind: QuestObjectiveKind.Track,
        ObjectiveTemplateId: 4, ObjectiveCount: 3, RewardGold: 55); // GroupId 4 matches Sign()'s TriggerParams.GroupId below

    private static TriggerTemplate Sign(int templateId, string zoneName, int pointOrder) => new(
        TemplateId: templateId, Name: zoneName, TriggerType: TriggerType.Fixture, SubType: TriggerSubType.Discover,
        LocationMapId: MapId, ZoneName: zoneName, Radius: 50, Value: "clue text",
        Params: new TriggerParams(GroupId: 4, PointOrder: pointOrder)); // GroupId 4 matches quest 86's real ObjectiveTemplateId

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> BuildOnTrackMap()
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.MapId = MapId;
        return (bundle, player);
    }

    /// <summary>
    /// Sweeps every sign row every call, mirroring what <see cref="TriggerController"/>'s real periodic
    /// <c>Sweep()</c> does over every <see cref="GameData.GetTriggers"/> row each interval — necessary so
    /// walking away from a sign is actually detected as an exit (and the zone re-armed for a future fresh
    /// entry) rather than only ever checking whichever single row a test happens to call next.
    /// </summary>
    private static void SweepAll(TestServiceBundle bundle, TriggerTemplate sign1, TriggerTemplate sign2, TriggerTemplate sign3)
    {
        bundle.Triggers.SweepTrigger(sign1);
        bundle.Triggers.SweepTrigger(sign2);
        bundle.Triggers.SweepTrigger(sign3);
    }

    [Fact]
    public async Task TrackObjective_OnlyCreditsSignsInExactPointOrder_AndCompletesTheChainWhenWalkedInOrder()
    {
        var (bundle, player) = await BuildOnTrackMap();
        using var overlay = new QuestDataOverlay(TrackQuest());
        var sign1 = Sign(901, "Sign1", pointOrder: 1);
        var sign2 = Sign(902, "Sign2", pointOrder: 2);
        var sign3 = Sign(903, "Sign3", pointOrder: 3);
        player.Quests[TrackQuestId] = new QuestProgress { State = QuestState.Active };

        player.Movement.Pos = Pos2; // stumble on sign 2 first, before sign 1
        SweepAll(bundle, sign1, sign2, sign3);
        Assert.Equal(0, player.Quests[TrackQuestId].Progress); // out-of-order discovery doesn't count yet

        player.Movement.Pos = Pos1;
        SweepAll(bundle, sign1, sign2, sign3);
        Assert.Equal(1, player.Quests[TrackQuestId].Progress); // sign 1, the actual next-expected one, credits

        player.Movement.Pos = Pos2; // now revisit sign 2 in proper sequence
        SweepAll(bundle, sign1, sign2, sign3);
        Assert.Equal(2, player.Quests[TrackQuestId].Progress);

        player.Movement.Pos = Pos3;
        SweepAll(bundle, sign1, sign2, sign3);
        Assert.Equal(3, player.Quests[TrackQuestId].Progress);

        var quest = GameData.GetQuest(TrackQuestId);
        Assert.True(QuestController.IsObjectiveComplete(player, quest, player.Quests[TrackQuestId]));

        var warden = bundle.Npcs.Spawn(GameData.GetNpc(WardenTemplateId), Pos3, mapId: MapId);
        var goldBefore = player.Gold;
        Assert.True(bundle.Quests.TryTurnIn(player, warden, TrackQuestId));
        Assert.Equal(QuestState.Completed, player.Quests[TrackQuestId].State);
        Assert.Equal(goldBefore + 55, player.Gold); // quest 86's real RewardGold, no item reward
    }

    /// <summary>
    /// BUG (see BUGS.md "A Track objective's next-expected sign is never credited if the player is already
    /// standing inside it when their Progress becomes eligible for it"): <see
    /// cref="QuestController.CreditTrackProgress"/> only ever runs from the <see cref="TriggerEntered"/>
    /// FRESH-ENTRY transition published by <see cref="TriggerController.SweepContinuous"/> — there is no
    /// "catch up" check anywhere for a player who is already standing inside a Discover zone at the moment
    /// their Track quest's <see cref="QuestProgress.Progress"/> becomes eligible for that exact sign. Cancel
    /// + re-accept (a fully ordinary, unrestricted action — <see cref="QuestController.TryCancelQuest"/> has
    /// no location/state guard beyond "is it Active") while physically standing on the very next sign is a
    /// concrete way to hit this: the fresh <see cref="QuestProgress"/> starts back at 0, the player never
    /// leaves/re-enters the zone, so <c>_inside</c> in <see cref="TriggerController"/> still holds the stale
    /// "already inside" entry from before the cancel and the transition-only sweep has nothing to fire again.
    /// The player is stuck needing to walk away and back for no reason the game ever tells them, on a sign
    /// they are, in every meaningful sense, already standing on. This test currently FAILS (asserting the
    /// correct, intended behavior — Progress should reach 1) to document the defect.
    /// </summary>
    private const string TrackCatchUpBug = "BUGS.md: 'A Track objective's next-expected sign is never credited if the player is already standing inside it when their Progress becomes eligible for it' — remove Skip once QuestController/TriggerController gain some form of catch-up check.";

    [Fact(Skip = TrackCatchUpBug)]
    public async Task TrackObjective_CancelAndReaccept_WhileStandingOnTheNextExpectedSign_StillGetsCreditedWithoutHavingToStepAwayAndBack()
    {
        var (bundle, player) = await BuildOnTrackMap();
        using var overlay = new QuestDataOverlay(TrackQuest());
        var sign1 = Sign(901, "Sign1", pointOrder: 1);
        var sign2 = Sign(902, "Sign2", pointOrder: 2);
        var sign3 = Sign(903, "Sign3", pointOrder: 3);
        player.Movement.Pos = Pos1; // standing right on the very first sign
        player.Quests[TrackQuestId] = new QuestProgress { State = QuestState.Active };

        SweepAll(bundle, sign1, sign2, sign3); // fresh entry -> credited normally
        Assert.Equal(1, player.Quests[TrackQuestId].Progress);

        Assert.True(bundle.Quests.TryCancelQuest(player, TrackQuestId));
        player.Quests[TrackQuestId] = new QuestProgress { State = QuestState.Active }; // re-accept, fresh progress — still standing on Sign1 the whole time

        SweepAll(bundle, sign1, sign2, sign3); // no transition (never left Sign1's zone) -- should still notice and credit it
        Assert.Equal(1, player.Quests[TrackQuestId].Progress);
    }
}
