using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;
using static EngagementTestKit;

/// <summary>
/// The pure rules of the away messages (killed, stopped, found, level-up, story) on <see cref="EngagementPolicy.Evaluate"/>: the thresholds of each kind, the priority between them,
/// "once per away period", the drop age of an event, the common gates (the same ones the nudge has) applied to every kind, and what a message says
/// (<see cref="EngagementPolicy.SlotsFor"/>, <see cref="EngagementPolicy.GroupFor"/>) and how the bot's earlier messages are read back (<see cref="AwayCase.From"/>). No database,
/// no world: a contact row, an <see cref="AwayCase"/>, a clock and the made-up rules (story after 20 h with 20 kills, events dropped after 14 h, window 10-21 Moscow).
/// </summary>
public class EngagementAwayPolicyTests
{
    private static TelegramContact Contact() => new() { TelegramId = 1001, AccountId = 7, StartedAtUtc = NoonUtc.AddDays(-10) };

    /// <summary>
    /// A hero that left <paramref name="awayHours"/> hours ago and is now at <paramref name="level"/>. <paramref name="stopped"/> is (reason, hours ago); <paramref name="levelUpHoursAgo"/>
    /// the last level-up (all relative to <paramref name="at"/>, default noon); <paramref name="from"/> where a level-up message would start (default the level at departure);
    /// <paramref name="sent"/> the kinds already sent in this period.
    /// </summary>
    private static AwayCase Away(double awayHours = 22, int startLevel = 1, int level = 1, int kills = 31, (string Reason, double HoursAgo)? stopped = null, double? levelUpHoursAgo = null,
        DateTime? at = null, bool fighting = true, int? from = null, string[]? skills = null, string[]? sent = null)
    {
        var t = at ?? NoonUtc;
        var log = new AwayLog(t.AddHours(-awayHours), startLevel, kills, stopped?.Reason, stopped == null ? null : t.AddHours(-stopped.Value.HoursAgo),
            levelUpHoursAgo == null ? null : t.AddHours(-levelUpHoursAgo.Value));
        return new AwayCase("Thorgrim", level, log, fighting && stopped == null, from ?? startLevel, skills ?? Array.Empty<string>(), new HashSet<string>(sent ?? Array.Empty<string>()));
    }

    private static string[] Whirlwind => new[] { "Whirlwind Slash" };

    // --- story ----------------------------------------------------------------------------------------------------

    [Fact]
    public void A_story_needs_the_minimum_time_away_and_the_minimum_kills()
    {
        Assert.Equal(EngagementPolicy.Story, Eval(Contact(), Away(awayHours: 20, kills: 20)));           // both at their edge
        Assert.Null(Eval(Contact(), Away(awayHours: 19.99, kills: 500)));                                // not away long enough, however many kills
        Assert.Null(Eval(Contact(), Away(awayHours: 500, kills: 19)));                                   // no kills worth telling, no level, no stop
        Assert.Null(Eval(Contact(), Away(awayHours: 500, kills: 0)));
    }

    [Fact]
    public void A_story_is_also_worth_telling_for_a_level_gained_or_a_recorded_stop_even_with_few_kills()
    {
        Assert.Equal(EngagementPolicy.Story, Eval(Contact(), Away(kills: 2, startLevel: 1, level: 2)));
        Assert.Equal(EngagementPolicy.Story, Eval(Contact(), Away(kills: 2, stopped: (AutoBattleController.ReasonDied, 15)))); // the stop is too old to be news, so only the story is left
        Assert.Null(Eval(Contact(), Away(awayHours: 19, kills: 2, startLevel: 1, level: 2)));                                 // ...but never before the minimum time
    }

    [Fact]
    public void Only_one_story_goes_out_per_away_period()
    {
        Assert.Null(Eval(Contact(), Away(sent: new[] { EngagementPolicy.Story })));
    }

    [Theory]
    [InlineData(EngagementPolicy.Killed)]
    [InlineData(EngagementPolicy.Stopped)]
    [InlineData(EngagementPolicy.Found)]
    [InlineData("levelUp:6")]
    public void An_event_message_already_sent_in_the_period_replaces_its_story(string earlier)
    {
        var kind = EngagementPolicy.ParseReservedDetail(earlier).Kind!;
        Assert.Null(Eval(Contact(), Away(sent: new[] { kind })));
    }

    // --- events ---------------------------------------------------------------------------------------------------

    [Fact]
    public void Killed_is_due_for_a_death_and_a_stopped_for_the_other_two_reasons()
    {
        Assert.Equal(EngagementPolicy.Killed, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonDied, 1))));
        Assert.Equal(EngagementPolicy.Stopped, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonTimeout, 1))));
        Assert.Equal(EngagementPolicy.Stopped, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonError, 1))));
    }

    [Fact]
    public void Found_is_due_for_a_stop_on_a_find_and_nothing_else_stops_the_fight_that_way()
    {
        Assert.Equal(EngagementPolicy.Found, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonFound, 1))));
        Assert.Equal(EngagementPolicy.Found, Eval(Contact(), Away(awayHours: 2, kills: 3, stopped: (AutoBattleController.ReasonFound, 1)))); // no story minimum: the find is news at once
        Assert.True(EngagementPolicy.IsEvent(EngagementPolicy.Found)); // it replaces the period's story like the other stops
        Assert.NotEqual(EngagementPolicy.Found, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonDied, 1))));
        Assert.NotEqual(EngagementPolicy.Found, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonTimeout, 1))));
    }

    [Fact]
    public void An_event_is_news_only_for_the_drop_age_and_is_never_sent_twice()
    {
        Assert.Equal(EngagementPolicy.Found, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonFound, 14))));        // exactly the drop age
        Assert.NotEqual(EngagementPolicy.Found, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonFound, 14.1))));
        Assert.Null(Eval(Contact(), Away(stopped: (AutoBattleController.ReasonFound, 1), sent: new[] { EngagementPolicy.Found })));
        Assert.Equal(EngagementPolicy.Killed, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonDied, 14))));      // exactly the drop age
        Assert.Equal(EngagementPolicy.Stopped, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonError, 13.9))));
        Assert.NotEqual(EngagementPolicy.Killed, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonDied, 14.1)))); // dropped (the story may take over)
        Assert.NotEqual(EngagementPolicy.Stopped, Eval(Contact(), Away(stopped: (AutoBattleController.ReasonTimeout, 14.1))));
        Assert.Null(Eval(Contact(), Away(stopped: (AutoBattleController.ReasonDied, 1), sent: new[] { EngagementPolicy.Killed })));
        Assert.Null(Eval(Contact(), Away(stopped: (AutoBattleController.ReasonError, 1), sent: new[] { EngagementPolicy.Stopped })));
    }

    [Fact]
    public void A_stop_reason_the_server_does_not_know_is_no_event()
    {
        Assert.Equal(EngagementPolicy.Story, Eval(Contact(), Away(stopped: ("abducted", 1))));
    }

    [Fact]
    public void A_level_up_needs_a_new_level_that_unlocked_a_skill_and_a_recent_level_up()
    {
        Assert.Equal(EngagementPolicy.LevelUp, Eval(Contact(), Away(awayHours: 5, level: 4, levelUpHoursAgo: 1, skills: Whirlwind)));
        Assert.Equal(EngagementPolicy.LevelUp, Eval(Contact(), Away(awayHours: 5, level: 4, levelUpHoursAgo: 14, skills: Whirlwind)));       // exactly the drop age
        Assert.Null(Eval(Contact(), Away(awayHours: 5, level: 3, levelUpHoursAgo: 1)));                                                      // levels, but no skill: nothing to say
        Assert.Null(Eval(Contact(), Away(awayHours: 5, level: 4, levelUpHoursAgo: 14.1, skills: Whirlwind)));                                // the level-up is too old
        Assert.Null(Eval(Contact(), Away(awayHours: 5, level: 4, levelUpHoursAgo: null, skills: Whirlwind)));                                // no time recorded: cannot call it recent
        Assert.Null(Eval(Contact(), Away(awayHours: 5, level: 4, levelUpHoursAgo: 1, from: 4, skills: Whirlwind)));                          // no level above what a message already covered
    }

    [Fact]
    public void A_level_up_message_does_not_replay_levels_an_earlier_message_covered()
    {
        // 1 -> 6 was told ("levelUp:6"); the hero is now at 8: the next message starts from 6 and names only what 7-8 unlocked.
        var away = AwayCase.From(new AwayFacts(5, "Thorgrim", 8, new AwayLog(NoonUtc.AddHours(-5), 1, 0, null, null, NoonUtc.AddHours(-1)), true),
            new[] { "levelUp:6" }, (lo, hi) => lo == 6 && hi == 8 ? new[] { "Execute" } : Array.Empty<string>())!;

        Assert.Equal(6, away.FromLevel);
        Assert.Equal(EngagementPolicy.LevelUp, Eval(Contact(), away));
        Assert.Equal(new[] { "Execute" }, away.Skills);
    }

    // --- the priority ---------------------------------------------------------------------------------------------

    [Fact]
    public void The_priority_is_killed_then_stopped_then_level_up_then_story()
    {
        var levelled = (awayHours: 22.0, startLevel: 1, level: 4, kills: 31);
        AwayCase Hero((string, double)? stopped) => Away(levelled.awayHours, levelled.startLevel, levelled.level, levelled.kills, stopped, levelUpHoursAgo: 2, skills: Whirlwind);

        Assert.Equal(EngagementPolicy.Killed, Eval(Contact(), Hero((AutoBattleController.ReasonDied, 1))));      // a dead hero that also levelled
        Assert.Equal(EngagementPolicy.Stopped, Eval(Contact(), Hero((AutoBattleController.ReasonTimeout, 1))));
        Assert.Equal(EngagementPolicy.Found, Eval(Contact(), Hero((AutoBattleController.ReasonFound, 1))));       // a find that also levelled: the stop is the news
        Assert.Equal(EngagementPolicy.LevelUp, Eval(Contact(), Hero(null)));                                       // a story would be due too (22 h, 31 kills)
        Assert.Equal(EngagementPolicy.Story, Eval(Contact(), Away(levelUpHoursAgo: null)));                       // without a level-up the story is what is left
    }

    [Fact]
    public void An_expired_death_gives_way_to_a_level_up_that_is_still_news()
    {
        var away = Away(awayHours: 30, level: 4, stopped: (AutoBattleController.ReasonDied, 15), levelUpHoursAgo: 14, skills: Whirlwind);
        Assert.Equal(EngagementPolicy.LevelUp, Eval(Contact(), away));
    }

    [Fact]
    public void A_player_with_a_hero_and_no_away_log_gets_nothing_and_never_a_nudge()
    {
        var contact = Contact();
        contact.LastSeenUtc = NoonUtc.AddDays(-10);

        Assert.Null(EngagementPolicy.Evaluate(contact, hasHero: true, online: false, Noon, Rules, On(), away: null));
    }

    // --- the common gates, for every kind -------------------------------------------------------------------------

    public static IEnumerable<object[]> Kinds() => new[]
    {
        new object[] { EngagementPolicy.Killed },
        new object[] { EngagementPolicy.Stopped },
        new object[] { EngagementPolicy.Found },
        new object[] { EngagementPolicy.LevelUp },
        new object[] { EngagementPolicy.Story },
    };

    /// <summary>A hero that is due for exactly <paramref name="kind"/> at <paramref name="at"/> (default <see cref="Noon"/>).</summary>
    private static AwayCase DueFor(string kind, DateTime? at = null) => kind switch
    {
        EngagementPolicy.Killed => Away(stopped: (AutoBattleController.ReasonDied, 1), at: at),
        EngagementPolicy.Stopped => Away(stopped: (AutoBattleController.ReasonError, 1), at: at),
        EngagementPolicy.Found => Away(stopped: (AutoBattleController.ReasonFound, 1), at: at),
        EngagementPolicy.LevelUp => Away(awayHours: 5, level: 4, levelUpHoursAgo: 1, skills: Whirlwind, at: at),
        _ => Away(at: at),
    };

    [Theory]
    [MemberData(nameof(Kinds))]
    public void Every_kind_is_due_when_all_gates_are_open(string kind)
    {
        Assert.Equal(kind, Eval(Contact(), DueFor(kind)));
    }

    [Theory]
    [MemberData(nameof(Kinds))]
    public void Every_kind_obeys_the_mode_the_allowlist_reachability_mute_online_and_the_window(string kind)
    {
        var away = DueFor(kind);

        Assert.Null(Eval(Contact(), away, options: new EngagementOptions { Mode = EngagementMode.Off }));
        Assert.Null(Eval(Contact(), away, options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1002 } }));
        Assert.Equal(kind, Eval(Contact(), away, options: new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1001 } }));

        var notStarted = Contact(); notStarted.StartedAtUtc = null;
        Assert.Null(Eval(notStarted, away));
        notStarted.AllowedAtUtc = NoonUtc.AddDays(-1);
        Assert.Equal(kind, Eval(notStarted, away));                                                                          // allowing writes suffices...
        Assert.Null(Eval(notStarted, away, options: new EngagementOptions { Mode = EngagementMode.On, AllowSuffices = false })); // ...unless the owner says otherwise

        var blocked = Contact(); blocked.BlockedAtUtc = NoonUtc.AddHours(-1);
        Assert.Null(Eval(blocked, away));
        var muted = Contact(); muted.MutedAtUtc = NoonUtc.AddHours(-1);
        Assert.Null(Eval(muted, away));

        Assert.Null(Eval(Contact(), away, online: true));

        // The hero's times move with the clock, so only the hour of the day differs: 09:59 Moscow is too early, 10:00 is open, 20:59 is open, 21:00 is closed.
        var opens = Noon.AddHours(-5);
        Assert.Null(Eval(Contact(), DueFor(kind, opens.UtcDateTime.AddMinutes(-1)), now: opens.AddMinutes(-1)));
        Assert.Equal(kind, Eval(Contact(), DueFor(kind, opens.UtcDateTime), now: opens));
        var closes = Noon.AddHours(6);
        Assert.Equal(kind, Eval(Contact(), DueFor(kind, closes.UtcDateTime.AddMinutes(-1)), now: closes.AddMinutes(-1)));
        Assert.Null(Eval(Contact(), DueFor(kind, closes.UtcDateTime), now: closes));
    }

    [Theory]
    [MemberData(nameof(Kinds))]
    public void Every_kind_obeys_the_daily_cap_the_back_off_and_the_quiet_streak(string kind)
    {
        var away = DueFor(kind);
        TelegramContact After(double hours, int ignored = 0) => new() { TelegramId = 1001, AccountId = 7, StartedAtUtc = NoonUtc.AddDays(-10), LastBotMessageUtc = NoonUtc.AddHours(-hours), IgnoredStreak = ignored };

        Assert.Null(Eval(After(23.99), away));                     // one bot-started message per 24 h
        Assert.Equal(kind, Eval(After(24), away));
        Assert.Null(Eval(After(47.99, ignored: 1), away));         // after one ignored message the gap is the 48 h back-off
        Assert.Equal(kind, Eval(After(48, ignored: 1), away));
        Assert.Null(Eval(After(500, ignored: 3), away));           // three ignored in a row: quiet for good
        Assert.Equal(kind, Eval(After(500, ignored: 2), away));
    }

    // --- what a message says --------------------------------------------------------------------------------------

    [Fact]
    public void A_story_says_the_hero_the_kills_the_level_and_the_whole_hours_from_the_log_and_nothing_else()
    {
        var away = Away(awayHours: 22.9, startLevel: 1, level: 3, kills: 31);

        var slots = EngagementPolicy.SlotsFor(EngagementPolicy.Story, away, NoonUtc);

        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["kills"] = 31, ["level"] = 3, ["hours"] = 22 }, new Dictionary<string, object>(slots));
        Assert.Equal((object)7, EngagementPolicy.SlotsFor(EngagementPolicy.Story, Away(kills: 7), NoonUtc)["kills"]); // whatever the log holds, not a recount
    }

    [Fact]
    public void A_level_up_says_the_levels_and_the_skills_joined_in_order_and_the_other_kinds_only_the_hero()
    {
        var away = Away(awayHours: 5, startLevel: 1, level: 6, levelUpHoursAgo: 1, skills: new[] { "Whirlwind Slash", "Rallying Cry" });

        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["fromLevel"] = 1, ["toLevel"] = 6, ["skill"] = "Whirlwind Slash, Rallying Cry" },
            new Dictionary<string, object>(EngagementPolicy.SlotsFor(EngagementPolicy.LevelUp, away, NoonUtc)));
        foreach (var kind in new[] { EngagementPolicy.Killed, EngagementPolicy.Stopped })
            Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim" }, new Dictionary<string, object>(EngagementPolicy.SlotsFor(kind, away, NoonUtc)));
        Assert.Empty(EngagementPolicy.SlotsFor(EngagementPolicy.Nudge, null, NoonUtc));
    }

    [Fact]
    public void A_find_says_the_hero_the_level_now_and_the_kills_of_the_log_and_nothing_else()
    {
        var away = Away(awayHours: 3, startLevel: 1, level: 5, kills: 1400, stopped: (AutoBattleController.ReasonFound, 1));

        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["level"] = 5, ["kills"] = 1400 },
            new Dictionary<string, object>(EngagementPolicy.SlotsFor(EngagementPolicy.Found, away, NoonUtc)));
    }

    [Fact]
    public void A_story_takes_its_text_list_from_the_live_check_and_every_other_kind_uses_the_default()
    {
        Assert.Equal(EngagementPolicy.LiveTextsGroup, EngagementPolicy.GroupFor(EngagementPolicy.Story, Away(fighting: true)));                   // an orphan fighting right now
        Assert.Equal(EngagementPolicy.IdleTextsGroup, EngagementPolicy.GroupFor(EngagementPolicy.Story, Away(fighting: false)));                  // Auto-battle off, no stop recorded: a restart
        Assert.Equal(EngagementPolicy.TextsGroup, EngagementPolicy.GroupFor(EngagementPolicy.Story, Away(stopped: (AutoBattleController.ReasonTimeout, 15)))); // a recorded stop: say nothing about the state
        foreach (var kind in new[] { EngagementPolicy.Killed, EngagementPolicy.Stopped, EngagementPolicy.Found, EngagementPolicy.LevelUp, EngagementPolicy.Nudge })
            Assert.Equal(EngagementPolicy.TextsGroup, EngagementPolicy.GroupFor(kind, Away(fighting: true)));
        Assert.Equal(EngagementPolicy.TextsGroup, EngagementPolicy.GroupFor(EngagementPolicy.Nudge, null));
    }

    // --- reading the earlier messages back --------------------------------------------------------------------------

    [Fact]
    public void A_reserved_detail_names_the_kind_and_for_a_level_up_the_level_covered()
    {
        Assert.Equal("story", EngagementPolicy.ReservedDetail(EngagementPolicy.Story, Away()));
        Assert.Equal("nudge", EngagementPolicy.ReservedDetail(EngagementPolicy.Nudge, null));
        Assert.Equal("levelUp:6", EngagementPolicy.ReservedDetail(EngagementPolicy.LevelUp, Away(level: 6)));

        Assert.Equal(("killed", (int?)null), EngagementPolicy.ParseReservedDetail("killed"));
        Assert.Equal(("levelUp", (int?)6), EngagementPolicy.ParseReservedDetail("levelUp:6"));
        Assert.Equal(("levelUp", (int?)null), EngagementPolicy.ParseReservedDetail("levelUp:x"));
        Assert.Equal(((string?)null, (int?)null), EngagementPolicy.ParseReservedDetail(null));
    }

    [Fact]
    public void The_case_of_a_hero_knows_what_was_sent_since_it_left_and_where_a_level_up_message_starts()
    {
        var facts = new AwayFacts(5, "Thorgrim", 9, new AwayLog(NoonUtc.AddHours(-30), 3, 40, null, null, NoonUtc.AddHours(-1)), FightingNow: true);
        var asked = new List<(int From, int To)>();
        IReadOnlyList<string> Skills(int lo, int hi) { asked.Add((lo, hi)); return new[] { "Execute" }; }

        var away = AwayCase.From(facts, new string?[] { "story", null, "levelUp:5", "levelUp:7", "levelUp:6", "nudge" }, Skills)!;

        Assert.Equal(7, away.FromLevel);                              // the highest level any earlier level-up message covered
        Assert.Equal((7, 9), Assert.Single(asked));
        Assert.True(away.EventSent);
        Assert.Equal(new[] { "levelUp", "nudge", "story" }, away.SentKinds.OrderBy(k => k).ToArray());
    }

    [Fact]
    public void A_hero_without_a_log_has_no_case_and_a_hero_not_above_the_covered_level_asks_for_no_skills()
    {
        Assert.Null(AwayCase.From(new AwayFacts(5, "Thorgrim", 4, null, false), Array.Empty<string>(), (_, _) => throw new InvalidOperationException()));

        var away = AwayCase.From(new AwayFacts(5, "Thorgrim", 4, new AwayLog(NoonUtc.AddHours(-3), 4, 0, null, null), true), Array.Empty<string>(),
            (_, _) => throw new InvalidOperationException("no level was gained: the game data must not be asked"))!;
        Assert.Empty(away.Skills);
        Assert.False(away.EventSent);
    }
}
