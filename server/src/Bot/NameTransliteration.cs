using System.Globalization;
using System.Text;

/// <summary>
/// Turns a Telegram name into the Latin base of a character name (<c>[A-Za-z0-9_]</c>, the game's alphabet): Russian and Ukrainian letters by a simplified ISO 9 / BGN table
/// (a language standard, not game content), diacritics dropped, everything else removed. It knows nothing of the name's length limits or of what is already taken:
/// <see cref="HeroNameGenerator.OwnNameCandidates"/> fits the base into the limits and the database says what is free.
/// </summary>
public static class NameTransliteration
{
    private static readonly Dictionary<char, string> Cyrillic = new()
    {
        ['а'] = "a", ['б'] = "b", ['в'] = "v", ['г'] = "g", ['д'] = "d", ['е'] = "e", ['ё'] = "yo", ['ж'] = "zh", ['з'] = "z", ['и'] = "i", ['й'] = "y",
        ['к'] = "k", ['л'] = "l", ['м'] = "m", ['н'] = "n", ['о'] = "o", ['п'] = "p", ['р'] = "r", ['с'] = "s", ['т'] = "t", ['у'] = "u", ['ф'] = "f",
        ['х'] = "kh", ['ц'] = "ts", ['ч'] = "ch", ['ш'] = "sh", ['щ'] = "shch", ['ъ'] = "", ['ы'] = "y", ['ь'] = "", ['э'] = "e", ['ю'] = "yu", ['я'] = "ya",
        ['і'] = "i", ['ї'] = "yi", ['є'] = "ye", ['ґ'] = "g",
    };

    /// <summary>
    /// The base of the player's own name: the first word of <paramref name="firstName"/> that holds a letter once transliterated, otherwise the same of
    /// <paramref name="username"/>; null when neither does (an emoji-only or non-Latin, non-Cyrillic name). The base starts with an upper-case letter and has no underscore at either end.
    /// </summary>
    public static string? BaseName(string? firstName, string? username)
    {
        foreach (var text in new[] { firstName, username })
        {
            foreach (var word in (text ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
            {
                var latin = ToLatin(word).Trim('_');
                if (latin.Any(c => char.IsAsciiLetter(c)))
                    return char.ToUpperInvariant(latin[0]) + latin[1..];
            }
        }
        return null;
    }

    /// <summary>The word in <c>[A-Za-z0-9_]</c> only: Cyrillic letters by the table (a capital becomes a capitalised Latin group), other letters without their diacritics, the rest dropped.</summary>
    private static string ToLatin(string word)
    {
        var text = new StringBuilder();
        foreach (var c in word.Normalize(NormalizationForm.FormC)) // composed first: a decomposed "й" is "и" and a breve
        {
            if (!Cyrillic.TryGetValue(char.ToLowerInvariant(c), out var latin))
                text.Append(c);
            else if (latin.Length > 0)
                text.Append(char.IsUpper(c) ? char.ToUpperInvariant(latin[0]) + latin[1..] : latin);
        }

        var plain = new StringBuilder();
        foreach (var c in text.ToString().Normalize(NormalizationForm.FormD))
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark)
                continue;
            if (char.IsAsciiLetterOrDigit(c) || c == '_')
                plain.Append(c);
        }
        return plain.ToString();
    }
}
