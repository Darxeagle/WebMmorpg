using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>A socket that plays a script of client messages to <see cref="WebSocketHandler"/> (then closes) and records every packet the server sends back.</summary>
public class ScriptedClientSocket : RecordingWebSocket
{
    private readonly Queue<string> _incoming;

    public ScriptedClientSocket(IEnumerable<string> messages) { _incoming = new Queue<string>(messages); }

    public override Task<WebSocketReceiveResult> ReceiveAsync(ArraySegment<byte> buffer, CancellationToken cancellationToken)
    {
        if (_incoming.Count == 0)
            return Task.FromResult(new WebSocketReceiveResult(0, WebSocketMessageType.Close, true, WebSocketCloseStatus.NormalClosure, ""));
        var bytes = Encoding.UTF8.GetBytes(_incoming.Dequeue());
        bytes.CopyTo(buffer.Array!, buffer.Offset);
        return Task.FromResult(new WebSocketReceiveResult(bytes.Length, WebSocketMessageType.Text, true));
    }
}

/// <summary>
/// The WebSocket half of the bot reachability feature, end to end through the real <see cref="WebSocketHandler"/> on a scripted socket (no network): the two extra
/// <c>AuthResult</c> fields at the handshake and the account-level <c>ReportWriteAccess</c> / <c>RequestBotReachability</c> packets with their <c>BotReachability</c> answer.
/// </summary>
public class BotWebSocketTests
{
    private const string Jwt = "test-secret-used-only-by-this-suite";

    private static string Msg(string type, string? payload = null) => payload == null ? $"{{\"type\":\"{type}\"}}" : $"{{\"type\":\"{type}\",\"payload\":{payload}}}";

    /// <summary>Connects <paramref name="accountId"/> (Auth first, then <paramref name="messages"/>) and returns every packet the server sent, parsed.</summary>
    private static async Task<List<JsonElement>> ConnectAsync(IServiceProvider provider, BotContactService contacts, int accountId, params string[] messages)
    {
        using var bundle = TestServices.Build(provider: provider);
        var jwt = new JwtService(Jwt);
        var sessions = new SessionStore();
        await sessions.StoreSessionAsync("session-1", new SessionInfo { AccountId = accountId }, TimeSpan.FromHours(1));
        var auth = $"{{\"type\":\"Auth\",\"payload\":{{\"accessToken\":\"{jwt.GenerateAccessToken(accountId)}\",\"sessionId\":\"session-1\"}}}}";
        var socket = new ScriptedClientSocket(new[] { auth }.Concat(messages));

        var handler = new WebSocketHandler(jwt, sessions, bundle.Connections, bundle.Characters, bundle.Movement, bundle.Combat, bundle.Inventory, bundle.Loot,
            bundle.Merchant, bundle.Crafting, bundle.QuestSvc, bundle.InteractionSvc, bundle.Gather,
            new InteractableService(bundle.Interactables, bundle.Entities, bundle.Loop), bundle.Skills, bundle.Chat, bundle.AutoBattleSvc, bundle.Entities,
            NullLogger<WebSocketHandler>.Instance, new LevelingConfig(), contacts);
        await handler.HandleAsync(socket);

        List<string> sent;
        lock (socket.Sent) sent = socket.Sent.ToList();
        return sent.Select(s => JsonDocument.Parse(s).RootElement.Clone()).ToList();
    }

    [Fact]
    public async Task A_telegram_account_with_no_contact_yet_gets_botReachable_false_and_the_start_link()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var packets = await ConnectAsync(provider, BotTestKit.Service(provider), account.Id);

        var auth = Assert.Single(packets);
        Assert.Equal("AuthResult", auth.GetProperty("type").GetString());
        Assert.True(auth.GetProperty("success").GetBoolean());
        Assert.True(auth.TryGetProperty("serverTime", out _));
        Assert.Equal(JsonValueKind.False, auth.GetProperty("botReachable").ValueKind);
        Assert.Equal("https://t.me/WebRpgTestBot", auth.GetProperty("botStartUrl").GetString());
    }

    [Fact]
    public async Task A_reachable_telegram_account_gets_botReachable_true()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.MarkStartedAsync(1001, null, BotTestKit.T0);

        var auth = (await ConnectAsync(provider, service, account.Id)).First();

        Assert.Equal(JsonValueKind.True, auth.GetProperty("botReachable").ValueKind);
    }

    [Fact]
    public async Task A_player_who_blocked_the_bot_gets_botReachable_false_and_botBlocked_true_even_with_an_allow_on_record()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.ReportWriteAccessAsync(account.Id, true, BotTestKit.T0);      // allowed in Telegram's popup: reachable
        await service.SetBlockedAsync(1001, true, BotTestKit.T0.AddMinutes(1));     // then blocked the bot

        var auth = (await ConnectAsync(provider, service, account.Id)).First();

        Assert.Equal(JsonValueKind.False, auth.GetProperty("botReachable").ValueKind);
        Assert.Equal(JsonValueKind.True, auth.GetProperty("botBlocked").ValueKind);
    }

    [Fact]
    public async Task Unblocked_unknown_and_reachable_players_all_get_botBlocked_false()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var fresh = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        var started = await BotTestKit.AddAccountAsync(provider, telegramId: 1002);
        await service.MarkStartedAsync(1002, null, BotTestKit.T0);
        var unblocked = await BotTestKit.AddAccountAsync(provider, telegramId: 1003);
        await service.SetBlockedAsync(1003, true, BotTestKit.T0);
        await service.SetBlockedAsync(1003, false, BotTestKit.T0.AddMinutes(1));
        var plain = await BotTestKit.AddAccountAsync(provider, telegramId: null);

        foreach (var account in new[] { fresh, started, unblocked, plain })
            Assert.Equal(JsonValueKind.False, (await ConnectAsync(provider, service, account.Id)).First().GetProperty("botBlocked").ValueKind);
    }

    [Fact]
    public async Task RequestBotReachability_after_a_block_answers_blocked_true_and_a_Start_clears_it()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.MarkStartedAsync(1001, null, BotTestKit.T0);
        await service.SetBlockedAsync(1001, true, BotTestKit.T0.AddMinutes(1));

        var blocked = (await ConnectAsync(provider, service, account.Id, Msg("RequestBotReachability"))).Last().GetProperty("payload");
        Assert.False(blocked.GetProperty("reachable").GetBoolean());
        Assert.True(blocked.GetProperty("blocked").GetBoolean());

        await service.MarkStartedAsync(1001, null, BotTestKit.T0.AddMinutes(2));    // pressed Restart in the chat
        var back = (await ConnectAsync(provider, service, account.Id, Msg("RequestBotReachability"))).Last().GetProperty("payload");
        Assert.True(back.GetProperty("reachable").GetBoolean());
        Assert.False(back.GetProperty("blocked").GetBoolean());
    }

    [Fact]
    public async Task ReportWriteAccess_from_a_blocked_player_still_answers_blocked_true()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.SetBlockedAsync(1001, true, BotTestKit.T0);

        var reply = (await ConnectAsync(provider, service, account.Id, Msg("ReportWriteAccess", "{\"allowed\":true}"))).Last().GetProperty("payload");

        Assert.False(reply.GetProperty("reachable").GetBoolean());
        Assert.True(reply.GetProperty("blocked").GetBoolean());
    }

    [Fact]
    public async Task A_muted_player_gets_neither_a_banner_state_nor_botBlocked()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.SetBlockedAsync(1001, true, BotTestKit.T0);
        await service.SetMutedAsync(1001, true, BotTestKit.T0.AddMinutes(1));

        var auth = (await ConnectAsync(provider, service, account.Id)).First();

        Assert.Equal(JsonValueKind.Null, auth.GetProperty("botReachable").ValueKind);
        Assert.Equal(JsonValueKind.False, auth.GetProperty("botBlocked").ValueKind);
    }

    [Fact]
    public async Task A_non_telegram_account_gets_botReachable_null_but_the_field_is_there()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: null);

        var auth = (await ConnectAsync(provider, BotTestKit.Service(provider), account.Id)).First();

        Assert.Equal(JsonValueKind.Null, auth.GetProperty("botReachable").ValueKind);
    }

    [Fact]
    public async Task With_the_banner_off_botReachable_is_null_for_everyone()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        var service = BotTestKit.Service(provider, new EngagementOptions { BannerEnabled = false });

        var auth = (await ConnectAsync(provider, service, account.Id)).First();

        Assert.Equal(JsonValueKind.Null, auth.GetProperty("botReachable").ValueKind);
    }

    [Fact]
    public async Task Without_a_bot_username_botStartUrl_is_null_but_the_field_is_there()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        var service = BotTestKit.Service(provider, bot: new BotOptions());

        var auth = (await ConnectAsync(provider, service, account.Id)).First();

        Assert.Equal(JsonValueKind.Null, auth.GetProperty("botStartUrl").ValueKind);
        Assert.Equal(JsonValueKind.False, auth.GetProperty("botReachable").ValueKind);
    }

    [Fact]
    public async Task ReportWriteAccess_is_answered_with_BotReachability_before_any_character_is_selected()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var before = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var packets = await ConnectAsync(provider, service, account.Id,
            Msg("RequestBotReachability"),
            Msg("ReportWriteAccess", "{\"allowed\":true}"),
            Msg("ReportWriteAccess", "{\"allowed\":true}"), // idempotent
            Msg("RequestBotReachability"));

        Assert.Equal(new[] { "AuthResult", "BotReachability", "BotReachability", "BotReachability", "BotReachability" }, packets.Select(p => p.GetProperty("type").GetString()));
        Assert.Equal(new[] { false, true, true, true }, packets.Skip(1).Select(p => p.GetProperty("payload").GetProperty("reachable").GetBoolean()));
        var reply = packets[1];
        Assert.Equal(new[] { "type", "serverTime", "payload" }, reply.EnumerateObject().Select(p => p.Name));
        Assert.InRange(reply.GetProperty("serverTime").GetInt64(), before, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        Assert.Equal(new[] { "reachable", "blocked" }, reply.GetProperty("payload").EnumerateObject().Select(p => p.Name));

        Assert.NotNull((await BotTestKit.ContactAsync(provider, 1001))!.AllowedAtUtc);
        Assert.Equal(new[] { BotEventKinds.AllowReported }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
    }

    [Fact]
    public async Task A_refusal_is_logged_and_the_answer_stays_false()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var packets = await ConnectAsync(provider, BotTestKit.Service(provider), account.Id, Msg("ReportWriteAccess", "{\"allowed\":false}"));

        Assert.False(packets[1].GetProperty("payload").GetProperty("reachable").GetBoolean());
        Assert.Equal(new[] { BotEventKinds.AllowDeclined }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.AllowedAtUtc);
    }

    [Fact]
    public async Task A_non_telegram_account_gets_no_BotReachability_and_changes_nothing()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: null);

        var packets = await ConnectAsync(provider, BotTestKit.Service(provider), account.Id,
            Msg("RequestBotReachability"), Msg("ReportWriteAccess", "{\"allowed\":true}"));

        Assert.Equal("AuthResult", Assert.Single(packets).GetProperty("type").GetString());
        Assert.Empty(await BotTestKit.EventsAsync(provider));
    }

    [Fact]
    public async Task A_connection_remembers_when_the_telegram_account_was_last_around()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, BotTestKit.T0);
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.LastSeenUtc);

        var before = DateTime.UtcNow;
        await ConnectAsync(provider, service, account.Id);

        var seen = (await BotTestKit.ContactAsync(provider, 1001))!.LastSeenUtc;
        Assert.NotNull(seen);
        Assert.InRange(seen!.Value, before, DateTime.UtcNow);
    }

    [Fact]
    public async Task A_malformed_report_does_not_kill_the_connection_or_touch_the_state()
    {
        var provider = BotTestKit.Provider();
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);

        var packets = await ConnectAsync(provider, BotTestKit.Service(provider), account.Id,
            Msg("ReportWriteAccess", "{}"),                       // no "allowed"
            Msg("ReportWriteAccess", "{\"allowed\":\"yes\"}"),    // not a boolean
            Msg("RequestBotReachability"));                       // still served afterwards

        Assert.Equal(new[] { "AuthResult", "BotReachability" }, packets.Select(p => p.GetProperty("type").GetString()));
        Assert.Empty(await BotTestKit.EventsAsync(provider));
    }
}
