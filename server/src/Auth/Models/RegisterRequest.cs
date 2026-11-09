/// <summary>
/// GuestAccessToken/GuestSessionId are optional and only present when the caller was previously playing
/// as a guest account (see POST /api/auth/guest) and is now registering a real account to claim that
/// guest's progress — see AuthController.Register's own doc comment for how their presence changes
/// Register's response shape.
/// </summary>
public record RegisterRequest(string Email, string Password, string GuestAccessToken = null, string GuestSessionId = null);
