using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Text.Json;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>
/// The bot's internal API: the secret guard (<see cref="BotSecretFilter"/>) and the three endpoints of <see cref="BotInternalController"/>. The guard is driven the way
/// MVC drives it (an authorization context), the actions are called directly like the other controller tests do.
/// </summary>
public class BotInternalApiTests
{
    private static BotOptions Configured() => new() { InternalSecret = BotTestKit.Secret, Username = BotTestKit.BotName };

    private static BotSecretFilter Filter(BotOptions? options = null) => new(options ?? Configured(), NullLogger<BotSecretFilter>.Instance);

    /// <summary>Runs the guard for one request and returns the status it would answer with, or null when it lets the request through.</summary>
    private static (int? Status, string? Body) Authorize(BotSecretFilter filter, string? secretHeader, string ip = "10.0.0.1")
    {
        var http = new DefaultHttpContext();
        http.Connection.RemoteIpAddress = IPAddress.Parse(ip);
        if (secretHeader != null)
            http.Request.Headers[BotSecretFilter.HeaderName] = secretHeader;
        var context = new AuthorizationFilterContext(new ActionContext(http, new RouteData(), new ActionDescriptor()), new List<IFilterMetadata>());
        filter.OnAuthorization(context);
        var result = context.Result as ObjectResult;
        return (result?.StatusCode, result == null ? null : JsonSerializer.Serialize(result.Value));
    }

    // --- the guard ------------------------------------------------------------------------------------------------

    [Fact]
    public void The_right_secret_passes()
    {
        Assert.Null(Authorize(Filter(), BotTestKit.Secret).Status);
    }

    [Fact]
    public void Without_a_configured_secret_every_request_is_503_even_with_a_matching_looking_header()
    {
        foreach (var options in new[] { new BotOptions(), new BotOptions { InternalSecret = "too-short" }, new BotOptions { InternalSecret = new string('x', 31) } })
        {
            var (status, body) = Authorize(Filter(options), options.InternalSecret);
            Assert.Equal(503, status);
            Assert.Equal("{\"error\":\"bot_internal_not_configured\"}", body);
        }
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("0123456789abcdef0123456789abcdee")]  // one character off
    [InlineData("0123456789abcdef0123456789abcdef0")] // too long
    [InlineData("0123456789abcdef")]                  // a prefix
    public void A_missing_or_wrong_secret_is_401_with_no_detail(string? header)
    {
        var (status, body) = Authorize(Filter(), header);
        Assert.Equal(401, status);
        Assert.Equal("{\"error\":\"unauthorized\"}", body);
    }

    [Fact]
    public void Thirty_failures_from_one_ip_lock_it_out_with_429_even_for_the_right_secret_and_other_ips_are_unaffected()
    {
        var filter = Filter();
        for (int i = 0; i < BotSecretFilter.MaxFailuresPerMinute; i++)
            Assert.Equal(401, Authorize(filter, "wrong", "10.0.0.7").Status);

        var (status, body) = Authorize(filter, BotTestKit.Secret, "10.0.0.7");
        Assert.Equal(429, status);
        Assert.Equal("{\"error\":\"too_many_requests\"}", body);

        Assert.Null(Authorize(filter, BotTestKit.Secret, "10.0.0.8").Status);
    }

    [Fact]
    public void Good_requests_never_count_towards_the_lockout()
    {
        var filter = Filter();
        for (int i = 0; i < BotSecretFilter.MaxFailuresPerMinute * 3; i++)
            Assert.Null(Authorize(filter, BotTestKit.Secret).Status);
    }

    [Fact]
    public void One_filter_guards_the_whole_controller_and_its_body_is_capped_at_4_KB()
    {
        var type = typeof(BotInternalController);
        Assert.Equal(typeof(BotSecretFilter), Assert.Single(type.GetCustomAttributes<ServiceFilterAttribute>()).ServiceType);
        Assert.Single(type.GetCustomAttributes<RequestSizeLimitAttribute>());
        Assert.Equal(4096, BotInternalController.MaxBodyBytes); // the attribute is declared with this constant
        Assert.Equal("internal/bot", Assert.Single(type.GetCustomAttributes<RouteAttribute>()).Template);
        // No action opts out of the controller-level guard or adds a second, different one.
        foreach (var action in type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
        {
            Assert.Empty(action.GetCustomAttributes<Microsoft.AspNetCore.Authorization.AllowAnonymousAttribute>());
            Assert.Empty(action.GetCustomAttributes<ServiceFilterAttribute>());
        }
    }

    // --- the endpoints --------------------------------------------------------------------------------------------

    private static BotInternalController Controller(IServiceProvider provider) => EngagementTestKit.Controller(provider);

    [Fact]
    public async Task Started_answers_reachable_and_firstStart_and_is_idempotent()
    {
        var provider = BotTestKit.Provider();
        var controller = Controller(provider);

        var first = Assert.IsType<OkObjectResult>(await controller.Started(new BotStartedRequest(1001, "tester")));
        var second = Assert.IsType<OkObjectResult>(await controller.Started(new BotStartedRequest(1001, "tester")));

        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":false}", JsonSerializer.Serialize(first.Value));
        Assert.Equal("{\"reachable\":true,\"firstStart\":false,\"canCreate\":false}", JsonSerializer.Serialize(second.Value));
        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.NotNull(contact.StartedAtUtc);
        Assert.Equal("tester", contact.Username);
        Assert.Equal(BotEventKinds.Started, Assert.Single(await BotTestKit.EventsAsync(provider)).Kind);
    }

    [Fact]
    public async Task Started_clears_a_block()
    {
        var provider = BotTestKit.Provider();
        var controller = Controller(provider);
        await controller.Blocked(new BotBlockedRequest(1001, true));

        var ok = Assert.IsType<OkObjectResult>(await controller.Started(new BotStartedRequest(1001, null)));

        Assert.Equal("{\"reachable\":true,\"firstStart\":true,\"canCreate\":false}", JsonSerializer.Serialize(ok.Value));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
        Assert.Equal(new[] { BotEventKinds.Blocked, BotEventKinds.Started, BotEventKinds.Unblocked }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    [Fact]
    public async Task Blocked_answers_ok_and_logs_an_event_only_when_the_state_changes()
    {
        var provider = BotTestKit.Provider();
        var controller = Controller(provider);

        foreach (var blocked in new[] { true, true, false, false })
            Assert.Equal("{\"ok\":true}", JsonSerializer.Serialize(Assert.IsType<OkObjectResult>(await controller.Blocked(new BotBlockedRequest(1001, blocked))).Value));

        Assert.Equal(new[] { BotEventKinds.Blocked, BotEventKinds.Unblocked }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
    }

    [Fact]
    public async Task A_bad_id_or_a_missing_blocked_flag_is_400_and_changes_nothing()
    {
        var provider = BotTestKit.Provider();
        var controller = Controller(provider);

        Assert.IsType<BadRequestObjectResult>(await controller.Started(new BotStartedRequest(0, "x")));
        Assert.IsType<BadRequestObjectResult>(await controller.Started(new BotStartedRequest(-5, "x")));
        Assert.IsType<BadRequestObjectResult>(await controller.Blocked(new BotBlockedRequest(0, true)));
        Assert.IsType<BadRequestObjectResult>(await controller.Blocked(new BotBlockedRequest(1001, null))); // never a silent "unblocked"

        Assert.Null(await BotTestKit.ContactAsync(provider, 1001));
        Assert.Empty(await BotTestKit.EventsAsync(provider));
    }

    [Fact]
    public async Task Stats_default_to_14_days_and_take_1_to_90()
    {
        var controller = Controller(BotTestKit.Provider());

        Assert.Equal(14, Assert.IsType<BotStats>(Assert.IsType<OkObjectResult>(await controller.Stats()).Value).Days.Count);
        Assert.Single(Assert.IsType<BotStats>(Assert.IsType<OkObjectResult>(await controller.Stats(1)).Value).Days);
        Assert.Equal(90, Assert.IsType<BotStats>(Assert.IsType<OkObjectResult>(await controller.Stats(90)).Value).Days.Count);
        foreach (var bad in new[] { 0, -1, 91, 1000 })
        {
            var result = Assert.IsType<BadRequestObjectResult>(await controller.Stats(bad));
            Assert.Equal("{\"error\":\"days_out_of_range\"}", JsonSerializer.Serialize(result.Value));
        }
    }

    [Fact]
    public async Task Stats_count_what_the_other_endpoints_recorded()
    {
        var provider = BotTestKit.Provider();
        var controller = Controller(provider);
        await controller.Started(new BotStartedRequest(1001, "a"));
        await controller.Started(new BotStartedRequest(1002, "b"));
        await controller.Blocked(new BotBlockedRequest(1002, true));

        var stats = Assert.IsType<BotStats>(Assert.IsType<OkObjectResult>(await controller.Stats(1)).Value);

        Assert.Equal(new BotStatsNow(Contacts: 2, Reachable: 1, ReachableByAllow: 0, ReachableByStart: 1, NotReachable: 1, Blocked: 1, Muted: 0), stats.Now);
        Assert.Equal(1, Assert.Single(stats.Days).Blocked);
        Assert.Equal(2, stats.Days[0].BecameReachableByStart); // both Starts happened today; the second one's block does not undo that it became reachable
    }
}
