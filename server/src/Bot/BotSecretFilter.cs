using System.Security.Cryptography;
using System.Text;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;

/// <summary>
/// The guard of the whole <see cref="BotInternalController"/> (one filter on the controller, so no action can forget it): the bot proves itself with the header
/// <c>X-Bot-Secret</c>, compared in constant time. 503 <c>bot_internal_not_configured</c> when the server has no secret of at least
/// <see cref="BotOptions.MinSecretLength"/> characters (the API is closed, never open), 429 <c>too_many_requests</c> for an IP that already failed
/// <see cref="MaxFailuresPerMinute"/> times in the last minute (counted per connection address; forwarded headers are not trusted), otherwise 401
/// <c>unauthorized</c> with no detail for a wrong or missing secret. The secret is never logged.
/// </summary>
public sealed class BotSecretFilter : IAuthorizationFilter
{
    public const string HeaderName = "X-Bot-Secret";

    /// <summary>Wrong secrets one IP may send per minute before it is locked out for the rest of the window.</summary>
    public const int MaxFailuresPerMinute = 30;

    private readonly BotOptions _options;
    private readonly ILogger<BotSecretFilter> _log;
    private readonly SimpleRateLimiter _failures = new(MaxFailuresPerMinute, TimeSpan.FromMinutes(1));

    public BotSecretFilter(BotOptions options, ILogger<BotSecretFilter> log)
    {
        _options = options;
        _log = log;
    }

    public void OnAuthorization(AuthorizationFilterContext context)
    {
        if (!_options.InternalConfigured)
        {
            context.Result = new ObjectResult(new { error = "bot_internal_not_configured" }) { StatusCode = StatusCodes.Status503ServiceUnavailable };
            return;
        }

        var ip = context.HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        var now = DateTimeOffset.UtcNow;
        if (_failures.IsLimited(ip, now))
        {
            context.Result = new ObjectResult(new { error = "too_many_requests" }) { StatusCode = StatusCodes.Status429TooManyRequests };
            return;
        }

        if (!SecretMatches(context.HttpContext.Request.Headers[HeaderName].ToString()))
        {
            _failures.TryHit(ip, now);
            _log.LogInformation("Bot internal API: wrong or missing secret from {Ip}", ip);
            context.Result = new ObjectResult(new { error = "unauthorized" }) { StatusCode = StatusCodes.Status401Unauthorized };
        }
    }

    /// <summary>Compares fixed-size hashes, so neither the content nor the length of the secret shows in the time it takes.</summary>
    private bool SecretMatches(string given) =>
        CryptographicOperations.FixedTimeEquals(
            SHA256.HashData(Encoding.UTF8.GetBytes(given)),
            SHA256.HashData(Encoding.UTF8.GetBytes(_options.InternalSecret!)));
}
