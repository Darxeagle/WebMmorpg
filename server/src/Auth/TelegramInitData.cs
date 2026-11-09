using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

/// <summary>
/// The Telegram user inside a verified <c>initData</c> (the <c>user</c> field's JSON). Only the fields the game uses.
/// <paramref name="AllowsWriteToPm"/> is the signed <c>allows_write_to_pm</c> flag (the player let the bot write to them): null when the field is absent or not a boolean.
/// </summary>
public sealed record TelegramUser(long Id, string? FirstName, string? LastName, string? Username, string? LanguageCode, bool? AllowsWriteToPm = null);

/// <summary>Why <see cref="TelegramInitData.Validate"/> said no. Never carries the data itself (nothing here may reach a log).</summary>
public enum TelegramInitDataError
{
    None,
    /// <summary>Empty, too long, not a query string, a repeated field, or no <c>hash</c> / <c>auth_date</c> / <c>user</c>.</summary>
    Malformed,
    /// <summary>The <c>hash</c> does not match: wrong bot, tampered or invented data.</summary>
    BadSignature,
    /// <summary><c>auth_date</c> is older than the allowed age.</summary>
    Expired,
    /// <summary><c>auth_date</c> lies in the future by more than the allowed clock skew.</summary>
    FromTheFuture,
}

public sealed record TelegramInitDataResult(TelegramInitDataError Error, TelegramUser? User, DateTimeOffset? AuthDate)
{
    public bool Ok => Error == TelegramInitDataError.None;
    public static TelegramInitDataResult Fail(TelegramInitDataError error) => new(error, null, null);
}

/// <summary>
/// Validates the raw <c>Telegram.WebApp.initData</c> string of a Mini App the way Telegram documents it
/// (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app): parse the query string;
/// data_check_string = every field except <c>hash</c> as <c>key=value</c>, sorted by key, joined with <c>\n</c>;
/// secret_key = HMAC_SHA256(key: "WebAppData", message: bot token); expected hash = hex(HMAC_SHA256(key: secret_key, message: data_check_string)).
/// Pure and clock-free (the caller passes <c>now</c>), so it is tested without a server. The bot token is a parameter: this class never reads
/// configuration and never logs.
/// </summary>
public static class TelegramInitData
{
    /// <summary>Longest initData accepted (real ones are well under 2 KB); stops a hostile megabyte from being hashed.</summary>
    public const int MaxLength = 8192;

    /// <summary>How far an <c>auth_date</c> may be ahead of the server clock.</summary>
    public static readonly TimeSpan MaxClockSkew = TimeSpan.FromSeconds(60);

    public static TelegramInitDataResult Validate(string? initData, string botToken, DateTimeOffset now, TimeSpan maxAge)
    {
        if (string.IsNullOrEmpty(initData) || initData.Length > MaxLength || string.IsNullOrEmpty(botToken))
            return TelegramInitDataResult.Fail(TelegramInitDataError.Malformed);

        var fields = Parse(initData);
        if (fields == null || !fields.TryGetValue("hash", out var hash))
            return TelegramInitDataResult.Fail(TelegramInitDataError.Malformed);

        var expected = ComputeHash(fields, botToken);
        if (!TryDecodeHex(hash, out var given) || !CryptographicOperations.FixedTimeEquals(given, expected))
            return TelegramInitDataResult.Fail(TelegramInitDataError.BadSignature);

        // The signature is good from here on: the fields are what Telegram said, so a missing or odd one is Telegram's format changing, still "malformed" to us.
        if (!fields.TryGetValue("auth_date", out var authText) || !long.TryParse(authText, out var authSeconds)
            || authSeconds < 0 || authSeconds > 253402300799L)
            return TelegramInitDataResult.Fail(TelegramInitDataError.Malformed);
        var authDate = DateTimeOffset.FromUnixTimeSeconds(authSeconds);
        if (now - authDate > maxAge)
            return TelegramInitDataResult.Fail(TelegramInitDataError.Expired);
        if (authDate - now > MaxClockSkew)
            return TelegramInitDataResult.Fail(TelegramInitDataError.FromTheFuture);

        if (!fields.TryGetValue("user", out var userJson) || !TryParseUser(userJson, out var user))
            return TelegramInitDataResult.Fail(TelegramInitDataError.Malformed);

        return new TelegramInitDataResult(TelegramInitDataError.None, user, authDate);
    }

    /// <summary>The expected <c>hash</c> bytes of <paramref name="fields"/> (the <c>hash</c> field itself is left out). Public so tests can sign data.</summary>
    public static byte[] ComputeHash(IReadOnlyDictionary<string, string> fields, string botToken)
    {
        var dataCheckString = string.Join('\n',
            fields.Where(kv => kv.Key != "hash")
                  .OrderBy(kv => kv.Key, StringComparer.Ordinal)
                  .Select(kv => $"{kv.Key}={kv.Value}"));
        var secretKey = HMACSHA256.HashData(Encoding.UTF8.GetBytes("WebAppData"), Encoding.UTF8.GetBytes(botToken));
        return HMACSHA256.HashData(secretKey, Encoding.UTF8.GetBytes(dataCheckString));
    }

    /// <summary>A query string into its decoded fields; null when a pair has no key or a key repeats (a repeated field could be read two ways).</summary>
    public static Dictionary<string, string>? Parse(string query)
    {
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var pair in query.Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            int eq = pair.IndexOf('=');
            string key = Decode(eq < 0 ? pair : pair[..eq]);
            string value = eq < 0 ? "" : Decode(pair[(eq + 1)..]);
            if (key.Length == 0 || !fields.TryAdd(key, value))
                return null;
        }
        return fields;
    }

    // application/x-www-form-urlencoded: '+' is a space (what the reference implementations' parse_qsl does), %XX is UTF-8.
    private static string Decode(string part) => Uri.UnescapeDataString(part.Replace('+', ' '));

    private static bool TryDecodeHex(string text, out byte[] bytes)
    {
        bytes = Array.Empty<byte>();
        if (text.Length != 64) // SHA-256
            return false;
        try { bytes = Convert.FromHexString(text); return true; }
        catch (FormatException) { return false; }
    }

    private static bool TryParseUser(string json, out TelegramUser user)
    {
        user = null!;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("id", out var id) || id.ValueKind != JsonValueKind.Number || !id.TryGetInt64(out var idValue)
                || idValue <= 0)
                return false;
            user = new TelegramUser(idValue, Str(root, "first_name"), Str(root, "last_name"), Str(root, "username"), Str(root, "language_code"), Bool(root, "allows_write_to_pm"));
            return true;
        }
        catch (JsonException)
        {
            return false;
        }
    }

    private static string? Str(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static bool? Bool(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var v) && (v.ValueKind == JsonValueKind.True || v.ValueKind == JsonValueKind.False) ? v.GetBoolean() : null;
}
