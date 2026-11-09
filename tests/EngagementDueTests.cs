using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

/// <summary>
/// The stateful half of the nudge on <see cref="BotContactService"/> (database, no world): who <see cref="BotContactService.ReserveDueAsync"/> hands out and that it reserves
/// before it does, the bot's <c>sent</c> report, mute / unmute, the reaction wiring of login / Start / mute, <c>LastSeenUtc</c> and the muted handshake field.
/// </summary>
public class EngagementDueTests
{
    private static readonly DateTimeOffset T0 = BotTestKit.T0; // 15:00 in Moscow
    private static readonly EngagementRules Rules = EngagementTestKit.Rules;

    private static Task<IReadOnlyList<DueMessage>> Due(BotContactService service, int limit = 20, DateTimeOffset? now = null, Func<int, bool>? online = null) =>
        service.ReserveDueAsync(limit, now ?? T0, Rules, online ?? (_ => false));

    private static BotContactService OnService(IServiceProvider provider, params long[] allowlist) =>
        BotTestKit.Service(provider, new EngagementOptions
        {
            Mode = allowlist.Length == 0 ? EngagementMode.On : EngagementMode.Allowlist,
            AllowlistTelegramIds = allowlist.ToHashSet(),
        });

    /// <summary>A player who pressed Start <paramref name="hours"/> hours before <see cref="T0"/> and has no account: due for the nudge.</summary>
    private static Task StartedHoursAgo(BotContactService service, long id, double hours = 4) => service.MarkStartedAsync(id, null, T0.AddHours(-hours));

    // --- who is due -----------------------------------------------------------------------------------------------

    [Fact]
    public async Task With_the_mode_off_nothing_is_due_and_nothing_is_reserved()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider); // Off by default
        await StartedHoursAgo(service, 1001);

        Assert.Empty(await Due(service));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.LastBotMessageUtc);
        Assert.DoesNotContain(await BotTestKit.EventsAsync(provider), e => e.Kind == BotEventKinds.Reserved);
    }

    [Fact]
    public async Task A_due_contact_is_reserved_before_it_is_handed_out_and_never_handed_out_twice()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await StartedHoursAgo(service, 1001);

        var message = Assert.Single(await Due(service));

        Assert.Equal(1001, message.TelegramId);
        Assert.Equal(EngagementPolicy.Nudge, message.Kind);
        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(T0.UtcDateTime, contact.NudgeSentUtc);
        Assert.Equal(T0.UtcDateTime, contact.LastBotMessageUtc);
        Assert.False(contact.LastBotMessageResolved);
        Assert.Null(contact.LastBotMessageReactedUtc);
        var reserved = Assert.Single(await BotTestKit.EventsAsync(provider, 1001), e => e.Kind == BotEventKinds.Reserved);
        Assert.Equal(message.Id, reserved.Id);
        Assert.Equal("nudge", reserved.Detail);

        Assert.Empty(await Due(service));
        Assert.Empty(await Due(service, now: T0.AddDays(5))); // the nudge is once for life
    }

    [Fact]
    public async Task Parallel_calls_never_hand_out_the_same_contact_twice()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        var ids = Enumerable.Range(1001, 8).Select(i => (long)i).ToArray();
        foreach (var id in ids)
            await StartedHoursAgo(service, id);

        var batches = await Task.WhenAll(Enumerable.Range(0, 6).Select(_ => Task.Run(() => Due(service, limit: 50))));

        var handedOut = batches.SelectMany(b => b).ToList();
        Assert.Equal(ids.OrderBy(i => i), handedOut.Select(m => m.TelegramId).OrderBy(i => i)); // each exactly once
        Assert.Equal(ids.Length, handedOut.Select(m => m.Id).Distinct().Count());
        // Every id handed out is a real reservation. (Not asserted: that no other Reserved row exists. The in-memory provider is not transactional, so the event of a
        // refused second reservation can stay behind there; on Postgres the contact and its event are saved in one transaction.)
        var reservedIds = (await BotTestKit.EventsAsync(provider)).Where(e => e.Kind == BotEventKinds.Reserved).Select(e => e.Id).ToHashSet();
        Assert.All(handedOut, m => Assert.Contains(m.Id, reservedIds));
        foreach (var id in ids)
            Assert.Equal(T0.UtcDateTime, (await BotTestKit.ContactAsync(provider, id))!.LastBotMessageUtc);
    }

    [Fact]
    public async Task The_limit_caps_one_call_and_the_rest_stay_due()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        foreach (var id in new long[] { 1001, 1002, 1003, 1004, 1005 })
            await StartedHoursAgo(service, id);

        var first = await Due(service, limit: 2);
        var second = await Due(service, limit: 50);

        Assert.Equal(2, first.Count);
        Assert.Equal(3, second.Count);
        Assert.Equal(5, first.Concat(second).Select(m => m.TelegramId).Distinct().Count());
    }

    [Fact]
    public async Task An_online_player_is_skipped_and_stays_due_for_a_later_call()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await EngagementTestKit.AddContactAsync(provider, 1001, c =>
        {
            c.AccountId = account.Id;
            c.StartedAtUtc = T0.UtcDateTime.AddDays(-2);
            c.LastSeenUtc = T0.UtcDateTime.AddHours(-5);
        });

        Assert.Empty(await Due(service, online: id => id == account.Id));
        Assert.Equal(1001, Assert.Single(await Due(service, online: _ => false)).TelegramId);
    }

    [Fact]
    public async Task The_allowlist_limits_who_is_reserved()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider, 1002);
        await StartedHoursAgo(service, 1001);
        await StartedHoursAgo(service, 1002);

        Assert.Equal(1002, Assert.Single(await Due(service)).TelegramId);
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.LastBotMessageUtc);
    }

    [Fact]
    public async Task Nothing_is_due_outside_the_send_window()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await StartedHoursAgo(service, 1001, hours: 30);

        Assert.Empty(await Due(service, now: new DateTimeOffset(2026, 11, 5, 18, 0, 0, TimeSpan.Zero))); // 21:00 Moscow
        Assert.Empty(await Due(service, now: new DateTimeOffset(2026, 11, 5, 6, 59, 0, TimeSpan.Zero))); // 09:59
        Assert.Single(await Due(service, now: new DateTimeOffset(2026, 11, 5, 7, 0, 0, TimeSpan.Zero))); // 10:00
    }

    [Fact]
    public async Task Muted_blocked_and_heroed_players_are_not_reserved_but_an_account_without_a_hero_is()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        foreach (var id in new long[] { 1001, 1002, 1003 })
            await StartedHoursAgo(service, id);
        await service.SetMutedAsync(1001, true, T0.AddHours(-1));
        await service.SetBlockedAsync(1002, true, T0.AddHours(-1));
        var hasHero = await BotTestKit.AddAccountAsync(provider, telegramId: 1004);
        var noHero = await BotTestKit.AddAccountAsync(provider, telegramId: 1005);
        await EngagementTestKit.AddCharacterAsync(provider, hasHero.Id, "Existing");
        foreach (var (id, account) in new[] { (1004L, hasHero), (1005L, noHero) })
            await EngagementTestKit.AddContactAsync(provider, id, c =>
            {
                c.AccountId = account.Id;
                c.AllowedAtUtc = T0.UtcDateTime.AddDays(-2);
                c.LastSeenUtc = T0.UtcDateTime.AddHours(-9);
            });

        var due = await Due(service);

        Assert.Equal(new long[] { 1003, 1005 }, due.Select(m => m.TelegramId).OrderBy(i => i));
    }

    [Fact]
    public async Task Due_judges_an_old_unanswered_message_and_saves_the_ignored_count_even_when_nothing_is_due()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await EngagementTestKit.AddContactAsync(provider, 1001, c =>
        {
            c.StartedAtUtc = T0.UtcDateTime.AddDays(-5);
            c.LastBotMessageUtc = T0.UtcDateTime.AddHours(-30); // unanswered, older than the 6 h window, but inside the 48 h back-off once ignored
        });

        Assert.Empty(await Due(service));

        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(1, contact.IgnoredStreak);
        Assert.True(contact.LastBotMessageResolved);
    }

    // --- the bot's report ---------------------------------------------------------------------------------------

    private static async Task<DueMessage> ReservedAsync(IServiceProvider provider, BotContactService service, long id = 1001)
    {
        await StartedHoursAgo(service, id);
        return Assert.Single(await Due(service));
    }

    [Fact]
    public async Task A_delivered_message_is_logged_as_Sent()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        var message = await ReservedAsync(provider, service);

        Assert.True(await service.RecordSentAsync(message.Id, ok: true, errorCode: null, T0.AddSeconds(2)));

        var sent = Assert.Single(await BotTestKit.EventsAsync(provider, 1001), e => e.Kind == BotEventKinds.Sent);
        Assert.Equal("nudge", sent.Detail);
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
    }

    [Fact]
    public async Task A_failed_send_is_logged_with_the_code_and_the_reservation_stays()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        var message = await ReservedAsync(provider, service);

        Assert.True(await service.RecordSentAsync(message.Id, ok: false, errorCode: 429, T0.AddSeconds(2)));
        Assert.True(await service.RecordSentAsync(message.Id, ok: false, errorCode: null, T0.AddSeconds(3)));

        var failures = (await BotTestKit.EventsAsync(provider, 1001)).Where(e => e.Kind == BotEventKinds.SendFailed).ToList();
        Assert.Equal(new[] { "429", "unknown" }, failures.Select(e => e.Detail));
        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Null(contact.BlockedAtUtc);
        Assert.Equal(T0.UtcDateTime, contact.LastBotMessageUtc); // never sent twice
        Assert.Empty(await Due(service, now: T0.AddDays(3)));
    }

    [Fact]
    public async Task A_403_means_the_player_blocked_the_bot()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        var message = await ReservedAsync(provider, service);

        Assert.True(await service.RecordSentAsync(message.Id, ok: false, errorCode: 403, T0.AddSeconds(2)));
        Assert.True(await service.RecordSentAsync(message.Id, ok: false, errorCode: 403, T0.AddSeconds(3)));

        Assert.Equal(T0.AddSeconds(2).UtcDateTime, (await BotTestKit.ContactAsync(provider, 1001))!.BlockedAtUtc);
        var kinds = (await BotTestKit.EventsAsync(provider, 1001)).Select(e => e.Kind).ToList();
        Assert.Equal(1, kinds.Count(k => k == BotEventKinds.Blocked)); // an event only when the state changes
        Assert.Equal(2, kinds.Count(k => k == BotEventKinds.SendFailed));
    }

    [Fact]
    public async Task A_report_for_an_id_that_was_never_reserved_is_refused()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await service.MarkStartedAsync(1001, null, T0); // writes a Started event
        var startedEvent = Assert.Single(await BotTestKit.EventsAsync(provider));

        Assert.False(await service.RecordSentAsync(99999, ok: true, errorCode: null, T0));
        Assert.False(await service.RecordSentAsync(startedEvent.Id, ok: true, errorCode: null, T0)); // exists, but is not a reservation
        Assert.Single(await BotTestKit.EventsAsync(provider));
    }

    // --- mute -----------------------------------------------------------------------------------------------------

    [Fact]
    public async Task Mute_and_unmute_set_and_clear_the_time_and_log_an_event_only_on_a_change()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);

        foreach (var muted in new[] { true, true, false, false })
            await service.SetMutedAsync(1001, muted, T0);

        Assert.Equal(new[] { BotEventKinds.Muted, BotEventKinds.Unmuted }, (await BotTestKit.EventsAsync(provider)).Select(e => e.Kind));
        Assert.Null((await BotTestKit.ContactAsync(provider, 1001))!.MutedAtUtc);
        await service.SetMutedAsync(1001, true, T0.AddMinutes(1));
        Assert.Equal(T0.AddMinutes(1).UtcDateTime, (await BotTestKit.ContactAsync(provider, 1001))!.MutedAtUtc);
    }

    [Fact]
    public async Task A_muted_player_is_not_due_until_they_unmute()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await StartedHoursAgo(service, 1001);
        await service.SetMutedAsync(1001, true, T0.AddHours(-1));
        Assert.Empty(await Due(service));

        await service.SetMutedAsync(1001, false, T0.AddMinutes(-5));
        Assert.Single(await Due(service));
    }

    [Fact]
    public async Task Muting_counts_in_the_stats()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        await service.MarkStartedAsync(1001, null, T0);
        await service.SetMutedAsync(1001, true, T0);

        Assert.Equal(1, (await service.GetStatsAsync(1, T0)).Now.Muted);
    }

    // --- reactions ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_login_inside_the_window_is_a_reaction_to_the_nudge()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await ReservedAsync(provider, service);

        await service.RecordLoginAsync(BotTestKit.User(1001), (await BotTestKit.AddAccountAsync(provider, 1001)).Id, T0.AddHours(2));

        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(T0.AddHours(2).UtcDateTime, contact.LastBotMessageReactedUtc);
        Assert.Equal(0, contact.IgnoredStreak);
    }

    [Fact]
    public async Task A_start_or_a_mute_inside_the_window_is_a_reaction_too()
    {
        foreach (var react in new Func<BotContactService, DateTimeOffset, Task>[]
        {
            (s, at) => s.MarkStartedAsync(1001, null, at),
            (s, at) => s.SetMutedAsync(1001, true, at),
            (s, at) => s.SetMutedAsync(1001, false, at),
        })
        {
            var provider = BotTestKit.Provider();
            var service = OnService(provider);
            await ReservedAsync(provider, service);

            await react(service, T0.AddHours(1));

            Assert.Equal(T0.AddHours(1).UtcDateTime, (await BotTestKit.ContactAsync(provider, 1001))!.LastBotMessageReactedUtc);
        }
    }

    [Fact]
    public async Task A_login_after_the_window_finds_the_message_ignored_and_ends_the_streak_at_zero()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await ReservedAsync(provider, service);
        var account = await BotTestKit.AddAccountAsync(provider, 1001);

        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, T0.AddHours(30));

        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Equal(0, contact.IgnoredStreak);
        Assert.True(contact.LastBotMessageResolved);
        Assert.Null(contact.LastBotMessageReactedUtc);
    }

    [Fact]
    public async Task A_new_reservation_forgets_the_reaction_to_the_old_message()
    {
        var provider = BotTestKit.Provider();
        var service = OnService(provider);
        await EngagementTestKit.AddContactAsync(provider, 1001, c =>
        {
            c.StartedAtUtc = T0.UtcDateTime.AddDays(-5);
            c.LastBotMessageUtc = T0.UtcDateTime.AddDays(-2);
            c.LastBotMessageReactedUtc = T0.UtcDateTime.AddDays(-2).AddHours(1);
            c.LastBotMessageResolved = true;
        });

        Assert.Single(await Due(service));

        var contact = (await BotTestKit.ContactAsync(provider, 1001))!;
        Assert.Null(contact.LastBotMessageReactedUtc);
        Assert.False(contact.LastBotMessageResolved);
    }

    // --- last seen, handshake -------------------------------------------------------------------------------------

    [Fact]
    public async Task Last_seen_is_remembered_for_a_telegram_account_with_a_contact_and_for_no_one_else()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var telegram = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        var plain = await BotTestKit.AddAccountAsync(provider, telegramId: null);
        var contactless = await BotTestKit.AddAccountAsync(provider, telegramId: 1003);
        await service.RecordLoginAsync(BotTestKit.User(1001), telegram.Id, T0);

        await service.TouchLastSeenAsync(telegram.Id, T0.AddHours(2));
        await service.TouchLastSeenAsync(plain.Id, T0.AddHours(2));
        await service.TouchLastSeenAsync(contactless.Id, T0.AddHours(2));
        await service.TouchLastSeenAsync(424242, T0.AddHours(2));

        Assert.Equal(T0.AddHours(2).UtcDateTime, (await BotTestKit.ContactAsync(provider, 1001))!.LastSeenUtc);
        Assert.Null(await BotTestKit.ContactAsync(provider, 1003)); // no row is made just because the account connected
    }

    [Fact]
    public async Task Touching_last_seen_never_throws_even_without_a_database()
    {
        var broken = new BotContactService(new ServiceCollection().BuildServiceProvider().GetRequiredService<IServiceScopeFactory>(), new BotOptions(), new EngagementOptions(),
            EngagementTestKit.Data, NullLogger<BotContactService>.Instance);

        await broken.TouchLastSeenAsync(1, T0);
    }

    [Fact]
    public async Task A_muted_player_gets_no_banner_state_in_the_handshake()
    {
        var provider = BotTestKit.Provider();
        var service = BotTestKit.Service(provider);
        var account = await BotTestKit.AddAccountAsync(provider, telegramId: 1001);
        await service.RecordLoginAsync(BotTestKit.User(1001), account.Id, T0);
        Assert.Equal((bool?)false, (await service.GetAuthFieldsAsync(account.Id)).BotReachable);

        await service.SetMutedAsync(1001, true, T0);
        Assert.Null((await service.GetAuthFieldsAsync(account.Id)).BotReachable);
        Assert.Equal((bool?)false, await service.GetReachableAsync(account.Id)); // the pull answer is unchanged

        await service.SetMutedAsync(1001, false, T0);
        Assert.Equal((bool?)false, (await service.GetAuthFieldsAsync(account.Id)).BotReachable);
    }
}
