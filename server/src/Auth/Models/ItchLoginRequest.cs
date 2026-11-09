/// <summary>
/// GuestAccessToken/GuestSessionId are optional and only present when the caller was previously playing
/// as a guest account (see POST /api/auth/guest) and is now signing in with itch.io from the same
/// client — see AuthController.IssueSessionWithGuestClaimAsync for how they're used to merge/switch the
/// guest's characters into the itch-linked account.
/// </summary>
public record ItchLoginRequest(string Token, string GuestAccessToken = null, string GuestSessionId = null);
