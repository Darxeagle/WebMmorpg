/// <summary>
/// Makes the names offered to "create for me" players from <c>names.json</c>: heroic ones, a stem plus an ending ("Bael" + "grim"), and changes of the player's own name
/// (<see cref="OwnNameCandidates"/>, "Maksim" + "or"). It only proposes names; whether one is already
/// taken is the caller's question (the database decides), so the same list of candidates works for a test with a seeded <see cref="Random"/>. Every name goes through
/// <see cref="CharacterService.IsValidName"/>, the one rule for character names, and is never on the stoplist (a heroic name: no stoplisted word inside it either; a change of the
/// player's own name: only the whole name, since a first name that is itself an NPC word would otherwise lose every one of its changes).
/// </summary>
public static class HeroNameGenerator
{
    /// <summary>The names to try, in order: up to <see cref="HeroNameRules.MaxAttempts"/> stem + ending names, then one more with <see cref="HeroNameRules.TailDigits"/> random digits appended (the last resort when the plain ones clash).</summary>
    public static IEnumerable<string> Candidates(HeroNameRules rules, Random rng)
    {
        int offered = 0;
        for (int draw = 0; offered < rules.MaxAttempts && draw < rules.MaxAttempts * 10; draw++)
        {
            var name = Combine(rules, rng);
            if (!IsAcceptable(name, rules)) continue;
            offered++;
            yield return name;
        }

        for (int draw = 0; draw < rules.MaxAttempts * 10; draw++)
        {
            var baseName = Combine(rules, rng);
            if (!IsAcceptable(baseName, rules)) continue;
            var tailed = baseName + Tail(rng.Next(), rules);
            if (IsAcceptable(tailed, rules))
                yield return tailed;
            yield break;
        }
    }

    /// <summary>The tails of one name step by this much, so they never repeat within <see cref="HeroNameRules.MaxAttempts"/> tries and two players with one name do not get consecutive numbers (coprime with 10).</summary>
    private const int TailStride = 7;

    /// <summary>
    /// The names built from the player's own Telegram name (<see cref="NameTransliteration.BaseName"/>), in a fixed order that depends on the name alone (a new ask shows the same
    /// names while they are free): the base, the base plus each of <see cref="HeroNameRules.VariantEndings"/> starting at an ending the base picks, then the base plus
    /// <see cref="HeroNameRules.TailDigits"/> digits, <see cref="HeroNameRules.MaxAttempts"/> times. The base is cut where the whole name would be longer than the data's maximum.
    /// Every one is <see cref="IsAcceptable"/> with the stoplist applied to the whole name only, none repeats (in any letter case); empty when the player has no usable name.
    /// Whether one is free is the caller's question.
    /// </summary>
    public static IEnumerable<string> OwnNameCandidates(string? firstName, string? username, HeroNameRules rules)
    {
        var baseName = NameTransliteration.BaseName(firstName, username);
        if (baseName == null)
            yield break;

        var offered = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in OwnVariants(baseName, rules))
        {
            if (IsAcceptable(name, rules, wholeNameOnly: true) && offered.Add(name))
                yield return name;
        }
    }

    private static IEnumerable<string> OwnVariants(string baseName, HeroNameRules rules)
    {
        // A hash of the text, never string.GetHashCode (random per process: a bot restart would change the names).
        uint hash = unchecked(baseName.Aggregate(2166136261u, (h, c) => (h ^ c) * 16777619u));

        yield return Fit(baseName, "", rules);

        var endings = rules.VariantEndings;
        for (int i = 0; i < endings.Count; i++)
            yield return Fit(baseName, endings[(int)((hash + i) % (uint)endings.Count)], rules);

        for (int i = 0; i < rules.MaxAttempts; i++)
            yield return Fit(baseName, Tail(hash + (long)i * TailStride, rules), rules);
    }

    /// <summary>The last-resort number: <paramref name="value"/> (any non-negative number, taken modulo what <see cref="HeroNameRules.TailDigits"/> digits hold) written with exactly that many digits.</summary>
    private static string Tail(long value, HeroNameRules rules) =>
        (value % (long)Math.Pow(10, rules.TailDigits)).ToString().PadLeft(rules.TailDigits, '0');

    /// <summary>The base with <paramref name="suffix"/>, the base cut so that the whole stays within the data's maximum length.</summary>
    private static string Fit(string baseName, string suffix, HeroNameRules rules) =>
        baseName[..Math.Min(baseName.Length, Math.Max(0, rules.MaxLength - suffix.Length))].TrimEnd('_') + suffix;

    /// <summary>Valid as a character name, inside the data's length limits and not on the stoplist (<paramref name="wholeNameOnly"/>: see <see cref="IsStoplisted"/>).</summary>
    public static bool IsAcceptable(string name, HeroNameRules rules, bool wholeNameOnly = false) =>
        CharacterService.IsValidName(name) && name.Length >= rules.MinLength && name.Length <= rules.MaxLength && !IsStoplisted(name, rules, wholeNameOnly);

    /// <summary>
    /// The whole name is a stoplisted word, or (unless <paramref name="wholeNameOnly"/>) it contains a stoplisted word of <see cref="HeroNameRules.StoplistSubstringMinLength"/> letters or more.
    /// </summary>
    public static bool IsStoplisted(string name, HeroNameRules rules, bool wholeNameOnly = false)
    {
        var lower = name.ToLowerInvariant();
        return rules.Stoplist.Contains(lower) || (!wholeNameOnly && rules.Stoplist.Any(word => word.Length >= rules.StoplistSubstringMinLength && lower.Contains(word)));
    }

    private static string Combine(HeroNameRules rules, Random rng) =>
        rules.Stems[rng.Next(rules.Stems.Count)] + rules.Endings[rng.Next(rules.Endings.Count)];
}
