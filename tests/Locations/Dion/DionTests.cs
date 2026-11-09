using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using NetTopologySuite.Geometries;
using Xunit;

/// <summary>
/// Content / wiring smoke tests for the Hearthfield content on the Dion map (dion_world), the game's single map (shared/maps/hearthfield/story-bible.md, the story is unchanged, the map is Dion is the
/// design record): 30 points of interest, 30 story quests + 7 onboarding quests (T1-T7) + 9 repeatable bounty-board quests, a 30-place
/// Discovery Log, 87 NPC templates (28 civilians/merchants, 1 gate guard, 58 monsters).
/// Data comes from the real synced config (server/src/Data/config, built by `LocationSync build` from
/// shared/maps/dion_world/location-data.json), geometry from the real compiled map. Checked here: every zone / point a
/// row names exists, POI rows spawn the right counts inside the right zone, flavor NPCs stand on their Home points, the
/// quest graph and vendor gates are wired as designed, an XP/level sanity pass, and ONE end-to-end playthrough of the 37 chain
/// quests. Generic engine behavior (gating, talk crediting, hazard math, camp respawn) is proven once elsewhere
/// (QuestTests, MerchantTests, PoiSpawnerTests, HazardControllerTests, TriggerControllerTests, ...) and not repeated.
/// </summary>
[Trait("Category", "Location")]
[Collection("MapData tests")]
public class DionTests
{
    private const string MapId = "dion_world";

    /// <summary>How many levels every monster except the nettle stands above its original level (AUTO-HERO.md): the quests' MinLevels mostly did not move with them.</summary>
    private const int MonsterLevelShift = 2;

    public DionTests()
    {
        TestMaps.LoadRealMap(MapId, "webrpg_test_maps_dion");
        TestConfig.Reload(); // shipped config + any live test overlays/recipes (a bare GameData.Load would drop them)
    }

    // ---------------------------------------------------------------- helpers

    private static NpcTemplate Npc(string name) => HearthData.Npc(name);
    private static ItemTemplate Item(string name) => HearthData.Item(name);
    private static IEnumerable<NpcTemplate> Mobs => GameData.GetNpcs().Where(n => n.Params.Kind == NpcKind.Monster);
    private static IEnumerable<NpcTemplate> Cast => GameData.GetNpcs().Where(n => n.Params.Kind is NpcKind.Civilian or NpcKind.Merchant);
    private static IEnumerable<QuestTemplate> OrderedQuests => GameData.GetQuests().OrderBy(q => q.Id);

    /// <summary>The chain quests (the 30 story quests Q1-Q30 and the 7 onboarding quests T1-T7 = local 31-37) in the order the story plays them
    /// (T1 -> Q1 -> T2 -> T3 -> Q3 -> Q2 -> Q4 -> Q7 -> ... -> T6 -> T7 -> ...: in the data Q3 waits for T3 and Q2 for Q3; the same order as the pacing model of
    /// AUTO-HERO.md). The 9 bounty-board quests (local 38-46) are repeatable and not part of the chain.</summary>
    private static readonly int[] StoryOrder =
    {
        31, 1, 32, 33, 3, 2, 4, 7, 5, 6, 34, 35, 8, 9, 10, 11, 12, 13, 36, 37,
        14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30,
    };
    private static IEnumerable<QuestTemplate> StoryQuests => StoryOrder.Select(l => GameData.GetQuest(Q(l))!);
    private static IEnumerable<QuestTemplate> BountyQuests => OrderedQuests.Where(q => q.Repeat != QuestRepeat.None);
    private static int QuestBase => GameData.GetQuests().Min(q => q.Id) - 1; // local quest id n -> QuestBase + n (LocationId * 1,000,000)
    private static int Q(int local) => QuestBase + local;

    private static bool ContainsBuffered(MapZone zone, Position p) => zone.Geometry.Buffer(1.5).Contains(new Point(new Coordinate(p.X, p.Y)));

    private static void Kill(TestServiceBundle bundle, NpcActor target, IActor attacker) =>
        CombatController.ApplyDamage(bundle.Events, target, attacker, damage: target.Health.MaxHp, onDamaged: target.Behavior.NotifyDamaged);

    /// <summary>The 30 points of interest of the design (story-bible.md) and the exact map objects each is made of.</summary>
    private static readonly (string Id, string[] Zones, string[] Points)[] PoiMapObjects =
    {
        ("P01 Hearthfield Town", new string[0], new[] { "Merchant Orla Home", "Smith Torvald Home", "Weaver Edda Home", "Constable Hale Home", "East Gate Guard North", "East Gate Guard South", "South Gate Guard East", "South Gate Guard West", "Spawn" }),
        ("P02 Aldric's Farmstead", new string[0], new[] { "Farmer Aldric Home" }),
        ("P03 Reeve Maud's Steading", new string[0], new[] { "Reeve Maud Home" }),
        ("P04 Tobin's Mill", new string[0], new[] { "Miller Tobin Home" }),
        ("P05 Brannoch's Lodge", new string[0], new[] { "Ranger Brannoch Home", "Trapper Wynne Home", "Trapper Ansel Home" }),
        ("P06 Wardens' Watchfire", new string[0], new[] { "Scout Yeva Home", "Quartermaster Dorn Home" }),
        ("P07 Granary Fields", new[] { "Granary Fields" }, new string[0]),
        ("P08 Scarecrow Rows", new[] { "Scarecrow Rows" }, new string[0]),
        ("P09 Mill Cellar", new[] { "Mill Cellar" }, new string[0]),
        ("P10 Eastwood Poacher Camp", new[] { "Eastwood Poacher Camp" }, new string[0]),
        ("P11 East Halt Toll Camp", new[] { "East Halt Toll Camp" }, new string[0]),
        ("P12 Thornwood Wolf Runs", new[] { "Thornwood Wolf Runs" }, new string[0]),
        ("P13 Glimmer Hollow", new[] { "Glimmer Hollow" }, new string[0]),
        ("P14 Sallowmere Bog Camp", new[] { "Sallowmere Bog Camp" }, new string[0]),
        ("P15 Hanging Stones", new[] { "Hanging Stones" }, new string[0]),
        ("P16 Rotwood Coven Clearing", new[] { "Rotwood Coven Clearing" }, new string[0]),
        ("P17 Dead Garrison Road", new[] { "Dead Garrison Road" }, new string[0]),
        ("P18 Kaelthorn's Barrow", new[] { "Kaelthorn's Barrow" }, new string[0]),
        ("P19 Hearthfield Orchard", new[] { "Hearthfield Orchard", "Orchard Fairy Ring" }, new[] { "Orchardkeeper Branwen Home" }),
        ("P20 Woodcutters' Copse", new[] { "Woodcutters' Copse" }, new[] { "Woodcutter Garrick Home" }),
        ("P21 Brookside Quarry", new[] { "Brookside Quarry" }, new string[0]),
        ("P22 Sallowmere Peat Cutting", new[] { "Sallowmere Peat Cutting" }, new[] { "Half-Drowned Tam Home" }),
        ("P23 Founders' Fountain", new string[0], new[] { "Founders' Fountain" }),
        ("P24 Burnt Wagon Trail", new string[0], new[] { "Burnt Wagon", "Spilled Grain Sacks", "Boot Prints at the Ditch", "Scout Edric Home" }),
        ("P25 Barrow Cairn Trail", new string[0], new[] { "Mossy Cairn", "Split Cairn", "Banner Cairn", "Last Cairn", "Deserter Joran Home" }),
        ("P26 Stone Bridge Crossing", new[] { "Bridge Crosswind" }, new[] { "Stone Bridge Plaque" }),
        ("P27 Sallowmere Mire", new[] { "Sallowmere Mire" }, new string[0]),
        ("P28 Spore-Choked Hollow", new[] { "Spore-Choked Hollow" }, new string[0]),
        ("P29 Poacher's Snare Line", new string[0], new[] { "Hidden Snare", "Poacher's Tripwire" }),
        ("P30 Barrow Curse Ward", new[] { "Barrow Curse Ward" }, new[] { "Warden's Seal Stone" }),
    };

    // ---------------------------------------------------------------- map / data wiring

    [Fact]
    public void Map_HasEveryZoneAndPoint_OfTheThirtyPointsOfInterest()
    {
        Assert.True(MapData.HasMap(MapId));
        Assert.Equal(30, PoiMapObjects.Length);
        foreach (var (id, zones, points) in PoiMapObjects)
        {
            foreach (var z in zones) Assert.True(MapData.GetZoneByName(MapId, z) != null, $"{id}: zone '{z}' missing on the map");
            foreach (var p in points) Assert.True(MapData.GetPointByName(MapId, p) != null, $"{id}: point '{p}' missing on the map");
        }
        Assert.Equal(8, MapData.GetPointsByKind(MapId, "GateGuard").Count); // two guards at each of Dion's four gates
    }

    [Fact]
    public void EveryRowThatNamesAZoneOrPoint_ResolvesOnTheRealMap()
    {
        foreach (var p in GameData.GetPoiSpawners())
            Assert.True(MapData.GetZoneByName(p.LocationMapId, p.ZoneName) != null, $"PoiSpawner {p.Id}: zone '{p.ZoneName}'");
        foreach (var r in GameData.GetResourceNodes().Where(r => !string.IsNullOrEmpty(r.ZoneName)))
            Assert.True(MapData.GetZoneByName(r.LocationMapId, r.ZoneName!) != null, $"ResourceNode {r.Name}: zone '{r.ZoneName}'");
        foreach (var n in Cast)
            Assert.True(MapData.GetPointByName(n.LocationMapId, $"{n.Name} Home") != null, $"{n.Name}: no '{n.Name} Home' point");
        foreach (var t in GameData.GetTriggers())
        {
            Assert.Equal(MapId, t.LocationMapId);
            var isPoint = t.SubType is TriggerSubType.SpawnAmbush or TriggerSubType.DamageBurst or TriggerSubType.Discover or TriggerSubType.ShowLore or TriggerSubType.ToggleHazard
                or TriggerSubType.PointEnter or TriggerSubType.PointTrigger;
            if (isPoint) Assert.True(MapData.GetPointByName(MapId, t.ZoneName!) != null, $"Trigger '{t.Name}': point '{t.ZoneName}'");
            else Assert.True(MapData.GetZoneByName(MapId, t.ZoneName!) != null, $"Trigger '{t.Name}': zone '{t.ZoneName}'");
        }
    }

    [Fact]
    public void Content_HasTheDesignedCounts()
    {
        Assert.Equal(84, GameData.GetQuests().Count); // the 37 chain quests (local 1-37), the 9 bounty-board quests (38-46), the quests of the rest of the world and the auto quest (84)
        Assert.Equal(79, GameData.GetPoiSpawners().Count);
        Assert.Equal(28, Cast.Count());
        Assert.Equal(58, Mobs.Count());
        Assert.Single(GameData.GetNpcs(), n => n.Params.Kind == NpcKind.Guard);
        Assert.Equal(87, GameData.GetNpcs().Count);
        Assert.Equal(18 + 30, GameData.GetTriggers().Count); // 18 hazard / lore / trail rows + the 30 Discovery Log places
        Assert.Equal(20, GameData.GetTriggers().Count(t => t.SubType == TriggerSubType.ZoneEnter));
        Assert.Equal(10, GameData.GetTriggers().Count(t => t.SubType == TriggerSubType.PointEnter));
        Assert.Equal(11, GameData.GetRecipes().Count(r => r.TemplateId > QuestBase && r.TemplateId < QuestBase + 1_000_000)); // the shipped recipes; the test config adds synthetic ones at 91xxxxx
        Assert.Equal(83, GameData.GetItems().Count);
        Assert.Equal(9, GameData.GetResourceNodes().Count);
        Assert.Equal(7, GameData.GetNpcs().Count(n => n.Params.Kind == NpcKind.Merchant));
        Assert.Equal(new[] { PoiSpawnerKind.WaveCamp, PoiSpawnerKind.PackAmbush, PoiSpawnerKind.GuardedBoss, PoiSpawnerKind.Scatter }.OrderBy(k => k),
            GameData.GetPoiSpawners().Select(p => p.Kind).Distinct().OrderBy(k => k)); // all four camp mechanics are used
        Assert.All(GameData.GetNpcs(), n => Assert.Equal(MapId, n.LocationMapId));
        Assert.DoesNotContain(GameData.GetNpcs(), n => (int)n.Params.Kind == 3); // the removed Teleporter kind
    }

    [Fact]
    public void SpawnPointsOfInterest_BuildsEveryRoster_EachMonsterInsideItsOwnZone()
    {
        using var bundle = TestServices.Build();
        bundle.Pois.SpawnPointsOfInterest();

        // expected head count per template name, derived from the rows
        var expected = new Dictionary<string, int>();
        void Add(NpcTemplate t, int n) => expected[t.Name] = expected.GetValueOrDefault(t.Name) + n;
        foreach (var p in GameData.GetPoiSpawners())
        {
            var t = GameData.GetNpc(p.TemplateId)!;
            switch (p.Kind)
            {
                case PoiSpawnerKind.WaveCamp: Add(t, p.Params.Population); break;
                case PoiSpawnerKind.PackAmbush: Add(t, p.Params.PackSize); break;
                case PoiSpawnerKind.Scatter: Add(t, p.Params.Population); break;
                case PoiSpawnerKind.GuardedBoss: Add(t, p.Params.GuardCount); Add(GameData.GetNpc(p.Params.BossTemplateId)!, 1); break;
            }
        }
        var actual = bundle.Entities.Npcs.Where(n => n.MapId == MapId).GroupBy(n => n.Template.Name).ToDictionary(g => g.Key, g => g.Count());
        Assert.Equal(expected.OrderBy(k => k.Key), actual.OrderBy(k => k.Key));
        Assert.Equal(28, actual.Count); // every monster template has a home on the map

        // each monster was placed (SpawnPos; Position drifts a few units once behaviors start) inside the zone of one of the rows using its template
        var outside = new List<string>();
        foreach (var npc in bundle.Entities.Npcs.Where(n => n.MapId == MapId))
        {
            var zones = GameData.GetPoiSpawners()
                .Where(p => p.TemplateId == npc.Template.TemplateId || (p.Kind == PoiSpawnerKind.GuardedBoss && p.Params.BossTemplateId == npc.Template.TemplateId))
                .Select(p => MapData.GetZoneByName(MapId, p.ZoneName)!).ToList();
            if (!zones.Any(z => ContainsBuffered(z, npc.SpawnPos))) outside.Add($"{npc.Template.Name}@{npc.SpawnPos.X},{npc.SpawnPos.Y}");
        }
        Assert.True(outside.Count == 0, "outside their zone: " + string.Join("; ", outside));

        // spot checks of the camps the design leans on
        foreach (var (boss, zone) in new[] { ("The Granary King", "Mill Cellar"), ("Toll-Master Varg", "East Halt Toll Camp"), ("Coven Mother", "Rotwood Coven Clearing"), ("Kaelthorn the Oathbreaker", "Kaelthorn's Barrow") })
        {
            var b = bundle.Entities.Npcs.Single(n => n.Template.Name == boss);
            Assert.True(ContainsBuffered(MapData.GetZoneByName(MapId, zone)!, b.SpawnPos), boss);
        }
    }

    [Fact]
    public void SpawnFlavorNpcs_PlacesEveryCivilianAndMerchantOnItsHome_AndEightGuardsAtTheFourGates()
    {
        using var bundle = TestServices.Build();
        bundle.Npcs.SpawnFlavorNpcs();

        foreach (var template in Cast)
        {
            var home = MapData.GetPointByName(MapId, $"{template.Name} Home")!;
            var npc = bundle.Entities.Npcs.Single(n => n.Template.TemplateId == template.TemplateId);
            Assert.Equal(home.Position, npc.Position);
        }
        // no monster is a flavor NPC (movement speed > 0 everywhere) and none got placed here
        Assert.DoesNotContain(bundle.Entities.Npcs, n => n.Template.Params.Kind == NpcKind.Monster);

        var guards = bundle.Entities.Npcs.Where(n => n.Template.Params.Kind == NpcKind.Guard).ToList();
        Assert.Equal(8, guards.Count); // two at each of the four gates of Dion
        Assert.Equal(MapData.GetPointsByKind(MapId, "GateGuard").Select(p => p.Position).OrderBy(p => p.X).ThenBy(p => p.Y),
            guards.Select(g => g.Position).OrderBy(p => p.X).ThenBy(p => p.Y));

        // merchants: starting stock seeded from their own rows only
        var orla = bundle.Entities.Npcs.Single(n => n.Template.Name == "Merchant Orla");
        Assert.Equal(30, orla.ItemStock.GetValueOrDefault(Item("Health Potion").TemplateId));
        Assert.DoesNotContain(Item("Oathbreaker's Ruin").TemplateId, orla.ItemStock.Keys);
    }

    [Fact]
    public void SpawnFlavorNodes_ScattersEveryGatherNodeInsideItsZone()
    {
        using var bundle = TestServices.Build();
        bundle.Resources.SpawnFlavorNodes(MapId);

        foreach (var t in GameData.GetResourceNodes())
        {
            var nodes = bundle.Resources.Nodes.Where(n => n.Template.TemplateId == t.TemplateId).ToList();
            Assert.Equal(t.Population, nodes.Count);
            var zone = MapData.GetZoneByName(MapId, t.ZoneName!)!;
            Assert.All(nodes, n => Assert.True(ContainsBuffered(zone, n.Position), $"{t.Name} outside {t.ZoneName}"));
        }
    }

    // ---------------------------------------------------------------- shops

    [Fact]
    public void Shops_VendorCopiesOfRewardsAreQuestGated_AndNothingLeaksViaGlobalStock()
    {
        Assert.All(GameData.GetItems(), i => Assert.Equal(0, i.MerchantStock)); // every shop item is a per-NPC row

        var expectedGates = new Dictionary<(string Shop, string Item), int>
        {
            [("Smith Torvald", "Plate Armor")] = 12, [("Smith Torvald", "Toll-Keeper's Cutlass")] = 12, [("Smith Torvald", "Watchman's Mail")] = 21,
            [("Smith Torvald", "Coven-Thorn Blade")] = 25, [("Smith Torvald", "Oathbreaker's Ruin")] = 30,
            [("Trapper Wynne", "Hunter's Longbow")] = 16, [("Quartermaster Dorn", "Barrowguard Brigandine")] = 27,
        };
        foreach (var shop in Cast.Where(n => n.Params.Kind == NpcKind.Merchant))
        {
            Assert.NotEmpty(shop.MerchantStock!);
            foreach (var row in shop.MerchantStock!)
            {
                var item = GameData.GetItem(row.ItemTemplateId)!;
                var gate = expectedGates.GetValueOrDefault((shop.Name, item.Name));
                Assert.Equal(gate == 0 ? 0 : Q(gate), row.RequiresQuestId);
            }
        }
        Assert.Equal(expectedGates.Count, Cast.SelectMany(s => s.MerchantStock ?? Array.Empty<MerchantStockEntry>()).Count(r => r.RequiresQuestId != 0));

        // a reward item may only be sold behind the quest that rewards it (no skipping the fight it rewards)
        var rewardOf = GameData.GetQuests().Where(q => q.RewardItemTemplateId != 0).GroupBy(q => q.RewardItemTemplateId).ToDictionary(g => g.Key, g => g.First().Id);
        foreach (var row in Cast.SelectMany(s => s.MerchantStock ?? Array.Empty<MerchantStockEntry>()))
            if (rewardOf.TryGetValue(row.ItemTemplateId, out var questId) && GameData.GetItem(row.ItemTemplateId)!.EquipSlot != null && GameData.GetItem(row.ItemTemplateId)!.Price > 60)
                Assert.Equal(questId, row.RequiresQuestId);
    }

    [Fact]
    public void NewGear_IsAnUpgradeLadder_AndPricedAccordingly()
    {
        var weapons = new[] { "Short Sword", "Field Hand's Pitchfork", "Iron Sword", "Steel Spear", "Battle Axe", "Toll-Keeper's Cutlass", "Coven-Thorn Blade", "Oathbreaker's Ruin" };
        var ad = weapons.Select(w => GameData.GetEquipment(Item(w).TemplateId)!.Stats.AttackDamage).ToList();
        Assert.Equal(ad.OrderBy(x => x), ad); // weapon ladder never goes down along the list
        var armors = new[] { "Leather Armor", "Reinforced Leather Vest", "Chainmail", "Poacher's Hide Jerkin", "Plate Armor", "Watchman's Mail", "Bramblecloak", "Barrowguard Brigandine" };
        var ar = armors.Select(w => GameData.GetEquipment(Item(w).TemplateId)!.Stats.Armor).ToList();
        Assert.Equal(new[] { 3f, 5, 6, 7, 10, 11, 13, 16 }, ar.Select(x => (float)x));
        Assert.True(GameData.GetEquipment(Item("Hunter's Longbow").TemplateId)!.IsRanged);
        Assert.Equal(320, GameData.GetEquipment(Item("Hunter's Longbow").TemplateId)!.AttackRange);
        foreach (var i in GameData.GetItems().Where(i => i.EquipSlot != null && !i.StopsAutoBattle)) Assert.True(i.Price > 0); // the nettle stick (the find that ends Auto-battle) is free by design: no shop takes it
    }

    // ---------------------------------------------------------------- quests

    [Fact]
    public void QuestGraph_IsAnAcyclicTreeFromTheSingleT1Root_WithTheThreeBranchFinales()
    {
        var quests = OrderedQuests.ToList();
        Assert.Equal(Enumerable.Range(1, 46).Select(Q), quests.Select(q => q.Id));
        Assert.Equal(StoryOrder.OrderBy(x => x), Enumerable.Range(1, 37)); // the chain is Q1-Q30 plus T1-T7, the bounties are the rest
        Assert.Equal(StoryOrder.Select(Q).OrderBy(x => x), quests.Where(q => q.Repeat == QuestRepeat.None).Select(q => q.Id));

        // The opening is ONE guided path: T1 (Hale's kit) is the only root; Q1 sits behind it, Q2 also behind T3 (extra prerequisite) and the boss Q4 behind Q2; the first journey to the town (Q7) comes after the boss, and the town quests Q5 and Q6 behind Q7.
        var expectedRequires = new Dictionary<int, int>
        {
            [1] = 31, [2] = 1, [3] = 2, [4] = 2, [5] = 7, [6] = 7, [7] = 4, [8] = 7, [9] = 8, [10] = 9, [11] = 9, [12] = 11, [13] = 12, [14] = 13, [15] = 14,
            [16] = 14, [17] = 12, [18] = 17, [19] = 18, [20] = 12, [21] = 20, [22] = 14, [23] = 16, [24] = 22, [25] = 24, [26] = 25, [27] = 26, [28] = 26, [29] = 28, [30] = 27,
            [31] = 0, [32] = 1, [33] = 32, [34] = 6, [35] = 34, [36] = 13, [37] = 36,
            [38] = 37, [39] = 37, [40] = 37, [41] = 37, [42] = 37, [43] = 37, [44] = 37, [45] = 37, [46] = 37, // the bounty board opens with T7
        };
        Assert.Single(quests, q => q.RequiresQuestId == 0);
        foreach (var q in quests)
        {
            var local = q.Id - QuestBase;
            Assert.Equal(expectedRequires[local] == 0 ? 0 : Q(expectedRequires[local]), q.RequiresQuestId);
            if (local is 2 or 12 or 25 or 30) Assert.Single(q.ExtraRequiresQuestIds!); else Assert.True(q.ExtraRequiresQuestIds == null || q.ExtraRequiresQuestIds.Length == 0, $"quest {local}");
        }
        Assert.Equal(new[] { Q(33) }, GameData.GetQuest(Q(2))!.ExtraRequiresQuestIds); // the scarecrows wait for the shop lesson (T3) as well as the rats
        Assert.Equal(new[] { Q(10) }, GameData.GetQuest(Q(12))!.ExtraRequiresQuestIds);
        Assert.Equal(new[] { Q(23) }, GameData.GetQuest(Q(25))!.ExtraRequiresQuestIds);
        Assert.Equal(new[] { Q(29) }, GameData.GetQuest(Q(30))!.ExtraRequiresQuestIds);

        // every quest is reachable from a root and the prerequisite graph has no cycle
        var done = new HashSet<int>();
        var pending = quests.ToList();
        while (pending.Count > 0)
        {
            var ready = pending.Where(q => ConfigBuilder.PrerequisiteIds(q).All(done.Contains)).ToList();
            Assert.NotEmpty(ready);
            foreach (var q in ready) { done.Add(q.Id); pending.Remove(q); }
        }

        // levels never drop along a prerequisite edge; rewards always include exp; the boss finales read as such
        foreach (var q in quests)
        {
            foreach (var pre in ConfigBuilder.PrerequisiteIds(q)) Assert.True(q.MinLevel >= GameData.GetQuest(pre)!.MinLevel, $"quest {q.Id - QuestBase}: MinLevel below its prerequisite's");
            Assert.True(q.RewardExp > 0);
            Assert.True(q.RewardGold > 0);
            Assert.False(string.IsNullOrWhiteSpace(q.Name));
            Assert.False(string.IsNullOrWhiteSpace(q.Description));
        }
        Assert.Equal(3482, GameData.GetQuest(Q(30))!.RewardExp); // alone on level 14, it pays the quests' 70 % of that level's cost
        Assert.Equal(quests.Max(q => q.RewardExp), GameData.GetQuest(Q(30))!.RewardExp);
        foreach (var finale in new[] { 12, 25, 30 }) Assert.False(string.IsNullOrWhiteSpace(GameData.GetQuest(Q(finale))!.InProgressDescription));
    }

    [Fact]
    public void QuestFinishers_AreDesignedPeople_AndEveryQuestHasACompletionSpeech()
    {
        var withFinisher = OrderedQuests.Where(q => q.TurnInNpcTemplateId != 0).ToList();
        Assert.True(withFinisher.Count >= 8, $"only {withFinisher.Count} quests have a separate finisher");
        foreach (var q in withFinisher)
        {
            var finisher = GameData.GetNpc(q.TurnInNpcTemplateId);
            Assert.True(finisher != null && finisher.Params.Kind is NpcKind.Civilian or NpcKind.Merchant or NpcKind.Guard, $"quest {q.Id - QuestBase}: finisher is not a placed Civilian/Merchant/Guard");
            Assert.NotEqual(q.GiverNpcTemplateId, q.TurnInNpcTemplateId); // a finisher equal to the giver is written as 0
            Assert.DoesNotContain(finisher!.Name, new[] { "Trapper Ansel", "Deserter Joran", "Merchant Orla" }); // the questless civilians the test suite relies on
            Assert.NotNull(MapData.GetPointByName(MapId, $"{finisher.Name} Home")); // placed on the map by SpawnFlavorNpcs
        }
        foreach (var q in OrderedQuests) Assert.False(string.IsNullOrWhiteSpace(q.CompletionText), $"quest {q.Id - QuestBase}: no CompletionText");

        // the designed switches (kill / collect / gather quests that are handed in elsewhere): quest -> (giver, finisher, Russian name stem used in the texts)
        var designed = new Dictionary<int, (string Giver, string Finisher, string Stem)>
        {
            [3] = ("Farmer Aldric", "Weaver Edda", "Эдд"), [4] = ("Miller Tobin", "Farmer Aldric", "Олдрик"), [6] = ("Woodcutter Garrick", "Smith Torvald", "Торвальд"),
            [11] = ("Scout Edric", "Constable Hale", "Хейл"), [12] = ("Constable Hale", "Reeve Maud", "Мод"), [14] = ("Ranger Brannoch", "Trapper Wynne", "Уинн"),
            [22] = ("Trapper Wynne", "Ranger Brannoch", "Браннах"), [27] = ("Scout Yeva", "Quartermaster Dorn", "Дорн"),
            // the objective-less relays: the pitch and the in-progress line both name the person to go to
            [7] = ("Constable Hale", "Reeve Maud", "Мод"), [9] = ("Constable Hale", "Scout Edric", "Эдрик"), [13] = ("Constable Hale", "Ranger Brannoch", "Браннах"),
            [18] = ("Reeve Maud", "Half-Drowned Tam", "Там"), [26] = ("Ranger Brannoch", "Scout Yeva", "Йев"),
            // onboarding: the fountain visit is reported to Edda, and the Auto-battle lesson is a relay from Brannoch to Wynne
            [35] = ("Smith Torvald", "Weaver Edda", "Эдд"), [36] = ("Ranger Brannoch", "Trapper Wynne", "Уинн"),
        };
        foreach (var (local, (giverName, finisherName, stem)) in designed)
        {
            var q = GameData.GetQuest(Q(local))!;
            Assert.Equal(giverName, GameData.GetNpc(q.GiverNpcTemplateId)!.Name);
            Assert.Equal(finisherName, GameData.GetNpc(q.TurnInNpcTemplateId)!.Name);
            // the giver's pitch and the in-progress line both tell the player where to bring the proof
            Assert.Contains(stem, q.Description);
            Assert.Contains(stem, q.InProgressDescription ?? "");
        }
    }

    [Fact]
    public void QuestObjectives_CoverEveryKind_AndTrackQuestsMatchTheirDiscoverTrails()
    {
        var kinds = OrderedQuests.GroupBy(q => q.ObjectiveKind).ToDictionary(g => g.Key, g => g.Count());
        Assert.Equal(10 + 4 + 6, kinds[QuestObjectiveKind.Kill]);  // 10 kill-count/pack quests + 4 boss fights (story-bible) + 6 kill bounties
        Assert.Equal(2 + 1, kinds[QuestObjectiveKind.Collect]);    // + the spore-sac bounty
        Assert.Equal(5 + 2, kinds[QuestObjectiveKind.Gather]);     // + the peat and coal bounties
        Assert.Equal(2, kinds[QuestObjectiveKind.Talk]);          // 23 and 29: a real conversation, then back to the giver
        Assert.Equal(5 + 1, kinds[QuestObjectiveKind.None]);       // the relay quests 7, 9, 13, 18, 26 (accept, walk, hand in) + T6, the Auto-battle lesson
        Assert.Equal(2, kinds[QuestObjectiveKind.Track]);
        // one onboarding quest per new objective kind: T1 Equip, T2 UseSkill, T3 Sell, T7 Buy, T4 Craft, T5 EnterZone
        foreach (var (local, kind) in new[] { (31, QuestObjectiveKind.Equip), (32, QuestObjectiveKind.UseSkill), (33, QuestObjectiveKind.Sell), (37, QuestObjectiveKind.Buy), (34, QuestObjectiveKind.Craft), (35, QuestObjectiveKind.EnterZone) })
        {
            Assert.Equal(kind, GameData.GetQuest(Q(local))!.ObjectiveKind);
            Assert.Equal(1, kinds[kind]);
        }

        foreach (var q in OrderedQuests.Where(q => q.ObjectiveKind == QuestObjectiveKind.Track))
        {
            var trail = GameData.GetTriggers().Where(t => t.SubType == TriggerSubType.Discover && t.Params.GroupId == q.ObjectiveTemplateId).OrderBy(t => t.Params.PointOrder).ToList();
            Assert.Equal(q.ObjectiveCount, trail.Count);
            Assert.Equal(Enumerable.Range(1, trail.Count), trail.Select(t => t.Params.PointOrder));
        }
        // the relay quests have no objective: ready on accept, handed in at a separate finisher; 23 and 29 are talk-and-return
        Assert.Equal(("Constable Hale", "Reeve Maud"), RelayPair(7));
        Assert.Equal(("Constable Hale", "Scout Edric"), RelayPair(9));
        Assert.Equal(("Constable Hale", "Ranger Brannoch"), RelayPair(13));
        Assert.Equal(("Reeve Maud", "Half-Drowned Tam"), RelayPair(18));
        Assert.Equal(("Ranger Brannoch", "Scout Yeva"), RelayPair(26));
        foreach (var relay in new[] { 7, 9, 13, 18, 26 })
        {
            var q = GameData.GetQuest(Q(relay))!;
            Assert.Equal(QuestObjectiveKind.None, q.ObjectiveKind);
            Assert.Equal(0, q.ObjectiveTemplateId);
            Assert.Equal(0, q.ObjectiveCount);
            Assert.NotEqual(q.GiverNpcTemplateId, q.TurnInNpcTemplateId);
            Assert.False(string.IsNullOrWhiteSpace(q.InProgressDescription));
        }
        foreach (var back in new[] { 23, 29 })
        {
            var q = GameData.GetQuest(Q(back))!;
            Assert.Equal(QuestObjectiveKind.Talk, q.ObjectiveKind);
            Assert.Equal(q.GiverNpcTemplateId, QuestController.TurnInNpcId(q));
        }

        (string, string) RelayPair(int local)
        {
            var q = GameData.GetQuest(Q(local))!;
            return (GameData.GetNpc(q.GiverNpcTemplateId)!.Name, GameData.GetNpc(q.TurnInNpcTemplateId)!.Name);
        }
    }

    [Fact]
    public void QuestRewards_MatchTheGearLadder_AndTheLoreItemIsInspectable()
    {
        var rewardGear = new Dictionary<int, string>
        {
            [2] = "Field Hand's Pitchfork", [3] = "Reinforced Leather Vest", [11] = "Poacher's Hide Jerkin", [12] = "Toll-Keeper's Cutlass", [16] = "Hunter's Longbow",
            [21] = "Watchman's Mail", [24] = "Bramblecloak", [25] = "Coven-Thorn Blade", [27] = "Barrowguard Brigandine", [30] = "Oathbreaker's Ruin",
        };
        foreach (var (local, name) in rewardGear)
        {
            var q = GameData.GetQuest(Q(local))!;
            Assert.Equal(Item(name).TemplateId, q.RewardItemTemplateId);
            Assert.Equal(1, q.RewardItemCount);
        }
        var page = Item("Coven Ledger Page");
        Assert.False(string.IsNullOrWhiteSpace(page.InspectText));
        Assert.Contains(GameData.GetNpc(Npc("Coven Mother").TemplateId)!.Loot!, l => l.TemplateId == page.TemplateId && l.Chance >= 1.0);
    }

    // ---------------------------------------------------------------- monsters, levels, difficulty

    [Fact]
    public void Monsters_HaveRealLevelsAndStats_BossesOutclassTheirGuards()
    {
        foreach (var m in Mobs)
        {
            Assert.InRange(m.Level, 1, 17); // the level cap 15 plus the two levels every monster but the nettle was moved up
            Assert.True(m.Stats.Health > 0 && (m.Params.Harmless || m.Stats.AttackDamage > 0) && m.Stats.MovementSpeed > 0, m.Name); // speed 0 would make it a "flavor NPC"; only the harmless nettle never hurts
            Assert.Equal(m.Stats.Health, m.EffectiveStats.Health); // fixed-level templates: no StatsPerLevel growth
        }
        foreach (var lair in GameData.GetPoiSpawners().Where(p => p.Kind == PoiSpawnerKind.GuardedBoss))
        {
            var guard = GameData.GetNpc(lair.TemplateId)!;
            var boss = GameData.GetNpc(lair.Params.BossTemplateId)!;
            Assert.True(boss.Level > guard.Level, boss.Name);
            Assert.True(boss.Stats.Health >= 2 * guard.Stats.Health, boss.Name);
            Assert.True(boss.Params.EffectiveSize > guard.Params.EffectiveSize, boss.Name);
        }
        Assert.Equal(17, Npc("Kaelthorn the Oathbreaker").Level);
        Assert.Equal(Mobs.Max(m => m.Stats.Health), Npc("Kaelthorn the Oathbreaker").Stats.Health);
        // quest kill targets sit at or just below the quest's MinLevel + 3 (no level-1 rats for a level-10 quest); the monsters moved two levels up while
        // most MinLevels did not, so the top of the window moved with them (Q12's Varg is 4 above its MinLevel, Q22's Blighted Wolf 4)
        foreach (var q in OrderedQuests.Where(q => q.ObjectiveKind == QuestObjectiveKind.Kill))
        {
            var t = GameData.GetNpc(q.ObjectiveTemplateId)!;
            Assert.InRange(t.Level, q.MinLevel - 2, q.MinLevel + 3 + MonsterLevelShift);
        }
        // a Pixie-like passive monster keeps its sting skill, Varg has Brutal Slam
        Assert.Equal(105, Npc("Toll-Master Varg").Params.SkillTemplateId);
        Assert.NotNull(GameData.GetSkillCast(105));
    }

    /// <summary>
    /// Pure-data pacing pass (the model of AUTO-HERO.md): a hand player does each quest's required kills (boss lairs include their guards) and takes the quest rewards, in quest
    /// order. A kill pays what the server pays (the monster's level times the level-gap fade of <see cref="LevelingConfig"/>), and a hero under a quest's MinLevel first grinds
    /// monsters one level above its own (never below the weakest ordinary monster) until it reaches it. The chain ends at level 15 with the gates the design note names and a
    /// small grind: the steeper curve costs a hand player the share of each level the quests do not pay.
    /// </summary>
    [Fact]
    public void XpSimulation_RequiredKillsRewardsAndAShortGrind_ReachLevel15_AtTheDesignedGates()
    {
        var leveling = new LevelingConfig();
        int LevelFor(int totalXp)
        {
            var level = 1;
            while (!leveling.IsMaxLevel(level) && totalXp >= leveling.ExpToNextLevel(level))
                totalXp -= leveling.ExpToNextLevel(level++);
            return level;
        }

        var xp = 0;
        var carry = 0; // hundredths of an XP point a scaled kill leaves, as PlayerActor.KillExpCarry keeps them
        void Kill(int monsterLevel, int count)
        {
            for (var i = 0; i < count; i++)
            {
                var hundredths = leveling.MonsterExpPerLevel * monsterLevel * leveling.KillExpPercent(LevelFor(xp) - monsterLevel) + carry;
                carry = hundredths % 100;
                xp += hundredths / 100;
            }
        }

        var weakestOrdinary = Mobs.Where(m => !m.Params.Harmless).Min(m => m.Level);
        var firstHour = StoryOrder.TakeWhile(l => l != 12).Append(12).ToHashSet(); // the quests up to and including the toll-master
        int grind = 0, grindInTheFirstHour = 0;
        long gold = 0;
        var levelAfter = new Dictionary<int, int>(); // local quest id -> level right after it is handed in
        foreach (var q in StoryQuests)
        {
            var local = q.Id - QuestBase;
            while (LevelFor(xp) < Math.Min(q.MinLevel, leveling.MaxLevel))
            {
                Kill(Math.Max(LevelFor(xp) + 1, weakestOrdinary), 1);
                grind++;
                if (firstHour.Contains(local)) grindInTheFirstHour++;
            }
            if (q.ObjectiveKind == QuestObjectiveKind.Kill)
            {
                var t = GameData.GetNpc(q.ObjectiveTemplateId)!;
                Kill(t.Level, q.ObjectiveCount);
                foreach (var lair in GameData.GetPoiSpawners().Where(p => p.Kind == PoiSpawnerKind.GuardedBoss && p.Params.BossTemplateId == t.TemplateId))
                    Kill(GameData.GetNpc(lair.TemplateId)!.Level, lair.Params.GuardCount);
            }
            xp += q.RewardExp;
            gold += q.RewardGold;
            levelAfter[local] = LevelFor(xp);
        }

        // the levels after Q31 (Hale's kit) / Q1 (the rats) / the Granary King / the first crafted item / the toll-master / the whole chain, with no ambient kills, discovery or bounty XP
        Assert.Equal(new[] { 2, 3, 4, 4, 6, 15 }, new[] { levelAfter[31], levelAfter[1], levelAfter[4], levelAfter[34], levelAfter[12], levelAfter[30] });
        // the grind a hand player pays between quests: about 10 kills in the first hour, about 107 in the whole chain
        Assert.True(grindInTheFirstHour <= 10, $"{grindInTheFirstHour} grind kills before the toll-master");
        Assert.True(grind <= 107, $"{grind} grind kills in the chain");

        // the onboarding quests are a small share of the chain's XP and gold (Q37 alone pays the whole 70 % of level 7, so the share is about 7 %)
        var onboardingExp = Enumerable.Range(31, 7).Sum(l => GameData.GetQuest(Q(l))!.RewardExp);
        var chainExp = StoryQuests.Sum(q => q.RewardExp);
        Assert.InRange((double)onboardingExp / chainExp, 0.05, 0.16);
        Assert.InRange(gold, 1500, 4000); // economy: roughly 2.6k gold from the whole chain (+160 from T1-T7); best gear costs 300-480
        Assert.True(gold >= Item("Oathbreaker's Ruin").Price + Item("Barrowguard Brigandine").Price / 2);
    }

    // ---------------------------------------------------------------- onboarding (T1-T7), bounty board, crafting, discovery log

    [Fact]
    public void Onboarding_T1ToT7_TeachOneMechanicEach_InTheDesignedOrder()
    {
        QuestTemplate T(int n) => GameData.GetQuest(Q(30 + n))!;
        string Giver(QuestTemplate q) => GameData.GetNpc(q.GiverNpcTemplateId)!.Name;
        string Finisher(QuestTemplate q) => GameData.GetNpc(QuestController.TurnInNpcId(q))!.Name;

        // T1 kit up: Hale hands over the Short Sword and the Leather Armor on accept, the objective is to wear both
        Assert.Equal(("Constable Hale", "Constable Hale"), (Giver(T(1)), Finisher(T(1))));
        Assert.Equal(new[] { Item("Short Sword").TemplateId, Item("Leather Armor").TemplateId }, T(1).GrantItemTemplateIds);
        Assert.Equal((QuestObjectiveKind.Equip, 0, 2), (T(1).ObjectiveKind, T(1).ObjectiveTemplateId, T(1).ObjectiveCount));
        // Q1 is trimmed to five rats; Field Rat tails drop often enough that five rats usually leave the three tails T3 wants
        Assert.Equal(5, GameData.GetQuest(Q(1))!.ObjectiveCount);
        Assert.True(Npc("Field Rat").Loot!.Single(l => l.TemplateId == Item("Rat Tail").TemplateId).Chance >= 0.6);
        // T2: Charge is the first skill (known from level 1; Heroic Strike was dropped from the kit): using it three times is the lesson (Constable Hale teaches it at the post), no skill is granted
        Assert.Equal(("Constable Hale", 2, QuestObjectiveKind.UseSkill, 3, 3, 0), (Giver(T(2)), T(2).MinLevel, T(2).ObjectiveKind, T(2).ObjectiveTemplateId, T(2).ObjectiveCount, T(2).RewardSkillTemplateId));
        Assert.Equal("Charge", GameData.GetSkillCast(T(2).ObjectiveTemplateId)!.Name);
        Assert.Equal(0, GameData.GetSkillCast(T(2).ObjectiveTemplateId)!.Params.UnlockLevel);
        // T3: sell three Rat Tails to Hale, who runs the gate shop (no long walk), the reward is two Health Potions to drink
        Assert.Equal(("Constable Hale", QuestObjectiveKind.Sell, Item("Rat Tail").TemplateId, 3, Item("Health Potion").TemplateId, 2),
            (Giver(T(3)), T(3).ObjectiveKind, T(3).ObjectiveTemplateId, T(3).ObjectiveCount, T(3).RewardItemTemplateId, T(3).RewardItemCount));
        Assert.NotNull(GameData.GetItem(Item("Health Potion").TemplateId)!.Params); // the potion is usable
        // T4: the first crafted item is the Wooden Shield at Torvald, from the oak logs of Q6
        Assert.Equal(("Smith Torvald", QuestObjectiveKind.Craft, Item("Wooden Shield").TemplateId, 1, Q(6)), (Giver(T(4)), T(4).ObjectiveKind, T(4).ObjectiveTemplateId, T(4).ObjectiveCount, T(4).RequiresQuestId));
        // T5: walk to the Founders' Fountain (its Discovery Log row), report to Edda
        var fountain = GameData.GetTriggers().Single(t => t.SubType == TriggerSubType.PointEnter && t.Name == "Founders' Fountain");
        Assert.Equal((QuestObjectiveKind.EnterZone, fountain.TemplateId, 1, "Weaver Edda"), (T(5).ObjectiveKind, T(5).ObjectiveTemplateId, T(5).ObjectiveCount, Finisher(T(5))));
        // T6: the Auto-battle lesson is a relay from Brannoch to Wynne, after the letter to Brannoch (Q13)
        Assert.Equal(("Ranger Brannoch", "Trapper Wynne", QuestObjectiveKind.None, Q(13)), (Giver(T(6)), Finisher(T(6)), T(6).ObjectiveKind, T(6).RequiresQuestId));
        Assert.Contains("Auto-battle", T(6).Description);
        // T7: Hale sends the player to stock potions, pays the first Seals and opens the board
        Assert.Equal(("Constable Hale", QuestObjectiveKind.Buy, Item("Health Potion").TemplateId, 3, Item("Hearthfield Seal").TemplateId), (Giver(T(7)), T(7).ObjectiveKind, T(7).ObjectiveTemplateId, T(7).ObjectiveCount, T(7).RewardItemTemplateId));

        // every onboarding and bounty quest is Russian, has an in-progress line and a completion speech, and pays gold and exp
        foreach (var q in Enumerable.Range(31, 16).Select(l => GameData.GetQuest(Q(l))!))
        {
            Assert.All(new[] { q.Name, q.Description, q.InProgressDescription, q.CompletionText }, text => Assert.Matches("[А-Яа-я]{3}", text ?? ""));
            Assert.True(q.RewardGold > 0 && q.RewardExp > 0, $"quest {q.Id - QuestBase}");
        }
        // the beats stay short: a rat-sized objective count, no onboarding quest asks for more than 10 of anything
        Assert.All(Enumerable.Range(31, 7).Select(l => GameData.GetQuest(Q(l))!), q => Assert.InRange(q.ObjectiveCount, 0, 10));
    }

    [Fact]
    public void BountyBoard_NineRotatingQuestsFromHale_FormThreeFixedSlates_AndPaySeals()
    {
        var bounties = BountyQuests.ToList();
        Assert.Equal(Enumerable.Range(38, 9).Select(Q), bounties.Select(q => q.Id));
        var hale = Npc("Constable Hale").TemplateId;
        var seal = Item("Hearthfield Seal");
        Assert.All(bounties, q =>
        {
            Assert.Equal(QuestRepeat.Rotating, q.Repeat);
            Assert.Equal(hale, q.GiverNpcTemplateId);
            Assert.Equal(0, q.TurnInNpcTemplateId); // handed in to Hale, at the board
            Assert.Equal(Q(37), q.RequiresQuestId); // T7 opens the board
            Assert.Equal(seal.TemplateId, q.RewardItemTemplateId);
            Assert.InRange(q.RewardItemCount, 2, 4);
            Assert.True(q.MinLevel >= 6);
        });
        // nine bounties = exactly three slates of three; every slate mixes a killing job with a gathering / collecting one and reaches a high-level kill
        var pool = BountyBoard.Pool(hale);
        Assert.Equal(9, pool.Count);
        var seen = new List<int>();
        for (var day = 0; day < 3; day++)
        {
            var slate = BountyBoard.Slate(pool, day);
            seen.AddRange(slate.Select(q => q.Id));
            Assert.Contains(slate, q => q.ObjectiveKind is QuestObjectiveKind.Gather or QuestObjectiveKind.Collect);
            Assert.True(slate.Count(q => q.ObjectiveKind == QuestObjectiveKind.Kill) >= 2);
            Assert.True(slate.Min(q => q.MinLevel) <= 7); // there is always a job for a freshly arrived level 7
        }
        Assert.Equal(pool.Select(q => q.Id), seen);

        // Seals: stackable, no vendor price (so not sellable), never sold, never dropped
        Assert.True(seal.Stackable);
        Assert.Equal(0, seal.Price);
        Assert.DoesNotContain(GameData.GetNpcs().SelectMany(n => n.MerchantStock ?? Array.Empty<MerchantStockEntry>()), s => s.ItemTemplateId == seal.TemplateId);
        Assert.DoesNotContain(GameData.GetNpcs().SelectMany(n => n.Loot ?? Array.Empty<LootEntry>()), l => l.TemplateId == seal.TemplateId);

        // ... and spent at Dorn on three recipes that cost nothing but Seals
        var dorn = Npc("Quartermaster Dorn").TemplateId;
        var sealRecipes = GameData.GetRecipes().Where(r => r.StationNpcTemplateId == dorn).ToList();
        Assert.Equal(3, sealRecipes.Count);
        foreach (var r in sealRecipes)
        {
            var ing = r.GetIngredients();
            Assert.Equal(seal.TemplateId, Assert.Single(ing).ItemTemplateId);
            Assert.Equal(r.ResultItemTemplateId, GameData.GetItem(r.ResultItemTemplateId)!.TemplateId);
        }
        Assert.Equal(new[] { 2, 10, 14 }, sealRecipes.Select(r => r.GetIngredients()[0].Count).OrderBy(x => x));
        // the two gear pieces are real upgrades between existing rungs of the ladder and are not sold anywhere
        var falchion = GameData.GetEquipment(Item("Warden's Falchion").TemplateId)!.Stats.AttackDamage;
        Assert.InRange(falchion, GameData.GetEquipment(Item("Toll-Keeper's Cutlass").TemplateId)!.Stats.AttackDamage, GameData.GetEquipment(Item("Coven-Thorn Blade").TemplateId)!.Stats.AttackDamage);
        var mantle = GameData.GetEquipment(Item("Watchfire Mantle").TemplateId)!.Stats.Armor;
        Assert.InRange(mantle, GameData.GetEquipment(Item("Watchman's Mail").TemplateId)!.Stats.Armor, GameData.GetEquipment(Item("Barrowguard Brigandine").TemplateId)!.Stats.Armor);
        var sold = GameData.GetNpcs().SelectMany(n => n.MerchantStock ?? Array.Empty<MerchantStockEntry>()).Select(s => s.ItemTemplateId).ToHashSet();
        Assert.All(sealRecipes, r => Assert.DoesNotContain(r.ResultItemTemplateId, sold));
    }

    [Fact]
    public void Crafting_TorvaldsThreePlayerRecipes_AreNoLongerShopItems_AndAreMadeOfWhatTheGatherQuestsYield()
    {
        var torvald = Npc("Smith Torvald").TemplateId;
        var recipes = GameData.GetRecipes().Where(r => r.StationNpcTemplateId == torvald).ToDictionary(r => GameData.GetItem(r.ResultItemTemplateId)!.Name);
        Assert.Equal(new[] { "Iron Helmet", "Iron Sword", "Wooden Shield" }, recipes.Keys.OrderBy(k => k));

        // the first craft (T4) needs only oak logs, which the Q6 gather quest hands out; no ore before the quarry quests
        var shield = recipes["Wooden Shield"];
        Assert.Equal(new[] { (Item("Wood Log").TemplateId, 6) }, shield.GetIngredients().Select(i => (i.ItemTemplateId, i.Count)));
        Assert.Equal(0, shield.MinLevel);
        // the iron recipes need ore AND coal (Brookside Quarry, Q20/Q21 or the bounties) and a level
        Assert.All(new[] { recipes["Iron Helmet"], recipes["Iron Sword"] }, r =>
        {
            Assert.Contains(r.GetIngredients(), i => i.ItemTemplateId == Item("Iron Ore").TemplateId);
            Assert.Contains(r.GetIngredients(), i => i.ItemTemplateId == Item("Coal").TemplateId);
            Assert.True(r.MinLevel >= 5);
        });
        // every craftable item is made, not sold: no merchant stocks any of the three
        var sold = GameData.GetNpcs().SelectMany(n => n.MerchantStock ?? Array.Empty<MerchantStockEntry>()).Select(s => s.ItemTemplateId).ToHashSet();
        Assert.All(recipes.Values, r => Assert.DoesNotContain(r.ResultItemTemplateId, sold));
        // the helmet is a real armor piece now (between the leather and the plate rungs), priced like one
        Assert.InRange(GameData.GetEquipment(Item("Iron Helmet").TemplateId)!.Stats.Armor, 7, 10);
        Assert.True(Item("Iron Helmet").Price >= 50);
        // every ingredient of every player recipe is an item that exists
        foreach (var r in GameData.GetRecipes().Where(r => r.IsPlayerCraftable))
            Assert.All(r.GetIngredients(), i => Assert.NotNull(GameData.GetItem(i.ItemTemplateId)));
    }

    [Fact]
    public void DiscoveryLog_ThirtyPlaces_OneRowPerPointOfInterest_WorthRoughlyOneMidGameLevel()
    {
        var rows = GameData.GetTriggers().Where(t => t.SubType.IsPlace()).OrderBy(t => t.TemplateId).ToList();
        Assert.Equal(30, rows.Count);
        Assert.Equal(30, rows.Select(r => r.Name).Distinct().Count());
        Assert.All(rows, r => Assert.Equal(MapId, r.LocationMapId));

        // one row per design POI, named exactly after it ("P07 Granary Fields" -> "Granary Fields"), attached to one of that POI's own zones / points
        foreach (var (id, zones, points) in PoiMapObjects)
        {
            var name = id[4..];
            var row = Assert.Single(rows, r => r.Name == name);
            if (row.SubType == TriggerSubType.ZoneEnter) Assert.Contains(row.ZoneName, zones);
            else
            {
                Assert.Contains(row.ZoneName, points);
                Assert.Equal(120, row.Radius);
            }
            Assert.True(ProgressionController.PlaceXp(row) > 0, name);
        }
        // zoned POIs are zone rows (20), point-only POIs are point rows (10)
        Assert.Equal(PoiMapObjects.Count(p => p.Zones.Length > 0), rows.Count(r => r.SubType == TriggerSubType.ZoneEnter));
        Assert.Equal(PoiMapObjects.Count(p => p.Zones.Length == 0), rows.Count(r => r.SubType == TriggerSubType.PointEnter));

        // XP: the whole log is about one level at mid-game (level 8 -> 9 costs 450) and later places pay more than the first ones
        var total = rows.Sum(ProgressionController.PlaceXp);
        Assert.InRange(total, 400, 650);
        Assert.True(ProgressionController.PlaceXp(rows.Single(r => r.Name == "Kaelthorn's Barrow")) > ProgressionController.PlaceXp(rows.Single(r => r.Name == "Granary Fields")));
        Assert.True(rows.All(r => ProgressionController.PlaceXp(r) <= 50));
    }

    // ---------------------------------------------------------------- triggers

    [Fact]
    public void Triggers_AreWiredToTheirTargets_AndTheWindBlowsTowardTheBog()
    {
        // the Discovery Log rows (TriggerType.Trigger) are named after their place, which can equal a hazard / lore row's name (Founders' Fountain, Sallowmere Mire, ...)
        var byName = GameData.GetTriggers().Where(t => t.TriggerType != TriggerType.Trigger).ToDictionary(t => t.Name);

        Assert.Equal(TriggerSubType.SlowMovement, byName["Sallowmere Mire"].SubType);
        Assert.InRange(double.Parse(byName["Sallowmere Mire"].Value!, System.Globalization.CultureInfo.InvariantCulture), 0.5, 0.9);
        Assert.Equal(TriggerSubType.DamageOverTime, byName["Spore-Choked Hollow"].SubType);
        Assert.Equal(TriggerSubType.BuffZone, byName["Orchard Fairy Ring"].SubType);
        Assert.Equal("pixies_grace", byName["Orchard Fairy Ring"].Params.EnterBuffId);

        var ward = byName["Barrow Curse Ward"];
        var seal = byName["Warden's Seal Stone"];
        Assert.Equal(TriggerSubType.ToggleHazard, seal.SubType);
        Assert.Equal(ward.TemplateId.ToString(), seal.Value);
        Assert.True(seal.Params.StartsEnabled);

        var tripwire = byName["Poacher's Tripwire"];
        Assert.Equal(TriggerSubType.SpawnAmbush, tripwire.SubType);
        Assert.Equal(Npc("Blighted Wolf").TemplateId.ToString(), tripwire.Value);
        Assert.True(tripwire.Params.CooldownMs > 0);
        Assert.Equal(TriggerSubType.DamageBurst, byName["Hidden Snare"].SubType);

        foreach (var lore in new[] { "Founders' Fountain", "Stone Bridge Plaque" })
        {
            Assert.Equal(TriggerSubType.ShowLore, byName[lore].SubType);
            Assert.False(string.IsNullOrWhiteSpace(byName[lore].Value));
        }

        // WindZone direction = bearing (0 = east, 90 = south, clockwise, Y down) from the crosswind zone to the bog, within 3 degrees
        var from = MapData.GetZoneCentroid(MapId, "Bridge Crosswind")!;
        var to = MapData.GetZoneCentroid(MapId, "Sallowmere Bog Camp")!;
        var bearing = Math.Atan2(to.Y - from.Y, to.X - from.X) * 180 / Math.PI;
        var delta = Math.Abs(((byName["Bridge Crosswind"].Params.Direction - bearing) % 360 + 540) % 360 - 180);
        Assert.True(delta <= 3, $"wind direction {byName["Bridge Crosswind"].Params.Direction} vs bearing {bearing:F1}");

        // the Discover trails run along the map in the designed order (each next clue is a different place than the previous)
        foreach (var group in new[] { 1, 2 })
        {
            var trail = GameData.GetTriggers().Where(t => t.SubType == TriggerSubType.Discover && t.Params.GroupId == group).OrderBy(t => t.Params.PointOrder).ToList();
            var pos = trail.Select(t => MapData.GetPointByName(MapId, t.ZoneName!)!.Position).ToList();
            for (var i = 1; i < pos.Count; i++) Assert.True(Math.Abs(pos[i].X - pos[i - 1].X) + Math.Abs(pos[i].Y - pos[i - 1].Y) > 2 * trail[i].Radius, $"group {group} clue {i + 1} overlaps clue {i}");
        }
    }

    // ---------------------------------------------------------------- end to end

    /// <summary>
    /// The one end-to-end walk: a real player, using only the generic controllers, plays the whole chain (the 30 story quests and the
    /// 7 onboarding quests, in story order) and collects every reward; kill/talk/collect objectives and the kit equip are done for real,
    /// the counter kinds (gather, track, use-skill, sell, buy, craft, enter-zone) are credited straight into the player's quest state
    /// (each proven once, generically, by GatherTests / QuestTrackObjectiveTests / QuestObjectiveEventsTests). The three
    /// branch finales stay locked until both of their prerequisites are turned in, and the old roots stay locked until T1.
    /// </summary>
    [Fact]
    public async Task QuestChain_FullPlaythroughOfTheThirtySevenChainQuests_PaysEveryReward_AndTheBranchFinalesStayLockedUntilBothBranchesAreDone()
    {
        using var bundle = TestServices.Build();
        await bundle.Characters.AttachOrCreateAsync(1);
        var player = bundle.Entities.GetPlayer(1)!;
        var spawned = new Dictionary<int, NpcActor>();
        NpcActor Present(int templateId) =>
            spawned.TryGetValue(templateId, out var n) ? n : spawned[templateId] = bundle.Npcs.Spawn(GameData.GetNpc(templateId)!, PlayerController.DefaultSpawnPos);

        // branch gating up front: the finales refuse while one prerequisite is missing
        foreach (var (finale, branch) in new[] { (12, 10), (25, 23), (30, 29) })
        {
            player.Level = 15;
            var q = GameData.GetQuest(Q(finale))!;
            Assert.False(bundle.Quests.TryAcceptQuest(player, Present(q.GiverNpcTemplateId), q.Id));
            Assert.NotNull(GameData.GetQuest(Q(branch)));
        }
        player.Level = 1;

        long expectedGold = 0;
        var rewardItems = new List<(int Item, int Count)>();

        // the guided opening: with nothing done, only Hale's kit quest (T1) is acceptable; each old root and the boss wait for their gate
        foreach (var gated in new[] { (1, "Farmer Aldric"), (5, "Orchardkeeper Branwen"), (6, "Woodcutter Garrick"), (7, "Constable Hale"), (2, "Farmer Aldric"), (4, "Miller Tobin"), (38, "Constable Hale") })
        {
            player.Level = 15;
            Assert.False(bundle.Quests.TryAcceptQuest(player, Present(Npc(gated.Item2).TemplateId), Q(gated.Item1)), $"quest {gated.Item1} must be locked at the start");
        }
        player.Level = 1;

        foreach (var q in StoryQuests)
        {
            var local = q.Id - QuestBase;
            var giver = Present(q.GiverNpcTemplateId);
            while (player.Level < q.MinLevel) bundle.Levels.GrantExp(player, 25); // small steps: just enough levels, never the level cap

            // a finale cannot be accepted until every prerequisite is Completed
            foreach (var pre in ConfigBuilder.PrerequisiteIds(q))
                Assert.Equal(QuestState.Completed, player.Quests[pre].State);

            Assert.True(bundle.Quests.TryAcceptQuest(player, giver, q.Id), $"quest {local} could not be accepted");
            switch (q.ObjectiveKind)
            {
                case QuestObjectiveKind.Kill:
                    for (var i = 0; i < q.ObjectiveCount; i++)
                        Kill(bundle, bundle.Npcs.Spawn(GameData.GetNpc(q.ObjectiveTemplateId)!, PlayerController.DefaultSpawnPos), player);
                    break;
                case QuestObjectiveKind.Talk:
                    bundle.Quests.OpenDialogue(player, Present(q.ObjectiveTemplateId));
                    break;
                case QuestObjectiveKind.None:
                    // ready the moment it is accepted: no objective step, the player just walks to the finisher
                    Assert.True(QuestController.TurnInNpcId(q) != q.GiverNpcTemplateId);
                    break;
                case QuestObjectiveKind.Collect:
                    await bundle.Inventory.GiveItemAsync(1, q.ObjectiveTemplateId, q.ObjectiveCount);
                    break;
                case QuestObjectiveKind.Equip:
                    // the kit is handed over on accept; the player puts it on (live from the bag, no counter)
                    Assert.Equal(new[] { Item("Short Sword").TemplateId, Item("Leather Armor").TemplateId }.OrderBy(x => x), q.GrantItemTemplateIds!.OrderBy(x => x));
                    Assert.All(q.GrantItemTemplateIds!, id => Assert.Contains(player.Inventory.Items, i => i.TemplateId == id));
                    Assert.False(QuestController.IsObjectiveComplete(player, q, player.Quests[q.Id]));
                    foreach (var kit in player.Inventory.Items.Where(i => q.GrantItemTemplateIds!.Contains(i.TemplateId)).ToList())
                        Assert.True(bundle.InventoryCtl.EquipItem(player, kit.Id));
                    break;
                case QuestObjectiveKind.Gather:
                case QuestObjectiveKind.Track:
                case QuestObjectiveKind.UseSkill: // the counter kinds below are each proven once, generically, by QuestObjectiveEventsTests
                case QuestObjectiveKind.Sell:
                case QuestObjectiveKind.Buy:
                case QuestObjectiveKind.Craft:
                case QuestObjectiveKind.EnterZone:
                    player.Quests[q.Id].Progress = q.ObjectiveCount;
                    break;
            }

            var goldBefore = player.Gold;
            var itemsBefore = q.RewardItemTemplateId == 0 ? 0 : player.Inventory.Items.Where(i => i.TemplateId == q.RewardItemTemplateId).Sum(i => i.Count);
            var expBefore = player.Exp;
            var levelBefore = player.Level;
            var finisher = Present(QuestController.TurnInNpcId(q)); // the player walks to whoever the quest is handed in to
            Assert.True(bundle.Quests.TryTurnIn(player, finisher, q.Id), $"quest {local} could not be turned in");
            Assert.Equal(QuestState.Completed, player.Quests[q.Id].State);
            Assert.Equal(goldBefore + q.RewardGold, player.Gold);
            if (q.RewardItemTemplateId != 0)
            {
                Assert.Equal(itemsBefore + q.RewardItemCount, player.Inventory.Items.Where(i => i.TemplateId == q.RewardItemTemplateId).Sum(i => i.Count));
                rewardItems.Add((q.RewardItemTemplateId, q.RewardItemCount));
            }
            Assert.True(player.Level > levelBefore || player.Exp > expBefore, $"quest {local} paid no exp");
            expectedGold += q.RewardGold;
        }

        Assert.Equal(37, player.Quests.Values.Count(p => p.State == QuestState.Completed));
        Assert.Equal(expectedGold, player.Gold);
        Assert.True(player.Level >= 13, $"ended at level {player.Level}");
        Assert.Equal(10, rewardItems.Count(r => GameData.GetItem(r.Item)!.EquipSlot != null));
    }
}
