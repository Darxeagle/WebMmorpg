/// <summary>
/// IsGuest/Outcome/GuestCharacterCount are only ever set on the two paths that can produce them
/// (POST /api/auth/guest itself sets IsGuest; a Login/Itch/guest-claiming-Register call that resolved a
/// guest claim sets Outcome+GuestCharacterCount — see AuthController.IssueSessionWithGuestClaimAsync).
/// Every other call site (plain Login, plain Itch, the ordinary non-guest-claiming Register branch) keeps
/// producing exactly the same shape it always has via these fields' defaults, so nothing about existing
/// behavior changes.
/// </summary>
public record AuthResult(
    bool Success,
    string AccessToken,
    string SessionId,
    long ServerTime,
    string Message = null,
    bool IsGuest = false,
    string Outcome = null,
    int GuestCharacterCount = 0);
