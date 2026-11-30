using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;
using static AutoBattleTestKit;

/// <summary>
/// "Create for me": the hero a bot tap makes (<see cref="EngagementService.CreateHeroAsync"/>) on a private flat map with a "Test Field" zone and harmless fixture monsters
/// (no wall clock; the game loop is the manual one, all time is ticks; one test uses the real map and data for the default zone). The start rule is checked both as the pure <see cref="HeroStart"/> and through the service.
/// The same world carries the end-to-end checks of the away messages with a real orphan (<see cref="EngagementService.GetDueAsync"/>) and the create-hero JSON contract.
/// </summary>
[Collection("MapData tests")]
public class EngagementHeroTests
{
    private const string Map = WorldConfig.DefaultMap;
    private const string Zone = "Test Field";
    private static readonly DateTimeOffset T0 = BotTestKit.T0;

    /// <summary>The town square sits in the far corner; the zone is a 2000x2000 square in the opposite one unless a test says otherwise.</summary>
    private const string Town = "[3800,3800]";

    private static string ZoneJson(int min, int max) =>
        ",{\"type\":\"Feature\",\"properties\":{\"layer\":\"zone\",\"name\":\"" + Zone + "\",\"kind\":\"Scatter\"},\"geometry\":{\"type\":\"Polygon\",\"coordinates\":[[[" +
        $"{min},{min}],[{max},{min}],[{max},{max}],[{min},{max}],[{min},{min}]]]}}}}";

    private static readonly string DefaultZone = ZoneJson(200, 2200);

    private sealed class World : IDisposable
    {
        public IServiceProvider Provider = null!;
        public TestServiceBundle Bundle = null!;
        public BotContactService Contacts = null!;
        public EngagementService Engagement = null!;
        public void Dispose() => Bundle.Dispose();
    }

    /// <summary><paramref name="realWorld"/>: the real compiled map instead of the flat private one (for the one test of the shipped default zone; the zone JSON is then not used).</summary>
    private static World Build(string? zoneJson = null, EngagementOptions? options = null, EngagementData? data = null, OrphanConfig? orphan = null, CombatConfig? combat = null, bool realWorld = false)
    {
        if (realWorld)
            TestMaps.LoadRealMap(Map, "webrpg_test_maps_engagement_real");
        else
            LoadMaps("webrpg_test_maps_engagement", (Map, Town, zoneJson ?? DefaultZone));
        var provider = BotTestKit.Provider();
        var bundle = TestServices.Build(provider: provider, orphanConfig: orphan, combatConfig: combat);
        options ??= new EngagementOptions { Mode = EngagementMode.On, HeroZone = Zone };
        var contacts = BotTestKit.Service(provider, options, data: data);
        return new World { Provider = provider, Bundle = bundle, Contacts = contacts, Engagement = EngagementTestKit.Engagement(provider, bundle, options, contacts, data) };
    }

    private static NpcActor Prey(World w, int x, int y) => Spawn(w.Bundle, Mob(Map, 100), P(x, y));

    /// <summary>An attacker: aggressive and above level 1 unless said otherwise.</summary>
    private static NpcActor Danger(World w, int x, int y, int level = 3, bool aggressive = true) =>
        Spawn(w.Bundle, new NpcTemplate(TemplateId: 200 + level + (aggressive ? 50 : 0), Name: "Danger", LocationMapId: Map, Level: level,
            Stats: new Stats { Health = 100000, AttackDamage = 0 },
            Params: new NpcParams(Aggro: aggressive ? new AggroParams(300) : null)), P(x, y));

    private static async Task<Character> HeroOfAsync(World w, long telegramId)
    {
        using var scope = w.Provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var account = await db.Accounts.SingleAsync(a => a.TelegramId == telegramId);
        return await db.Characters.SingleAsync(c => c.AccountId == account.Id);
    }

    private static async Task<int> CharacterCountAsync(World w)
    {
        using var scope = w.Provider.CreateScope();
        return await scope.ServiceProvider.GetRequiredService<GameDbContext>().Characters.CountAsync();
    }

    /// <summary>Gives <paramref name="names"/> to characters of another player (account of Telegram id 9000).</summary>
    private static async Task TakeAsync(World w, params string[] names)
    {
        var other = await BotTestKit.AddAccountAsync(w.Provider, telegramId: 9000);
        foreach (var name in names)
            await EngagementTestKit.AddCharacterAsync(w.Provider, other.Id, name);
    }

    // --- the hero -------------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_new_hero_starts_at_the_animal_with_the_most_animals_around_and_fights_on_as_an_orphan()
    {
        using var w = Build();
        Prey(w, 600, 600); Prey(w, 700, 600); Prey(w, 650, 700); // three within the hunt radius of each other
        Prey(w, 1900, 1900);                                      // alone
        await w.Contacts.MarkStartedAsync(1001, "tester", T0.AddHours(-4));

        var result = await w.Engagement.CreateHeroAsync(1001, "tester", null, T0);

        Assert.True(result.Ok);
        Assert.True(result.Created);
        Assert.Matches("^(Bael|Kor|Mir)(grim|win|dar)$", result.HeroName!);
        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal(result.HeroName, hero.Name);
        Assert.Equal(CharacterService.StartLevel, hero.Level);
        Assert.Contains((hero.X, hero.Y), new[] { (600, 600), (700, 600), (650, 700) });

        var player = w.Bundle.Entities.GetPlayer(hero.Id)!;
        Assert.NotNull(player);
        Assert.True(player.AutoBattle.Enabled);
        Assert.True(player.Orphaned);
        Assert.Empty(player.AutoBattle.SkillIds); // basic attack only, as measured

        Assert.True(RunUntil(w.Bundle, () => player.AutoBattle.TargetId != null, 600), "the hero never picked a target");
        Ticks(w.Bundle, 300);
        Assert.NotNull(w.Bundle.Entities.GetPlayer(hero.Id)); // still in the world, still fighting
        Assert.True(player.AutoBattle.Enabled);
        Assert.NotNull(player.AutoBattle.TargetId);
    }

    /// <summary>The shipped default zone on the shipped world: the nettle patch by the Watch post is carved out of Granary Fields, so passive rats and voles stand all around it.</summary>
    [Fact]
    public async Task On_the_real_world_the_default_start_is_a_living_nettle_inside_the_nettle_patch()
    {
        var options = new EngagementOptions { Mode = EngagementMode.On }; // no HeroZone: the default
        using var w = Build(options: options, realWorld: true);
        w.Bundle.Pois.SpawnPointsOfInterest();
        var nettleId = HearthData.Npc("Nettle").TemplateId;
        var nettles = w.Bundle.Entities.Npcs.Where(n => n.Template.TemplateId == nettleId && n.Life == NpcLife.Alive).ToList();
        Assert.NotEmpty(nettles);
        await w.Contacts.MarkStartedAsync(1001, "tester", T0.AddHours(-4));

        var result = await w.Engagement.CreateHeroAsync(1001, "tester", null, T0);

        Assert.True(result.Ok);
        Assert.True(result.Created);
        var hero = await HeroOfAsync(w, 1001);
        var start = new Position(hero.X, hero.Y, 0);
        Assert.Contains(nettles, n => n.Position.X == start.X && n.Position.Y == start.Y); // a nettle's own spot, not a random point of the zone
        var patch = MapData.GetZoneByName(Map, options.HeroZone)!;
        Assert.True(patch.Contains(start));
        // the premise: passive animals are scattered over a neighbouring zone within the hunt radius of the patch (a calm monster is prey for the start, not danger)
        var radius = new AutoBattleConfig().SeekRadius;
        Assert.Contains(GameData.GetPoiSpawners(), p => p.Kind == PoiSpawnerKind.Scatter && p.ZoneName != patch.Name && GameData.GetNpc(p.TemplateId)!.Params.Aggro == null
            && patch.Geometry.Distance(MapData.GetZoneByName(Map, p.ZoneName)!.Geometry) <= radius);
    }

    [Fact]
    public async Task The_hero_is_recorded_against_the_contact_and_the_account()
    {
        using var w = Build();
        Prey(w, 600, 600);
        await w.Contacts.MarkStartedAsync(1001, null, T0.AddHours(-4));

        var result = await w.Engagement.CreateHeroAsync(1001, "tester", null, T0);

        var hero = await HeroOfAsync(w, 1001);
        var contact = (await BotTestKit.ContactAsync(w.Provider, 1001))!;
        Assert.Equal(hero.AccountId, contact.AccountId);
        Assert.Equal("tester", contact.Username);
        var created = Assert.Single(await BotTestKit.EventsAsync(w.Provider, 1001), e => e.Kind == BotEventKinds.HeroCreated);
        Assert.Equal(result.HeroName, created.Detail);
    }

    [Fact]
    public async Task A_second_tap_finds_the_same_hero_and_makes_no_new_one()
    {
        using var w = Build();
        Prey(w, 600, 600);

        var first = await w.Engagement.CreateHeroAsync(1001, null, null, T0);
        var second = await w.Engagement.CreateHeroAsync(1001, null, null, T0.AddMinutes(1));

        Assert.True(first.Created);
        Assert.True(second.Ok);
        Assert.False(second.Created);
        Assert.Equal(first.HeroName, second.HeroName);
        Assert.Equal(1, await CharacterCountAsync(w));
        Assert.Single(await BotTestKit.EventsAsync(w.Provider, 1001), e => e.Kind == BotEventKinds.HeroCreated);
    }

    [Fact]
    public async Task Two_taps_at_the_same_moment_make_one_hero()
    {
        using var w = Build();
        Prey(w, 600, 600);

        var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => w.Engagement.CreateHeroAsync(1001, null, null, T0))));

        Assert.All(results, r => Assert.True(r.Ok));
        Assert.Equal(1, results.Count(r => r.Created));
        Assert.Single(results.Select(r => r.HeroName).Distinct());
        Assert.Equal(1, await CharacterCountAsync(w));
    }

    [Fact]
    public async Task A_player_who_already_has_a_character_gets_that_one_and_nothing_is_started()
    {
        using var w = Build();
        Prey(w, 600, 600);
        var account = await BotTestKit.AddAccountAsync(w.Provider, telegramId: 1001);
        await EngagementTestKit.AddCharacterAsync(w.Provider, account.Id, "OwnHero");

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.True(result.Ok);
        Assert.False(result.Created);
        Assert.Equal("OwnHero", result.HeroName);
        Assert.Equal(1, await CharacterCountAsync(w));
        Assert.Empty(w.Bundle.Entities.Players); // not brought into the world, not set fighting
        Assert.DoesNotContain(await BotTestKit.EventsAsync(w.Provider, 1001), e => e.Kind == BotEventKinds.HeroCreated);
    }

    [Fact]
    public async Task Mode_off_or_an_id_off_the_allowlist_is_disabled_and_makes_nothing()
    {
        foreach (var options in new[]
        {
            new EngagementOptions { Mode = EngagementMode.Off, HeroZone = Zone },
            new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 2002 }, HeroZone = Zone },
        })
        {
            using var w = Build(options: options);
            Prey(w, 600, 600);

            var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

            Assert.False(result.Ok);
            Assert.Equal("disabled", result.Reason);
            Assert.Equal(0, await CharacterCountAsync(w));
            Assert.Null(await BotTestKit.ContactAsync(w.Provider, 1001));
            Assert.Empty(w.Bundle.Entities.Players);
        }
    }

    [Fact]
    public async Task An_allowlisted_id_gets_a_hero_even_in_allowlist_mode()
    {
        using var w = Build(options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001 }, HeroZone = Zone });
        Prey(w, 600, 600);

        Assert.True((await w.Engagement.CreateHeroAsync(1001, null, null, T0)).Created);
    }

    [Fact]
    public async Task Without_usable_engagement_data_the_answer_says_so_and_nothing_is_made()
    {
        using var w = Build(data: EngagementData.Unavailable("test"));
        Prey(w, 600, 600);

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.False(result.Ok);
        Assert.Equal(EngagementService.DataUnavailableReason, result.Reason);
        Assert.Equal(0, await CharacterCountAsync(w));
    }

    [Fact]
    public async Task Tapping_after_the_nudge_inside_the_window_is_a_reaction()
    {
        using var w = Build(options: new EngagementOptions { Mode = EngagementMode.On, HeroZone = Zone });
        Prey(w, 600, 600);
        await w.Contacts.MarkStartedAsync(1001, null, T0.AddHours(-4));
        Assert.Single(await w.Contacts.ReserveDueAsync(20, T0, EngagementTestKit.Rules, _ => false));

        await w.Engagement.CreateHeroAsync(1001, null, null, T0.AddHours(1));

        var contact = (await BotTestKit.ContactAsync(w.Provider, 1001))!;
        Assert.Equal(T0.AddHours(1).UtcDateTime, contact.LastBotMessageReactedUtc);
        Assert.Equal(0, contact.IgnoredStreak);
    }

    // --- the start rule -------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_monster_that_attacks_on_sight_near_the_crowd_moves_the_start_to_a_safe_animal()
    {
        using var w = Build();
        Prey(w, 600, 600); Prey(w, 700, 600); Prey(w, 650, 700); // the crowd...
        Danger(w, 1000, 600);                                      // ...is within 500 of an aggressive level-3 monster
        Prey(w, 1900, 1900);                                       // the lone animal is far from it

        await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal((1900, 1900), (hero.X, hero.Y));
    }

    [Fact]
    public async Task A_calm_monster_beyond_the_level_allowance_is_dangerous_too()
    {
        using var w = Build(); // the default allowance is 2: a level-1 hero keeps away from a calm monster above level 3
        Prey(w, 600, 600); Prey(w, 700, 600);
        Danger(w, 900, 600, level: 4, aggressive: false);
        Prey(w, 1900, 1900);

        await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal((1900, 1900), (hero.X, hero.Y));
    }

    [Fact]
    public async Task A_calm_monster_within_the_level_allowance_is_prey_unless_the_allowance_is_zero()
    {
        // With the allowance the level-3 monster is prey and the three of them are the crowd (any of the three is the start, the order of ties is not promised); without it the crowd is unsafe.
        foreach (var (allowance, expected) in new[] { (2, new[] { (600, 600), (700, 600), (900, 600) }), (0, new[] { (1900, 1900) }) })
        {
            using var w = Build(options: new EngagementOptions { Mode = EngagementMode.On, HeroZone = Zone, HeroLevelAllowance = allowance });
            Prey(w, 600, 600); Prey(w, 700, 600);
            Danger(w, 900, 600, level: 3, aggressive: false); // two levels above the hero: the shipped world's level for its weakest monsters
            Prey(w, 1900, 1900);

            await w.Engagement.CreateHeroAsync(1001, null, null, T0);

            var hero = await HeroOfAsync(w, 1001);
            Assert.Contains((hero.X, hero.Y), expected);
        }
    }

    [Fact]
    public async Task A_dead_monster_is_not_a_danger_and_is_not_a_place_to_start()
    {
        using var w = Build();
        var corpse = Danger(w, 1000, 600);
        Prey(w, 600, 600);
        await w.Bundle.Combat.ApplyDamageAsync(attackerId: 999, characterId: corpse.Id, damage: 1_000_000);
        Assert.True(corpse.IsDead());

        await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal((600, 600), (hero.X, hero.Y));
    }

    [Fact]
    public async Task Animals_in_the_town_square_are_never_a_start()
    {
        using var w = Build(ZoneJson(200, 3900)); // the zone reaches the town square
        Prey(w, 3700, 3700); Prey(w, 3750, 3750); Prey(w, 3700, 3750); Prey(w, 3750, 3700); // a big crowd right at it
        Prey(w, 1000, 1000);

        await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal((1000, 1000), (hero.X, hero.Y));
    }

    [Fact]
    public async Task With_no_animal_alive_the_hero_starts_at_a_safe_point_of_the_zone()
    {
        using var w = Build(ZoneJson(200, 3900));
        Danger(w, 3000, 3000); // aggressive and nowhere near the whole lower-left part of the zone

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.True(result.Created);
        var hero = await HeroOfAsync(w, 1001);
        var start = new Position(hero.X, hero.Y, 0);
        Assert.InRange(hero.X, 200, 3900);
        Assert.InRange(hero.Y, 200, 3900);
        Assert.True(CombatController.Distance(start, P(3000, 3000)) > new AutoBattleConfig().SeekRadius, "within reach of the dangerous monster");
        Assert.True(CombatController.Distance(start, P(3800, 3800)) > new AutoBattleConfig().SeekRadius, "next to the town square");
        Assert.NotNull(w.Bundle.Entities.GetPlayer(hero.Id));
    }

    [Fact]
    public async Task When_no_start_is_safe_the_tap_ends_unavailable_and_no_hero_is_made()
    {
        using var w = Build(ZoneJson(200, 400)); // a small zone entirely within reach of an aggressive monster
        Danger(w, 300, 300);

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.False(result.Ok);
        Assert.Equal("unavailable", result.Reason);
        Assert.Equal(0, await CharacterCountAsync(w));
        Assert.Empty(w.Bundle.Entities.Players);
    }

    [Fact]
    public async Task A_zone_the_map_does_not_have_is_unavailable()
    {
        using var w = Build(options: new EngagementOptions { Mode = EngagementMode.On, HeroZone = "No Such Field" });
        Prey(w, 600, 600);

        Assert.Equal("unavailable", (await w.Engagement.CreateHeroAsync(1001, null, null, T0)).Reason);
    }

    [Fact]
    public void The_pure_start_picker_prefers_the_bigger_crowd_and_refuses_unsafe_ones()
    {
        MonsterSighting Calm(int x, int y) => new(P(x, y), 1, false);
        var crowd = new[] { Calm(0, 0), Calm(100, 0), Calm(0, 100), Calm(5000, 0) };
        bool Anywhere(Position _) => true;

        Assert.Equal(P(0, 0), HeroStart.Pick(crowd, 1, 0, 500, Anywhere)); // the first of the three that see each other

        var withDanger = crowd.Append(new MonsterSighting(P(300, 0), 1, true)).ToArray();
        Assert.Equal(P(5000, 0), HeroStart.Pick(withDanger, 1, 0, 500, Anywhere)); // only the lone animal is out of its reach
        Assert.Null(HeroStart.Pick(withDanger, 1, 0, 6000, Anywhere));             // nothing is out of reach of a huge radius
        Assert.Null(HeroStart.Pick(crowd, 1, 0, 500, _ => false));                 // the caller can veto every spot
        Assert.Null(HeroStart.Pick(Array.Empty<MonsterSighting>(), 1, 0, 500, Anywhere));

        Assert.True(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 2, false), 1, 0));
        Assert.True(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 1, true), 1, 0));
        Assert.False(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 1, false), 1, 0));
        Assert.False(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 1, false), 5, 0));
    }

    [Fact]
    public void The_level_allowance_lets_monsters_a_few_levels_above_the_hero_be_prey_but_never_the_aggressive_ones()
    {
        var twoUp = new MonsterSighting(P(0, 0), 3, false);

        Assert.True(HeroStart.IsDangerous(twoUp, 1, 1));
        Assert.False(HeroStart.IsDangerous(twoUp, 1, 2)); // level 3 is within 1 + 2
        Assert.True(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 4, false), 1, 2));
        Assert.True(HeroStart.IsDangerous(new MonsterSighting(P(0, 0), 1, true), 1, 2)); // an allowance never excuses an attacker on sight

        // A field of level-3 monsters (the shipped world: every monster but the nettle is two levels up) has a start with the allowance, none without.
        var field = new[] { twoUp, new MonsterSighting(P(100, 0), 3, false) };
        Assert.Null(HeroStart.Pick(field, 1, 0, 500, _ => true));
        Assert.Equal(P(0, 0), HeroStart.Pick(field, 1, 2, 500, _ => true));
    }

    // --- the name -------------------------------------------------------------------------------------------------

    /// <summary>A generator that can only make "Baelgrim" and its digit tails, with one ending to change a player's own name by.</summary>
    private static EngagementData OneName() => EngagementTestKit.WithNames(n =>
    {
        n["stems"] = new JsonArray("Bael");
        n["endings"] = new JsonArray("grim");
        n["variantEndings"] = new JsonArray("or");
        n["stoplist"] = new JsonArray("wolf");
        n["maxAttempts"] = 3;
    });

    [Fact]
    public async Task A_name_taken_in_another_case_sends_the_generator_to_the_digit_tail()
    {
        using var w = Build(data: OneName());
        Prey(w, 600, 600);
        await TakeAsync(w, "BAELGRIM");

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.True(result.Created);
        Assert.Matches("^Baelgrim[0-9]{2}$", result.HeroName!);
        Assert.True(CharacterService.IsValidName(result.HeroName!));
    }

    [Fact]
    public async Task When_even_the_tail_name_is_taken_the_tap_ends_name_failed()
    {
        // Every name the generator can make: the one plain name and all one hundred digit tails.
        using var w = Build(data: OneName());
        Prey(w, 600, 600);
        await TakeAsync(w, "Baelgrim");
        using (var scope = w.Provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            for (int i = 0; i < 100; i++)
                db.Characters.Add(new Character { AccountId = 900 + i, Name = "Baelgrim" + i.ToString("00"), Level = 1, MapId = Map });
            await db.SaveChangesAsync();
        }

        var result = await w.Engagement.CreateHeroAsync(1001, null, null, T0);

        Assert.False(result.Ok);
        Assert.Equal("name_failed", result.Reason);
        Assert.Equal(101, await CharacterCountAsync(w));
    }

    [Fact]
    public void Generated_names_are_valid_unstoplisted_and_end_in_the_digit_tail_last()
    {
        var names = EngagementTestKit.WithNames(n =>
        {
            n["stems"] = new JsonArray("Bael", "Rat", "Kor");
            n["endings"] = new JsonArray("grim", "win");
            n["stoplist"] = new JsonArray("ratgrim", "wolf");
            n["maxAttempts"] = 4;
        }).Names!;

        for (int seed = 0; seed < 50; seed++)
        {
            var candidates = HeroNameGenerator.Candidates(names, new Random(seed)).ToList();
            Assert.Equal(5, candidates.Count); // four plain names, then the tail
            Assert.All(candidates, n => Assert.True(CharacterService.IsValidName(n), n));
            Assert.DoesNotContain("Ratgrim", candidates);
            Assert.Matches("^[A-Za-z]+[0-9]{2}$", candidates[^1]);
            Assert.All(candidates.Take(4), n => Assert.DoesNotMatch("[0-9]", n));
        }
    }

    [Fact]
    public void A_stoplisted_word_is_refused_whole_and_inside_a_longer_name_only_when_it_is_long()
    {
        var rules = EngagementTestKit.WithNames(n => n["stoplist"] = new JsonArray("wolf", "goblin")).Names!;

        Assert.True(HeroNameGenerator.IsStoplisted("Wolf", rules));
        Assert.True(HeroNameGenerator.IsStoplisted("Goblinson", rules)); // contains a 6-letter stoplisted word
        Assert.False(HeroNameGenerator.IsStoplisted("Wolfric", rules));  // "wolf" is shorter than the inner-match threshold
        Assert.False(HeroNameGenerator.IsStoplisted("Baelgrim", rules));

        // The inner-match threshold is the data's: lowered to 3, the short word "rat" counts inside a name too.
        var stricter = EngagementTestKit.WithNames(n => n["stoplistSubstringMinLength"] = 3).Names!;
        Assert.True(HeroNameGenerator.IsStoplisted("Bratmor", stricter));
        Assert.False(HeroNameGenerator.IsStoplisted("Bratmor", EngagementTestKit.Names));
    }

    // --- the name choice: three free names to pick from, then the hero with the name that was picked or typed --------

    private const string HeroicName = "^(Bael|Kor|Mir)(grim|win|dar)$";

    private static async Task AssertFreeAsync(World w, IEnumerable<string> names)
    {
        foreach (var name in names)
            Assert.False(await w.Bundle.Characters.IsNameTakenAsync(name), $"{name} is taken");
    }

    [Fact]
    public async Task The_options_are_the_players_own_name_a_change_of_it_and_a_heroic_name_and_make_no_hero()
    {
        using var w = Build();

        var result = await w.Engagement.ProposeNamesAsync(1001, "Максим", "maks", T0);

        Assert.True(result.Ok);
        var names = result.Names!;
        Assert.Equal(new[] { "Maksim", "Maksimor" }, names.Take(2));
        Assert.Matches(HeroicName, names[2]);
        Assert.Equal(3, names.Select(n => n.ToLowerInvariant()).Distinct().Count());
        Assert.All(names, n => Assert.True(CharacterService.IsValidName(n), n));
        await AssertFreeAsync(w, names);
        Assert.Equal(0, await CharacterCountAsync(w));
        Assert.Empty(w.Bundle.Entities.Players);
        Assert.DoesNotContain(await BotTestKit.EventsAsync(w.Provider, 1001), e => e.Kind == BotEventKinds.HeroCreated);
        using var scope = w.Provider.CreateScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<GameDbContext>().Accounts.AnyAsync(a => a.TelegramId == 1001)); // the account is made like create-hero does
    }

    [Fact]
    public async Task A_taken_own_name_is_never_shown_its_change_takes_its_place_at_the_first_button()
    {
        using var w = Build();
        await TakeAsync(w, "MAKSIM"); // taken, in another letter case

        var names = (await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0)).Names!;

        Assert.Equal(new[] { "Maksimor", "Maksimian" }, names.Take(2));
        Assert.DoesNotContain("maksim", names.Select(n => n.ToLowerInvariant()));
        await AssertFreeAsync(w, names);
    }

    [Fact]
    public async Task When_the_name_and_its_first_change_are_taken_the_next_two_free_ones_are_shown()
    {
        using var w = Build();
        await TakeAsync(w, "Maksim", "maksimor");

        var names = (await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0)).Names!;

        Assert.Equal(new[] { "Maksimian", "Maksimar" }, names.Take(2));
        await AssertFreeAsync(w, names);
    }

    [Fact]
    public async Task Asking_again_shows_the_same_own_names_while_they_are_free()
    {
        using var w = Build();

        var first = (await w.Engagement.ProposeNamesAsync(1001, "Максим", "maks", T0)).Names!;
        var second = (await w.Engagement.ProposeNamesAsync(1001, "Максим", "maks", T0.AddMinutes(1))).Names!;
        var other = (await w.Engagement.ProposeNamesAsync(1002, "Максим", "maks", T0.AddMinutes(1))).Names!; // another player, same name: the same offer

        Assert.Equal(first.Take(2), second.Take(2));
        Assert.Equal(first.Take(2), other.Take(2));
    }

    [Fact]
    public async Task A_stoplisted_own_name_is_changed_and_a_short_one_still_gets_valid_names()
    {
        using var w = Build();

        var rat = (await w.Engagement.ProposeNamesAsync(1001, "Rat", null, T0)).Names!;
        var short2 = (await w.Engagement.ProposeNamesAsync(1002, "Ed", null, T0)).Names!;

        Assert.DoesNotContain("Rat", rat);
        Assert.StartsWith("Rat", rat[0]);
        Assert.Equal(new[] { "Edeth", "Edus" }, short2.Take(2));
        Assert.All(rat.Concat(short2), n => Assert.InRange(n.Length, 3, 16));
    }

    [Theory]
    [InlineData("Марта", "Marta")]
    [InlineData("Tobin", "Tobin")]
    public async Task A_first_name_that_is_an_NPC_word_is_changed_into_names_of_its_own_not_replaced_by_heroic_ones(string firstName, string npcWord)
    {
        using var w = Build(data: EngagementTestKit.WithNames(n => n["stoplist"] = new JsonArray("rat", "wolf", "marta", "tobin")));

        var names = (await w.Engagement.ProposeNamesAsync(1001, firstName, null, T0)).Names!;

        Assert.DoesNotContain(npcWord.ToLowerInvariant(), names.Select(n => n.ToLowerInvariant())); // the NPC's own name is never offered
        Assert.StartsWith(npcWord, names[0]);
        Assert.StartsWith(npcWord, names[1]);
        Assert.Matches(HeroicName, names[2]);
    }

    // No hints at all is the bot's "random": the same answer as a profile that holds no letter of the game's alphabet (an emoji, digits, another script).
    [Theory]
    [InlineData(null, null)]
    [InlineData("", "")]
    [InlineData("   ", null)]
    [InlineData("🔥", null)]
    [InlineData("12345", "_")]
    [InlineData("日本語", null)]
    public async Task A_player_with_no_usable_name_or_no_hints_is_offered_three_heroic_names(string? firstName, string? username)
    {
        using var w = Build(data: EngagementTestKit.WithNames(n => // enough combinations that five draws always hold three different names
        {
            n["stems"] = new JsonArray("Bael", "Kor", "Mir", "Thor", "Gor", "Dun");
            n["endings"] = new JsonArray("grim", "win", "dar", "mund", "ric", "gar");
        }));

        var names = (await w.Engagement.ProposeNamesAsync(1001, firstName, username, T0)).Names!;

        Assert.Equal(3, names.Count);
        Assert.All(names, n => Assert.Matches("^(Bael|Kor|Mir|Thor|Gor|Dun)(grim|win|dar|mund|ric|gar)([0-9]{2})?$", n));
        Assert.Equal(3, names.Select(n => n.ToLowerInvariant()).Distinct().Count());
        await AssertFreeAsync(w, names);
    }

    [Fact]
    public async Task The_heroic_name_differs_from_the_players_own_names_even_when_it_would_be_the_same()
    {
        using var w = Build(data: OneName()); // the only heroic name is "Baelgrim"

        var names = (await w.Engagement.ProposeNamesAsync(1001, "baelgrim", null, T0)).Names!;

        Assert.Equal(new[] { "Baelgrim", "Baelgrimor" }, names.Take(2));
        Assert.Matches("^Baelgrim[0-9]{2}$", names[2]);
    }

    [Fact]
    public async Task When_three_free_names_cannot_be_found_the_answer_is_name_failed()
    {
        using var w = Build(data: OneName()); // the generator can make two different names at most

        var result = await w.Engagement.ProposeNamesAsync(1001, "🔥", null, T0);

        Assert.False(result.Ok);
        Assert.Equal(EngagementService.NameFailedReason, result.Reason);
        Assert.Null(result.Names);
    }

    [Fact]
    public async Task A_player_who_already_has_a_hero_is_told_so_and_nothing_is_proposed()
    {
        using var w = Build();
        var account = await BotTestKit.AddAccountAsync(w.Provider, telegramId: 1001);
        await EngagementTestKit.AddCharacterAsync(w.Provider, account.Id, "OwnHero");

        var result = await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0);

        Assert.True(result.Ok);
        Assert.Null(result.Names);
        Assert.Equal("OwnHero", result.HeroName);
        Assert.Equal(1, await CharacterCountAsync(w));
    }

    [Fact]
    public async Task Name_options_are_disabled_with_the_mode_and_unavailable_without_data_and_touch_nothing()
    {
        foreach (var options in new[]
        {
            new EngagementOptions { Mode = EngagementMode.Off, HeroZone = Zone },
            new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 2002 }, HeroZone = Zone },
        })
        {
            using var w = Build(options: options);

            var result = await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0);

            Assert.False(result.Ok);
            Assert.Equal(EngagementService.DisabledReason, result.Reason);
            Assert.Null(await BotTestKit.ContactAsync(w.Provider, 1001));
        }

        using var noData = Build(data: EngagementData.Unavailable("test"));
        var unavailable = await noData.Engagement.ProposeNamesAsync(1001, "Максим", null, T0);
        Assert.False(unavailable.Ok);
        Assert.Equal(EngagementService.DataUnavailableReason, unavailable.Reason);
        Assert.Null(await BotTestKit.ContactAsync(noData.Provider, 1001));
    }

    [Fact]
    public async Task Asking_for_names_after_the_nudge_inside_the_window_is_a_reaction_and_logs_no_event()
    {
        using var w = Build();
        await w.Contacts.MarkStartedAsync(1001, null, T0.AddHours(-4));
        Assert.Single(await w.Contacts.ReserveDueAsync(20, T0, EngagementTestKit.Rules, _ => false));
        var eventsBefore = (await BotTestKit.EventsAsync(w.Provider, 1001)).Count;

        await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0.AddHours(1));

        var contact = (await BotTestKit.ContactAsync(w.Provider, 1001))!;
        Assert.Equal(T0.AddHours(1).UtcDateTime, contact.LastBotMessageReactedUtc);
        Assert.Equal(0, contact.IgnoredStreak);
        Assert.Equal(eventsBefore, (await BotTestKit.EventsAsync(w.Provider, 1001)).Count);
    }

    [Fact]
    public async Task Asking_for_names_after_a_long_silence_ends_the_ignored_streak_it_does_not_extend_it()
    {
        using var w = Build();
        await w.Contacts.MarkStartedAsync(1001, null, T0.AddHours(-4));
        Assert.Single(await w.Contacts.ReserveDueAsync(20, T0, EngagementTestKit.Rules, _ => false));

        await w.Engagement.ProposeNamesAsync(1001, "Максим", null, T0.AddHours(20)); // well after the reaction window

        Assert.Equal(0, (await BotTestKit.ContactAsync(w.Provider, 1001))!.IgnoredStreak);
    }

    [Fact]
    public async Task A_chosen_name_makes_exactly_that_hero_and_it_fights_on()
    {
        using var w = Build();
        Prey(w, 600, 600);
        await w.Contacts.MarkStartedAsync(1001, "tester", T0.AddHours(-4));

        var result = await w.Engagement.CreateHeroAsync(1001, "tester", "Maksimor", T0);

        Assert.True(result.Ok);
        Assert.True(result.Created);
        Assert.Equal("Maksimor", result.HeroName);
        var hero = await HeroOfAsync(w, 1001);
        Assert.Equal("Maksimor", hero.Name);
        var player = w.Bundle.Entities.GetPlayer(hero.Id)!;
        Assert.NotNull(player);
        Assert.True(player.AutoBattle.Enabled);
        Assert.True(player.Orphaned);
        Assert.True(RunUntil(w.Bundle, () => player.AutoBattle.TargetId != null, 600), "the hero never picked a target");
        Assert.Equal("Maksimor", Assert.Single(await BotTestKit.EventsAsync(w.Provider, 1001), e => e.Kind == BotEventKinds.HeroCreated).Detail);
        Assert.Equal(hero.AccountId, (await BotTestKit.ContactAsync(w.Provider, 1001))!.AccountId);
    }

    [Fact]
    public async Task A_chosen_name_is_trimmed()
    {
        using var w = Build();
        Prey(w, 600, 600);

        var result = await w.Engagement.CreateHeroAsync(1001, null, "  Maksim \n", T0);

        Assert.True(result.Created);
        Assert.Equal("Maksim", result.HeroName);
        Assert.Equal("Maksim", (await HeroOfAsync(w, 1001)).Name);
    }

    [Theory]
    [InlineData("ab")]
    [InlineData("has space")]
    [InlineData("bad-name")]
    [InlineData("Name!")]
    [InlineData("ThisNameIsFarTooLongForTheGame")]
    [InlineData("Максим")]
    [InlineData("")]
    [InlineData("   ")]
    public async Task A_chosen_name_that_breaks_the_games_rule_is_name_invalid_and_makes_nothing(string name)
    {
        using var w = Build();
        Prey(w, 600, 600);

        var result = await w.Engagement.CreateHeroAsync(1001, null, name, T0);

        Assert.False(result.Ok);
        Assert.Equal(EngagementService.NameInvalidReason, result.Reason);
        Assert.Equal(0, await CharacterCountAsync(w));
        Assert.Empty(w.Bundle.Entities.Players);
    }

    [Theory]
    [InlineData("Thorgrim")]
    [InlineData("thorgrim")]
    [InlineData("THORGRIM")]
    public async Task A_chosen_name_that_is_taken_in_any_letter_case_is_name_taken_and_the_player_can_try_another(string name)
    {
        using var w = Build();
        Prey(w, 600, 600);
        await TakeAsync(w, "Thorgrim");

        var refused = await w.Engagement.CreateHeroAsync(1001, null, name, T0);

        Assert.False(refused.Ok);
        Assert.Equal(EngagementService.NameTakenReason, refused.Reason);
        Assert.Equal(1, await CharacterCountAsync(w)); // only the other player's
        Assert.Empty(w.Bundle.Entities.Players);

        var again = await w.Engagement.CreateHeroAsync(1001, null, "Thorgrimor", T0.AddMinutes(1));
        Assert.True(again.Created);
        Assert.Equal("Thorgrimor", again.HeroName);
    }

    [Fact]
    public async Task Two_taps_at_the_same_moment_with_the_same_name_make_one_hero()
    {
        using var w = Build();
        Prey(w, 600, 600);

        var results = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => Task.Run(() => w.Engagement.CreateHeroAsync(1001, null, "Maksim", T0))));

        Assert.All(results, r => Assert.True(r.Ok));
        Assert.Equal(1, results.Count(r => r.Created));
        Assert.All(results, r => Assert.Equal("Maksim", r.HeroName));
        Assert.Equal(1, await CharacterCountAsync(w));
    }

    [Fact]
    public async Task Two_players_choosing_the_same_name_at_the_same_moment_get_one_hero_and_one_name_taken()
    {
        using var w = Build();
        Prey(w, 600, 600);

        var results = await Task.WhenAll(new long[] { 1001, 1002 }.Select(id => Task.Run(() => w.Engagement.CreateHeroAsync(id, null, "Maksim", T0))));

        Assert.Equal(1, results.Count(r => r.Created));
        Assert.Equal(new[] { EngagementService.NameTakenReason }, results.Where(r => !r.Ok).Select(r => r.Reason));
        Assert.Equal(1, await CharacterCountAsync(w));
    }

    [Fact]
    public async Task The_stoplist_does_not_apply_to_a_name_the_player_chose()
    {
        using var w = Build();
        Prey(w, 600, 600);
        Assert.True(HeroNameGenerator.IsStoplisted("Rat", EngagementTestKit.Names)); // the bot would never offer it

        var result = await w.Engagement.CreateHeroAsync(1001, null, "Rat", T0);

        Assert.True(result.Created);
        Assert.Equal("Rat", result.HeroName);
    }

    [Theory]
    [InlineData("Maksim")]
    [InlineData("not a name!")]
    public async Task A_player_who_already_has_a_hero_gets_that_hero_whatever_name_comes(string name)
    {
        using var w = Build();
        Prey(w, 600, 600);
        var account = await BotTestKit.AddAccountAsync(w.Provider, telegramId: 1001);
        await EngagementTestKit.AddCharacterAsync(w.Provider, account.Id, "OwnHero");

        var result = await w.Engagement.CreateHeroAsync(1001, null, name, T0);

        Assert.True(result.Ok);
        Assert.False(result.Created);
        Assert.Equal("OwnHero", result.HeroName);
        Assert.Equal(1, await CharacterCountAsync(w));
        Assert.Empty(w.Bundle.Entities.Players);
    }

    // --- the create-hero answers are what the bot's fixture shows ---------------------------------------------------

    [Fact]
    public async Task The_create_hero_answers_have_the_keys_and_value_types_of_the_bots_fixture()
    {
        var fixture = EngagementTestKit.Fixture("create-hero.sample.json");
        using var w = Build(options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001 }, HeroZone = Zone });
        Prey(w, 600, 600);
        var controller = new BotInternalController(w.Contacts, w.Engagement);
        async Task<System.Text.Json.JsonElement> Answer(long telegramId) =>
            EngagementTestKit.Answer(await controller.CreateHero(new BotCreateHeroRequest(telegramId, "tester")));

        var created = await Answer(1001);
        var existing = await Answer(1001);   // a second tap finds the hero
        var refused = await Answer(1002);    // not on the allowlist

        EngagementTestKit.AssertShapes(fixture, ("created", created), ("existing", existing), ("refused", refused));
        Assert.True(created.GetProperty("created").GetBoolean());
        Assert.False(existing.GetProperty("created").GetBoolean());
        Assert.Equal(created.GetProperty("heroName").GetString(), existing.GetProperty("heroName").GetString());
        Assert.Equal("disabled", refused.GetProperty("reason").GetString());
    }

    [Fact]
    public async Task The_name_options_answers_have_the_keys_in_the_order_and_value_types_of_the_bots_fixture()
    {
        var fixture = EngagementTestKit.Fixture("name-options.sample.json");
        using var w = Build(options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001, 1003 }, HeroZone = Zone });
        Prey(w, 600, 600);
        var controller = new BotInternalController(w.Contacts, w.Engagement);
        async Task<System.Text.Json.JsonElement> Options(long telegramId) =>
            EngagementTestKit.Answer(await controller.NameOptions(new BotNameOptionsRequest(telegramId, "Максим", "tester")));

        var options = await Options(1003);
        await controller.CreateHero(new BotCreateHeroRequest(1001, "tester", "Thorgrim"));
        var existing = await Options(1001);   // the player has a hero now
        var refused = await Options(1002);    // not on the allowlist

        EngagementTestKit.AssertShapes(fixture, ("options", options), ("existing", existing), ("refused", refused));
        var names = options.GetProperty("names").EnumerateArray().ToList();
        Assert.Equal(EngagementService.OfferedNames, fixture.GetProperty("options").GetProperty("names").GetArrayLength()); // the bot is built on the fixture's count
        Assert.Equal(EngagementService.OfferedNames, names.Count);
        Assert.All(names, n => Assert.Equal(System.Text.Json.JsonValueKind.String, n.ValueKind));
        Assert.Equal("Maksim", names[0].GetString());
        Assert.False(existing.GetProperty("created").GetBoolean());
        Assert.Equal("Thorgrim", existing.GetProperty("heroName").GetString());
        Assert.Equal("disabled", refused.GetProperty("reason").GetString());
    }

    [Fact]
    public async Task Name_options_without_usable_data_are_the_503_of_the_other_engagement_endpoints()
    {
        using var w = Build(data: EngagementData.Unavailable("test"));
        var controller = new BotInternalController(w.Contacts, w.Engagement);

        var answer = await controller.NameOptions(new BotNameOptionsRequest(1001, "Максим", null));

        Assert.Equal(503, ((ObjectResult)answer).StatusCode);
        Assert.Equal("engagement_data_unavailable", EngagementTestKit.Answer(answer).GetProperty("error").GetString());
        Assert.IsType<BadRequestObjectResult>(await controller.NameOptions(new BotNameOptionsRequest(0, null, null)));
    }

    [Fact]
    public async Task The_create_hero_refusals_for_a_chosen_name_have_the_keys_and_value_types_of_the_bots_fixture()
    {
        var fixture = EngagementTestKit.Fixture("create-hero.sample.json");
        using var w = Build();
        Prey(w, 600, 600);
        await TakeAsync(w, "Thorgrim");
        var controller = new BotInternalController(w.Contacts, w.Engagement);
        async Task<System.Text.Json.JsonElement> Answer(string name) =>
            EngagementTestKit.Answer(await controller.CreateHero(new BotCreateHeroRequest(1001, "tester", name)));

        var nameTaken = await Answer("thorgrim");
        var nameInvalid = await Answer("no good");

        EngagementTestKit.AssertShapes(fixture, ("nameTaken", nameTaken), ("nameInvalid", nameInvalid));
        Assert.Equal("name_taken", nameTaken.GetProperty("reason").GetString());
        Assert.Equal("name_invalid", nameInvalid.GetProperty("reason").GetString());
    }

    // --- the away messages with a real orphan -------------------------------------------------------------------------

    /// <summary>A world with easy prey (one hit each), a short away-kills save interval and a send window that never closes; the hero is made by "create for me" and has killed at least two.</summary>
    private static async Task<(World World, Character Hero, EngagementData Data)> WorldWithAFightingOrphanAsync()
    {
        var data = EngagementTestKit.AlwaysOpen(storyMinKills: 2);
        var w = Build(data: data, orphan: new OrphanConfig { AwayFlushMs = 1000 }, combat: new CombatConfig { MinDamage = 10, MaxDamage = 10 });
        for (int i = 0; i < 2; i++) // two and no more: nothing is left to kill (and to count) once they are down
            Spawn(w.Bundle, Mob(Map, 300 + i, hp: 10), P(600 + 40 * i, 600));
        await w.Contacts.MarkStartedAsync(1001, "tester", T0.AddHours(-4));
        await w.Engagement.CreateHeroAsync(1001, "tester", null, T0);
        var hero = await HeroOfAsync(w, 1001);
        var player = w.Bundle.Entities.GetPlayer(hero.Id)!;
        Assert.True(RunUntil(w.Bundle, () => player.Away!.Kills >= 2, 1500), "the orphan never killed two animals");
        Assert.True(RunUntil(w.Bundle, () => player.AwayFlushId == null, 200), "the kills were never due to be saved"); // the waiting save has run
        Assert.True(await EngagementTestKit.Eventually(() => HeroOfAsync(w, 1001).Result.AwayKills == player.Away!.Kills), "the kills were never saved");
        return (w, await HeroOfAsync(w, 1001), data);
    }

    [Fact]
    public async Task A_real_orphan_that_is_still_fighting_gets_a_story_with_the_live_texts_and_the_numbers_of_its_saved_log()
    {
        var (w, hero, _) = await WorldWithAFightingOrphanAsync();
        using var _w = w;
        var asked = DateTimeOffset.UtcNow.AddHours(21); // the log is stamped with the wall clock; 21 hours later the story is due

        var batch = await w.Engagement.GetDueAsync(20, asked);

        var message = Assert.Single(batch!.Messages);
        Assert.Equal((1001L, EngagementPolicy.Story, EngagementPolicy.LiveTextsGroup), (message.TelegramId, message.Kind, message.Group));
        Assert.Equal(new[] { "enter" }, message.Buttons);
        Assert.Equal(hero.Name, message.Slots["hero"]);
        Assert.Equal((object)hero.AwayKills, message.Slots["kills"]);     // the saved count, the one in the log
        Assert.True(hero.AwayKills >= 2);
        Assert.Equal((object)hero.Level, message.Slots["level"]);
        Assert.Equal((object)21, message.Slots["hours"]);
        Assert.Equal(new[] { "hero", "hours", "kills", "level" }, message.Slots.Keys.OrderBy(k => k, StringComparer.Ordinal));
        Assert.Empty((await w.Engagement.GetDueAsync(20, asked.AddHours(30)))!.Messages); // one story per period (and the cap)
    }

    [Fact]
    public async Task After_a_restart_the_same_hero_gets_the_idle_texts_from_the_log_that_survived()
    {
        var (w, hero, data) = await WorldWithAFightingOrphanAsync();
        using var _w = w;

        // A new process: the same database, no actors in the world (orphans are not restored).
        using var restarted = TestServices.Build(provider: w.Provider);
        var engagement = EngagementTestKit.Engagement(w.Provider, restarted, new EngagementOptions { Mode = EngagementMode.On, HeroZone = Zone }, data: data);
        Assert.Null(restarted.Entities.GetPlayer(hero.Id));

        var message = Assert.Single((await engagement.GetDueAsync(20, DateTimeOffset.UtcNow.AddHours(21)))!.Messages);

        Assert.Equal((EngagementPolicy.Story, EngagementPolicy.IdleTextsGroup), (message.Kind, message.Group));
        Assert.Equal((object)hero.AwayKills, message.Slots["kills"]);
    }

    [Fact]
    public async Task A_real_orphan_that_dies_gets_the_killed_message_at_once()
    {
        var (w, hero, _) = await WorldWithAFightingOrphanAsync();
        using var _w = w;
        var player = w.Bundle.Entities.GetPlayer(hero.Id)!;
        var tough = Prey(w, 700, 700);

        CombatController.ApplyDamage(w.Bundle.Events, player, tough, 1000); // lethal: the driver stops with "died"
        Ticks(w.Bundle, 1);
        Assert.True(await EngagementTestKit.Eventually(() => HeroOfAsync(w, 1001).Result.AwayStopReason == "died"), "the stop was never saved");

        var message = Assert.Single((await w.Engagement.GetDueAsync(20, DateTimeOffset.UtcNow))!.Messages);

        Assert.Equal((EngagementPolicy.Killed, EngagementPolicy.TextsGroup), (message.Kind, message.Group));
        Assert.Equal(hero.Name, message.Slots["hero"]);
        Assert.Single(message.Slots);
        Assert.Equal(new[] { "enter" }, message.Buttons);
    }
}
