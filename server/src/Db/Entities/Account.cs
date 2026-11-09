public class Account
{
    public int Id { get; set; }
    public string Email { get; set; }
    public string PasswordHash { get; set; }
    public DateTime CreatedAt { get; set; }

    /// <summary>True for an account minted by <c>POST /api/auth/guest</c> (see GuestAccountService) —
    /// a synthetic guest-{guid}@guest.local account with a never-checked password, exactly like the
    /// itch.io synthetic-account convention. Never set true any other way.</summary>
    public bool IsGuest { get; set; }

    /// <summary>Set only once this guest account's characters have been merged into another account
    /// (see GuestAccountService.ResolveClaimAsync's "merged" branch) — the id of that target account.
    /// Null for every non-guest account, and null forever for a guest account that instead hit the
    /// "switched" outcome (switching intentionally makes no DB changes at all). A guest account with
    /// this set is "spent" and must never be resolved as a claim source again.</summary>
    public int? MergedIntoAccountId { get; set; }

    /// <summary>The Telegram user id of an account made by <c>POST /api/auth/telegram</c> (see TelegramLoginService); null for every other account.
    /// Unique (a plain unique index: Postgres allows many NULLs), so one Telegram user is one account.</summary>
    public long? TelegramId { get; set; }

    /// <summary>The Telegram @username at the last Telegram login (informational; null when the user has none or the account is not a Telegram one).</summary>
    public string? TelegramUsername { get; set; }
}
