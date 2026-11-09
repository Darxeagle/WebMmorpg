using System;
using System.Collections.Generic;
using Xunit;
using static EngagementTestKit;

/// <summary>
/// The pure rules of the first-contact messages: <see cref="EngagementPolicy.Evaluate"/> (who is due for the nudge: every gate and its edge) and the reaction state machine
/// (<see cref="EngagementPolicy.Resolve"/>, <see cref="EngagementPolicy.Reaction"/>). No database, no world: a contact row, a clock and the rules.
/// </summary>
public class EngagementPolicyTests
{
    /// <summary>Audience A: pressed Start <paramref name="hoursAgo"/> hours ago, never opened the game.</summary>
    private static TelegramContact Started(double hoursAgo = 4) => new() { TelegramId = 1001, StartedAtUtc = NoonUtc.AddHours(-hoursAgo) };

    /// <summary>Audience B: has an account, last seen <paramref name="hoursAgo"/> hours ago.</summary>
    private static TelegramContact Seen(double hoursAgo = 4) =>
        new() { TelegramId = 1001, AccountId = 7, AllowedAtUtc = NoonUtc.AddDays(-3), LastLoginUtc = NoonUtc.AddDays(-3), LastSeenUtc = NoonUtc.AddHours(-hoursAgo) };

    // --- the nudge itself -----------------------------------------------------------------------------------------

    [Fact]
    public void A_player_who_pressed_Start_and_has_no_account_is_nudged_once_the_delay_has_passed()
    {
        Assert.Equal(EngagementPolicy.Nudge, Eval(Started(3)));
        Assert.Equal(EngagementPolicy.Nudge, Eval(Started(300)));
        Assert.Null(Eval(Started(2.99)));
        Assert.Null(Eval(Started(0)));
    }

    [Fact]
    public void A_player_with_an_account_and_no_hero_is_nudged_a_delay_after_they_were_last_seen()
    {
        Assert.Equal(EngagementPolicy.Nudge, Eval(Seen(3)));
        Assert.Null(Eval(Seen(2.99)));

        var neverSeen = Seen(100);
        neverSeen.LastSeenUtc = null; // an old row: falls back to the last login
        neverSeen.LastLoginUtc = NoonUtc.AddHours(-3);
        Assert.Equal(EngagementPolicy.Nudge, Eval(neverSeen));
        neverSeen.LastLoginUtc = NoonUtc.AddHours(-2);
        Assert.Null(Eval(neverSeen));
        neverSeen.LastLoginUtc = null;
        Assert.Null(Eval(neverSeen)); // nothing says when they were last around
    }

    [Fact]
    public void An_account_is_judged_by_when_it_was_last_seen_not_by_when_Start_was_pressed()
    {
        var recentlySeen = Seen(1);
        recentlySeen.StartedAtUtc = NoonUtc.AddDays(-10);
        Assert.Null(Eval(recentlySeen));
    }

    [Fact]
    public void A_player_with_a_hero_gets_no_nudge_and_a_nudge_is_once_for_life()
    {
        Assert.Null(Eval(Started(), hasHero: true));
        Assert.Null(Eval(Seen(), hasHero: true));

        var nudged = Started(300);
        nudged.NudgeSentUtc = NoonUtc.AddDays(-100);
        Assert.Null(Eval(nudged));
    }

    // --- the common gates -----------------------------------------------------------------------------------------

    [Fact]
    public void The_mode_decides_who_may_be_messaged()
    {
        Assert.Null(Eval(Started(), options: new EngagementOptions { Mode = EngagementMode.Off }));
        Assert.Null(Eval(Started(), options: new EngagementOptions { Mode = EngagementMode.Allowlist }));
        Assert.Null(Eval(Started(), options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1002 } }));
        Assert.Equal(EngagementPolicy.Nudge, Eval(Started(), options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001, 1002 } }));
        Assert.Equal(EngagementPolicy.Nudge, Eval(Started(), options: new EngagementOptions { Mode = EngagementMode.On }));
    }

    [Fact]
    public void Only_a_reachable_player_who_is_not_muted_or_blocked_is_messaged()
    {
        Assert.Null(Eval(new TelegramContact { TelegramId = 1001, AccountId = 7, LastSeenUtc = NoonUtc.AddHours(-9) })); // never started, never allowed: the bot cannot write first

        var blocked = Started();
        blocked.BlockedAtUtc = NoonUtc.AddHours(-1);
        Assert.Null(Eval(blocked));

        var muted = Started();
        muted.MutedAtUtc = NoonUtc.AddHours(-1);
        Assert.Null(Eval(muted));

        var allowedOnly = Seen();
        allowedOnly.StartedAtUtc = null; // reachable only through Telegram's "allow write access"
        Assert.Equal(EngagementPolicy.Nudge, Eval(allowedOnly));
        Assert.Null(Eval(allowedOnly, options: new EngagementOptions { Mode = EngagementMode.On, AllowSuffices = false }));
    }

    [Fact]
    public void An_online_player_is_not_messaged()
    {
        Assert.Null(Eval(Seen(), online: true));
        Assert.Equal(EngagementPolicy.Nudge, Eval(Seen(), online: false));
    }

    [Theory]
    [InlineData(6, 59, false)]  // 09:59 in Moscow
    [InlineData(7, 0, true)]    // 10:00: the window opens
    [InlineData(12, 0, true)]
    [InlineData(17, 59, true)]  // 20:59
    [InlineData(18, 0, false)]  // 21:00: closed
    [InlineData(21, 30, false)] // 00:30 the next day
    [InlineData(3, 0, false)]
    public void The_send_window_is_the_local_hour_from_inclusive_to_exclusive(int utcHour, int utcMinute, bool open)
    {
        var now = new DateTimeOffset(2026, 11, 5, utcHour, utcMinute, 0, TimeSpan.Zero);
        Assert.Equal(open, EngagementPolicy.InSendWindow(now, Rules.SendWindow));
        Assert.Equal(open ? EngagementPolicy.Nudge : null, Eval(Started(300), now: now));
    }

    [Fact]
    public void A_window_can_run_to_midnight_and_have_another_offset()
    {
        var late = new SendWindowRules(FromHour: 20, ToHour: 24, UtcOffsetMinutes: -300); // 20:00-24:00 New York in winter
        Assert.True(EngagementPolicy.InSendWindow(new DateTimeOffset(2026, 11, 6, 1, 0, 0, TimeSpan.Zero), late));  // 20:00 local
        Assert.True(EngagementPolicy.InSendWindow(new DateTimeOffset(2026, 11, 6, 4, 59, 0, TimeSpan.Zero), late)); // 23:59 local
        Assert.False(EngagementPolicy.InSendWindow(new DateTimeOffset(2026, 11, 6, 5, 0, 0, TimeSpan.Zero), late)); // midnight local
        Assert.False(EngagementPolicy.InSendWindow(new DateTimeOffset(2026, 11, 6, 0, 59, 0, TimeSpan.Zero), late));
    }

    [Fact]
    public void At_least_the_daily_cap_must_pass_since_the_last_bot_message()
    {
        var contact = Started(300);
        contact.LastBotMessageUtc = NoonUtc.AddHours(-23.99);
        Assert.Null(Eval(contact));
        contact.LastBotMessageUtc = NoonUtc.AddHours(-24);
        Assert.Equal(EngagementPolicy.Nudge, Eval(contact));
    }

    [Fact]
    public void After_an_ignored_message_the_gap_is_the_back_off_and_after_the_third_nothing_is_sent()
    {
        var contact = Started(300);
        contact.IgnoredStreak = 1;
        contact.LastBotMessageUtc = NoonUtc.AddHours(-47.9);
        Assert.Null(Eval(contact));
        contact.LastBotMessageUtc = NoonUtc.AddHours(-48);
        Assert.Equal(EngagementPolicy.Nudge, Eval(contact));

        contact.IgnoredStreak = 2;
        Assert.Equal(EngagementPolicy.Nudge, Eval(contact)); // the back-off is the same for every ignored message before the last

        contact.IgnoredStreak = 3;
        contact.LastBotMessageUtc = NoonUtc.AddDays(-1000);
        Assert.Null(Eval(contact)); // quiet for good until the player shows up again
    }

    [Fact]
    public void No_ignored_message_means_only_the_daily_cap_applies()
    {
        var contact = Started(300);
        contact.IgnoredStreak = 0;
        contact.LastBotMessageUtc = NoonUtc.AddHours(-25);
        Assert.Equal(EngagementPolicy.Nudge, Eval(contact));
    }

    // --- the reaction state machine -------------------------------------------------------------------------------

    private static TelegramContact Messaged(double hoursAgo = 0) =>
        new() { TelegramId = 1001, LastBotMessageUtc = NoonUtc.AddHours(-hoursAgo), LastBotMessageResolved = false };

    [Fact]
    public void A_reaction_inside_the_window_marks_the_message_reacted_and_it_resolves_without_an_ignored_count()
    {
        var contact = Messaged();
        contact.IgnoredStreak = 2;

        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(5), Rules);
        EngagementPolicy.Reaction(contact, NoonUtc.AddHours(5), Rules);
        Assert.Equal(NoonUtc.AddHours(5), contact.LastBotMessageReactedUtc);
        Assert.Equal(0, contact.IgnoredStreak);
        Assert.False(contact.LastBotMessageResolved); // judged at the next touch

        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(30), Rules);
        Assert.True(contact.LastBotMessageResolved);
        Assert.Equal(0, contact.IgnoredStreak);
    }

    [Fact]
    public void A_message_nobody_reacted_to_is_ignored_only_once_the_window_has_passed()
    {
        var contact = Messaged();

        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(6), Rules); // exactly the window: still open
        Assert.False(contact.LastBotMessageResolved);
        Assert.Equal(0, contact.IgnoredStreak);

        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(6).AddSeconds(1), Rules);
        Assert.True(contact.LastBotMessageResolved);
        Assert.Equal(1, contact.IgnoredStreak);

        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(40), Rules); // judged once, counted once
        Assert.Equal(1, contact.IgnoredStreak);
    }

    [Fact]
    public void Two_ignored_messages_in_a_row_count_two()
    {
        var contact = Messaged();
        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(7), Rules);

        contact.LastBotMessageUtc = NoonUtc.AddHours(50); // the next reservation
        contact.LastBotMessageReactedUtc = null;
        contact.LastBotMessageResolved = false;
        EngagementPolicy.Resolve(contact, NoonUtc.AddHours(58), Rules);

        Assert.Equal(2, contact.IgnoredStreak);
    }

    [Fact]
    public void A_reaction_exactly_at_the_end_of_the_window_still_counts_and_a_second_later_does_not()
    {
        var onTime = Messaged();
        EngagementPolicy.Reaction(onTime, NoonUtc.AddHours(6), Rules);
        Assert.NotNull(onTime.LastBotMessageReactedUtc);

        var late = Messaged();
        EngagementPolicy.Reaction(late, NoonUtc.AddHours(6).AddSeconds(1), Rules);
        Assert.Null(late.LastBotMessageReactedUtc);
    }

    [Fact]
    public void A_return_long_after_the_last_message_ends_the_ignored_streak_instead_of_extending_it()
    {
        var contact = Messaged();
        contact.IgnoredStreak = 3; // already quiet

        // What every login / Start / tap does: judge the old message first, then count the return.
        var at = NoonUtc.AddHours(100);
        EngagementPolicy.Resolve(contact, at, Rules);
        EngagementPolicy.Reaction(contact, at, Rules);

        Assert.Equal(0, contact.IgnoredStreak);
        Assert.True(contact.LastBotMessageResolved);
        Assert.Null(contact.LastBotMessageReactedUtc); // it came too late to be a reaction to that message
    }

    [Fact]
    public void A_reaction_with_no_message_only_clears_the_streak()
    {
        var contact = new TelegramContact { TelegramId = 1001, IgnoredStreak = 2 };
        EngagementPolicy.Resolve(contact, NoonUtc, Rules);
        EngagementPolicy.Reaction(contact, NoonUtc, Rules);

        Assert.Equal(0, contact.IgnoredStreak);
        Assert.Null(contact.LastBotMessageReactedUtc);
        Assert.False(contact.LastBotMessageResolved);
    }

    [Theory]
    [InlineData(EngagementMode.Off, 1001, false)]
    [InlineData(EngagementMode.On, 1001, true)]
    [InlineData(EngagementMode.Allowlist, 1001, true)]
    [InlineData(EngagementMode.Allowlist, 1003, false)]
    public void IsEnabledFor_follows_the_mode_and_the_allowlist(EngagementMode mode, long telegramId, bool expected)
    {
        var options = new EngagementOptions { Mode = mode, AllowlistTelegramIds = new HashSet<long> { 1001, 1002 } };
        Assert.Equal(expected, EngagementPolicy.IsEnabledFor(telegramId, options));
    }
}
