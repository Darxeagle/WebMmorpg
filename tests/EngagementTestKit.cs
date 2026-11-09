using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Xunit;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

/// <summary>
/// Shared set-up of the bot-message tests (the nudge, the away messages): made-up rules and names that do not depend on the designer's committed files (those have their own contract
/// tests), contacts and heroes with an away log planted in a given state, the engagement service wired over a test world bundle, and the bot's JSON fixtures.
/// </summary>
public static class EngagementTestKit
{
    /// <summary>Window 10:00-21:00 Moscow (UTC+3), nudge after 3 h, one message per 24 h, a 6 h reaction window, 48 h back-off, quiet after 3 ignored.</summary>
    public const string RulesJson = """
        { "sendWindow": { "fromHour": 10, "toHour": 21, "utcOffsetMinutes": 180 }, "nudge": { "afterHours": 3 }, "dailyCapHours": 24,
          "reaction": { "windowHours": 6 }, "ignored": { "backoffHours": 48, "quietAfter": 3 },
          "story": { "minAwayHours": 20, "minKills": 20 }, "events": { "dropAfterHours": 14 } }
        """;

    public const string NamesJson = """
        { "stems": ["Bael", "Kor", "Mir"], "endings": ["grim", "win", "dar"], "variantEndings": ["or", "ian", "ar", "eth", "us"], "stoplist": ["rat", "wolf"],
          "minLength": 3, "maxLength": 16, "maxAttempts": 5, "tailDigits": 2, "stoplistSubstringMinLength": 5 }
        """;

    public static readonly EngagementData Data = EngagementData.Parse(RulesJson, NamesJson);

    /// <summary>The same rules with a send window that never closes (so a test can ask at any clock time) and, optionally, another kill minimum for a story.</summary>
    public static EngagementData AlwaysOpen(int? storyMinKills = null) => EngagementData.Parse(
        RulesJson.Replace("\"fromHour\": 10", "\"fromHour\": 0").Replace("\"toHour\": 21", "\"toHour\": 24").Replace("\"minKills\": 20", $"\"minKills\": {storyMinKills ?? 20}"), NamesJson);

    /// <summary>The made-up names with what <paramref name="change"/> does to them (<c>names["stoplist"] = new JsonArray("goblin")</c>): the one way a test makes other name lists.</summary>
    public static EngagementData WithNames(Action<JsonObject> change)
    {
        var names = JsonNode.Parse(NamesJson)!.AsObject();
        change(names);
        return EngagementData.Parse(RulesJson, names.ToJsonString());
    }

    public static EngagementRules Rules => Data.Rules!;

    public static HeroNameRules Names => Data.Names!;

    /// <summary>The clock of the policy tests: 12:00 UTC = 15:00 in Moscow, inside the made-up send window.</summary>
    public static readonly DateTimeOffset Noon = BotTestKit.T0;

    public static readonly DateTime NoonUtc = Noon.UtcDateTime;

    public static EngagementOptions On() => new() { Mode = EngagementMode.On };

    /// <summary>What <see cref="EngagementPolicy.Evaluate"/> says for a contact (by default at <see cref="Noon"/>, offline, engagement on, the made-up rules) when the player has no hero with an away log.</summary>
    public static string? Eval(TelegramContact contact, bool hasHero = false, bool online = false, DateTimeOffset? now = null, EngagementOptions? options = null) =>
        EngagementPolicy.Evaluate(contact, hasHero, online, now ?? Noon, Rules, options ?? On());

    /// <summary>The same for a player whose hero has the given away case (so the player has a hero).</summary>
    public static string? Eval(TelegramContact contact, AwayCase? away, bool online = false, DateTimeOffset? now = null, EngagementOptions? options = null) =>
        EngagementPolicy.Evaluate(contact, hasHero: true, online, now ?? Noon, Rules, options ?? On(), away);

    /// <summary>Plants a contact row in exactly the state <paramref name="setup"/> gives it.</summary>
    public static async Task AddContactAsync(IServiceProvider provider, long telegramId, Action<TelegramContact> setup)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var contact = new TelegramContact { TelegramId = telegramId, CreatedUtc = BotTestKit.T0.UtcDateTime.AddDays(-30) };
        setup(contact);
        db.TelegramContacts.Add(contact);
        await db.SaveChangesAsync();
    }

    /// <summary>
    /// A reachable Telegram player whose account has one hero with an away log planted in the row: <paramref name="contact"/> and <paramref name="hero"/> shape the two rows
    /// (the contact starts as started 30 days ago with nothing sent; the hero as "Thorgrim", level 1). Returns the hero's id.
    /// </summary>
    public static async Task<int> AddAwayHeroAsync(IServiceProvider provider, long telegramId, Action<Character> hero, Action<TelegramContact>? contact = null, string name = "Thorgrim")
    {
        var account = await BotTestKit.AddAccountAsync(provider, telegramId);
        await AddContactAsync(provider, telegramId, c =>
        {
            c.AccountId = account.Id;
            c.StartedAtUtc = BotTestKit.T0.UtcDateTime.AddDays(-30);
            contact?.Invoke(c);
        });
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        var character = new Character { AccountId = account.Id, Name = name, Level = 1, MapId = WorldConfig.DefaultMap };
        hero(character);
        db.Characters.Add(character);
        await db.SaveChangesAsync();
        return character.Id;
    }

    /// <summary>Gives a planted hero an away log: it left <paramref name="hoursAgo"/> hours before <see cref="BotTestKit.T0"/> at level <paramref name="startLevel"/> and has since killed <paramref name="kills"/> monsters.</summary>
    public static void Away(Character hero, double hoursAgo, int startLevel = 1, int kills = 0)
    {
        hero.AwaySinceUtc = BotTestKit.T0.UtcDateTime.AddHours(-hoursAgo);
        hero.AwayStartLevel = startLevel;
        hero.AwayKills = kills;
    }

    /// <summary>Marks a planted away log as stopped <paramref name="hoursAgo"/> hours before <see cref="BotTestKit.T0"/>.</summary>
    public static void Stopped(Character hero, string reason, double hoursAgo)
    {
        hero.AwayStopReason = reason;
        hero.AwayStoppedUtc = BotTestKit.T0.UtcDateTime.AddHours(-hoursAgo);
    }

    /// <summary>Waits (real time, for saves that run off the game loop) until <paramref name="condition"/> holds.</summary>
    public static async Task<bool> Eventually(Func<bool> condition)
    {
        for (var waited = 0; waited < 3000 && !condition(); waited += 20)
            await Task.Delay(20);
        return condition();
    }

    public static async Task AddCharacterAsync(IServiceProvider provider, int accountId, string name)
    {
        using var scope = provider.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<GameDbContext>();
        db.Characters.Add(new Character { AccountId = accountId, Name = name, Level = 1, MapId = WorldConfig.DefaultMap });
        await db.SaveChangesAsync();
    }

    public static EngagementService Engagement(IServiceProvider provider, TestServiceBundle bundle, EngagementOptions options, BotContactService? contacts = null, EngagementData? data = null)
    {
        contacts ??= BotTestKit.Service(provider, options, data: data);
        var telegram = new TelegramLoginService(new TelegramOptions(), provider.GetRequiredService<IServiceScopeFactory>(), contacts, NullLogger<TelegramLoginService>.Instance);
        return new EngagementService(options, data ?? Data, contacts, bundle.Connections, bundle.Characters, bundle.AutoBattleSvc, telegram, bundle.Entities,
            bundle.Players, new AutoBattleConfig(), NullLogger<EngagementService>.Instance);
    }

    // --- the bot's fixtures ---------------------------------------------------------------------------------------

    /// <summary>The repository root path of <paramref name="relative"/>: the nearest folder above the test binaries that holds it.</summary>
    public static string RepoFile(string relative)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir != null; dir = dir.Parent)
        {
            var path = Path.Combine(dir.FullName, relative);
            if (File.Exists(path) || Directory.Exists(path))
                return path;
        }
        throw new FileNotFoundException($"{relative} was not found above {AppContext.BaseDirectory}");
    }

    /// <summary>A JSON fixture the bot's tests share with the server (<c>tools/telegram-bot/test/fixtures</c>).</summary>
    public static JsonElement Fixture(string name) =>
        JsonDocument.Parse(File.ReadAllText(RepoFile(Path.Combine("tools", "telegram-bot", "test", "fixtures", name)))).RootElement;

    /// <summary>What MVC writes for <paramref name="value"/>: the same serializer defaults the endpoints use.</summary>
    public static JsonElement Wire(object value) => JsonDocument.Parse(JsonSerializer.Serialize(value, new JsonSerializerOptions(JsonSerializerDefaults.Web))).RootElement;

    public static IEnumerable<string> Keys(JsonElement element) => element.EnumerateObject().Select(p => p.Name).OrderBy(n => n, StringComparer.Ordinal);

    /// <summary>The JSON an endpoint answered with: what MVC writes for the value of the controller's result.</summary>
    public static JsonElement Answer(IActionResult result) => Wire(((ObjectResult)result).Value!);

    /// <summary>Each answer has the keys, in the order, and the value kinds of the fixture's sample of that name.</summary>
    public static void AssertShapes(JsonElement fixture, params (string Sample, JsonElement Actual)[] answers)
    {
        foreach (var (sample, actual) in answers)
        {
            var expected = fixture.GetProperty(sample);
            Assert.Equal(expected.EnumerateObject().Select(p => p.Name), actual.EnumerateObject().Select(p => p.Name));
            foreach (var property in expected.EnumerateObject())
                Assert.Equal(property.Value.ValueKind, actual.GetProperty(property.Name).ValueKind);
        }
    }

    /// <summary>The internal controller over a real contact service and engagement service sharing one database (the test world is built but not played).</summary>
    public static BotInternalController Controller(IServiceProvider provider, EngagementOptions? options = null, EngagementData? data = null)
    {
        options ??= new EngagementOptions();
        var contacts = BotTestKit.Service(provider, options, data: data);
        return new BotInternalController(contacts, Engagement(provider, TestServices.Build(provider: provider), options, contacts, data));
    }
}
