using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// Coverage for <see cref="AuthController"/> — previously had zero test coverage anywhere in this suite
/// (no AuthTests.cs/AuthControllerTests.cs existed before this file). See BUGS.md: "AuthController.Register's
/// duplicate-email guard is case-sensitive and has no DB-level backing — the same real mailbox can register
/// twice, and a case-mismatched login is wrongly rejected."
/// </summary>
public class AuthControllerTests
{
    private const string CaseSensitiveEmailBug =
        "BUGS.md: 'AuthController.Register's duplicate-email guard is case-sensitive and has no DB-level " +
        "backing' — remove Skip once email lookups/uniqueness are normalized (e.g. compare/store a " +
        "lower-invariant email) and/or a unique index backs Account.Email.";

    /// <param name="httpClientFactoryOverride">Lets guest-claim tests that exercise <see cref="AuthController.Itch"/>
    /// swap in a fake <see cref="IHttpClientFactory"/> (see <see cref="FakeItchHandler"/> below) instead of a
    /// real call to api.itch.io — every other test keeps using the real (never-invoked) one already
    /// registered by <see cref="BuildProvider"/>.</param>
    private static AuthController BuildController(IServiceProvider provider, IHttpClientFactory httpClientFactoryOverride = null)
    {
        var scope = provider.CreateScope();
        var repo = new EfUserRepository(scope.ServiceProvider.GetRequiredService<GameDbContext>());
        var jwt = new JwtService("test-secret-used-only-by-this-suite");
        var sessions = new SessionStore();
        var httpClientFactory = httpClientFactoryOverride ?? scope.ServiceProvider.GetRequiredService<IHttpClientFactory>();
        // GuestAccountService needs a real CharacterService (to reuse ListCharactersAsync — see CLAUDE.md's
        // reuse mandate). TestServices.Build wires up CharacterService's exact constructor/DI graph the same
        // way server/src/Program.cs does, bound to this same `provider` so ListCharactersAsync sees the same
        // rows this test's own scopes write directly against the DB.
        var characters = TestServices.Build(provider: provider).Characters;
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), characters);
        var scopeFactory = provider.GetRequiredService<IServiceScopeFactory>();
        var contacts = new BotContactService(scopeFactory, new BotOptions(), new EngagementOptions(), EngagementTestKit.Data, Microsoft.Extensions.Logging.Abstractions.NullLogger<BotContactService>.Instance);
        var telegram = new TelegramLoginService(new TelegramOptions(), scopeFactory, contacts,
            Microsoft.Extensions.Logging.Abstractions.NullLogger<TelegramLoginService>.Instance);
        return new AuthController(repo, jwt, sessions, httpClientFactory, guestAccounts, telegram);
    }

    private static async Task<Character> AddCharacterAsync(IServiceProvider provider, int accountId, string name)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var character = new Character { AccountId = accountId, Name = name, Level = 1 };
        db.Characters.Add(character);
        await db.SaveChangesAsync();
        return character;
    }

    private static async Task<int> GetAccountIdByEmailAsync(IServiceProvider provider, string email)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Accounts.Where(a => a.Email == email).Select(a => a.Id).SingleAsync();
    }

    private static async Task<int> GetGuestAccountIdAsync(IServiceProvider provider)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        return await db.Accounts.Where(a => a.IsGuest).Select(a => a.Id).SingleAsync();
    }

    /// <summary>Fully offline stand-in for a real call to https://api.itch.io/profile, so
    /// <see cref="AuthController.Itch"/>'s guest-claim branch can be exercised without any network access —
    /// same spirit as this file's existing <c>services.AddHttpClient()</c> registration, which exists only
    /// so <see cref="AuthController"/>'s constructor resolves and is never itself invoked by any prior test.</summary>
    private sealed class FakeItchHandler : HttpMessageHandler
    {
        private readonly long _itchUserId;
        public FakeItchHandler(long itchUserId) => _itchUserId = itchUserId;

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var json = $"{{\"user\":{{\"id\":{_itchUserId},\"username\":\"tester\"}}}}";
            var response = new HttpResponseMessage(HttpStatusCode.OK)
            {
                Content = new StringContent(json, Encoding.UTF8, "application/json")
            };
            return Task.FromResult(response);
        }
    }

    private sealed class FakeHttpClientFactory : IHttpClientFactory
    {
        private readonly HttpMessageHandler _handler;
        public FakeHttpClientFactory(HttpMessageHandler handler) => _handler = handler;
        public HttpClient CreateClient(string name) => new HttpClient(_handler, disposeHandler: false);
    }

    private static IServiceProvider BuildProvider()
    {
        // The db name must be captured ONCE outside the lambda -- AddDbContext re-invokes this configure
        // delegate on every scope's DbContextOptions resolution (it's registered Scoped), so evaluating
        // Guid.NewGuid() inline here would hand every scope its own separate, empty in-memory database.
        var dbName = Guid.NewGuid().ToString();
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        services.AddHttpClient(); // AuthController's Itch endpoint needs IHttpClientFactory - none of these tests exercise it
        return services.BuildServiceProvider();
    }

    [Fact]
    public async Task Register_ThenLogin_WithMatchingCase_Succeeds()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var reg = await controller.Register(new RegisterRequest("Player@Example.com", "correct-password"));
        Assert.IsType<OkObjectResult>(reg);

        var login = await controller.Login(new LoginRequest("Player@Example.com", "correct-password"));
        Assert.IsType<OkObjectResult>(login);
    }

    /// <summary>
    /// Minimal repro, no server involved beyond a real <see cref="EfUserRepository"/>/EF InMemory
    /// <see cref="GameDbContext"/>: register with one casing of an email, then log in with a differently-
    /// cased (but otherwise identical) email and the correct password. A real player very plausibly types
    /// their email differently at login than at registration (autocapitalize, copy-paste from a mail client
    /// that displays it title-cased, etc.) — nothing anywhere in the stack (client or server) normalizes
    /// case before comparing (see <c>client/src/controller/AuthController.js</c>'s <c>login</c>/<c>register</c>,
    /// which pass the raw trimmed input straight through with no <c>.toLowerCase()</c>).
    /// </summary>
    [Fact(Skip = CaseSensitiveEmailBug)]
    public async Task Login_WithDifferentEmailCasingThanRegistered_StillSucceeds_ButIsWronglyRejected()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var reg = await controller.Register(new RegisterRequest("Player@Example.com", "correct-password"));
        Assert.IsType<OkObjectResult>(reg);

        var login = await controller.Login(new LoginRequest("player@example.com", "correct-password"));

        Assert.IsType<OkObjectResult>(login); // same mailbox, same password — only the case differs
    }

    /// <summary>
    /// The mirror gap on the write side: <see cref="AuthController.Register"/>'s only defense against a
    /// duplicate account is <see cref="EfUserRepository.FindByEmailAsync"/>'s exact-case match — so
    /// registering the same real mailbox a second time with different casing sails straight through the
    /// "email already registered" guard instead of being rejected.
    /// </summary>
    [Fact(Skip = CaseSensitiveEmailBug)]
    public async Task Register_WithDifferentEmailCasingThanAnExistingAccount_ShouldBeRejected_ButSucceeds()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var first = await controller.Register(new RegisterRequest("Player@Example.com", "pw1"));
        Assert.IsType<OkObjectResult>(first);

        var second = await controller.Register(new RegisterRequest("player@example.com", "pw2"));

        Assert.IsType<ConflictObjectResult>(second); // should be rejected as the same mailbox — actually succeeds
    }

    /// <summary>
    /// Traces the write-side gap above to its worst real consequence: <see cref="EfUserRepository.FindByEmailAsync"/>
    /// uses <c>SingleOrDefaultAsync</c>, which throws if more than one row matches. There's no unique index
    /// on <see cref="Account.Email"/> at the DB level either (confirmed via
    /// <c>server/src/Migrations/20260630090139_InitAuth.cs</c> — the Email column is plain <c>text</c>, no
    /// <c>CreateIndex(..., unique: true)</c> anywhere), so the only thing standing between "two rows, same
    /// email" and this crash is the exact-case application check the two tests above already show is
    /// bypassable by casing alone — and, independent of casing entirely, is a plain TOCTOU race for two
    /// truly concurrent same-case registrations (two scoped repository instances, as two real overlapping
    /// HTTP requests would each get, both checking before either inserts). Once such a state exists, EVERY
    /// future login attempt for that email — not just the offending registration — throws instead of
    /// succeeding or failing cleanly.
    /// </summary>
    [Fact]
    public async Task FindByEmail_WithTwoAccountsSharingAnEmail_ThrowsInsteadOfResolvingCleanly()
    {
        var provider = BuildProvider();
        using (var scopeA = provider.CreateScope())
        using (var scopeB = provider.CreateScope())
        {
            var repoA = new EfUserRepository(scopeA.ServiceProvider.GetRequiredService<GameDbContext>());
            var repoB = new EfUserRepository(scopeB.ServiceProvider.GetRequiredService<GameDbContext>());

            // Both "requests" check before either commits -- exactly what two real concurrent Register
            // calls would each observe, since nothing serializes them and there's no DB-level constraint.
            Assert.Null(await repoA.FindByEmailAsync("racer@example.com"));
            Assert.Null(await repoB.FindByEmailAsync("racer@example.com"));

            await repoA.CreateAsync(new Account { Email = "racer@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow });
            await repoB.CreateAsync(new Account { Email = "racer@example.com", PasswordHash = "y", CreatedAt = DateTime.UtcNow });
        }

        using var checkScope = provider.CreateScope();
        var db = checkScope.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(2, await db.Accounts.CountAsync(a => a.Email == "racer@example.com")); // nothing stopped the second insert

        var repo = new EfUserRepository(db);
        await Assert.ThrowsAsync<InvalidOperationException>(() => repo.FindByEmailAsync("racer@example.com"));
    }

    // ---- POST /api/auth/guest ----

    [Fact]
    public async Task Guest_CreatesGuestAccount_AndReturnsValidSession()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var result = await controller.Guest();
        var ok = Assert.IsType<OkObjectResult>(result);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.True(auth.IsGuest);
        Assert.False(string.IsNullOrEmpty(auth.AccessToken));
        Assert.False(string.IsNullOrEmpty(auth.SessionId));
        Assert.Null(auth.Outcome);

        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var account = await db.Accounts.SingleAsync();
        Assert.True(account.IsGuest);
        Assert.Null(account.MergedIntoAccountId);
    }

    // ---- GuestAccountService.ResolveClaimAsync — the shared merge-or-switch core, tested directly so
    // Login/Register/Itch's own tests below only need one thin smoke test each rather than re-deriving
    // every branch of this decision per endpoint. ----

    [Fact]
    public async Task ResolveClaim_TargetEmpty_MergesGuestCharactersAndMarksGuestSpent()
    {
        var provider = BuildProvider();
        using var bundle = TestServices.Build(provider: provider);
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), bundle.Characters);

        var guest = await guestAccounts.CreateGuestAccountAsync();
        await AddCharacterAsync(provider, guest.Id, "GuestHeroA");
        await AddCharacterAsync(provider, guest.Id, "GuestHeroB");

        Account target;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            target = new Account { Email = "resolve-merge-target@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
            db.Accounts.Add(target);
            await db.SaveChangesAsync();
        }

        var result = await guestAccounts.ResolveClaimAsync(guest, target);

        Assert.Equal("merged", result.Outcome);
        Assert.Equal(2, result.GuestCharacterCount);

        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(2, await vdb.Characters.CountAsync(c => c.AccountId == target.Id));
        Assert.Equal(0, await vdb.Characters.CountAsync(c => c.AccountId == guest.Id));
        var guestRow = await vdb.Accounts.SingleAsync(a => a.Id == guest.Id);
        Assert.Equal(target.Id, guestRow.MergedIntoAccountId);
    }

    [Fact]
    public async Task ResolveClaim_TargetHasCharacters_Switches_NoDbChangesAtAll()
    {
        var provider = BuildProvider();
        using var bundle = TestServices.Build(provider: provider);
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), bundle.Characters);

        var guest = await guestAccounts.CreateGuestAccountAsync();
        await AddCharacterAsync(provider, guest.Id, "GuestHeroC");

        Account target;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            target = new Account { Email = "resolve-switch-target@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
            db.Accounts.Add(target);
            await db.SaveChangesAsync();
        }
        await AddCharacterAsync(provider, target.Id, "TargetHero");

        var result = await guestAccounts.ResolveClaimAsync(guest, target);

        Assert.Equal("switched", result.Outcome);
        Assert.Equal(1, result.GuestCharacterCount);

        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        var guestChar = await vdb.Characters.SingleAsync(c => c.Name == "GuestHeroC");
        Assert.Equal(guest.Id, guestChar.AccountId); // untouched
        var guestRow = await vdb.Accounts.SingleAsync(a => a.Id == guest.Id);
        Assert.Null(guestRow.MergedIntoAccountId); // untouched — "switched" writes nothing
    }

    [Fact]
    public async Task ResolveClaim_GuestWithZeroCharacters_IsANoOp()
    {
        var provider = BuildProvider();
        using var bundle = TestServices.Build(provider: provider);
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), bundle.Characters);

        var guest = await guestAccounts.CreateGuestAccountAsync(); // zero characters
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var target = new Account { Email = "resolve-empty-guest@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
        db.Accounts.Add(target);
        await db.SaveChangesAsync();

        var result = await guestAccounts.ResolveClaimAsync(guest, target);

        Assert.Null(result.Outcome);
        Assert.Equal(0, result.GuestCharacterCount);
    }

    [Fact]
    public async Task ResolveClaim_NonGuestAccount_IsANoOp_EvenWithCharactersAndEmptyTarget()
    {
        var provider = BuildProvider();
        using var bundle = TestServices.Build(provider: provider);
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), bundle.Characters);

        Account notAGuest;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            notAGuest = new Account { Email = "not-a-guest@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow, IsGuest = false };
            db.Accounts.Add(notAGuest);
            var target0 = new Account { Email = "resolve-nonguest-target@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
            db.Accounts.Add(target0);
            await db.SaveChangesAsync();
        }
        await AddCharacterAsync(provider, notAGuest.Id, "NotAGuestHero");
        var target = await GetAccountIdByEmailAsync(provider, "resolve-nonguest-target@example.com");

        using var verifyScope = provider.CreateScope();
        var vdb0 = verifyScope.ServiceProvider.GetRequiredService<GameDbContext>();
        var targetAccount = await vdb0.Accounts.SingleAsync(a => a.Id == target);

        var result = await guestAccounts.ResolveClaimAsync(notAGuest, targetAccount);

        Assert.Null(result.Outcome);
    }

    [Fact]
    public async Task ResolveClaim_AlreadyMergedGuest_IsANoOp_CannotBeClaimedTwice()
    {
        var provider = BuildProvider();
        using var bundle = TestServices.Build(provider: provider);
        var guestAccounts = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), bundle.Characters);

        var guest = await guestAccounts.CreateGuestAccountAsync();
        await AddCharacterAsync(provider, guest.Id, "SpentGuestHero");

        Account firstTarget, secondTarget;
        using (var scope = provider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            firstTarget = new Account { Email = "already-merged-first@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
            secondTarget = new Account { Email = "already-merged-second@example.com", PasswordHash = "x", CreatedAt = DateTime.UtcNow };
            db.Accounts.AddRange(firstTarget, secondTarget);
            await db.SaveChangesAsync();
        }

        var first = await guestAccounts.ResolveClaimAsync(guest, firstTarget);
        Assert.Equal("merged", first.Outcome);

        // Re-fetch the guest row — it's now spent (MergedIntoAccountId set).
        using var reScope = provider.CreateScope();
        var rdb = reScope.ServiceProvider.GetRequiredService<GameDbContext>();
        var spentGuest = await rdb.Accounts.SingleAsync(a => a.Id == guest.Id);

        var second = await guestAccounts.ResolveClaimAsync(spentGuest, secondTarget);

        Assert.Null(second.Outcome); // already spent — can't be claimed again
        Assert.Equal(0, await rdb.Characters.CountAsync(c => c.AccountId == secondTarget.Id));
    }

    // ---- Login/Register/Itch guest-claim smoke tests — each endpoint's own thin wiring check, since the
    // merge-or-switch decision itself is already covered above. ----

    [Fact]
    public async Task Login_WithGuestClaim_TargetEmpty_MergesGuestCharacters()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        Assert.IsType<OkObjectResult>(await controller.Register(new RegisterRequest("login-merge-target@example.com", "pw")));

        var guestResult = Assert.IsType<AuthResult>(Assert.IsType<OkObjectResult>(await controller.Guest()).Value);
        var guestAccountId = await GetGuestAccountIdAsync(provider);
        await AddCharacterAsync(provider, guestAccountId, "LoginGuestHero");

        var loginResult = await controller.Login(new LoginRequest("login-merge-target@example.com", "pw", guestResult.AccessToken, guestResult.SessionId));
        var ok = Assert.IsType<OkObjectResult>(loginResult);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.Equal("merged", auth.Outcome);
        Assert.Equal(1, auth.GuestCharacterCount);

        var targetAccountId = await GetAccountIdByEmailAsync(provider, "login-merge-target@example.com");
        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        var reassigned = await vdb.Characters.SingleAsync(c => c.Name == "LoginGuestHero");
        Assert.Equal(targetAccountId, reassigned.AccountId);
        var guestRow = await vdb.Accounts.SingleAsync(a => a.Id == guestAccountId);
        Assert.Equal(targetAccountId, guestRow.MergedIntoAccountId);
    }

    [Fact]
    public async Task Login_WithGuestClaim_TargetHasCharacters_Switches_NoCharactersOrAccountsChanged()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        Assert.IsType<OkObjectResult>(await controller.Register(new RegisterRequest("login-switch-target@example.com", "pw")));
        var targetAccountId = await GetAccountIdByEmailAsync(provider, "login-switch-target@example.com");
        await AddCharacterAsync(provider, targetAccountId, "ExistingTargetHero");

        var guestResult = Assert.IsType<AuthResult>(Assert.IsType<OkObjectResult>(await controller.Guest()).Value);
        var guestAccountId = await GetGuestAccountIdAsync(provider);
        await AddCharacterAsync(provider, guestAccountId, "LoginGuestHero2");

        var loginResult = await controller.Login(new LoginRequest("login-switch-target@example.com", "pw", guestResult.AccessToken, guestResult.SessionId));
        var ok = Assert.IsType<OkObjectResult>(loginResult);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.Equal("switched", auth.Outcome);
        Assert.Equal(1, auth.GuestCharacterCount);

        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        var guestChar = await vdb.Characters.SingleAsync(c => c.Name == "LoginGuestHero2");
        Assert.Equal(guestAccountId, guestChar.AccountId); // unchanged — no reassignment on switch
        var guestRow = await vdb.Accounts.SingleAsync(a => a.Id == guestAccountId);
        Assert.Null(guestRow.MergedIntoAccountId); // unchanged
    }

    [Fact]
    public async Task Login_WithNoGuestFields_BehavesExactlyAsBefore_OutcomeStaysDefault()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        Assert.IsType<OkObjectResult>(await controller.Register(new RegisterRequest("plain-login@example.com", "pw")));
        var loginResult = await controller.Login(new LoginRequest("plain-login@example.com", "pw"));

        var ok = Assert.IsType<OkObjectResult>(loginResult);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.False(auth.IsGuest);
        Assert.Null(auth.Outcome);
        Assert.Equal(0, auth.GuestCharacterCount);
    }

    [Fact]
    public async Task Register_WithNoGuestFields_KeepsOriginalMessageShape_WithNoSession()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var result = await controller.Register(new RegisterRequest("plain-register@example.com", "pw"));

        var ok = Assert.IsType<OkObjectResult>(result);
        Assert.IsNotType<AuthResult>(ok.Value); // still the old bare { message = "registered" } shape
        var messageProp = ok.Value.GetType().GetProperty("message");
        Assert.NotNull(messageProp);
        Assert.Equal("registered", messageProp.GetValue(ok.Value));
    }

    [Fact]
    public async Task Register_WithGuestClaim_ReturnsFullAuthResultWithASession_AndAlwaysMerges()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider);

        var guestResult = Assert.IsType<AuthResult>(Assert.IsType<OkObjectResult>(await controller.Guest()).Value);
        var guestAccountId = await GetGuestAccountIdAsync(provider);
        await AddCharacterAsync(provider, guestAccountId, "RegisterGuestHero");

        var result = await controller.Register(new RegisterRequest("guest-claiming-register@example.com", "pw", guestResult.AccessToken, guestResult.SessionId));

        var ok = Assert.IsType<OkObjectResult>(result);
        var auth = Assert.IsType<AuthResult>(ok.Value); // new shape: a real session, unlike the plain-registration branch above

        Assert.True(auth.Success);
        Assert.False(string.IsNullOrEmpty(auth.AccessToken));
        Assert.False(string.IsNullOrEmpty(auth.SessionId));
        // A freshly-registered account is always empty, so this can only ever be "merged", never "switched".
        Assert.Equal("merged", auth.Outcome);
        Assert.Equal(1, auth.GuestCharacterCount);

        var newAccountId = await GetAccountIdByEmailAsync(provider, "guest-claiming-register@example.com");
        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        var reassigned = await vdb.Characters.SingleAsync(c => c.Name == "RegisterGuestHero");
        Assert.Equal(newAccountId, reassigned.AccountId);
    }

    [Fact]
    public async Task Itch_WithGuestClaim_TargetEmpty_MergesGuestCharacters()
    {
        var provider = BuildProvider();
        var httpFactory = new FakeHttpClientFactory(new FakeItchHandler(itchUserId: 918273));
        var controller = BuildController(provider, httpFactory);

        var guestResult = Assert.IsType<AuthResult>(Assert.IsType<OkObjectResult>(await controller.Guest()).Value);
        var guestAccountId = await GetGuestAccountIdAsync(provider);
        await AddCharacterAsync(provider, guestAccountId, "ItchGuestHero");

        var itchResult = await controller.Itch(new ItchLoginRequest("fake-itch-token", guestResult.AccessToken, guestResult.SessionId));
        var ok = Assert.IsType<OkObjectResult>(itchResult);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.Equal("merged", auth.Outcome);
        Assert.Equal(1, auth.GuestCharacterCount);

        var itchAccountId = await GetAccountIdByEmailAsync(provider, "itch-918273@itch.local");
        using var verify = provider.CreateScope();
        var vdb = verify.ServiceProvider.GetRequiredService<GameDbContext>();
        var reassigned = await vdb.Characters.SingleAsync(c => c.Name == "ItchGuestHero");
        Assert.Equal(itchAccountId, reassigned.AccountId);
    }

    [Fact]
    public async Task Itch_WithNoGuestFields_BehavesExactlyAsBefore_OutcomeStaysDefault()
    {
        var provider = BuildProvider();
        var httpFactory = new FakeHttpClientFactory(new FakeItchHandler(itchUserId: 445566));
        var controller = BuildController(provider, httpFactory);

        var itchResult = await controller.Itch(new ItchLoginRequest("fake-itch-token"));
        var ok = Assert.IsType<OkObjectResult>(itchResult);
        var auth = Assert.IsType<AuthResult>(ok.Value);

        Assert.True(auth.Success);
        Assert.False(auth.IsGuest);
        Assert.Null(auth.Outcome);
        Assert.Equal(0, auth.GuestCharacterCount);
    }
}
