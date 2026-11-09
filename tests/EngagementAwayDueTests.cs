using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

/// <summary>
/// The stateful half of the away messages on <see cref="BotContactService"/> (database and the real <see cref="PlayerService"/> reading the saved away log, no world): that
/// <see cref="BotContactService.ReserveDueAsync"/> hands out killed / stopped / level-up / story with the right slots and text list, that "once per away period" and "an event replaces the
/// story" are derived from the contact's own Reserved events (no second copy of that state), that a new away period starts over, that the ignored back-off and the reaction reset
/// hold for the new kinds, and that the SQL candidate list is a superset of what the pure rules accept. The live check (a real orphan) is in <see cref="EngagementHeroTests"/>.
/// </summary>
public class EngagementAwayDueTests
{
    private static readonly DateTimeOffset T0 = BotTestKit.T0; // 15:00 in Moscow
    private static readonly EngagementRules Rules = EngagementTestKit.Rules;

    private sealed class Rig : IDisposable
    {
        public IServiceProvider Provider = null!;
        public TestServiceBundle Bundle = null!;
        public BotContactService Service = null!;

        public Task<IReadOnlyList<DueMessage>> Due(DateTimeOffset now, int limit = 20, Func<int, bool>? online = null) =>
            Service.ReserveDueAsync(limit, now, Rules, online ?? (_ => false), Bundle.Players.GetAwayFactsOfAccountAsync);

        public async Task UpdateHeroAsync(int heroId, Action<Character> change)
        {
            using var scope = Provider.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
            change(await db.Characters.SingleAsync(c => c.Id == heroId));
            await db.SaveChangesAsync();
        }

        public async Task<List<string?>> ReservedAsync(long telegramId) =>
            (await BotTestKit.EventsAsync(Provider, telegramId)).Where(e => e.Kind == BotEventKinds.Reserved).Select(e => e.Detail).ToList();

        public void Dispose() => Bundle.Dispose();
    }

    private static Rig Build(EngagementOptions? options = null)
    {
        var provider = BotTestKit.Provider();
        return new Rig { Provider = provider, Bundle = TestServices.Build(provider: provider), Service = BotTestKit.Service(provider, options ?? EngagementTestKit.On()) };
    }

    private static DateTime Ago(double hours) => T0.UtcDateTime.AddHours(-hours);

    /// <summary>The player does something within the reaction window of the message that went out at <see cref="T0"/> (any tap, login or Start counts).</summary>
    private static Task React(Rig rig, long telegramId) => rig.Service.MarkStartedAsync(telegramId, null, T0.AddHours(1));

    // --- the kinds ------------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_hero_that_died_gets_the_killed_message_once_and_it_replaces_the_story()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 22, kills: 31); EngagementTestKit.Stopped(h, "died", 1); });

        var message = Assert.Single(await rig.Due(T0));

        Assert.Equal((1001L, EngagementPolicy.Killed, EngagementPolicy.TextsGroup), (message.TelegramId, message.Kind, message.Group));
        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim" }, new Dictionary<string, object>(message.Slots));
        Assert.Equal(new[] { "killed" }, await rig.ReservedAsync(1001));
        Assert.Empty(await rig.Due(T0));                    // reserved: not handed out again
        await React(rig, 1001);                             // answered, so neither the ignored back-off nor the cap is what holds the next one back
        Assert.Empty(await rig.Due(T0.AddHours(24)));       // the story (46 h, 31 kills) is due by its own rules, but the event that was sent replaces it
        Assert.Single(await rig.ReservedAsync(1001));
    }

    [Fact]
    public async Task A_hero_that_found_the_item_that_ends_the_fight_gets_the_found_message_once_and_it_replaces_the_story()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 22, kills: 1400); h.Level = 5; EngagementTestKit.Stopped(h, "found", 1); });

        var message = Assert.Single(await rig.Due(T0));

        Assert.Equal((1001L, EngagementPolicy.Found, EngagementPolicy.TextsGroup), (message.TelegramId, message.Kind, message.Group));
        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["level"] = 5, ["kills"] = 1400 }, new Dictionary<string, object>(message.Slots));
        Assert.Equal(new[] { "found" }, await rig.ReservedAsync(1001));
        Assert.Empty(await rig.Due(T0));                    // reserved: not handed out again
        await React(rig, 1001);
        Assert.Empty(await rig.Due(T0.AddHours(24)));       // the story is due by its own rules (46 h, 1400 kills), but the event that was sent replaces it
        Assert.Single(await rig.ReservedAsync(1001));
    }

    [Fact]
    public async Task A_story_goes_out_once_per_away_period_and_a_new_period_starts_over()
    {
        using var rig = Build();
        var hero = await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 22, kills: 31); h.Level = 3; });

        var message = Assert.Single(await rig.Due(T0));

        Assert.Equal(EngagementPolicy.Story, message.Kind);
        Assert.Equal(EngagementPolicy.IdleTextsGroup, message.Group);   // Auto-battle off, no stop recorded, nobody in the world: what a restart leaves
        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["kills"] = 31, ["level"] = 3, ["hours"] = 22 }, new Dictionary<string, object>(message.Slots));
        await React(rig, 1001);
        Assert.Empty(await rig.Due(T0.AddHours(24)));      // one per period

        // The player came back and the hero left again: a new log, a new period.
        await rig.UpdateHeroAsync(hero, h => EngagementTestKit.Away(h, -25, startLevel: 3, kills: 25));
        var again = Assert.Single(await rig.Due(T0.AddHours(25 + 21)));
        Assert.Equal(EngagementPolicy.Story, again.Kind);
        Assert.Equal((object)21, again.Slots["hours"]);
        Assert.Equal((object)25, again.Slots["kills"]);
    }

    [Fact]
    public async Task A_level_up_names_the_skills_and_the_next_one_starts_where_the_last_ended()
    {
        using var rig = Build();
        var hero = await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 5); h.Level = 6; h.AwayLastLevelUpUtc = Ago(1); });

        var first = Assert.Single(await rig.Due(T0));

        Assert.Equal((EngagementPolicy.LevelUp, EngagementPolicy.TextsGroup), (first.Kind, first.Group));
        var named = string.Join(", ", SkillBookController.SkillsUnlockedBetween(1, 6).Select(skill => skill.Name));
        Assert.NotEmpty(named);
        Assert.Equal(new Dictionary<string, object> { ["hero"] = "Thorgrim", ["fromLevel"] = 1, ["toLevel"] = 6, ["skill"] = named }, new Dictionary<string, object>(first.Slots));
        Assert.Equal(new[] { "levelUp:6" }, await rig.ReservedAsync(1001));

        await React(rig, 1001);
        await rig.UpdateHeroAsync(hero, h => { h.Level = 8; h.AwayLastLevelUpUtc = T0.UtcDateTime.AddHours(23); });
        var second = Assert.Single(await rig.Due(T0.AddHours(24)));
        Assert.Equal((object)6, second.Slots["fromLevel"]);
        Assert.Equal((object)8, second.Slots["toLevel"]);
        Assert.Equal(string.Join(", ", SkillBookController.SkillsUnlockedBetween(6, 8).Select(skill => skill.Name)), second.Slots["skill"]);
        Assert.Equal(new[] { "levelUp:6", "levelUp:8" }, await rig.ReservedAsync(1001));
    }

    [Fact]
    public async Task A_level_up_message_replaces_the_story_of_its_period()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 22, kills: 31); h.Level = 6; h.AwayLastLevelUpUtc = Ago(1); });

        Assert.Equal(EngagementPolicy.LevelUp, Assert.Single(await rig.Due(T0)).Kind);   // the story would be due as well; the event wins
        await React(rig, 1001);
        Assert.Empty(await rig.Due(T0.AddHours(24)));
    }

    [Fact]
    public async Task An_event_that_is_too_old_to_be_news_is_dropped_and_the_story_takes_its_place()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 30, kills: 31); EngagementTestKit.Stopped(h, "died", 15); });

        var message = Assert.Single(await rig.Due(T0));

        Assert.Equal(EngagementPolicy.Story, message.Kind);
        Assert.Equal(EngagementPolicy.TextsGroup, message.Group);   // a stop was recorded: no claim about the hero's state
    }

    [Fact]
    public async Task A_hero_with_no_away_log_gets_nothing_not_even_a_nudge()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, _ => { }, c => c.LastSeenUtc = Ago(24 * 10)); // left with Auto-battle off: no log

        Assert.Empty(await rig.Due(T0));
        Assert.Empty(await rig.Due(T0.AddDays(30)));
    }

    [Fact]
    public async Task The_numbers_in_a_message_are_the_ones_in_the_saved_log_and_nothing_is_recounted()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 47.5, kills: 31); });

        var message = Assert.Single(await rig.Due(T0));

        Assert.Equal((object)31, message.Slots["kills"]);   // not derived from the time away
        Assert.Equal((object)47, message.Slots["hours"]);   // whole hours, rounded down
    }

    [Fact]
    public async Task The_mode_and_the_allowlist_gate_the_away_messages_too()
    {
        using (var off = Build(new EngagementOptions { Mode = EngagementMode.Off }))
        {
            await EngagementTestKit.AddAwayHeroAsync(off.Provider, 1001, h => { EngagementTestKit.Away(h, 5); EngagementTestKit.Stopped(h, "died", 1); });
            Assert.Empty(await off.Due(T0));
        }

        using var list = Build(new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = new HashSet<long> { 1002 } });
        await EngagementTestKit.AddAwayHeroAsync(list.Provider, 1001, h => { EngagementTestKit.Away(h, 5); EngagementTestKit.Stopped(h, "died", 1); }, name: "Aaa");
        await EngagementTestKit.AddAwayHeroAsync(list.Provider, 1002, h => { EngagementTestKit.Away(h, 5); EngagementTestKit.Stopped(h, "died", 1); }, name: "Bbb");
        Assert.Equal(1002, Assert.Single(await list.Due(T0)).TelegramId);
    }

    [Fact]
    public async Task A_hero_whose_account_is_online_is_not_messaged()
    {
        using var rig = Build();
        await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 5); EngagementTestKit.Stopped(h, "died", 1); });

        Assert.Empty(await rig.Due(T0, online: _ => true));
        Assert.Single(await rig.Due(T0));
    }

    // --- reaction, ignored, cap: the nudge's rules for the new kinds ---------------------------------------------

    [Fact]
    public async Task An_ignored_away_message_starts_the_back_off_and_a_reaction_ends_it()
    {
        using var rig = Build();
        var ignored = await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1001, h => { EngagementTestKit.Away(h, 5); h.Level = 4; h.AwayLastLevelUpUtc = Ago(1); }, name: "Ignored");
        var reacted = await EngagementTestKit.AddAwayHeroAsync(rig.Provider, 1002, h => { EngagementTestKit.Away(h, 5); h.Level = 4; h.AwayLastLevelUpUtc = Ago(1); }, name: "Reacted");
        Assert.Equal(2, (await rig.Due(T0)).Count);

        await React(rig, 1002); // the second player taps something within the reaction window
        foreach (var hero in new[] { ignored, reacted })
            await rig.UpdateHeroAsync(hero, h => { h.Level = 6; h.AwayLastLevelUpUtc = T0.UtcDateTime.AddHours(24); });

        var next = Assert.Single(await rig.Due(T0.AddHours(25)));                      // a day on: the answered player is due again, the other is judged ignored
        Assert.Equal((1002L, EngagementPolicy.LevelUp), (next.TelegramId, next.Kind));
        var contact = (await BotTestKit.ContactAsync(rig.Provider, 1001))!;
        Assert.Equal(1, contact.IgnoredStreak);

        await rig.UpdateHeroAsync(ignored, h => h.AwayLastLevelUpUtc = T0.UtcDateTime.AddHours(47));
        Assert.Equal(1001, Assert.Single(await rig.Due(T0.AddHours(48))).TelegramId);   // 48 h after the ignored one the back-off is over
    }

    // --- the SQL prefilter ----------------------------------------------------------------------------------------

    public static IEnumerable<object[]> HeroStates() => new[] { "noAccount", "noHero", "heroNoLog", "died", "levelUp", "story" }.Select(s => new object[] { s });

    [Theory]
    [MemberData(nameof(HeroStates))]
    public async Task Everything_the_policy_accepts_is_among_the_candidates_the_database_finds(string state)
    {
        foreach (var allowlist in new[] { false, true })
        {
            var options = allowlist
                ? new EngagementOptions { Mode = EngagementMode.Allowlist, AllowlistTelegramIds = Enumerable.Range(1, 400).Where(i => i % 3 != 0).Select(i => (long)i).ToHashSet() }
                : EngagementTestKit.On();
            using var rig = Build(options);

            // Every combination of the stored gates for this kind of player: 4 x 2 x 3 x 3 x 2 = 144 contacts (fewer than the scan limit, so nothing is cut off).
            long id = 0;
            foreach (var reach in new[] { "none", "started", "allowed", "blocked" })
            foreach (var muted in new[] { false, true })
            foreach (var streak in new[] { 0, 1, 3 })
            foreach (var lastHoursAgo in new double?[] { null, 12, 30 })
            foreach (var nudged in new[] { false, true })
            {
                id++;
                void Shape(TelegramContact c)
                {
                    c.StartedAtUtc = reach is "started" or "blocked" ? Ago(24 * 20) : null;
                    c.AllowedAtUtc = reach is "allowed" or "blocked" ? Ago(24 * 20) : null;
                    c.BlockedAtUtc = reach == "blocked" ? Ago(24) : null;
                    c.MutedAtUtc = muted ? Ago(24) : null;
                    c.IgnoredStreak = streak;
                    c.LastBotMessageUtc = lastHoursAgo == null ? null : Ago(lastHoursAgo.Value);
                    c.LastBotMessageResolved = true;   // keep the planted streak as it is: Evaluate would otherwise judge the message first
                    c.NudgeSentUtc = nudged ? Ago(24 * 100) : null;
                    c.LastSeenUtc = Ago(24 * 10);
                    c.LastLoginUtc = Ago(24 * 10);
                }

                switch (state)
                {
                    case "noAccount": await EngagementTestKit.AddContactAsync(rig.Provider, id, Shape); break;
                    case "noHero":
                        var account = await BotTestKit.AddAccountAsync(rig.Provider, id);
                        await EngagementTestKit.AddContactAsync(rig.Provider, id, c => { Shape(c); c.AccountId = account.Id; });
                        break;
                    case "heroNoLog": await EngagementTestKit.AddAwayHeroAsync(rig.Provider, id, _ => { }, Shape); break;
                    case "died": await EngagementTestKit.AddAwayHeroAsync(rig.Provider, id, h => { EngagementTestKit.Away(h, 22); EngagementTestKit.Stopped(h, "died", 1); }, Shape); break;
                    case "levelUp": await EngagementTestKit.AddAwayHeroAsync(rig.Provider, id, h => { EngagementTestKit.Away(h, 5); h.Level = 4; h.AwayLastLevelUpUtc = Ago(1); }, Shape); break;
                    default: await EngagementTestKit.AddAwayHeroAsync(rig.Provider, id, h => EngagementTestKit.Away(h, 22, kills: 31), Shape); break;
                }
            }

            var candidates = (await rig.Service.FindDueCandidatesAsync(T0.UtcDateTime, Rules)).ToHashSet();

            var accepted = new List<long>();
            using (var scope = rig.Provider.CreateScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
                foreach (var contact in await db.TelegramContacts.AsNoTracking().ToListAsync())
                {
                    var facts = contact.AccountId is { } accountId ? await rig.Bundle.Players.GetAwayFactsOfAccountAsync(accountId) : null;
                    var away = facts == null ? null : AwayCase.From(facts, Array.Empty<string?>(), (lo, hi) => SkillBookController.SkillsUnlockedBetween(lo, hi).Select(skill => skill.Name).ToList());
                    bool hasHero = contact.AccountId is { } id2 && await db.Characters.AnyAsync(c => c.AccountId == id2);
                    if (EngagementPolicy.Evaluate(contact, hasHero, online: false, T0, Rules, options, away) != null)
                        accepted.Add(contact.TelegramId);
                }
            }

            if (allowlist)
                Assert.DoesNotContain(candidates, c => c % 3 == 0);   // an id that is not on the allowlist is no candidate

            var missing = accepted.Where(a => !candidates.Contains(a)).ToList();
            Assert.True(missing.Count == 0, $"{state} (allowlist: {allowlist}): the policy accepts {string.Join(",", missing)} but the database prefilter drops them");
            Assert.Equal(state != "heroNoLog", accepted.Count > 0); // the table is not vacuous: every kind of player has contacts the policy accepts, except a hero with no away log
            Assert.True(candidates.Count < 144, $"{state}: the prefilter keeps every contact ({candidates.Count}), so it filters nothing");
            if (state == "heroNoLog")
                Assert.Empty(candidates);                           // a hero without an away log is never a candidate: the prefilter does not keep all players with a hero
        }
    }
}
