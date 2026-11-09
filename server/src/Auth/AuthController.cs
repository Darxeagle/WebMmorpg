using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Threading.Tasks;

[ApiController]
[Route("api/[controller]")]
public class AuthController : ControllerBase
{
    private readonly IUserRepository _users; // abstraction
    private readonly JwtService _jwt;
    private readonly SessionStore _sessions;
    private readonly IHttpClientFactory _httpClientFactory;
    private readonly GuestAccountService _guestAccounts;

    private readonly TelegramLoginService _telegram;

    public AuthController(IUserRepository users, JwtService jwt, SessionStore sessions, IHttpClientFactory httpClientFactory, GuestAccountService guestAccounts, TelegramLoginService telegram)
    {
        _telegram = telegram;
        _users = users;
        _jwt = jwt;
        _sessions = sessions;
        _httpClientFactory = httpClientFactory;
        _guestAccounts = guestAccounts;
    }

    /// <summary>
    /// Deliberately two different response shapes depending on whether a guest is claiming this
    /// registration. The ordinary case — no <see cref="RegisterRequest.GuestAccessToken"/>/
    /// <see cref="RegisterRequest.GuestSessionId"/>, someone registering a real account from scratch —
    /// keeps returning exactly the original bare <c>{ message = "registered" }</c> with no session, same
    /// as before this feature existed: the client's existing UX is "registration successful, please log
    /// in" and nothing about that changes. When both guest fields ARE present, the caller is a guest
    /// claiming this brand-new account, and a guest claim needs a session to migrate into — so that branch
    /// instead issues one via the same shared helper <see cref="Login"/>/<see cref="Itch"/> use and returns
    /// a full <see cref="AuthResult"/>. A freshly-registered account is by construction always empty
    /// (app-level-unique email, brand new, zero characters), so this can only ever produce
    /// <c>Outcome == "merged"</c>, never "switched" — <see cref="GuestAccountService.ResolveClaimAsync"/>'s
    /// own target-has-characters branch naturally never triggers here, no special-casing needed.
    /// </summary>
    [HttpPost("register")]
    public async Task<IActionResult> Register([FromBody] RegisterRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Email) || string.IsNullOrWhiteSpace(req.Password))
            return BadRequest(new { message = "email and password are required" });

        var existing = await _users.FindByEmailAsync(req.Email);
        if (existing != null)
            return Conflict(new { message = "email already registered" });

        var acc = new Account
        {
            Email = req.Email,
            PasswordHash = PasswordHasher.Hash(req.Password),
            CreatedAt = System.DateTime.UtcNow
        };

        await _users.CreateAsync(acc);

        if (!string.IsNullOrWhiteSpace(req.GuestAccessToken) && !string.IsNullOrWhiteSpace(req.GuestSessionId))
            return Ok(await IssueSessionWithGuestClaimAsync(acc.Id, req.GuestAccessToken, req.GuestSessionId));

        return Ok(new { message = "registered" });
    }

    [HttpPost("login")]
    public async Task<IActionResult> Login([FromBody] LoginRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Email) || string.IsNullOrWhiteSpace(req.Password))
            return BadRequest(new { message = "email and password are required" });

        var user = await _users.FindByEmailAsync(req.Email);
        if (user == null || !PasswordHasher.Verify(req.Password, user.PasswordHash))
            return Unauthorized(new { message = "invalid credentials" });

        return Ok(await IssueSessionWithGuestClaimAsync(user.Id, req.GuestAccessToken, req.GuestSessionId));
    }

    /// <summary>
    /// Mints a brand-new guest <see cref="Account"/> and issues it a normal session — no request body, no
    /// credentials, same unauthenticated trust model every other endpoint here already has (no
    /// <c>[Authorize]</c> exists anywhere in this codebase). The client stores the returned
    /// accessToken/sessionId and, later, may pass them back as GuestAccessToken/GuestSessionId on
    /// Login/Register/Itch to claim this guest's characters into a real account — see
    /// <see cref="IssueSessionWithGuestClaimAsync"/>. No expiry/GC for an unlinked guest account this
    /// round — a deliberate scope cut, not an oversight.
    /// </summary>
    [HttpPost("guest")]
    public async Task<IActionResult> Guest()
    {
        var acc = await _guestAccounts.CreateGuestAccountAsync();
        var result = await IssueSessionAsync(acc.Id);
        return Ok(result with { IsGuest = true });
    }

    /// <summary>
    /// Telegram Mini App login: the body is the page's raw <c>initData</c>; <see cref="TelegramLoginService"/> verifies Telegram's signature with the
    /// bot token from configuration and finds or creates the account of that Telegram user. The answer is exactly the guest endpoint's shape
    /// (<see cref="AuthResult"/>, <c>IsGuest = false</c>), so the client's path afterwards is the shared one. A new account has no character.
    /// 503 <c>telegram_login_not_configured</c> without a bot token, 401 for data that is forged, malformed or older than the allowed age, 429 past
    /// 30 attempts a minute from one IP (the connection's address: forwarded headers are not trusted). Nothing of the initData is ever logged.
    /// </summary>
    [HttpPost("telegram")]
    public async Task<IActionResult> Telegram([FromBody] TelegramLoginRequest req)
    {
        if (!_telegram.Configured)
            return StatusCode(503, new { error = "telegram_login_not_configured", message = "Telegram login is not configured on this server" });

        var now = System.DateTimeOffset.UtcNow;
        if (!_telegram.AllowAttempt(HttpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown", now))
            return StatusCode(429, new { error = "too_many_requests", message = "too many login attempts, try again in a minute" });

        if (string.IsNullOrEmpty(req?.InitData))
            return BadRequest(new { error = "init_data_required", message = "initData is required" });

        var login = await _telegram.LoginAsync(req.InitData, now);
        switch (login.Status)
        {
            case TelegramLoginStatus.Ok:
                return Ok(await IssueSessionAsync(login.Account!.Id));
            case TelegramLoginStatus.Expired:
                return Unauthorized(new { error = "init_data_expired", message = "Telegram launch data expired, open the game again" });
            case TelegramLoginStatus.NotConfigured:
                return StatusCode(503, new { error = "telegram_login_not_configured", message = "Telegram login is not configured on this server" });
            default:
                return Unauthorized(new { error = "invalid_init_data", message = "invalid Telegram launch data" });
        }
    }

    /// <summary>
    /// Verifies an itch.io OAuth implicit-flow access token (see client/src/controller/AuthController.js's
    /// own doc comment for the redirect/hash-extraction half of this flow) against itch.io's own API — a
    /// server-to-server call, not something the client could safely do itself even if CORS allowed it,
    /// since accepting a claimed itch user id from the client directly would let anyone log in as anyone.
    /// The itch account is mapped 1:1 to a local Account via a synthetic, never-manually-enterable email
    /// (<c>itch-{itchUserId}@itch.local</c>) — reuses the exact same Account/IUserRepository plumbing every
    /// other login already goes through instead of a separate itch-accounts table, auto-creating one on
    /// first login with a random, never-checked password hash (this path never verifies a password).
    /// </summary>
    [HttpPost("itch")]
    public async Task<IActionResult> Itch([FromBody] ItchLoginRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Token))
            return BadRequest(new { message = "token is required" });

        var http = _httpClientFactory.CreateClient();
        http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", req.Token);
        ItchProfileResponse profile;
        try
        {
            var response = await http.GetAsync("https://api.itch.io/profile");
            if (!response.IsSuccessStatusCode)
                return Unauthorized(new { message = "itch.io rejected this token" });
            profile = await response.Content.ReadFromJsonAsync<ItchProfileResponse>();
        }
        catch (HttpRequestException)
        {
            return StatusCode(502, new { message = "could not reach itch.io" });
        }

        if (profile?.User == null)
            return Unauthorized(new { message = "itch.io returned no profile for this token" });

        var email = $"itch-{profile.User.Id}@itch.local";
        var user = await _users.FindByEmailAsync(email);
        if (user == null)
        {
            user = new Account
            {
                Email = email,
                PasswordHash = PasswordHasher.Hash(System.Guid.NewGuid().ToString("N")),
                CreatedAt = System.DateTime.UtcNow
            };
            await _users.CreateAsync(user);
        }

        return Ok(await IssueSessionWithGuestClaimAsync(user.Id, req.GuestAccessToken, req.GuestSessionId));
    }

    /// <summary>accessToken never expires; sessionId + accessToken are both freshly minted every call, and
    /// the session record (not the JWT) is the only thing that grants/revokes access. Shared by every login
    /// path (password, itch.io, guest) so they all produce the exact same client-facing shape.</summary>
    private async Task<AuthResult> IssueSessionAsync(int accountId)
    {
        string access = _jwt.GenerateAccessToken(accountId);
        string sessionId = System.Guid.NewGuid().ToString("N");
        await _sessions.StoreSessionAsync(sessionId, new SessionInfo { AccountId = accountId, ExpiresAt = System.DateTimeOffset.UtcNow.AddDays(7).ToUnixTimeMilliseconds() }, System.TimeSpan.FromDays(7));
        return new AuthResult(true, access, sessionId, System.DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    /// <summary>
    /// Shared by <see cref="Login"/>, <see cref="Itch"/>, and <see cref="Register"/>'s guest-claiming
    /// branch: issues the real session for <paramref name="targetAccountId"/> via <see cref="IssueSessionAsync"/>
    /// (unconditionally — a guest-claim side channel never blocks the underlying login/register/itch
    /// attempt it's riding along with), then, only if both guest fields are present, tries to resolve and
    /// apply a guest claim on top of it. Validates the guest token/session with the exact same
    /// principal-then-session pattern <see cref="WebSocketHandler"/> uses for its own Auth message, so
    /// there's one validation path for "does this accessToken+sessionId pair resolve to a live account",
    /// not two. Fails soft at every step — a bad/expired/foreign guest token, a guest account that isn't
    /// actually a guest or was already merged, or a guest with zero characters, all just fall through to
    /// the plain, un-overlaid session result <see cref="GuestAccountService.ResolveClaimAsync"/> already
    /// no-ops for.
    /// </summary>
    private async Task<AuthResult> IssueSessionWithGuestClaimAsync(int targetAccountId, string guestAccessToken, string guestSessionId)
    {
        var baseResult = await IssueSessionAsync(targetAccountId);

        if (string.IsNullOrWhiteSpace(guestAccessToken) || string.IsNullOrWhiteSpace(guestSessionId))
            return baseResult;

        int guestAccountId;
        try
        {
            var principal = _jwt.ValidateToken(guestAccessToken);
            guestAccountId = int.Parse(principal.FindFirst("sub").Value);
        }
        catch
        {
            return baseResult; // malformed/foreign token — never reject the real login/register/itch attempt over it
        }

        var guestSession = await _sessions.GetSessionAsync(guestSessionId);
        if (guestSession == null || guestSession.AccountId != guestAccountId)
            return baseResult; // stale/invalid/mismatched session

        var guestAccount = await _users.FindByIdAsync(guestAccountId);
        var targetAccount = await _users.FindByIdAsync(targetAccountId);
        var claim = await _guestAccounts.ResolveClaimAsync(guestAccount, targetAccount);

        if (claim.Outcome == null)
            return baseResult;

        return baseResult with { Outcome = claim.Outcome, GuestCharacterCount = claim.GuestCharacterCount };
    }

    [HttpPost("logout")]
    public async Task<IActionResult> Logout([FromBody] LogoutRequest body)
    {
        if (string.IsNullOrWhiteSpace(body?.SessionId))
            return BadRequest(new { message = "sessionId required" });

        await _sessions.InvalidateSessionAsync(body.SessionId);
        return Ok(new { message = "logged out" });
    }
}
