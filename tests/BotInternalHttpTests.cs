using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Xunit;

/// <summary>
/// <c>/internal/bot</c> over real HTTP: a minimal Kestrel host (loopback, a free port, in-memory database) with just the controller and what it needs, so the route,
/// the DI-resolved guard, the JSON casing, the automatic 400 for a bad body and the 4 KB body cap are checked as the bot will meet them, not only as C# calls.
/// </summary>
public class BotInternalHttpTests : IAsyncLifetime
{
    private WebApplication? _app;
    private HttpClient _http = null!;
    private IServiceProvider _services = null!;

    public async Task InitializeAsync() => await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret, Username = BotTestKit.BotName });

    public async Task DisposeAsync()
    {
        _http?.Dispose();
        if (_app != null) await _app.DisposeAsync();
    }

    private async Task StartAsync(BotOptions bot, EngagementOptions? engagement = null, EngagementData? data = null)
    {
        if (_app != null) await _app.DisposeAsync();
        var dbName = Guid.NewGuid().ToString();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Logging.ClearProviders();
        builder.Services.AddControllers().AddApplicationPart(typeof(BotInternalController).Assembly);
        builder.Services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(dbName));
        builder.Services.AddSingleton(bot);
        builder.Services.AddSingleton(engagement ?? new EngagementOptions());
        builder.Services.AddSingleton(data ?? EngagementTestKit.Data);
        builder.Services.AddSingleton<BotContactService>();
        builder.Services.AddSingleton<BotSecretFilter>();
        // The engagement service needs the running game: a test world over the same database stands in for it.
        builder.Services.AddSingleton(sp => TestServices.Build(provider: sp));
        builder.Services.AddSingleton(sp => EngagementTestKit.Engagement(sp, sp.GetRequiredService<TestServiceBundle>(), sp.GetRequiredService<EngagementOptions>(), sp.GetRequiredService<BotContactService>(), sp.GetRequiredService<EngagementData>()));
        _app = builder.Build();
        _app.UseRouting();
        _app.MapControllers();
        await _app.StartAsync();
        _services = _app.Services;
        _http = new HttpClient { BaseAddress = new Uri(_app.Urls.First()) };
    }

    private Task<HttpResponseMessage> SendAsync(HttpMethod method, string path, string? body = null, string? secret = BotTestKit.Secret)
    {
        var request = new HttpRequestMessage(method, path);
        if (secret != null)
            request.Headers.Add("X-Bot-Secret", secret);
        if (body != null)
            request.Content = new StringContent(body, Encoding.UTF8, "application/json");
        return _http.SendAsync(request);
    }

    private static async Task<string> BodyAsync(HttpResponseMessage response) => await response.Content.ReadAsStringAsync();

    [Fact]
    public async Task The_endpoints_live_under_internal_bot_and_answer_the_documented_json()
    {
        var started = await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1001,\"username\":\"tester\"}");
        Assert.Equal(HttpStatusCode.OK, started.StatusCode);
        Assert.Equal("application/json", started.Content.Headers.ContentType!.MediaType);
        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":false}", await BodyAsync(started));
        Assert.Equal("{\"reachable\":true,\"firstStart\":false,\"canCreate\":false}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1001}")));

        Assert.Equal("{\"ok\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/blocked", "{\"telegramId\":1001,\"blocked\":true}")));

        var stats = await SendAsync(HttpMethod.Get, "/internal/bot/stats?days=2");
        Assert.Equal(HttpStatusCode.OK, stats.StatusCode);
        using var doc = JsonDocument.Parse(await BodyAsync(stats));
        Assert.Equal(new[] { "generatedAtUtc", "now", "days" }, doc.RootElement.EnumerateObject().Select(p => p.Name));
        Assert.Equal(1, doc.RootElement.GetProperty("now").GetProperty("contacts").GetInt32());
        Assert.Equal(1, doc.RootElement.GetProperty("now").GetProperty("blocked").GetInt32());
        Assert.Equal(2, doc.RootElement.GetProperty("days").GetArrayLength());
        Assert.Equal(1, doc.RootElement.GetProperty("days")[1].GetProperty("blocked").GetInt32());
        Assert.Equal(1, doc.RootElement.GetProperty("days")[1].GetProperty("becameReachableByStart").GetInt32());
    }

    [Fact]
    public async Task The_default_stats_window_is_14_days()
    {
        using var doc = JsonDocument.Parse(await BodyAsync(await SendAsync(HttpMethod.Get, "/internal/bot/stats")));
        Assert.Equal(14, doc.RootElement.GetProperty("days").GetArrayLength());
    }

    [Fact]
    public async Task A_missing_or_wrong_secret_is_401_on_every_endpoint_and_nothing_is_written()
    {
        foreach (var secret in new string?[] { null, "wrong", BotTestKit.Secret + "x" })
        {
            foreach (var (method, path, body) in new[]
            {
                (HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1001}"),
                (HttpMethod.Post, "/internal/bot/blocked", "{\"telegramId\":1001,\"blocked\":true}"),
                (HttpMethod.Get, "/internal/bot/stats", (string?)null),
                (HttpMethod.Get, "/internal/bot/due", (string?)null),
                (HttpMethod.Post, "/internal/bot/sent", "{\"id\":1,\"ok\":true}"),
                (HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1001}"),
                (HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":1001}"),
                (HttpMethod.Post, "/internal/bot/mute", "{\"telegramId\":1001,\"muted\":true}"),
            })
            {
                var response = await SendAsync(method, path, body, secret);
                Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
                Assert.Equal("{\"error\":\"unauthorized\"}", await BodyAsync(response));
            }
        }

        using var scope = _services.CreateScope();
        Assert.Equal(0, await scope.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.CountAsync());
    }

    [Fact]
    public async Task Without_a_configured_secret_every_endpoint_is_503()
    {
        await StartAsync(new BotOptions { InternalSecret = "short" });

        foreach (var (method, path, body) in new[]
        {
            (HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1001}"),
            (HttpMethod.Post, "/internal/bot/blocked", "{\"telegramId\":1001,\"blocked\":true}"),
            (HttpMethod.Get, "/internal/bot/stats", (string?)null),
            (HttpMethod.Get, "/internal/bot/due", (string?)null),
            (HttpMethod.Post, "/internal/bot/sent", "{\"id\":1,\"ok\":true}"),
            (HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1001}"),
            (HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":1001}"),
            (HttpMethod.Post, "/internal/bot/mute", "{\"telegramId\":1001,\"muted\":true}"),
        })
        {
            var response = await SendAsync(method, path, body, secret: "short");
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Equal("{\"error\":\"bot_internal_not_configured\"}", await BodyAsync(response));
        }
    }

    [Fact]
    public async Task The_thirty_first_failed_attempt_in_a_minute_is_429_even_with_the_right_secret()
    {
        for (int i = 0; i < BotSecretFilter.MaxFailuresPerMinute; i++)
            Assert.Equal(HttpStatusCode.Unauthorized, (await SendAsync(HttpMethod.Get, "/internal/bot/stats", secret: "wrong")).StatusCode);

        var locked = await SendAsync(HttpMethod.Get, "/internal/bot/stats");
        Assert.Equal((HttpStatusCode)429, locked.StatusCode);
        Assert.Equal("{\"error\":\"too_many_requests\"}", await BodyAsync(locked));
    }

    [Fact]
    public async Task A_bad_body_is_400_and_a_body_over_4_KB_is_refused()
    {
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/started", "{not json")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/blocked", "{\"telegramId\":1001}")).StatusCode); // no "blocked"
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":0}")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Get, "/internal/bot/stats?days=91")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Get, "/internal/bot/stats?days=abc")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Get, "/internal/bot/due?limit=0")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Get, "/internal/bot/due?limit=51")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/sent", "{\"id\":1}")).StatusCode);            // no "ok"
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/mute", "{\"telegramId\":1001}")).StatusCode);       // no "muted"
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":0}")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await SendAsync(HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":0}")).StatusCode);

        var huge = "{\"telegramId\":1001,\"username\":\"" + new string('a', 5000) + "\"}";
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await SendAsync(HttpMethod.Post, "/internal/bot/started", huge)).StatusCode);
        var fits = "{\"telegramId\":1001,\"username\":\"" + new string('a', 3000) + "\"}";
        Assert.Equal(HttpStatusCode.OK, (await SendAsync(HttpMethod.Post, "/internal/bot/started", fits)).StatusCode);
    }

    /// <summary>The rules of the test data with the send window open all day, so the endpoint tests do not depend on the time of day they run at (the controller reads the real clock).</summary>
    [Fact]
    public async Task The_nudge_endpoints_answer_the_documented_json()
    {
        await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret }, new EngagementOptions { Mode = EngagementMode.On }, EngagementTestKit.AlwaysOpen());
        using (var scope = _services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            db.TelegramContacts.Add(new TelegramContact { TelegramId = 1001, CreatedUtc = DateTime.UtcNow.AddDays(-2), StartedAtUtc = DateTime.UtcNow.AddHours(-5) });
            await db.SaveChangesAsync();
        }

        var due = await BodyAsync(await SendAsync(HttpMethod.Get, "/internal/bot/due?limit=5"));
        using var doc = JsonDocument.Parse(due);
        Assert.Equal(new[] { "messages", "pollAfterSeconds" }, doc.RootElement.EnumerateObject().Select(p => p.Name));
        Assert.Equal(60, doc.RootElement.GetProperty("pollAfterSeconds").GetInt32());
        var message = Assert.Single(doc.RootElement.GetProperty("messages").EnumerateArray());
        Assert.Equal(new[] { "id", "telegramId", "kind", "variant", "slots", "group", "buttons" }, message.EnumerateObject().Select(p => p.Name));
        Assert.Equal(1001, message.GetProperty("telegramId").GetInt64());
        Assert.Equal("nudge", message.GetProperty("kind").GetString());
        Assert.Equal(1001, message.GetProperty("variant").GetInt64());
        Assert.Equal(JsonValueKind.Object, message.GetProperty("slots").ValueKind);
        Assert.Empty(message.GetProperty("slots").EnumerateObject());
        Assert.Equal("texts", message.GetProperty("group").GetString());
        Assert.Equal(new[] { "create", "enter" }, message.GetProperty("buttons").EnumerateArray().Select(b => b.GetString()));

        Assert.Equal("{\"messages\":[],\"pollAfterSeconds\":60}", await BodyAsync(await SendAsync(HttpMethod.Get, "/internal/bot/due"))); // reserved: not handed out again

        var id = message.GetProperty("id").GetInt64();
        Assert.Equal("{\"ok\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/sent", "{\"id\":" + id + ",\"ok\":true}")));
        Assert.Equal("{\"ok\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/sent", "{\"id\":" + id + ",\"ok\":false,\"errorCode\":403}")));
        var unknown = await SendAsync(HttpMethod.Post, "/internal/bot/sent", "{\"id\":987654,\"ok\":true}");
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        Assert.Equal("{\"error\":\"unknown_id\"}", await BodyAsync(unknown));

        Assert.Equal("{\"ok\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/mute", "{\"telegramId\":1001,\"muted\":true}")));
        using var scope2 = _services.CreateScope();
        var contact = await scope2.ServiceProvider.GetRequiredService<GameDbContext>().TelegramContacts.AsNoTracking().SingleAsync(c => c.TelegramId == 1001);
        Assert.NotNull(contact.MutedAtUtc);
        Assert.NotNull(contact.BlockedAtUtc); // the 403 report
    }

    [Fact]
    public async Task The_name_choice_endpoints_read_their_bodies_and_answer_the_documented_json()
    {
        await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret }, new EngagementOptions { Mode = EngagementMode.On });

        var options = await SendAsync(HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1001,\"firstName\":\"Максим\",\"username\":\"maks\"}");
        Assert.Equal(HttpStatusCode.OK, options.StatusCode);
        using var doc = JsonDocument.Parse(await BodyAsync(options));
        Assert.Equal(new[] { "ok", "names" }, doc.RootElement.EnumerateObject().Select(p => p.Name));
        var names = doc.RootElement.GetProperty("names").EnumerateArray().Select(n => n.GetString()).ToList();
        Assert.Equal(3, names.Count);
        Assert.Equal("Maksim", names[0]); // built from firstName, in camelCase JSON as the bot sends it

        using var bare = JsonDocument.Parse(await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1002}")));
        var bareNames = bare.RootElement.GetProperty("names").EnumerateArray().Select(n => n.GetString()!).ToList(); // no firstName, no username: heroic names only
        Assert.Equal(3, bareNames.Count);
        Assert.All(bareNames, n => Assert.Matches("^(Bael|Kor|Mir)(grim|win|dar)([0-9]{2})?$", n));

        // "name" is read from the body: a name that breaks the game's rule is refused whatever the world looks like.
        Assert.Equal("{\"ok\":false,\"reason\":\"name_invalid\"}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":1001,\"name\":\"no good\"}")));
    }

    [Fact]
    public async Task The_Start_answer_carries_canCreate_from_the_mode_and_the_allowlist()
    {
        await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret }, new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001 } });
        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1001}")));
        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":false}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1002}")));

        await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret }, new EngagementOptions { Mode = EngagementMode.On });
        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/started", "{\"telegramId\":1002}")));
    }

    [Fact]
    public async Task With_the_mode_off_due_is_empty_with_a_long_poll_and_create_hero_is_disabled()
    {
        Assert.Equal("{\"messages\":[],\"pollAfterSeconds\":300}", await BodyAsync(await SendAsync(HttpMethod.Get, "/internal/bot/due")));

        var hero = await SendAsync(HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":1001}");
        Assert.Equal(HttpStatusCode.OK, hero.StatusCode);
        Assert.Equal("{\"ok\":false,\"reason\":\"disabled\"}", await BodyAsync(hero));

        var options = await SendAsync(HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1001,\"firstName\":\"Max\"}");
        Assert.Equal(HttpStatusCode.OK, options.StatusCode);
        Assert.Equal("{\"ok\":false,\"reason\":\"disabled\"}", await BodyAsync(options));
    }

    [Fact]
    public async Task With_the_mode_on_but_no_usable_data_due_and_create_hero_are_503_while_mute_still_works()
    {
        await StartAsync(new BotOptions { InternalSecret = BotTestKit.Secret }, new EngagementOptions { Mode = EngagementMode.On }, EngagementData.Unavailable("test"));

        foreach (var response in new[]
        {
            await SendAsync(HttpMethod.Get, "/internal/bot/due"),
            await SendAsync(HttpMethod.Post, "/internal/bot/create-hero", "{\"telegramId\":1001}"),
            await SendAsync(HttpMethod.Post, "/internal/bot/name-options", "{\"telegramId\":1001}"),
        })
        {
            Assert.Equal(HttpStatusCode.ServiceUnavailable, response.StatusCode);
            Assert.Equal("{\"error\":\"engagement_data_unavailable\"}", await BodyAsync(response));
        }
        Assert.Equal("{\"ok\":true}", await BodyAsync(await SendAsync(HttpMethod.Post, "/internal/bot/mute", "{\"telegramId\":1001,\"muted\":true}")));
    }

    [Fact]
    public async Task The_internal_routes_are_not_under_api()
    {
        Assert.Equal(HttpStatusCode.NotFound, (await SendAsync(HttpMethod.Get, "/api/bot/stats")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await SendAsync(HttpMethod.Get, "/api/internal/bot/stats")).StatusCode);
    }
}
