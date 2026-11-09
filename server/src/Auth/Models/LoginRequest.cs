/// <summary>
/// GuestAccessToken/GuestSessionId are optional and only present when the caller was previously playing
/// as a guest account (see POST /api/auth/guest) and is now logging into a real account from the same
/// client — see AuthController.IssueSessionWithGuestClaimAsync for how they're used to merge/switch the
/// guest's characters into the account being logged into.
/// </summary>
public record LoginRequest(string Email, string Password, string GuestAccessToken = null, string GuestSessionId = null);
