/// <summary>One append-only row of the bot engagement log (the stats and, later, the caps are read from it). Never updated, never deleted.</summary>
public class BotEvent
{
    public long Id { get; set; }

    public DateTime AtUtc { get; set; }

    public long TelegramId { get; set; }

    /// <summary>One of <see cref="BotEventKinds"/>.</summary>
    public string Kind { get; set; } = "";

    /// <summary>Only on <see cref="BotEventKinds.Login"/>: whether that login's signed data carried <c>allows_write_to_pm</c>.</summary>
    public bool? WriteAccess { get; set; }

    /// <summary>At most 200 characters of context, e.g. an error code. Never a token or initData.</summary>
    public string? Detail { get; set; }
}

/// <summary>The <see cref="BotEvent.Kind"/> values; later rounds add kinds, not columns.</summary>
public static class BotEventKinds
{
    public const string Login = "Login";
    public const string AllowReported = "AllowReported";
    public const string AllowDeclined = "AllowDeclined";
    public const string Started = "Started";
    public const string Blocked = "Blocked";
    public const string Unblocked = "Unblocked";

    /// <summary>A message was reserved for the bot to send (<see cref="BotEvent.Detail"/> = the message kind, e.g. "nudge"; "levelUp:6" for a level-up that covered up to level 6, see <see cref="EngagementPolicy.ReservedDetail"/>). The event's Id is the id the bot reports <c>sent</c> against.</summary>
    public const string Reserved = "Reserved";
    /// <summary>The bot reported the reserved message as delivered.</summary>
    public const string Sent = "Sent";
    /// <summary>The bot reported the send failed (<see cref="BotEvent.Detail"/> = the Telegram error code, or "unknown").</summary>
    public const string SendFailed = "SendFailed";
    /// <summary>"Create for me" made a hero (<see cref="BotEvent.Detail"/> = the hero's name).</summary>
    public const string HeroCreated = "HeroCreated";
    public const string Muted = "Muted";
    public const string Unmuted = "Unmuted";
}
