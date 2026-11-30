using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Extensions.Configuration;
using Xunit;

/// <summary>
/// The contracts between the server and the files the other pieces own: the designer's data files (<see cref="EngagementData"/> must read exactly what is committed and accept every
/// number the designer's validator accepts, every name those files can make must be a name the server accepts, and what the server fills into a message must be what
/// <c>messages.json</c> lets that message's texts use) and the bot's fixtures (the JSON the stats and due endpoints write must have the keys the bot reads).
/// </summary>
public class EngagementContractTests
{
    private static EngagementData Committed() => EngagementData.Load(null, AppContext.BaseDirectory);

    // --- the data files -------------------------------------------------------------------------------------------

    [Fact]
    public void The_committed_data_files_load_from_the_development_folder()
    {
        var data = Committed();

        Assert.True(data.Available, data.Problem);
        Assert.Null(data.Problem);
        Assert.InRange(data.Rules!.SendWindow.FromHour, 0, 23);
        Assert.True(data.Rules.SendWindow.ToHour > data.Rules.SendWindow.FromHour);
        Assert.True(data.Rules.NudgeAfterHours > 0);
        Assert.True(data.Rules.DailyCapHours >= data.Rules.ReactionWindowHours);
        Assert.NotEmpty(data.Names!.Stems);
        Assert.NotEmpty(data.Names.Endings);

        // The default lookup lands on the repository's shared/bot/engagement: the data files live there, nowhere else.
        var shared = EngagementData.Load(Path.GetDirectoryName(EngagementTestKit.RepoFile(Path.Combine("shared", "bot", "engagement", EngagementData.RulesFile)))!, AppContext.BaseDirectory);
        Assert.Equal(shared.Rules, data.Rules);
    }

    [Fact]
    public void Every_stem_and_ending_of_the_committed_names_makes_a_name_the_server_accepts_that_is_not_stoplisted()
    {
        var names = Committed().Names!;

        var bad = new List<string>();
        foreach (var stem in names.Stems)
        {
            foreach (var ending in names.Endings)
            {
                var name = stem + ending;
                if (!CharacterService.IsValidName(name)) bad.Add($"{name}: not a valid character name");
                else if (!HeroNameGenerator.IsAcceptable(name, names)) bad.Add($"{name}: stoplisted or outside {names.MinLength}..{names.MaxLength} letters");
                else if (!CharacterService.IsValidName(name + new string('9', names.TailDigits))) bad.Add($"{name}: no room for the {names.TailDigits}-digit tail");
            }
        }
        Assert.True(bad.Count == 0, string.Join("; ", bad));
    }

    [Fact]
    public void The_generator_only_offers_names_the_server_accepts_for_the_committed_data()
    {
        var names = Committed().Names!;

        for (int seed = 0; seed < 200; seed++)
            Assert.All(HeroNameGenerator.Candidates(names, new Random(seed)), n => Assert.True(CharacterService.IsValidName(n) && !HeroNameGenerator.IsStoplisted(n, names), n));
    }

    [Fact]
    public void An_explicit_folder_wins_over_the_development_search()
    {
        var dir = Directory.CreateTempSubdirectory("webrpg_engagement_data_").FullName;
        try
        {
            File.WriteAllText(Path.Combine(dir, EngagementData.RulesFile), EngagementTestKit.RulesJson);
            File.WriteAllText(Path.Combine(dir, EngagementData.NamesFile), EngagementTestKit.NamesJson);

            var data = EngagementData.Load(dir, startDirectory: Path.GetTempPath());

            Assert.True(data.Available, data.Problem);
            Assert.Equal(3, data.Names!.Stems.Count);
            Assert.Equal(3.0, data.Rules!.NudgeAfterHours);
        }
        finally { Directory.Delete(dir, recursive: true); }
    }

    [Fact]
    public void A_missing_folder_or_file_is_unavailable_with_a_reason_and_never_throws()
    {
        var empty = Directory.CreateTempSubdirectory("webrpg_engagement_empty_").FullName;
        try
        {
            var noFiles = EngagementData.Load(empty, startDirectory: empty);
            Assert.False(noFiles.Available);
            Assert.Null(noFiles.Rules);
            Assert.Contains(EngagementData.RulesFile, noFiles.Problem);

            var notFound = EngagementData.Load(null, startDirectory: empty); // nothing named shared/bot/engagement above a temp folder
            Assert.False(notFound.Available);
            Assert.Contains("Engagement:DataPath", notFound.Problem);
        }
        finally { Directory.Delete(empty, recursive: true); }
    }

    [Theory]
    [InlineData("\"toHour\": 21", "\"toHour\": 9", "toHour")]                  // the window closes before it opens
    [InlineData("\"afterHours\": 3", "\"afterHours\": 0", "afterHours")]       // below the minimum
    [InlineData("\"quietAfter\": 3", "\"quietAfter\": 3.5", "quietAfter")]     // not a whole number
    [InlineData("\"windowHours\": 6", "\"windowHours\": \"six\"", "windowHours")] // not a number
    [InlineData("\"dailyCapHours\": 24,", "", "dailyCapHours")]                // missing
    [InlineData("\"utcOffsetMinutes\": 180", "\"utcOffsetMinutes\": 900", "utcOffsetMinutes")]
    [InlineData("\"minAwayHours\": 20", "\"minAwayHours\": 0", "minAwayHours")]
    [InlineData("\"minKills\": 20", "\"minKills\": 2.5", "minKills")]
    [InlineData("\"dropAfterHours\": 14", "\"dropAfterHours\": 500", "dropAfterHours")]
    [InlineData("\"events\": { \"dropAfterHours\": 14 }", "\"banner\": {}", "events")]                // the events group is missing
    public void A_bad_rule_makes_the_data_unavailable_and_names_the_key(string was, string becomes, string key)
    {
        Assert.Contains(was, EngagementTestKit.RulesJson);

        var data = EngagementData.Parse(EngagementTestKit.RulesJson.Replace(was, becomes), EngagementTestKit.NamesJson);

        Assert.False(data.Available);
        Assert.Contains(key, data.Problem);
    }

    [Theory]
    [InlineData("\"minLength\": 3", "\"minLength\": 20", "minLength")]
    [InlineData("\"maxAttempts\": 5", "\"maxAttempts\": 0", "maxAttempts")]
    [InlineData("\"stems\": [\"Bael\", \"Kor\", \"Mir\"]", "\"stems\": []", "stems")]
    [InlineData("\"endings\": [\"grim\", \"win\", \"dar\"]", "\"endings\": [\"grim\", 7]", "endings")]
    [InlineData("\"tailDigits\": 2", "\"tailDigits\": 9", "tailDigits")]
    [InlineData("\"variantEndings\": [\"or\", \"ian\", \"ar\", \"eth\", \"us\"], ", "", "variantEndings")]         // missing
    [InlineData("\"variantEndings\": [\"or\", \"ian\", \"ar\", \"eth\", \"us\"]", "\"variantEndings\": []", "variantEndings")]
    [InlineData("\"variantEndings\": [\"or\", \"ian\", \"ar\", \"eth\", \"us\"]", "\"variantEndings\": [\"or\", 7]", "variantEndings")]
    [InlineData("\"variantEndings\": [\"or\", \"ian\", \"ar\", \"eth\", \"us\"]", "\"variantEndings\": \"or\"", "variantEndings")] // not an array
    [InlineData(", \"stoplistSubstringMinLength\": 5", "", "stoplistSubstringMinLength")]                    // missing
    [InlineData("\"stoplistSubstringMinLength\": 5", "\"stoplistSubstringMinLength\": 1", "stoplistSubstringMinLength")]
    public void A_bad_names_file_makes_the_data_unavailable_and_names_the_key(string was, string becomes, string key)
    {
        Assert.Contains(was, EngagementTestKit.NamesJson);

        var data = EngagementData.Parse(EngagementTestKit.RulesJson, EngagementTestKit.NamesJson.Replace(was, becomes));

        Assert.False(data.Available);
        Assert.Contains(key, data.Problem);
    }

    [Fact]
    public void The_variant_endings_are_read_in_order_and_one_is_enough()
    {
        Assert.Equal(new[] { "or", "ian", "ar", "eth", "us" }, EngagementTestKit.Names.VariantEndings);

        var one = EngagementData.Parse(EngagementTestKit.RulesJson, EngagementTestKit.NamesJson.Replace("[\"or\", \"ian\", \"ar\", \"eth\", \"us\"]", "[\"or\"]"));

        Assert.True(one.Available, one.Problem);
        Assert.Equal(new[] { "or" }, one.Names!.VariantEndings);
    }

    [Fact]
    public void Text_that_is_not_json_makes_the_data_unavailable()
    {
        Assert.False(EngagementData.Parse("{ not json", EngagementTestKit.NamesJson).Available);
        Assert.False(EngagementData.Parse(EngagementTestKit.RulesJson, "[]").Available);
    }

    // --- the ranges of the designer's validator -------------------------------------------------------------------

    /// <summary>
    /// Every number of the two data files that the server range-checks, with the lowest and highest value accepted, as <c>tools/telegram-bot/engagementData.mjs</c> states them
    /// (RULE_SHAPE for the rules, the <c>intField</c> calls for the names). A file that passes that validator must load here, so <see cref="EngagementData"/> accepts exactly these;
    /// <see cref="Ranges_are_the_ones_the_designers_validator_states"/> fails when the validator's numbers move, and this table and <see cref="EngagementData"/> then follow.
    /// </summary>
    private static readonly (string File, string Path, double Min, double Max, bool Whole)[] Ranges =
    {
        ("rules", "sendWindow.fromHour", 0, 23, true),
        ("rules", "sendWindow.toHour", 1, 24, true),
        ("rules", "sendWindow.utcOffsetMinutes", -720, 840, true),
        ("rules", "nudge.afterHours", 0.5, 168, false),
        ("rules", "dailyCapHours", 1, 168, false),
        ("rules", "reaction.windowHours", 1, 72, false),
        ("rules", "ignored.backoffHours", 1, 720, false),
        ("rules", "ignored.quietAfter", 1, 10, true),
        ("rules", "story.minAwayHours", 1, 168, false),
        ("rules", "story.minKills", 1, 1000, true),
        ("rules", "events.dropAfterHours", 1, 72, false),
        ("names", "minLength", 3, 16, true),
        ("names", "maxLength", 3, 16, true),
        ("names", "maxAttempts", 1, 20, true),
        ("names", "tailDigits", 1, 4, true),
        ("names", "stoplistSubstringMinLength", 3, 16, true),
    };

    public static IEnumerable<object[]> RangeRows() => Ranges.Select(r => new object[] { r.File, r.Path, r.Min, r.Max, r.Whole });

    /// <summary>The test data with one number changed (<paramref name="path"/> is dotted, <c>story.minKills</c>); the send window is kept non-empty whichever of its ends is tested.</summary>
    private static EngagementData WithNumber(string file, string path, double value)
    {
        var rules = JsonNode.Parse(EngagementTestKit.RulesJson)!;
        var names = JsonNode.Parse(EngagementTestKit.NamesJson)!;
        var root = file == "rules" ? rules : names;
        void Set(string at, double number)
        {
            var parts = at.Split('.');
            var node = root;
            foreach (var part in parts[..^1])
                node = node[part]!;
            node[parts[^1]] = JsonValue.Create(number);
        }
        Set(path, value);
        if (path == "sendWindow.fromHour") Set("sendWindow.toHour", 24);
        if (path == "sendWindow.toHour") Set("sendWindow.fromHour", 0);
        return EngagementData.Parse(rules.ToJsonString(), names.ToJsonString());
    }

    [Theory]
    [MemberData(nameof(RangeRows))]
    public void The_lowest_and_highest_accepted_number_of_a_range_load_and_one_step_outside_does_not(string file, string path, double min, double max, bool whole)
    {
        var step = whole ? 1 : 0.5;
        var key = path[(path.LastIndexOf('.') + 1)..];

        var lowest = WithNumber(file, path, min);
        var highest = WithNumber(file, path, max);
        Assert.True(lowest.Available, $"{path} = {min}: {lowest.Problem}");
        Assert.True(highest.Available, $"{path} = {max}: {highest.Problem}");

        var below = WithNumber(file, path, min - step);
        var above = WithNumber(file, path, max + step);
        Assert.False(below.Available, $"{path} = {min - step} was accepted");
        Assert.False(above.Available, $"{path} = {max + step} was accepted");
        Assert.Contains(key, below.Problem);
        Assert.Contains(key, above.Problem);
    }

    [Fact]
    public void Ranges_are_the_ones_the_designers_validator_states()
    {
        var js = File.ReadAllText(EngagementTestKit.RepoFile(Path.Combine("tools", "telegram-bot", "engagementData.mjs")));
        var ruleShape = js[js.IndexOf("const RULE_SHAPE", StringComparison.Ordinal)..];
        ruleShape = ruleShape[..ruleShape.IndexOf("};", StringComparison.Ordinal)];

        foreach (var (file, path, min, max, _) in Ranges)
        {
            var key = path[(path.LastIndexOf('.') + 1)..];
            var found = file == "rules"
                ? Regex.Match(ruleShape, $@"\b{key}:\s*\{{[^{{}}]*?\bmin:\s*(-?[\d.]+),\s*max:\s*(-?[\d.]+)\s*\}}")
                : Regex.Match(js, $@"intField\('{key}',\s*(-?[\d.]+),\s*(-?[\d.]+)");
            Assert.True(found.Success, $"engagementData.mjs no longer states a range for {path} in the form this test reads");
            Assert.Equal((min, max), (double.Parse(found.Groups[1].Value, CultureInfo.InvariantCulture), double.Parse(found.Groups[2].Value, CultureInfo.InvariantCulture)));
        }
    }

    // --- the game's name rule ------------------------------------------------------------------------------------

    /// <summary>The validator's copy of the game's name rule, as the regex of the line <c>const SERVER_NAME_RE = /.../;</c> in <c>engagementData.mjs</c> (the designer keeps that exact line).</summary>
    private static Regex ValidatorsNameRule()
    {
        var js = File.ReadAllText(EngagementTestKit.RepoFile(Path.Combine("tools", "telegram-bot", "engagementData.mjs")));
        var line = Regex.Match(js, @"^const SERVER_NAME_RE = /(.+)/;\s*$", RegexOptions.Multiline);
        Assert.True(line.Success, "engagementData.mjs no longer has the line `const SERVER_NAME_RE = /.../;` in the form this test reads");
        return new Regex(line.Groups[1].Value);
    }

    [Fact]
    public void The_validators_name_rule_says_what_the_games_name_rule_says()
    {
        var rule = ValidatorsNameRule();
        var samples = new[]
        {
            "", "a", "ab", "abc", new string('a', 16), new string('a', 17), "Abc123", "0123456789", "a_b", "___", "ab cd", " abc", "abc ", "ab-cd", "ab!c", "Абвг", "abé", "日本語",
        };

        foreach (var sample in samples)
            Assert.True(rule.IsMatch(sample) == CharacterService.IsValidName(sample), $"'{sample}': the validator says {rule.IsMatch(sample)}, the game says {CharacterService.IsValidName(sample)}");

        // The samples are not all alike: the bounds themselves are told apart.
        Assert.False(CharacterService.IsValidName("ab"));
        Assert.True(CharacterService.IsValidName("abc"));
        Assert.True(CharacterService.IsValidName(new string('a', 16)));
        Assert.False(CharacterService.IsValidName(new string('a', 17)));
    }

    [Fact]
    public void The_generators_length_limits_are_accepted_from_exactly_the_games_shortest_to_its_longest_name()
    {
        var bounds = Regex.Match(ValidatorsNameRule().ToString(), @"\{(\d+),(\d+)\}");
        Assert.True(bounds.Success, "the name rule has no {min,max} quantifier");
        int shortest = int.Parse(bounds.Groups[1].Value), longest = int.Parse(bounds.Groups[2].Value);

        Assert.True(WithNumber("names", "minLength", shortest).Available);
        Assert.False(WithNumber("names", "minLength", shortest - 1).Available);
        Assert.True(WithNumber("names", "maxLength", longest).Available);
        Assert.False(WithNumber("names", "maxLength", longest + 1).Available);
    }

    [Theory]
    [InlineData("Марта", "Marta")]
    [InlineData("Tobin", "Tobin")]
    public void With_the_committed_stoplist_a_first_name_that_is_an_NPC_word_still_gets_changes_of_its_own(string firstName, string npcWord)
    {
        var names = Committed().Names!;

        var candidates = HeroNameGenerator.OwnNameCandidates(firstName, null, names).ToList();

        Assert.NotEmpty(candidates);
        Assert.All(candidates, n => Assert.StartsWith(npcWord, n));
        // The word itself is offered only when it is not an NPC's name.
        Assert.Equal(!names.Stoplist.Contains(npcWord.ToLowerInvariant()), candidates.Contains(npcWord, StringComparer.OrdinalIgnoreCase));
    }

    // --- messages.json: what a message may say -------------------------------------------------------------------

    private static AwayCase SampleAway(bool fighting, string? stopReason) =>
        new("Thorgrim", 8, new AwayLog(EngagementTestKit.NoonUtc.AddHours(-22), 3, 31, stopReason, stopReason == null ? null : EngagementTestKit.NoonUtc.AddHours(-1), null),
            fighting, 3, new[] { "Whirlwind Slash" }, new HashSet<string>());

    [Theory]
    [InlineData(EngagementPolicy.Nudge)]
    [InlineData(EngagementPolicy.Story)]
    [InlineData(EngagementPolicy.Killed)]
    [InlineData(EngagementPolicy.LevelUp)]
    [InlineData(EngagementPolicy.Stopped)]
    [InlineData(EngagementPolicy.Found)]
    public void What_the_server_fills_in_for_a_kind_and_the_text_list_it_picks_are_the_ones_messages_json_has(string kind)
    {
        var messages = JsonDocument.Parse(File.ReadAllText(EngagementTestKit.RepoFile(Path.Combine("shared", "bot", "engagement", "messages.json")))).RootElement;
        var entry = messages.GetProperty(kind);
        var listed = entry.GetProperty("slots").EnumerateArray().Select(slot => slot.GetString()!).OrderBy(name => name, StringComparer.Ordinal).ToList();
        // A hero fighting now, one that is idle with no recorded stop, and one that stopped: the three states a text list is chosen by.
        var heroes = new AwayCase?[] { SampleAway(true, null), SampleAway(false, null), SampleAway(false, "died") };

        foreach (var away in kind == EngagementPolicy.Nudge ? heroes.Append(null) : heroes)
        {
            var filled = EngagementPolicy.SlotsFor(kind, away, EngagementTestKit.NoonUtc).Keys.OrderBy(name => name, StringComparer.Ordinal).ToList();
            Assert.True(listed.SequenceEqual(filled), $"{kind}: the server fills [{string.Join(", ", filled)}] but messages.json lists [{string.Join(", ", listed)}]");
        }

        Assert.True(entry.TryGetProperty(EngagementPolicy.TextsGroup, out _), $"{kind} has no default '{EngagementPolicy.TextsGroup}' list");
        foreach (var group in heroes.Append(null).Select(away => EngagementPolicy.GroupFor(kind, away)).Distinct())
            Assert.True(entry.TryGetProperty(group, out _), $"{kind}: the server can pick the text list '{group}' but messages.json has none");
    }

    // --- the options ----------------------------------------------------------------------------------------------

    private static IConfiguration Config(params (string Key, string? Value)[] values) =>
        new ConfigurationBuilder().AddInMemoryCollection(values.Select(v => new KeyValuePair<string, string?>(v.Key, v.Value))).Build();

    [Fact]
    public void The_data_path_and_the_hero_zone_come_from_configuration_with_the_nettle_patch_default()
    {
        var defaults = EngagementOptions.From(Config());
        Assert.Null(defaults.DataPath);
        Assert.Equal("Nettle Patch", defaults.HeroZone);

        var set = EngagementOptions.From(Config(("Engagement:DataPath", " /app/engagement-data "), ("Engagement:HeroZone", " Meadow ")));
        Assert.Equal("/app/engagement-data", set.DataPath);
        Assert.Equal("Meadow", set.HeroZone);

        var blank = EngagementOptions.From(Config(("Engagement:DataPath", "  "), ("Engagement:HeroZone", "")));
        Assert.Null(blank.DataPath);
        Assert.Equal("Nettle Patch", blank.HeroZone);
    }

    [Theory]
    [InlineData(null, 2)]
    [InlineData("0", 0)]
    [InlineData(" 3 ", 3)]
    [InlineData("-1", 2)]
    [InlineData("many", 2)]
    public void The_hero_level_allowance_comes_from_configuration_and_a_bad_value_falls_back_to_two(string? text, int expected) =>
        Assert.Equal(expected, EngagementOptions.From(Config(("Engagement:HeroLevelAllowance", text))).HeroLevelAllowance);

    // --- the bot's stats fixture ----------------------------------------------------------------------------------

    [Fact]
    public async Task The_stats_json_has_exactly_the_keys_of_the_bots_fixture()
    {
        var fixture = EngagementTestKit.Fixture("stats.sample.json");
        var provider = BotTestKit.Provider();
        var stats = await BotTestKit.Service(provider).GetStatsAsync(2, BotTestKit.T0);

        var actual = EngagementTestKit.Wire(stats);

        Assert.Equal(EngagementTestKit.Keys(fixture), EngagementTestKit.Keys(actual));
        Assert.Equal(EngagementTestKit.Keys(fixture.GetProperty("now")), EngagementTestKit.Keys(actual.GetProperty("now")));
        Assert.Equal(EngagementTestKit.Keys(fixture.GetProperty("days")[0]), EngagementTestKit.Keys(actual.GetProperty("days")[0]));
    }

    [Fact]
    public async Task The_due_json_of_every_kind_has_the_keys_values_and_buttons_of_the_bots_fixture()
    {
        var fixture = EngagementTestKit.Fixture("due.sample.json");
        var provider = BotTestKit.Provider();
        using var bundle = TestServices.Build(provider: provider);
        var t0 = BotTestKit.T0.UtcDateTime;
        await EngagementTestKit.AddContactAsync(provider, 1, c => c.StartedAtUtc = t0.AddHours(-5));                                                        // nudge
        await EngagementTestKit.AddAwayHeroAsync(provider, 2, h => { EngagementTestKit.Away(h, 22); EngagementTestKit.Stopped(h, "died", 1); });            // killed
        await EngagementTestKit.AddAwayHeroAsync(provider, 3, h => { EngagementTestKit.Away(h, 22); EngagementTestKit.Stopped(h, "timeout", 1); });         // stopped
        await EngagementTestKit.AddAwayHeroAsync(provider, 4, h => { EngagementTestKit.Away(h, 5); h.Level = 6; h.AwayLastLevelUpUtc = t0.AddHours(-1); }); // levelUp
        await EngagementTestKit.AddAwayHeroAsync(provider, 5, h => EngagementTestKit.Away(h, 22, kills: 31));                                               // story
        await EngagementTestKit.AddAwayHeroAsync(provider, 6, h => { EngagementTestKit.Away(h, 22, kills: 31); EngagementTestKit.Stopped(h, "found", 1); });  // found

        var batch = await EngagementTestKit.Engagement(provider, bundle, EngagementTestKit.On()).GetDueAsync(20, BotTestKit.T0);

        var actual = EngagementTestKit.Wire(batch!);
        Assert.Equal(EngagementTestKit.Keys(fixture), EngagementTestKit.Keys(actual));
        Assert.Equal(fixture.GetProperty("pollAfterSeconds").ValueKind, actual.GetProperty("pollAfterSeconds").ValueKind);

        var served = actual.GetProperty("messages").EnumerateArray().ToDictionary(m => m.GetProperty("kind").GetString()!);
        Assert.Equal(new[] { "found", "killed", "levelUp", "nudge", "stopped", "story" }, served.Keys.OrderBy(k => k, StringComparer.Ordinal));

        // The fixture's messages together hold every key a message may have; each served message has exactly those, written in the fixture's order.
        var messageKeys = fixture.GetProperty("messages").EnumerateArray().SelectMany(EngagementTestKit.Keys).Distinct().OrderBy(k => k, StringComparer.Ordinal).ToList();
        var fixtureOrder = fixture.GetProperty("messages")[0].EnumerateObject().Select(p => p.Name).ToList();
        foreach (var (kind, message) in served)
        {
            Assert.True(messageKeys.SequenceEqual(EngagementTestKit.Keys(message)), $"{kind}: message keys differ from the fixture's");
            Assert.Equal(fixtureOrder, message.EnumerateObject().Select(p => p.Name));
        }

        // For the kinds the fixture shows: the same slot names and value types, the same buttons. The server no longer offers "mute"; the bot still tolerates it in a list,
        // so a fixture that keeps showing it is not a disagreement.
        foreach (var shown in fixture.GetProperty("messages").EnumerateArray())
        {
            var kind = shown.GetProperty("kind").GetString()!;
            var message = served[kind];
            Assert.Equal(EngagementTestKit.Keys(shown.GetProperty("slots")), EngagementTestKit.Keys(message.GetProperty("slots")));
            foreach (var slot in shown.GetProperty("slots").EnumerateObject())
                Assert.Equal(slot.Value.ValueKind, message.GetProperty("slots").GetProperty(slot.Name).ValueKind);
            Assert.Equal(shown.GetProperty("buttons").EnumerateArray().Select(b => b.GetString()).Where(b => b != "mute"), message.GetProperty("buttons").EnumerateArray().Select(b => b.GetString()));
            Assert.Equal(shown.GetProperty("variant").ValueKind, message.GetProperty("variant").ValueKind);
        }

        // The two event kinds the fixture does not show say only the hero's name.
        foreach (var kind in new[] { "killed", "stopped" })
            Assert.Equal(new[] { "hero" }, EngagementTestKit.Keys(served[kind].GetProperty("slots")));
        // The found message says the hero, the level now and the kills of the log: the same names and number types as a story's.
        var found = served["found"].GetProperty("slots");
        Assert.Equal(new[] { "hero", "kills", "level" }, EngagementTestKit.Keys(found));
        Assert.Equal(JsonValueKind.String, found.GetProperty("hero").ValueKind);
        Assert.Equal(JsonValueKind.Number, found.GetProperty("kills").ValueKind);
        Assert.Equal(JsonValueKind.Number, found.GetProperty("level").ValueKind);
        // Buttons: "create" only for a nudge, "enter" always, "mute" never (the mute endpoint stays for the buttons of old messages).
        foreach (var (kind, message) in served)
            Assert.Equal(kind == "nudge" ? new[] { "create", "enter" } : new[] { "enter" }, message.GetProperty("buttons").EnumerateArray().Select(b => b.GetString()));
        Assert.All(served.Values, m => Assert.Contains(m.GetProperty("group").GetString(), new[] { "texts", "liveTexts", "idleTexts" }));
    }
}
