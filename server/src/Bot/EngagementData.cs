using System.Text.Json;

/// <summary>The send window of <c>rules.json</c>: bot-started messages go out only while the local hour (UTC plus <see cref="UtcOffsetMinutes"/>) is in [<see cref="FromHour"/>, <see cref="ToHour"/>).</summary>
public sealed record SendWindowRules(int FromHour, int ToHour, int UtcOffsetMinutes);

/// <summary>The numbers of <c>rules.json</c> that the server decides with (the banner group belongs to the client). Hours are fractional hours.</summary>
/// <param name="StoryMinAwayHours">A story is only worth sending after the hero has been away this long...</param>
/// <param name="StoryMinKills">...and has landed at least this many kills (or gained a level, or stopped).</param>
/// <param name="EventDropAfterHours">An event message (killed, stopped, level-up) is dropped when the event is older than this: it is no longer news.</param>
public sealed record EngagementRules(
    SendWindowRules SendWindow,
    double NudgeAfterHours,
    double DailyCapHours,
    double ReactionWindowHours,
    double IgnoredBackoffHours,
    int IgnoredQuietAfter,
    double StoryMinAwayHours,
    int StoryMinKills,
    double EventDropAfterHours);

/// <summary>
/// The hero-name generator's input from <c>names.json</c>: a name is a stem plus an ending, never on the stoplist, between the two lengths. A stoplisted word of at least
/// <paramref name="StoplistSubstringMinLength"/> letters is also refused inside a longer name (shorter ones like "rat" only as a whole name). The
/// <paramref name="VariantEndings"/> are what is appended to the player's own name to change it ("Maksim" + "or").
/// </summary>
public sealed record HeroNameRules(
    IReadOnlyList<string> Stems,
    IReadOnlyList<string> Endings,
    IReadOnlyList<string> VariantEndings,
    IReadOnlySet<string> Stoplist,
    int MinLength,
    int MaxLength,
    int MaxAttempts,
    int TailDigits,
    int StoplistSubstringMinLength);

/// <summary>
/// The server's copy of the game designer's engagement data (<c>shared/bot/engagement/rules.json</c> and <c>names.json</c>), read once at startup.
/// It checks only what the server depends on (shapes and ranges of the keys it reads; the wording and honesty checks of the texts are the bot's
/// <c>engagementData.mjs</c>). When a file is missing or invalid the server still starts: <see cref="Rules"/> / <see cref="Names"/> stay null,
/// <see cref="Problem"/> says why, and the engagement endpoints that need the data answer 503.
/// </summary>
public sealed class EngagementData
{
    public const string RulesFile = "rules.json";
    public const string NamesFile = "names.json";
    private static readonly string[] DevDataFolder = { "shared", "bot", "engagement" };

    public EngagementRules? Rules { get; private init; }
    public HeroNameRules? Names { get; private init; }

    /// <summary>Why the data is not usable; null when it is.</summary>
    public string? Problem { get; private init; }

    public bool Available => Rules != null && Names != null;

    public static EngagementData Unavailable(string problem) => new() { Problem = problem };

    /// <summary>
    /// Loads the two files from <paramref name="dataPath"/>, or, when it is null, from <c>shared/bot/engagement</c> found by walking up from
    /// <paramref name="startDirectory"/>. Never throws: any problem becomes an <see cref="Unavailable"/> result.
    /// </summary>
    public static EngagementData Load(string? dataPath, string startDirectory)
    {
        var folder = dataPath ?? FindDevFolder(startDirectory);
        if (folder == null)
            return Unavailable($"no engagement data folder: Engagement:DataPath is not set and shared/bot/engagement was not found above {startDirectory}");
        try
        {
            return Parse(File.ReadAllText(Path.Combine(folder, RulesFile)), File.ReadAllText(Path.Combine(folder, NamesFile)));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return Unavailable($"cannot read {RulesFile} / {NamesFile} in {folder}: {e.Message}");
        }
    }

    /// <summary>Parses and checks the two files' texts. Never throws.</summary>
    public static EngagementData Parse(string rulesJson, string namesJson)
    {
        try
        {
            using var rules = JsonDocument.Parse(rulesJson);
            using var names = JsonDocument.Parse(namesJson);
            return new EngagementData { Rules = ReadRules(rules.RootElement), Names = ReadNames(names.RootElement) };
        }
        catch (Exception e) when (e is JsonException or InvalidDataException or InvalidOperationException)
        {
            return Unavailable(e.Message);
        }
    }

    private static string? FindDevFolder(string startDirectory)
    {
        for (var dir = new DirectoryInfo(startDirectory); dir != null; dir = dir.Parent)
        {
            var candidate = Path.Combine(new[] { dir.FullName }.Concat(DevDataFolder).ToArray());
            if (File.Exists(Path.Combine(candidate, RulesFile)) && File.Exists(Path.Combine(candidate, NamesFile)))
                return candidate;
        }
        return null;
    }

    // --- rules.json -------------------------------------------------------------------------------------------------

    // Every range below (and in ReadNames) is the one of the designer's validator, tools/telegram-bot/engagementData.mjs (RULE_SHAPE; validateNames): a file that passes it
    // must never make the server answer engagement_data_unavailable. EngagementContractTests pins each bound on both sides; when the validator's numbers change, change these.
    private static EngagementRules ReadRules(JsonElement root)
    {
        var window = Group(root, "rules", "sendWindow");
        var send = new SendWindowRules(
            (int)Number(window, "rules.sendWindow", "fromHour", 0, 23, whole: true),
            (int)Number(window, "rules.sendWindow", "toHour", 1, 24, whole: true),
            (int)Number(window, "rules.sendWindow", "utcOffsetMinutes", -720, 840, whole: true));
        if (send.ToHour <= send.FromHour)
            throw new InvalidDataException("rules.sendWindow: toHour must be later than fromHour");

        return new EngagementRules(
            send,
            NudgeAfterHours: Number(Group(root, "rules", "nudge"), "rules.nudge", "afterHours", 0.5, 168),
            DailyCapHours: Number(root, "rules", "dailyCapHours", 1, 168),
            ReactionWindowHours: Number(Group(root, "rules", "reaction"), "rules.reaction", "windowHours", 1, 72),
            IgnoredBackoffHours: Number(Group(root, "rules", "ignored"), "rules.ignored", "backoffHours", 1, 720),
            IgnoredQuietAfter: (int)Number(Group(root, "rules", "ignored"), "rules.ignored", "quietAfter", 1, 10, whole: true),
            StoryMinAwayHours: Number(Group(root, "rules", "story"), "rules.story", "minAwayHours", 1, 168),
            StoryMinKills: (int)Number(Group(root, "rules", "story"), "rules.story", "minKills", 1, 1000, whole: true),
            EventDropAfterHours: Number(Group(root, "rules", "events"), "rules.events", "dropAfterHours", 1, 72));
    }

    // --- names.json -------------------------------------------------------------------------------------------------

    private static HeroNameRules ReadNames(JsonElement root)
    {
        var minLength = (int)Number(root, "names", "minLength", 3, 16, whole: true);
        var maxLength = (int)Number(root, "names", "maxLength", 3, 16, whole: true);
        if (minLength > maxLength)
            throw new InvalidDataException("names: minLength is greater than maxLength");
        return new HeroNameRules(
            Words(root, "stems"),
            Words(root, "endings"),
            Words(root, "variantEndings"),
            Words(root, "stoplist").Select(w => w.ToLowerInvariant()).ToHashSet(),
            minLength,
            maxLength,
            (int)Number(root, "names", "maxAttempts", 1, 20, whole: true),
            root.TryGetProperty("tailDigits", out _) ? (int)Number(root, "names", "tailDigits", 1, 4, whole: true) : 2,
            (int)Number(root, "names", "stoplistSubstringMinLength", 3, 16, whole: true));
    }

    private static List<string> Words(JsonElement root, string key)
    {
        if (!root.TryGetProperty(key, out var list) || list.ValueKind != JsonValueKind.Array || list.GetArrayLength() == 0)
            throw new InvalidDataException($"names.{key}: missing, not an array or empty");
        var words = new List<string>();
        foreach (var item in list.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(item.GetString()))
                throw new InvalidDataException($"names.{key}: every entry must be a non-empty string");
            words.Add(item.GetString()!);
        }
        return words;
    }

    // --- shared readers ---------------------------------------------------------------------------------------------

    private static JsonElement Group(JsonElement parent, string where, string key)
    {
        if (parent.ValueKind != JsonValueKind.Object || !parent.TryGetProperty(key, out var group) || group.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException($"{where}.{key}: missing or not an object");
        return group;
    }

    private static double Number(JsonElement parent, string where, string key, double min, double max, bool whole = false)
    {
        if (parent.ValueKind != JsonValueKind.Object || !parent.TryGetProperty(key, out var value) || value.ValueKind != JsonValueKind.Number)
            throw new InvalidDataException($"{where}.{key}: missing or not a number");
        var number = value.GetDouble();
        if (whole && number != Math.Floor(number))
            throw new InvalidDataException($"{where}.{key}: must be a whole number");
        if (number < min || number > max)
            throw new InvalidDataException($"{where}.{key}: {number} is outside {min}..{max}");
        return number;
    }
}
