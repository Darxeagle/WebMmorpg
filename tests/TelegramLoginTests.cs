using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>
/// Telegram Mini App login: the pure initData validator (<see cref="TelegramInitData"/>), the account lookup
/// (<see cref="TelegramLoginService"/>) and POST /api/auth/telegram (<see cref="AuthController.Telegram"/>).
/// Every token here is made up for the test; the real bot token never appears in the repo.
/// </summary>
public class TelegramLoginTests
{
    private const string FakeToken = "123456:TEST-not-a-real-bot-token";
    private static readonly DateTimeOffset Now = new(2026, 10, 23, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan MaxAge = TimeSpan.FromHours(24);

    // --- helpers: sign data the way Telegram does ------------------------------------------------------------------

    private static string Enc(string s) => Uri.EscapeDataString(s);

    /// <summary>A signed initData query string for <paramref name="fields"/> (the hash is added; fields are written in the given order).</summary>
    private static string Sign(IEnumerable<KeyValuePair<string, string>> fields, string token = FakeToken)
    {
        var list = fields.ToList();
        var hash = Convert.ToHexString(TelegramInitData.ComputeHash(list.ToDictionary(kv => kv.Key, kv => kv.Value), token)).ToLowerInvariant();
        list.Add(new("hash", hash));
        return string.Join('&', list.Select(kv => $"{Enc(kv.Key)}={Enc(kv.Value)}"));
    }

    private static string UserJson(long id = 999000111, string first = "Tester", string? username = "tester_x") =>
        "{\"id\":" + id + ",\"first_name\":" + System.Text.Json.JsonSerializer.Serialize(first) +
        (username == null ? "" : ",\"username\":\"" + username + "\"") + ",\"language_code\":\"en\"}";

    private static List<KeyValuePair<string, string>> Fields(DateTimeOffset? authDate = null, string? user = null) => new()
    {
        new("query_id", "AAHdF6IQAAAAAN0XohDhrOrc"),
        new("user", user ?? UserJson()),
        new("auth_date", (authDate ?? Now).ToUnixTimeSeconds().ToString()),
    };

    // --- the validator ---------------------------------------------------------------------------------------------

    [Fact]
    public void Valid_data_is_accepted_and_the_user_is_read()
    {
        var r = TelegramInitData.Validate(Sign(Fields()), FakeToken, Now, MaxAge);
        Assert.True(r.Ok);
        Assert.Equal(999000111, r.User!.Id);
        Assert.Equal("Tester", r.User.FirstName);
        Assert.Equal("tester_x", r.User.Username);
        Assert.Equal("en", r.User.LanguageCode);
        Assert.Equal(Now, r.AuthDate);
    }

    private static string WithWriteAccess(string flagJson) => UserJson().TrimEnd('}') + ",\"allows_write_to_pm\":" + flagJson + "}";

    [Theory]
    [InlineData("true", true)]
    [InlineData("false", false)]
    [InlineData("\"yes\"", null)] // not a boolean: unknown
    [InlineData("1", null)]
    public void The_signed_write_access_flag_is_read_and_anything_but_a_boolean_is_unknown(string flagJson, bool? expected)
    {
        var r = TelegramInitData.Validate(Sign(Fields(user: WithWriteAccess(flagJson))), FakeToken, Now, MaxAge);
        Assert.True(r.Ok);
        Assert.Equal(expected, r.User!.AllowsWriteToPm);
    }

    [Fact]
    public void Without_the_write_access_field_it_is_unknown_not_false()
    {
        Assert.Null(TelegramInitData.Validate(Sign(Fields()), FakeToken, Now, MaxAge).User!.AllowsWriteToPm);
    }

    [Fact]
    public void A_write_access_flag_added_after_signing_is_a_bad_signature()
    {
        var signed = Sign(Fields());
        var forged = signed.Replace(Enc("\"language_code\":\"en\"}"), Enc("\"language_code\":\"en\",\"allows_write_to_pm\":true}"));
        Assert.NotEqual(signed, forged);
        Assert.Equal(TelegramInitDataError.BadSignature, TelegramInitData.Validate(forged, FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void The_order_of_the_fields_in_the_string_does_not_matter()
    {
        var forward = Fields();
        var reversed = Fields();
        reversed.Reverse();
        Assert.True(TelegramInitData.Validate(Sign(forward), FakeToken, Now, MaxAge).Ok);
        Assert.True(TelegramInitData.Validate(Sign(reversed), FakeToken, Now, MaxAge).Ok);
    }

    [Fact]
    public void A_signature_field_is_part_of_the_signed_text()
    {
        // Newer Telegram clients add `signature` (for third parties); the classic hash covers it like any other field.
        var fields = Fields();
        fields.Add(new("signature", "abc_DEF-123"));
        Assert.True(TelegramInitData.Validate(Sign(fields), FakeToken, Now, MaxAge).Ok);
    }

    [Fact]
    public void Unicode_names_survive_the_percent_encoding()
    {
        var user = UserJson(first: "Максим ❤ O'Neil \"Q\"");
        var r = TelegramInitData.Validate(Sign(Fields(user: user)), FakeToken, Now, MaxAge);
        Assert.True(r.Ok);
        Assert.Equal("Максим ❤ O'Neil \"Q\"", r.User!.FirstName);
    }

    [Fact]
    public void A_plus_in_the_query_is_a_space_like_in_the_reference_implementations()
    {
        var signed = Sign(Fields(user: UserJson(first: "Mary Ann")));
        var withPlus = signed.Replace("Mary%20Ann", "Mary+Ann");
        Assert.NotEqual(signed, withPlus);
        var r = TelegramInitData.Validate(withPlus, FakeToken, Now, MaxAge);
        Assert.True(r.Ok);
        Assert.Equal("Mary Ann", r.User!.FirstName);
    }

    [Fact]
    public void A_tampered_hash_is_a_bad_signature()
    {
        var signed = Sign(Fields());
        var idx = signed.LastIndexOf("hash=", StringComparison.Ordinal) + 5;
        var flipped = signed[..idx] + (signed[idx] == '0' ? '1' : '0') + signed[(idx + 1)..];
        Assert.Equal(TelegramInitDataError.BadSignature, TelegramInitData.Validate(flipped, FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void A_tampered_field_is_a_bad_signature()
    {
        var signed = Sign(Fields(user: UserJson(id: 999000111)));
        var forged = signed.Replace("999000111", "999000112");
        Assert.NotEqual(signed, forged);
        Assert.Equal(TelegramInitDataError.BadSignature, TelegramInitData.Validate(forged, FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void Data_signed_with_another_token_is_a_bad_signature()
    {
        var signed = Sign(Fields(), "999:other-bot");
        Assert.Equal(TelegramInitDataError.BadSignature, TelegramInitData.Validate(signed, FakeToken, Now, MaxAge).Error);
    }

    [Theory]
    [InlineData("")]
    [InlineData("hash=abc")]
    [InlineData("user=%7B%7D&auth_date=1")]            // no hash
    [InlineData("a=1&a=2&hash=00")]                    // a repeated field
    [InlineData("=1&hash=00")]                         // a pair without a key
    public void Garbage_is_malformed_or_bad_never_ok(string text)
    {
        Assert.False(TelegramInitData.Validate(text, FakeToken, Now, MaxAge).Ok);
    }

    [Fact]
    public void A_hash_that_is_not_64_hex_digits_is_a_bad_signature()
    {
        Assert.Equal(TelegramInitDataError.BadSignature,
            TelegramInitData.Validate("auth_date=1&hash=zz", FakeToken, Now, MaxAge).Error);
        Assert.Equal(TelegramInitDataError.BadSignature,
            TelegramInitData.Validate("auth_date=1&hash=" + new string('g', 64), FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void Too_long_data_is_malformed_without_being_hashed()
    {
        var huge = "x=" + new string('a', TelegramInitData.MaxLength);
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(huge, FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void An_empty_bot_token_never_validates_anything()
    {
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(Sign(Fields(), ""), "", Now, MaxAge).Error);
    }

    [Fact]
    public void Missing_auth_date_or_user_is_malformed_even_when_signed()
    {
        var noDate = Fields().Where(f => f.Key != "auth_date").ToList();
        var noUser = Fields().Where(f => f.Key != "user").ToList();
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(Sign(noDate), FakeToken, Now, MaxAge).Error);
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(Sign(noUser), FakeToken, Now, MaxAge).Error);
    }

    [Theory]
    [InlineData("not json")]
    [InlineData("[1]")]
    [InlineData("{\"first_name\":\"x\"}")]            // no id
    [InlineData("{\"id\":\"5\"}")]                    // id is not a number
    [InlineData("{\"id\":0}")]
    [InlineData("{\"id\":-3}")]
    public void A_bad_user_object_is_malformed_even_when_signed(string user)
    {
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(Sign(Fields(user: user)), FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void Data_older_than_the_limit_is_expired_and_exactly_the_limit_is_fine()
    {
        Assert.Equal(TelegramInitDataError.Expired,
            TelegramInitData.Validate(Sign(Fields(Now - MaxAge - TimeSpan.FromSeconds(1))), FakeToken, Now, MaxAge).Error);
        Assert.True(TelegramInitData.Validate(Sign(Fields(Now - MaxAge)), FakeToken, Now, MaxAge).Ok);
    }

    [Fact]
    public void Data_from_the_future_beyond_the_skew_is_refused()
    {
        Assert.True(TelegramInitData.Validate(Sign(Fields(Now + TimeSpan.FromSeconds(60))), FakeToken, Now, MaxAge).Ok);
        Assert.Equal(TelegramInitDataError.FromTheFuture,
            TelegramInitData.Validate(Sign(Fields(Now + TimeSpan.FromSeconds(61))), FakeToken, Now, MaxAge).Error);
    }

    [Fact]
    public void An_absurd_auth_date_is_malformed_not_a_crash()
    {
        var fields = Fields();
        fields[2] = new("auth_date", "99999999999999999");
        Assert.Equal(TelegramInitDataError.Malformed, TelegramInitData.Validate(Sign(fields), FakeToken, Now, MaxAge).Error);
    }

    // --- the service and the endpoint -------------------------------------------------------------------------------

    private static IServiceProvider BuildProvider()
    {
        var dbName = Guid.NewGuid().ToString(); // captured once: every scope must see the same in-memory database
        var services = new ServiceCollection();
        services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        return services.BuildServiceProvider();
    }

    private static TelegramLoginService BuildService(IServiceProvider provider, string? token = FakeToken)
    {
        var scopeFactory = provider.GetRequiredService<IServiceScopeFactory>();
        var contacts = new BotContactService(scopeFactory, new BotOptions(), new EngagementOptions(), EngagementTestKit.Data, NullLogger<BotContactService>.Instance);
        return new(new TelegramOptions { BotToken = token }, scopeFactory, contacts, NullLogger<TelegramLoginService>.Instance);
    }

    private static AuthController BuildController(IServiceProvider provider, TelegramLoginService telegram, string ip = "10.0.0.1")
    {
        var scope = provider.CreateScope();
        var repo = new EfUserRepository(scope.ServiceProvider.GetRequiredService<GameDbContext>());
        var characters = TestServices.Build(provider: provider).Characters;
        var guests = new GuestAccountService(provider.GetRequiredService<IServiceScopeFactory>(), characters);
        var http = new DefaultHttpContext();
        http.Connection.RemoteIpAddress = IPAddress.Parse(ip);
        return new AuthController(repo, new JwtService("test-secret-used-only-by-this-suite"), new SessionStore(), null!, guests, telegram)
        {
            ControllerContext = new ControllerContext { HttpContext = http },
        };
    }

    private static string FreshInitData(long id = 999000111, string first = "Tester", string? username = "tester_x") =>
        Sign(Fields(DateTimeOffset.UtcNow, UserJson(id, first, username)));

    [Fact]
    public async Task First_login_creates_a_telegram_account_and_a_second_login_finds_it()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));

        var first = Assert.IsType<OkObjectResult>(await controller.Telegram(new TelegramLoginRequest(FreshInitData())));
        var firstResult = Assert.IsType<AuthResult>(first.Value);
        Assert.True(firstResult.Success);
        Assert.False(firstResult.IsGuest);
        Assert.False(string.IsNullOrEmpty(firstResult.AccessToken));
        Assert.False(string.IsNullOrEmpty(firstResult.SessionId));

        var second = Assert.IsType<AuthResult>(Assert.IsType<OkObjectResult>(await controller.Telegram(new TelegramLoginRequest(FreshInitData()))).Value);
        Assert.NotEqual(firstResult.SessionId, second.SessionId); // a fresh session each time

        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var accounts = await db.Accounts.ToListAsync();
        var account = Assert.Single(accounts); // one Telegram user is one account
        Assert.Equal(999000111, account.TelegramId);
        Assert.Equal("tester_x", account.TelegramUsername);
        Assert.False(account.IsGuest);
        Assert.Equal("tg-999000111@telegram.local", account.Email);
        Assert.Empty(await db.Characters.ToListAsync()); // no character is made for you
    }

    [Fact]
    public async Task Different_telegram_users_get_different_accounts_and_a_changed_username_is_kept_current()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));
        await controller.Telegram(new TelegramLoginRequest(FreshInitData(id: 999000111, username: "old_name")));
        await controller.Telegram(new TelegramLoginRequest(FreshInitData(id: 999000222)));
        await controller.Telegram(new TelegramLoginRequest(FreshInitData(id: 999000111, username: "new_name")));

        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        Assert.Equal(2, await db.Accounts.CountAsync());
        Assert.Equal("new_name", (await db.Accounts.SingleAsync(a => a.TelegramId == 999000111)).TelegramUsername);
    }

    [Fact]
    public async Task A_login_is_recorded_as_a_bot_contact_linked_to_the_account_with_the_signed_write_access()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));

        await controller.Telegram(new TelegramLoginRequest(Sign(Fields(DateTimeOffset.UtcNow, WithWriteAccess("true")))));
        await controller.Telegram(new TelegramLoginRequest(FreshInitData())); // a later login that no longer carries the flag

        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var account = await db.Accounts.SingleAsync();
        var contact = await db.TelegramContacts.SingleAsync();
        Assert.Equal(999000111, contact.TelegramId);
        Assert.Equal(account.Id, contact.AccountId);
        Assert.Equal("tester_x", contact.Username);
        Assert.True(contact.FirstLoginWriteAccess);
        Assert.NotNull(contact.AllowedAtUtc);
        Assert.Equal(new bool?[] { true, false }, (await db.BotEvents.OrderBy(e => e.Id).ToListAsync()).Select(e => e.WriteAccess));
    }

    [Fact]
    public async Task A_login_that_cannot_be_recorded_still_succeeds()
    {
        var provider = BuildProvider();
        var brokenContacts = new BotContactService(new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(), // no database behind it: recording throws
            new BotOptions(), new EngagementOptions(), EngagementTestKit.Data, NullLogger<BotContactService>.Instance);
        var service = new TelegramLoginService(new TelegramOptions { BotToken = FakeToken }, provider.GetRequiredService<IServiceScopeFactory>(), brokenContacts, NullLogger<TelegramLoginService>.Instance);
        var controller = BuildController(provider, service);

        Assert.IsType<OkObjectResult>(await controller.Telegram(new TelegramLoginRequest(FreshInitData())));

        using var scope = provider.CreateScope();
        Assert.Equal(1, await scope.ServiceProvider.GetRequiredService<GameDbContext>().Accounts.CountAsync()); // the account is there; only the bookkeeping failed
    }

    [Fact]
    public async Task Tampered_data_is_401_and_makes_no_account()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));
        var forged = FreshInitData().Replace("999000111", "999000112");

        Assert.IsType<UnauthorizedObjectResult>(await controller.Telegram(new TelegramLoginRequest(forged)));
        using var scope = provider.CreateScope();
        Assert.Equal(0, await scope.ServiceProvider.GetRequiredService<GameDbContext>().Accounts.CountAsync());
        Assert.Equal(0, await scope.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.CountAsync()); // forged data leaves no bot contact either
    }

    [Fact]
    public async Task Old_data_is_401()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));
        var old = Sign(Fields(DateTimeOffset.UtcNow - TimeSpan.FromDays(2)));
        Assert.IsType<UnauthorizedObjectResult>(await controller.Telegram(new TelegramLoginRequest(old)));
    }

    [Fact]
    public async Task Without_a_bot_token_the_endpoint_is_503()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider, token: null));
        var result = Assert.IsType<ObjectResult>(await controller.Telegram(new TelegramLoginRequest(FreshInitData())));
        Assert.Equal(503, result.StatusCode);
        Assert.Contains("telegram_login_not_configured", System.Text.Json.JsonSerializer.Serialize(result.Value));
    }

    [Fact]
    public async Task A_missing_body_field_is_400()
    {
        var provider = BuildProvider();
        var controller = BuildController(provider, BuildService(provider));
        Assert.IsType<BadRequestObjectResult>(await controller.Telegram(new TelegramLoginRequest("")));
        Assert.IsType<BadRequestObjectResult>(await controller.Telegram(new TelegramLoginRequest(null)));
    }

    [Fact]
    public async Task One_ip_gets_429_past_the_limit_and_another_ip_is_unaffected()
    {
        var provider = BuildProvider();
        var service = BuildService(provider);
        var noisy = BuildController(provider, service, ip: "10.0.0.7");
        for (int i = 0; i < TelegramLoginService.RequestsPerMinutePerIp; i++)
            Assert.IsType<UnauthorizedObjectResult>(await noisy.Telegram(new TelegramLoginRequest("auth_date=1&hash=" + new string('0', 64))));

        var over = Assert.IsType<ObjectResult>(await noisy.Telegram(new TelegramLoginRequest(FreshInitData())));
        Assert.Equal(429, over.StatusCode);

        var other = BuildController(provider, service, ip: "10.0.0.8");
        Assert.IsType<OkObjectResult>(await other.Telegram(new TelegramLoginRequest(FreshInitData())));
    }

    [Fact]
    public void The_options_never_print_the_token()
    {
        var options = new TelegramOptions { BotToken = FakeToken };
        Assert.DoesNotContain(FakeToken, options.ToString());
        Assert.DoesNotContain("TEST-not-a-real", options.ToString());
    }

    [Fact]
    public void The_rate_limiter_resets_after_its_window()
    {
        var limiter = new SimpleRateLimiter(2, TimeSpan.FromMinutes(1));
        Assert.True(limiter.TryHit("a", Now));
        Assert.True(limiter.TryHit("a", Now));
        Assert.False(limiter.TryHit("a", Now));
        Assert.True(limiter.TryHit("b", Now));
        Assert.True(limiter.TryHit("a", Now + TimeSpan.FromMinutes(1)));
    }
}
