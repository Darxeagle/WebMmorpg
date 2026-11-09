using System;
using System.Linq;
using System.Text.Json.Nodes;
using Xunit;

/// <summary>
/// The names a player is offered when they pick their hero's name, as pure functions of a Telegram name and the designer's lists: the Latin base of the name
/// (<see cref="NameTransliteration"/>) and the fixed order of its changes (<see cref="HeroNameGenerator.OwnNameCandidates"/>). Whether a name is free and what the bot is told
/// is <see cref="EngagementService"/>'s, tested with the world in <c>EngagementHeroTests</c>.
/// </summary>
public class EngagementNameTests
{
    private static HeroNameRules Names => EngagementTestKit.Names;

    // --- the Latin base ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("Максим", "Maksim")]
    [InlineData("Юлия", "Yuliya")]
    [InlineData("Щука", "Shchuka")]
    [InlineData("Жанна", "Zhanna")]
    [InlineData("Артём", "Artyom")]
    [InlineData("Ёлка", "Yolka")]
    [InlineData("Илья", "Ilya")]                // the soft sign is dropped
    [InlineData("Дмитрий", "Dmitriy")]
    [InlineData("Подъезд", "Podezd")]           // so is the hard sign
    [InlineData("Олексій", "Oleksiy")]          // Ukrainian
    [InlineData("Їжак", "Yizhak")]
    [InlineData("Євген", "Yevgen")]
    [InlineData("Ґанна", "Ganna")]
    [InlineData("Андрей", "Andrey")]      // a "й" sent as "и" and a combining breve
    [InlineData("maksim", "Maksim")]            // the first letter is made a capital
    [InlineData("José", "Jose")]                // diacritics are dropped
    [InlineData("Ångström", "Angstrom")]
    [InlineData("Zoë", "Zoe")]
    [InlineData("Max-Power", "MaxPower")]       // anything outside the game's alphabet is removed
    [InlineData("_Max_", "Max")]                // no underscore at either end
    [InlineData("Иван Петров", "Ivan")]         // the first word only
    [InlineData("🔥 Alex", "Alex")]             // a word with no letter is skipped
    [InlineData("123 Bob", "Bob")]
    public void A_first_name_becomes_a_Latin_base_in_the_games_alphabet(string firstName, string expected)
    {
        Assert.Equal(expected, NameTransliteration.BaseName(firstName, "username_ignored"));
    }

    [Theory]
    [InlineData("🔥🔥", "fire_lord", "Fire_lord")]  // nothing usable in the first name: the username
    [InlineData("日本語", "maks", "Maks")]
    [InlineData(null, "maks", "Maks")]
    [InlineData("  ", "maks", "Maks")]
    [InlineData("🔥🔥", "12345", null)]             // nothing usable anywhere
    [InlineData("日本語", null, null)]
    [InlineData(null, null, null)]
    [InlineData("", "", null)]
    public void An_unusable_first_name_falls_back_to_the_username_and_then_to_nothing(string? firstName, string? username, string? expected)
    {
        Assert.Equal(expected, NameTransliteration.BaseName(firstName, username));
    }

    [Fact]
    public void Every_base_starts_with_a_capital_and_stays_in_the_games_alphabet()
    {
        foreach (var name in new[] { "Максим", "Ёлка", "Щука", "Мария-Анна", "O'Brien", "Zoë", "Ünal", "Ʒ x", "a" })
            Assert.Matches("^[A-Z]([A-Za-z0-9_]*[A-Za-z0-9])?$", NameTransliteration.BaseName(name, null));
    }

    // --- the order of the changes ------------------------------------------------------------------------------------

    [Fact]
    public void The_order_is_the_name_then_its_endings_from_a_start_the_name_picks_then_the_digit_tails()
    {
        // Pinned: the start comes from a hash of the text (FNV-1a), never string.GetHashCode (random per process), so a bot restart shows the same names.
        // "Ivan": hash % 5 = 3, so the five endings start at the fourth; the tails are (hash + 7 i) % 100.
        var candidates = HeroNameGenerator.OwnNameCandidates("Иван", null, Names).ToList();

        Assert.Equal(new[] { "Ivan", "Ivaneth", "Ivanus", "Ivanor", "Ivanian", "Ivanar", "Ivan13", "Ivan20", "Ivan27", "Ivan34", "Ivan41" }, candidates);
        Assert.Equal(new[] { "Maksim", "Maksimor", "Maksimian", "Maksimar", "Maksimeth", "Maksimus", "Maksim15", "Maksim22", "Maksim29", "Maksim36", "Maksim43" },
            HeroNameGenerator.OwnNameCandidates("Максим", null, Names));
    }

    [Fact]
    public void The_same_name_gives_the_same_candidates_every_time()
    {
        var first = HeroNameGenerator.OwnNameCandidates("Максим", "maks", Names).ToList();
        var second = HeroNameGenerator.OwnNameCandidates("Максим", "maks", Names).ToList();

        Assert.Equal(first, second);
    }

    [Fact]
    public void Every_candidate_is_acceptable_and_none_repeats_in_any_letter_case()
    {
        foreach (var (first, user) in new (string?, string?)[] { ("Максим", null), ("Ed", null), ("Konstantinopolsky", null), (null, "fire_lord"), ("Rat", null), ("A", null) })
        {
            var candidates = HeroNameGenerator.OwnNameCandidates(first, user, Names).ToList();

            Assert.NotEmpty(candidates);
            Assert.All(candidates, n => Assert.True(HeroNameGenerator.IsAcceptable(n, Names), n));
            Assert.Equal(candidates.Count, candidates.Select(n => n.ToLowerInvariant()).Distinct().Count());
        }
    }

    [Fact]
    public void A_name_that_is_too_short_is_changed_into_a_valid_one()
    {
        var candidates = HeroNameGenerator.OwnNameCandidates("Ed", null, Names).ToList();

        Assert.DoesNotContain("Ed", candidates);
        Assert.Equal(new[] { "Edeth", "Edus", "Edor", "Edian", "Edar" }, candidates.Take(5)); // the base is below the minimum: its changes come first
        Assert.All(candidates, n => Assert.InRange(n.Length, Names.MinLength, Names.MaxLength));
    }

    [Theory]
    [InlineData("Rat", "rat")]       // shorter than the substring minimum
    [InlineData("Goblin", "goblin")] // at least the substring minimum
    public void A_stoplisted_own_name_is_not_offered_itself_but_its_changes_are(string name, string stoplisted)
    {
        var rules = EngagementTestKit.WithNames(n => n["stoplist"] = new JsonArray("wolf", stoplisted)).Names!;

        var candidates = HeroNameGenerator.OwnNameCandidates(name, null, rules).ToList();

        Assert.DoesNotContain(name, candidates);
        Assert.Contains(candidates, n => n.StartsWith(name) && n.Length > name.Length);
    }

    [Theory]
    [InlineData("Марта", "Marta")]
    [InlineData("Tobin", "Tobin")]
    public void A_first_name_that_is_an_NPC_word_still_gets_its_own_changes(string firstName, string npcWord)
    {
        var rules = EngagementTestKit.WithNames(n => n["stoplist"] = new JsonArray("rat", "marta", "tobin")).Names!;

        var candidates = HeroNameGenerator.OwnNameCandidates(firstName, null, rules).ToList();

        Assert.NotEmpty(candidates);
        Assert.DoesNotContain(npcWord, candidates, StringComparer.OrdinalIgnoreCase);
        Assert.All(candidates, n => Assert.StartsWith(npcWord, n));
    }

    [Fact]
    public void A_heroic_name_that_embeds_a_stoplisted_word_is_still_refused()
    {
        var rules = EngagementTestKit.WithNames(n =>
        {
            n["stems"] = new JsonArray("Bael", "Marta");
            n["endings"] = new JsonArray("grim");
            n["stoplist"] = new JsonArray("marta");
        }).Names!;

        for (int seed = 0; seed < 50; seed++)
        {
            var candidates = HeroNameGenerator.Candidates(rules, new Random(seed)).ToList();

            Assert.NotEmpty(candidates);
            Assert.All(candidates, c => Assert.DoesNotContain("marta", c.ToLowerInvariant()));
        }
        Assert.True(HeroNameGenerator.IsStoplisted("Martagrim", rules));
        Assert.False(HeroNameGenerator.IsStoplisted("Martagrim", rules, wholeNameOnly: true)); // the rule for a player's own name
        Assert.True(HeroNameGenerator.IsStoplisted("Marta", rules, wholeNameOnly: true));
    }

    [Fact]
    public void A_long_name_is_cut_so_that_the_whole_stays_within_the_maximum()
    {
        var candidates = HeroNameGenerator.OwnNameCandidates("Konstantinopolsky", null, Names).ToList();

        Assert.Equal("Konstantinopolsk", candidates[0]); // 16 letters
        Assert.Equal(new[] { "Konstantinopolus", "Konstantinopolor", "Konstantinopoian", "Konstantinopolar", "Konstantinopoeth" }, candidates.Skip(1).Take(5)); // the base is cut by the ending's length
        Assert.All(candidates, n => Assert.InRange(n.Length, Names.MinLength, Names.MaxLength));
    }

    [Fact]
    public void A_cut_never_leaves_an_underscore_before_the_ending()
    {
        var candidates = HeroNameGenerator.OwnNameCandidates(null, "Abcdefghijklm_opq", Names).ToList();

        Assert.Contains("Abcdefghijklmor", candidates);  // the base cut to 14 letters ends in "_": trimmed, then "or"
        Assert.DoesNotContain("Abcdefghijklm_or", candidates);
    }

    [Fact]
    public void Endings_that_differ_only_in_letter_case_make_one_candidate()
    {
        var rules = EngagementTestKit.WithNames(n => n["variantEndings"] = new JsonArray("or", "OR", "Or")).Names!;

        var candidates = HeroNameGenerator.OwnNameCandidates("Максим", null, rules).ToList();

        Assert.Single(candidates, n => n.StartsWith("Maksim", StringComparison.Ordinal) && n.EndsWith("or", StringComparison.OrdinalIgnoreCase) && n.Length == 8);
    }

    [Fact]
    public void A_player_with_no_usable_name_has_no_own_candidates()
    {
        Assert.Empty(HeroNameGenerator.OwnNameCandidates("🔥", null, Names));
        Assert.Empty(HeroNameGenerator.OwnNameCandidates(null, null, Names));
        Assert.Empty(HeroNameGenerator.OwnNameCandidates("日本語", "99", Names));
    }

    [Fact]
    public void The_last_resort_tails_are_as_long_as_the_data_says_and_never_repeat()
    {
        var tails = HeroNameGenerator.OwnNameCandidates("Максим", null, Names).Where(n => n.Any(char.IsDigit)).ToList();

        Assert.Equal(Names.MaxAttempts, tails.Count);
        Assert.All(tails, n => Assert.Matches($"^Maksim[0-9]{{{Names.TailDigits}}}$", n));

        var threeDigits = EngagementTestKit.WithNames(n => n["tailDigits"] = 3).Names!;
        Assert.All(HeroNameGenerator.OwnNameCandidates("Максим", null, threeDigits).Where(n => n.Any(char.IsDigit)), n => Assert.Matches("^Maksim[0-9]{3}$", n));
    }
}
