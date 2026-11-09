/// <summary>
/// What the game knows about one Telegram user as far as the bot is concerned (see <see cref="BotContactService"/>). Keyed by the Telegram user id (= the
/// private chat id), NOT by the account: a bot Start can arrive before the person ever opened the game, and a Start alone makes no account.
/// <see cref="AccountId"/> is filled at the first game login. Every timestamp is UTC.
/// </summary>
public class TelegramContact
{
    /// <summary>The primary key, assigned by the caller (never generated).</summary>
    public long TelegramId { get; set; }

    /// <summary>The game account of this Telegram user; null until the first game login. Unique when set.</summary>
    public int? AccountId { get; set; }

    public string? Username { get; set; }

    public DateTime? FirstLoginUtc { get; set; }

    /// <summary>Whether the very first game login carried <c>allows_write_to_pm</c> in its signed data. Null until there was a login.</summary>
    public bool? FirstLoginWriteAccess { get; set; }

    public DateTime? LastLoginUtc { get; set; }

    /// <summary>First time the player allowed the bot to write: reported by the client after <c>requestWriteAccess()</c>, or seen as <c>allows_write_to_pm = true</c> in a login's signed data.</summary>
    public DateTime? AllowedAtUtc { get; set; }

    /// <summary>First bot Start.</summary>
    public DateTime? StartedAtUtc { get; set; }

    /// <summary>Set when the bot learns the player blocked it; cleared by a later Start or an "unblocked" report.</summary>
    public DateTime? BlockedAtUtc { get; set; }

    /// <summary>Set while the player has muted the bot's messages (the mute button, <c>POST /internal/bot/mute</c>); cleared when they unmute.</summary>
    public DateTime? MutedAtUtc { get; set; }

    public DateTime CreatedUtc { get; set; }

    /// <summary>The last time a Telegram account of this contact connected or dropped its game connection (<see cref="BotContactService.TouchLastSeenAsync"/>).</summary>
    public DateTime? LastSeenUtc { get; set; }

    /// <summary>When the one-time nudge was reserved for this contact; the nudge is sent once for life, so it is never cleared.</summary>
    public DateTime? NudgeSentUtc { get; set; }

    /// <summary>When the bot's last message was reserved (<see cref="BotEventKinds.Reserved"/>). Also the row's concurrency token: two parallel <c>due</c> calls never reserve the same contact.</summary>
    public DateTime? LastBotMessageUtc { get; set; }

    /// <summary>When the player first reacted to the last message (see <see cref="EngagementPolicy.Reaction"/>); cleared by the next reservation.</summary>
    public DateTime? LastBotMessageReactedUtc { get; set; }

    /// <summary>Whether the last message has been judged already (reacted, or ignored and counted in <see cref="IgnoredStreak"/>); see <see cref="EngagementPolicy.Resolve"/>.</summary>
    public bool LastBotMessageResolved { get; set; }

    /// <summary>How many bot messages in a row went without a reaction; any reaction resets it to 0.</summary>
    public int IgnoredStreak { get; set; }
}
