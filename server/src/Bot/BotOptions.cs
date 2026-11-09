using System.Text.RegularExpressions;

/// <summary>
/// The bot service's side of the configuration: the secret the bot sends to the internal API (<see cref="BotInternalController"/>) and the bot's public
/// username (for the Start link the client shows). Like <see cref="TelegramOptions"/>, the secret comes from configuration ONLY (<c>dotnet user-secrets set
/// "Bot:InternalSecret" "..."</c> in server/src, or the environment variable <c>Bot__InternalSecret</c>) and <c>ToString</c> cannot leak it.
/// </summary>
public sealed partial class BotOptions
{
    /// <summary>A shorter secret is treated as no secret at all: the internal API answers 503.</summary>
    public const int MinSecretLength = 32;

    public string? InternalSecret { get; init; }

    /// <summary>The bot's @username without the "@" (letters, digits, underscore); null when not configured or not plausible.</summary>
    public string? Username { get; init; }

    public bool InternalConfigured => InternalSecret is { Length: >= MinSecretLength };

    /// <summary>
    /// The link that opens the bot's chat, or null without a configured <see cref="Username"/>. It carries no <c>start</c> parameter on purpose: for a chat the
    /// player already started, Telegram answers <c>?start=...</c> by sending <c>/start ...</c> to the bot, which replies with its welcome message on every tap.
    /// The plain chat link sends nothing, and a never started chat still shows Telegram's own START button.
    /// </summary>
    public string? StartUrl => Username == null ? null : $"https://t.me/{Username}";

    public override string ToString() => $"BotOptions(internalConfigured={InternalConfigured}, username={Username ?? "-"})";

    public static BotOptions From(IConfiguration config)
    {
        var secret = config["Bot:InternalSecret"]?.Trim();
        var username = config["Bot:Username"]?.Trim().TrimStart('@');
        return new BotOptions
        {
            InternalSecret = string.IsNullOrEmpty(secret) ? null : secret,
            Username = username != null && UsernamePattern().IsMatch(username) ? username : null,
        };
    }

    [GeneratedRegex("^[A-Za-z0-9_]{1,64}$")]
    private static partial Regex UsernamePattern();
}

public enum EngagementMode { Off, Allowlist, On }

/// <summary>
/// The engagement feature's switches (<c>Engagement:*</c>). <see cref="Mode"/> and <see cref="AllowlistTelegramIds"/> decide who the bot may
/// message and who may have a hero made for them (<see cref="EngagementPolicy.IsEnabledFor"/>). <see cref="BannerEnabled"/> gates the client's "let the bot write
/// to you" banner (<c>AuthResult.botReachable</c>); <see cref="AllowSuffices"/> is whether Telegram's "allow write access" alone makes a player reachable (see
/// <see cref="BotContactService.IsReachable"/>). <see cref="DataPath"/> and <see cref="HeroZone"/> are the engagement data folder and the zone "create for me"
/// heroes hunt in (see <see cref="EngagementData"/>, <see cref="EngagementService"/>).
/// </summary>
public sealed class EngagementOptions
{
    public const string DefaultHeroZone = "Nettle Patch";
    public const int DefaultHeroLevelAllowance = 2;

    /// <summary>An unknown or missing value is <see cref="EngagementMode.Off"/>.</summary>
    public EngagementMode Mode { get; init; } = EngagementMode.Off;

    public IReadOnlySet<long> AllowlistTelegramIds { get; init; } = new HashSet<long>();

    public bool BannerEnabled { get; init; } = true;

    public bool AllowSuffices { get; init; } = true;

    /// <summary>The folder with <c>rules.json</c> and <c>names.json</c>; null = look for <c>shared/bot/engagement</c> upward from the content root (the development layout).</summary>
    public string? DataPath { get; init; }

    /// <summary>The authored zone of the default map where a "create for me" hero starts its auto-battle.</summary>
    public string HeroZone { get; init; } = DefaultHeroZone;

    /// <summary>How many levels above the new hero a monster may be and still count as prey for its start (see <see cref="HeroStart"/>): the shipped world puts every monster but the nettle two levels up.</summary>
    public int HeroLevelAllowance { get; init; } = DefaultHeroLevelAllowance;

    public override string ToString() =>
        $"EngagementOptions(mode={Mode}, allowlist={AllowlistTelegramIds.Count} ids, bannerEnabled={BannerEnabled}, allowSuffices={AllowSuffices}, heroZone={HeroZone}, heroLevelAllowance={HeroLevelAllowance})";

    public static EngagementOptions From(IConfiguration config)
    {
        var dataPath = config["Engagement:DataPath"]?.Trim();
        var heroZone = config["Engagement:HeroZone"]?.Trim();
        var allowance = int.TryParse(config["Engagement:HeroLevelAllowance"]?.Trim(), out var parsed) && parsed >= 0 ? parsed : DefaultHeroLevelAllowance;
        return new()
        {
            Mode = ParseMode(config["Engagement:Mode"]),
            AllowlistTelegramIds = ParseIds(config["Engagement:AllowlistTelegramIds"]),
            BannerEnabled = ParseBool(config["Engagement:BannerEnabled"], true),
            AllowSuffices = ParseBool(config["Engagement:AllowSuffices"], true),
            DataPath = string.IsNullOrEmpty(dataPath) ? null : dataPath,
            HeroZone = string.IsNullOrEmpty(heroZone) ? DefaultHeroZone : heroZone,
            HeroLevelAllowance = allowance,
        };
    }

    private static EngagementMode ParseMode(string? text) => text?.Trim().ToLowerInvariant() switch
    {
        "allowlist" => EngagementMode.Allowlist,
        "on" => EngagementMode.On,
        _ => EngagementMode.Off,
    };

    private static HashSet<long> ParseIds(string? text)
    {
        var ids = new HashSet<long>();
        foreach (var part in (text ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            if (long.TryParse(part, out var id) && id > 0)
                ids.Add(id);
        return ids;
    }

    private static bool ParseBool(string? text, bool fallback) => bool.TryParse(text?.Trim(), out var value) ? value : fallback;
}
