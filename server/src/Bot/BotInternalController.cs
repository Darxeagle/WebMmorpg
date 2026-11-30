using Microsoft.AspNetCore.Mvc;

/// <summary>Body of <c>POST /internal/bot/started</c>.</summary>
public sealed record BotStartedRequest(long TelegramId, string? Username);

/// <summary>Body of <c>POST /internal/bot/blocked</c>. <c>Blocked</c> is nullable so that a body without it is a 400, never a silent "unblocked".</summary>
public sealed record BotBlockedRequest(long TelegramId, bool? Blocked);

/// <summary>Body of <c>POST /internal/bot/sent</c>: the id of the reservation (from <c>due</c>), whether the send worked, and Telegram's error code when it did not. <c>Ok</c> is nullable so that a body without it is a 400.</summary>
public sealed record BotSentRequest(long Id, bool? Ok, int? ErrorCode);

/// <summary>Body of <c>POST /internal/bot/create-hero</c>. <c>Name</c> is the name the player picked or typed; absent, the server generates one.</summary>
public sealed record BotCreateHeroRequest(long TelegramId, string? Username, string? Name = null);

/// <summary>Body of <c>POST /internal/bot/name-options</c>: the player's Telegram first name and username, from which their own name is built.</summary>
public sealed record BotNameOptionsRequest(long TelegramId, string? FirstName, string? Username);

/// <summary>Body of <c>POST /internal/bot/mute</c>. <c>Muted</c> is nullable so that a body without it is a 400, never a silent "unmuted".</summary>
public sealed record BotMuteRequest(long TelegramId, bool? Muted);

/// <summary>
/// The server side of the bot's reports and the owner's numbers (docs/PROTOCOL.md, "Internal bot API"). It lives under <c>/internal/bot</c>, not <c>/api/</c>:
/// the client container's nginx proxies only <c>/api/</c> and <c>/ws</c>, so only the bot (over the compose network) reaches it. Every action is behind
/// <see cref="BotSecretFilter"/>; bodies are JSON, at most 4 KB. All the logic is <see cref="BotContactService"/>'s (contact state) and <see cref="EngagementService"/>'s
/// (who is due, heroes for the "create for me" button).
/// </summary>
[ApiController]
[ApiExplorerSettings(IgnoreApi = true)]
[Route("internal/bot")]
[ServiceFilter(typeof(BotSecretFilter))]
[RequestSizeLimit(MaxBodyBytes)]
public class BotInternalController : ControllerBase
{
    public const int MaxBodyBytes = 4096;
    public const int DefaultStatsDays = 14;
    public const int MaxStatsDays = 90;
    public const int DefaultDueLimit = 20;
    public const int MaxDueLimit = 50;

    private readonly BotContactService _contacts;
    private readonly EngagementService _engagement;

    public BotInternalController(BotContactService contacts, EngagementService engagement)
    {
        _contacts = contacts;
        _engagement = engagement;
    }

    /// <summary>The user pressed Start in the bot's chat. Idempotent: <c>firstStart</c> is true only for the call that set the first-start time. <c>canCreate</c>: the mode lets this id use "create for me".</summary>
    [HttpPost("started")]
    public async Task<IActionResult> Started([FromBody] BotStartedRequest req)
    {
        if (InvalidTelegramId(req.TelegramId) is { } invalid)
            return invalid;
        var result = await _contacts.MarkStartedAsync(req.TelegramId, req.Username, DateTimeOffset.UtcNow);
        return Ok(new { reachable = result.Reachable, firstStart = result.FirstStart, canCreate = result.CanCreate });
    }

    /// <summary>The user blocked the bot (<c>blocked: true</c>) or unblocked it. Idempotent: an event is logged only when the state changes.</summary>
    [HttpPost("blocked")]
    public async Task<IActionResult> Blocked([FromBody] BotBlockedRequest req)
    {
        if (InvalidTelegramId(req.TelegramId) is { } invalid)
            return invalid;
        if (req.Blocked == null)
            return BadRequest(new { error = "blocked_required" });
        await _contacts.SetBlockedAsync(req.TelegramId, req.Blocked.Value, DateTimeOffset.UtcNow);
        return Ok(new { ok = true });
    }

    /// <summary>The messages the bot should send now (<paramref name="limit"/> 1..50, default 20). Each is reserved before it is returned and is never handed out again. 503 while the engagement data is missing.</summary>
    [HttpGet("due")]
    public async Task<IActionResult> Due([FromQuery] int limit = DefaultDueLimit)
    {
        if (limit < 1 || limit > MaxDueLimit)
            return BadRequest(new { error = "limit_out_of_range" });
        var batch = await _engagement.GetDueAsync(limit, DateTimeOffset.UtcNow);
        return batch == null ? EngagementDataUnavailable() : Ok(batch);
    }

    /// <summary>The bot's report on a reserved message. 404 for an id that was never reserved.</summary>
    [HttpPost("sent")]
    public async Task<IActionResult> Sent([FromBody] BotSentRequest req)
    {
        if (req.Ok == null)
            return BadRequest(new { error = "ok_required" });
        var found = await _contacts.RecordSentAsync(req.Id, req.Ok.Value, req.ErrorCode, DateTimeOffset.UtcNow);
        return found ? Ok(new { ok = true }) : NotFound(new { error = "unknown_id" });
    }

    /// <summary>The player tapped "create for me": three free names to pick from, or <c>created: false</c> and the name of the hero they already have. 503 while the engagement data is missing.</summary>
    [HttpPost("name-options")]
    public async Task<IActionResult> NameOptions([FromBody] BotNameOptionsRequest req)
    {
        if (InvalidTelegramId(req.TelegramId) is { } invalid)
            return invalid;
        var result = await _engagement.ProposeNamesAsync(req.TelegramId, req.FirstName, req.Username, DateTimeOffset.UtcNow);
        if (result.Reason == EngagementService.DataUnavailableReason)
            return EngagementDataUnavailable();
        if (!result.Ok)
            return Ok(new { ok = false, reason = result.Reason });
        if (result.Names == null)
            return Ok(new { ok = true, created = false, heroName = result.HeroName });
        return Ok(new { ok = true, names = result.Names });
    }

    /// <summary>The player picked or typed a name (or tapped "create for me" with none). Idempotent: a player with a hero gets <c>created: false</c> and its name.</summary>
    [HttpPost("create-hero")]
    public async Task<IActionResult> CreateHero([FromBody] BotCreateHeroRequest req)
    {
        if (InvalidTelegramId(req.TelegramId) is { } invalid)
            return invalid;
        var result = await _engagement.CreateHeroAsync(req.TelegramId, req.Username, req.Name, DateTimeOffset.UtcNow);
        if (result.Reason == EngagementService.DataUnavailableReason)
            return EngagementDataUnavailable();
        if (!result.Ok)
            return Ok(new { ok = false, reason = result.Reason });
        return Ok(new { ok = true, created = result.Created, heroName = result.HeroName });
    }

    /// <summary>The player muted (<c>muted: true</c>) or unmuted the bot's messages. Works in every mode: it is the player's right.</summary>
    [HttpPost("mute")]
    public async Task<IActionResult> Mute([FromBody] BotMuteRequest req)
    {
        if (InvalidTelegramId(req.TelegramId) is { } invalid)
            return invalid;
        if (req.Muted == null)
            return BadRequest(new { error = "muted_required" });
        await _contacts.SetMutedAsync(req.TelegramId, req.Muted.Value, DateTimeOffset.UtcNow);
        return Ok(new { ok = true });
    }

    /// <summary>The daily numbers of the last <paramref name="days"/> UTC days (1..90, default 14), oldest first.</summary>
    [HttpGet("stats")]
    public async Task<IActionResult> Stats([FromQuery] int days = DefaultStatsDays)
    {
        if (days < 1 || days > MaxStatsDays)
            return BadRequest(new { error = "days_out_of_range" });
        return Ok(await _contacts.GetStatsAsync(days, DateTimeOffset.UtcNow));
    }

    /// <summary>The 400 for a request whose Telegram user id is not a positive number; null when the id is fine.</summary>
    private BadRequestObjectResult? InvalidTelegramId(long telegramId) =>
        telegramId > 0 ? null : BadRequest(new { error = "invalid_telegram_id" });

    private ObjectResult EngagementDataUnavailable() => StatusCode(StatusCodes.Status503ServiceUnavailable, new { error = "engagement_data_unavailable" });
}
