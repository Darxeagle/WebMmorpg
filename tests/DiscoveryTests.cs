using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// The Discovery Log (<see cref="ProgressionController"/>): every ZoneEnter/PointEnter trigger row is a discoverable place that pays its Value as
/// XP on the first visit only, the milestone is persisted append-only and survives a reconnect, XP stops at the level cap, and the
/// <c>DiscoveryLog</c>/<c>DiscoveryUnlocked</c> packets. The places are synthetic rows (<see cref="TriggerDataOverlay"/>) on their own map ids so no shipped
/// content is needed; the entry itself is the same <see cref="TriggerEntered"/> event the real sweep publishes. In the "MapData tests" collection
/// because the trigger overlay replaces the process-wide GameData (the Hearthfield content tests count the shipped triggers).
/// </summary>
[Collection("MapData tests")]
public class DiscoveryTests
{
    private const string Map = "discovery_test_map";
    private const string EmptyMap = "discovery_test_empty_map";

    private static TriggerTemplate Place(int id, string name, string xp, TriggerSubType sub = TriggerSubType.ZoneEnter, string map = Map) =>
        new(id, name, sub.IsPlace() ? TriggerType.Trigger : TriggerType.Hazard, sub, map, name, Radius: sub == TriggerSubType.PointEnter ? 100 : 0, Value: xp);

    private static readonly TriggerTemplate Mill = Place(9301, "Old Mill", "30");
    private static readonly TriggerTemplate Well = Place(9302, "Village Well", "50", TriggerSubType.PointEnter);
    private static readonly TriggerTemplate Ruin = Place(9303, "Big Ruin", "150");

    private static TriggerDataOverlay Places(params TriggerTemplate[] extra) => new(new[] { Mill, Well, Ruin }.Concat(extra).ToArray());

    private static async Task<(TestServiceBundle bundle, PlayerActor player)> Setup(int level = 1)
    {
        var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1);
        player.MapId = Map; // the log lists the places of the player's own map
        player.Level = level;
        return (bundle, player);
    }

    private static void Enter(TestServiceBundle bundle, PlayerActor player, TriggerTemplate row) => bundle.Events.Publish(new TriggerEntered(player, row));

    private static JsonElement Json(object packet) => JsonDocument.Parse(JsonSerializer.Serialize(packet)).RootElement;

    // ---- discovery ----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task FirstEntry_PaysTheValueAsXp_RecordsTheMilestone_AndPublishesPlayerDiscovered()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var found = new List<PlayerDiscovered>();
        bundle.Events.Subscribe<PlayerDiscovered>(found.Add);

        Enter(bundle, player, Mill);

        Assert.Equal(30, player.Exp);
        Assert.Contains((MilestoneKind.Discovery, Mill.TemplateId), player.Milestones);
        var e = Assert.Single(found);
        Assert.Equal((player, Mill, 30), (e.Owner, e.Place, e.Xp));

        Enter(bundle, player, Well); // a point row is a place too
        Assert.Equal(80, player.Exp);
        Assert.Equal(2, found.Count);
    }

    [Fact]
    public async Task ReEntry_PaysNothing_AndPublishesNothing()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var sb = bundle;
        var found = new List<PlayerDiscovered>();
        bundle.Events.Subscribe<PlayerDiscovered>(found.Add);
        var expEvents = 0;
        bundle.Events.Subscribe<PlayerExpChanged>(_ => expEvents++);

        Enter(bundle, player, Mill);
        expEvents = 0;
        Enter(bundle, player, Mill);
        Enter(bundle, player, Mill);

        Assert.Equal(30, player.Exp);
        Assert.Single(found);
        Assert.Equal(0, expEvents);
        Assert.Single(player.Milestones, m => m.Kind == MilestoneKind.Discovery);
    }

    [Fact]
    public async Task EachCharacterDiscoversForThemselves()
    {
        using var overlay = Places();
        var (bundle, first) = await Setup();
        using var _ = bundle;
        await bundle.Characters.AttachOrCreateAsync(2);
        var second = bundle.Entities.GetPlayer(2);
        second.MapId = Map;

        Enter(bundle, first, Mill);
        Enter(bundle, second, Mill);

        Assert.Equal((30, 30), (first.Exp, second.Exp));
    }

    [Fact]
    public async Task OnlyPlaceRows_AreDiscoveries_NotHazardTriggerOrFixtureRows()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;

        foreach (var (id, sub) in new[] { (9311, TriggerSubType.DamageOverTime), (9312, TriggerSubType.ZoneTrigger), (9313, TriggerSubType.PointTrigger), (9314, TriggerSubType.Discover), (9315, TriggerSubType.BuffZone) })
            Enter(bundle, player, Place(id, "Not a place " + id, "99", sub));

        Assert.Equal(0, player.Exp);
        Assert.Empty(player.Milestones);
    }

    [Fact]
    public async Task APlaceWithABlankOrBrokenValue_IsStillDiscoverable_ButPaysNothing()
    {
        var blank = Place(9321, "Blank Place", null);
        var junk = Place(9322, "Junk Place", "lots");
        var negative = Place(9323, "Negative Place", "-5");
        using var overlay = Places(blank, junk, negative);
        var (bundle, player) = await Setup();
        using var _ = bundle;
        var found = new List<PlayerDiscovered>();
        bundle.Events.Subscribe<PlayerDiscovered>(found.Add);

        foreach (var row in new[] { blank, junk, negative }) Enter(bundle, player, row);

        Assert.Equal(0, player.Exp);
        Assert.Equal(new[] { 0, 0, 0 }, found.Select(f => f.Xp));
        Assert.Equal(3, player.Milestones.Count);
    }

    [Fact]
    public async Task TheXp_GoesThroughGrantExp_SoItCanLevelUp()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;

        Enter(bundle, player, Ruin); // 150 XP: 100 for level 2, 50 over

        Assert.Equal((2, 50), (player.Level, player.Exp));
    }

    [Fact]
    public async Task AtTheLevelCap_TheXpIsDropped_ButThePlaceIsStillDiscovered()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup(level: 15);
        using var _ = bundle;
        var found = new List<PlayerDiscovered>();
        bundle.Events.Subscribe<PlayerDiscovered>(found.Add);

        Enter(bundle, player, Ruin);

        Assert.Equal((15, 0), (player.Level, player.Exp)); // the cap: no level, no stored XP
        Assert.Equal(0, Assert.Single(found).Xp);           // the event carries the XP actually granted: nothing at the cap
        Assert.Contains((MilestoneKind.Discovery, Ruin.TemplateId), player.Milestones);
        Assert.Equal(150, Assert.Single(Json(PacketFactory.BuildDiscoveryLogPacket(player)).GetProperty("payload").GetProperty("entries").EnumerateArray().Where(e => e.GetProperty("id").GetInt32() == Ruin.TemplateId)).GetProperty("xp").GetInt32()); // the log entry keeps the nominal value
    }

    [Fact]
    public async Task AGrantThatReachesTheCap_ReportsOnlyTheXpActuallyUsed()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup(level: 14);
        using var _ = bundle;
        var found = new List<PlayerDiscovered>();
        bundle.Events.Subscribe<PlayerDiscovered>(found.Add);
        player.Exp = new LevelingConfig().ExpToNextLevel(14) - 10; // 10 XP short of the cap

        Enter(bundle, player, Mill); // 30 nominal: 10 reach level 15, the other 20 are dropped

        Assert.Equal((15, 0), (player.Level, player.Exp));
        Assert.Equal(10, Assert.Single(found).Xp);
    }

    // ---- persistence ----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task TheDiscovery_IsPersistedAppendOnly_AndSurvivesAReconnect_WithoutPayingAgain()
    {
        using var overlay = Places();
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        int characterId;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            var character = new Character { AccountId = 1, Name = "Wanderer", Level = 1, X = 400, Y = 300, Z = 0 };
            db.Characters.Add(character);
            await db.SaveChangesAsync();
            characterId = character.Id;
        }

        using (var bundle = TestServices.Build(provider: provider))
        {
            await bundle.Characters.AttachOrCreateAsync(characterId);
            var player = bundle.Entities.GetPlayer(characterId);
            player.MapId = Map;
            Enter(bundle, player, Mill);
            Enter(bundle, player, Mill); // a repeat must not append a second row

            await WaitFor(provider, db => db.CharacterMilestones.Any(m => m.CharacterId == characterId));
            await Task.Delay(100); // let a (wrongly) duplicated insert land before the count below
            using var scope = provider.CreateScope();
            var row = Assert.Single(scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterMilestones.Where(m => m.CharacterId == characterId).ToList());
            Assert.Equal((MilestoneKind.Discovery, Mill.TemplateId), (row.Kind, row.RefId));
            Assert.True(row.UnlockedAtUtc > DateTime.UtcNow.AddMinutes(-5));
        }

        using var reconnected = TestServices.Build(provider: provider);
        await reconnected.Characters.AttachOrCreateAsync(characterId);
        var reloaded = reconnected.Entities.GetPlayer(characterId);
        reloaded.MapId = Map;
        Assert.Contains((MilestoneKind.Discovery, Mill.TemplateId), reloaded.Milestones);
        var expBefore = reloaded.Exp;

        Enter(reconnected, reloaded, Mill);   // already known: pays nothing
        Assert.Equal(expBefore, reloaded.Exp);
        Enter(reconnected, reloaded, Well);   // a new place still pays
        Assert.Equal(expBefore + 50, reloaded.Exp);
    }

    [Fact]
    public async Task PersistMilestone_IsIdempotent_AndOneRowPerCharacterKindAndRef()
    {
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        var provider = services.BuildServiceProvider();
        using var bundle = TestServices.Build(provider: provider);

        await bundle.Players.PersistMilestoneAsync(5, MilestoneKind.Discovery, 77);
        await bundle.Players.PersistMilestoneAsync(5, MilestoneKind.Discovery, 77);
        await bundle.Players.PersistMilestoneAsync(5, MilestoneKind.Achievement, 77); // same ref, other kind
        await bundle.Players.PersistMilestoneAsync(6, MilestoneKind.Discovery, 77);   // same ref, other character

        using var scope = provider.CreateScope();
        var rows = scope.ServiceProvider.GetRequiredService<GameDbContext>().CharacterMilestones.ToList();
        Assert.Equal(3, rows.Count);
        Assert.Single(rows, r => r.CharacterId == 5 && r.Kind == MilestoneKind.Discovery);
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

    // ---- the log's data -------------------------------------------------------------------------------------------------

    [Fact]
    public async Task DiscoveryRows_AreThePlaceRowsOfThatMapOnly_InIdOrder()
    {
        using var overlay = Places(Place(9330, "Other Map Place", "10", map: "discovery_test_other_map"), Place(9331, "A Hazard", "10", TriggerSubType.DamageOverTime));
        var (bundle, _) = await Setup();
        using var _b = bundle;

        Assert.Equal(new[] { 9301, 9302, 9303 }, ProgressionController.DiscoveryRows(Map).Select(r => r.TemplateId));
        Assert.Equal(new[] { 9330 }, ProgressionController.DiscoveryRows("discovery_test_other_map").Select(r => r.TemplateId));
        Assert.Empty(ProgressionController.DiscoveryRows(EmptyMap));
    }

    [Fact]
    public async Task IsLogComplete_NeedsEveryPlaceOfTheMap_AndAMapWithNoPlacesIsNeverComplete()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;

        Assert.False(ProgressionController.IsLogComplete(player));
        Enter(bundle, player, Mill);
        Enter(bundle, player, Well);
        Assert.False(ProgressionController.IsLogComplete(player));
        Enter(bundle, player, Ruin);
        Assert.True(ProgressionController.IsLogComplete(player));

        player.MapId = EmptyMap;
        Assert.False(ProgressionController.IsLogComplete(player)); // nothing to discover is not "complete"
    }

    // ---- packets --------------------------------------------------------------------------------------------------------

    [Fact]
    public async Task DiscoveryLogPacket_ListsEveryPlaceOfTheMap_WithTotalDiscoveredAndTheFlags_InExactJson()
    {
        using var overlay = Places(Place(9330, "Other Map Place", "10", map: "discovery_test_other_map"));
        var (bundle, player) = await Setup();
        using var _ = bundle;

        Assert.Equal("{\"type\":\"DiscoveryLog\",\"payload\":{\"total\":3,\"discovered\":0,\"entries\":[" +
                     "{\"id\":9301,\"name\":\"Old Mill\",\"xp\":30,\"discovered\":false}," +
                     "{\"id\":9302,\"name\":\"Village Well\",\"xp\":50,\"discovered\":false}," +
                     "{\"id\":9303,\"name\":\"Big Ruin\",\"xp\":150,\"discovered\":false}]}}",
            JsonSerializer.Serialize(PacketFactory.BuildDiscoveryLogPacket(player)));

        Enter(bundle, player, Well);

        var payload = Json(PacketFactory.BuildDiscoveryLogPacket(player)).GetProperty("payload");
        Assert.Equal((3, 1), (payload.GetProperty("total").GetInt32(), payload.GetProperty("discovered").GetInt32()));
        Assert.Equal(new[] { false, true, false }, payload.GetProperty("entries").EnumerateArray().Select(x => x.GetProperty("discovered").GetBoolean()));
    }

    [Fact]
    public async Task DiscoveryLogPacket_OfAMapWithoutPlaces_IsAnEmptyLog()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;
        player.MapId = EmptyMap;

        Assert.Equal("{\"type\":\"DiscoveryLog\",\"payload\":{\"total\":0,\"discovered\":0,\"entries\":[]}}", JsonSerializer.Serialize(PacketFactory.BuildDiscoveryLogPacket(player)));
    }

    [Fact]
    public async Task DiscoveryUnlockedPacket_CarriesIdNameAndXp_InExactJson()
    {
        using var overlay = Places();
        var (bundle, player) = await Setup();
        using var _ = bundle;

        Assert.Equal("{\"type\":\"DiscoveryUnlocked\",\"payload\":{\"id\":9301,\"name\":\"Old Mill\",\"xp\":30}}",
            JsonSerializer.Serialize(PacketFactory.BuildDiscoveryUnlockedPacket(new PlayerDiscovered(player, Mill, 30))));
    }
}
