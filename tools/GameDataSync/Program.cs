using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Google.Apis.Auth.OAuth2;
using Google.Apis.Services;
using Google.Apis.Sheets.v4;

// Pulls the "WebrpgConfig" Google Sheet down into the JSON files the server reads at startup
// (server/src/Data/config/items.json, npcs.json, equipment.json, resourcenodes.json, recipes.json). Run
// after editing the sheet to push balance changes live — the server itself never talks to Google, it
// only reads the JSON GameData.Load produces from these files.
//
// Usage: dotnet run -- [spreadsheetId] [serviceAccountKeyPath] [outputDir]
// All arguments are optional; see README.md for the one-time GCP setup this needs.

const string DefaultSpreadsheetId = "1RulQ0rtBS_p59YyD8ZJqFFNM2oBaH4njxA5njcORwnw";

var spreadsheetId = args.Length > 0 ? args[0] : DefaultSpreadsheetId;
// Default resolves next to the built exe (not the shell's cwd), so `dotnet run --project tools/GameDataSync`
// finds the key regardless of where it's invoked from, as long as it's copied to service-account.json here.
var keyPath = args.Length > 1 ? args[1] : Environment.GetEnvironmentVariable("GOOGLE_APPLICATION_CREDENTIALS") ?? Path.Combine(AppContext.BaseDirectory, "service-account.json");
var outputDir = args.Length > 2 ? args[2] : Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "server", "src", "Data", "config");
outputDir = Path.GetFullPath(outputDir);
// Sibling of server/src/Data/config, one level up in shared/ — same directory shared/maps already
// uses to hand identical files to both the server and the client (see client/devserver.py's /maps/
// alias and client.nginx.conf's matching one) without either side talking to Google Drive directly.
var artCacheDir = Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "shared", "art-cache");
artCacheDir = Path.GetFullPath(artCacheDir);
Directory.CreateDirectory(artCacheDir);

if (!File.Exists(keyPath))
{
    Console.Error.WriteLine($"Service account key not found at '{keyPath}'. See tools/GameDataSync/README.md for setup.");
    return 1;
}

#pragma warning disable CS0618 // FromFile is deprecated in favor of a stream-based CredentialFactory API with no simple sync equivalent; fine for a one-shot CLI tool.
var credential = GoogleCredential.FromFile(keyPath).CreateScoped(SheetsService.Scope.SpreadsheetsReadonly);
#pragma warning restore CS0618
var sheets = new SheetsService(new BaseClientService.Initializer { HttpClientInitializer = credential, ApplicationName = "GameDataSync" });
using var artHttp = new HttpClient();

var items = await ReadItems(sheets, spreadsheetId, artCacheDir, artHttp);
var npcs = await ReadNpcs(sheets, spreadsheetId, artCacheDir, artHttp);
var equipment = ReadEquipment(sheets, spreadsheetId);
var resourceNodes = await ReadResourceNodes(sheets, spreadsheetId, artCacheDir, artHttp);
var recipes = ReadRecipes(sheets, spreadsheetId);
var poiSpawners = ReadPoiSpawners(sheets, spreadsheetId);
var quests = await ReadQuests(sheets, spreadsheetId, artCacheDir, artHttp);
var triggers = ReadTriggers(sheets, spreadsheetId);
var skills = ReadSkills(sheets, spreadsheetId);
var skillCasts = ReadSkillCasts(sheets, spreadsheetId);

Directory.CreateDirectory(outputDir);
// KEEP IN SYNC with tools/LocationSync/ConfigBuilder.cs (its Write: same file names and options; its ArtCachePath mirrors
// CacheArtAsync's link parse). tests/LocationSyncBuildTests asserts the two produce byte-identical files.
var jsonOptions = new JsonSerializerOptions { WriteIndented = true };
File.WriteAllText(Path.Combine(outputDir, "items.json"), JsonSerializer.Serialize(items, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "npcs.json"), JsonSerializer.Serialize(npcs, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "equipment.json"), JsonSerializer.Serialize(equipment, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "resourcenodes.json"), JsonSerializer.Serialize(resourceNodes, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "recipes.json"), JsonSerializer.Serialize(recipes, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "poispawners.json"), JsonSerializer.Serialize(poiSpawners, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "quests.json"), JsonSerializer.Serialize(quests, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "triggers.json"), JsonSerializer.Serialize(triggers, jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "skills.json"), skills.ToJsonString(jsonOptions));
File.WriteAllText(Path.Combine(outputDir, "skill_casts.json"), JsonSerializer.Serialize(skillCasts, jsonOptions));

Console.WriteLine($"Wrote {items.Count} items, {npcs.Count} npcs, {equipment.Count} equipment, {resourceNodes.Count} resource node, {recipes.Count} recipe, {poiSpawners.Count} POI spawner, {quests.Count} quest, {triggers.Count} trigger, {skills.Count} skill and {skillCasts.Count} skill cast entries to {outputDir}");
return 0;

// Column layout: TemplateId, Name, Image, ImageLink, BlobLink, RingLink, Stackable, MaxStack, EquipSlot,
// Price, MerchantStock, InspectText, Params (col M, JSON, blank = not usable; see ItemParams), Icon (col N, inventory icon key, blank = none) — Image/ImageLink/BlobLink/RingLink
// sit right after Name, same position as Npcs'/ResourceNodes' own art-link columns (see ItemTemplate's own doc comment).
static async Task<List<ItemTemplate>> ReadItems(SheetsService sheets, string spreadsheetId, string artCacheDir, HttpClient artHttp)
{
    var rows = GetRows(sheets, spreadsheetId, "Items!A2:N");
    var items = new List<ItemTemplate>();
    // Case-insensitive so authored camelCase keys (e.g. "healHp") match ItemParams' PascalCase properties.
    var paramsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var imageText = Cell(row, 2);
        var imageLinkText = Cell(row, 3);
        var blobLinkText = Cell(row, 4);
        var ringLinkText = Cell(row, 5);
        var equipSlotText = Cell(row, 8);
        var priceText = Cell(row, 9);
        var merchantStockText = Cell(row, 10);
        var inspectText = Cell(row, 11);
        var paramsText = Cell(row, 12);
        var iconText = Cell(row, 13).Trim();
        var cachedImageLink = await CacheArtAsync(imageLinkText, artCacheDir, artHttp);
        var cachedBlobLink = await CacheArtAsync(blobLinkText, artCacheDir, artHttp);
        var cachedRingLink = await CacheArtAsync(ringLinkText, artCacheDir, artHttp);
        items.Add(new ItemTemplate(
            TemplateId: int.Parse(Cell(row, 0)),
            Name: Cell(row, 1),
            Image: string.IsNullOrWhiteSpace(imageText) ? null : imageText,
            ImageLink: cachedImageLink,
            BlobLink: cachedBlobLink,
            RingLink: cachedRingLink,
            Stackable: bool.Parse(Cell(row, 6)),
            MaxStack: int.Parse(Cell(row, 7)),
            EquipSlot: string.IsNullOrWhiteSpace(equipSlotText) ? null : Enum.Parse<EquipSlot>(equipSlotText),
            Price: string.IsNullOrWhiteSpace(priceText) ? 0 : int.Parse(priceText),
            MerchantStock: string.IsNullOrWhiteSpace(merchantStockText) ? 0 : int.Parse(merchantStockText),
            InspectText: string.IsNullOrWhiteSpace(inspectText) ? null : inspectText,
            Params: string.IsNullOrWhiteSpace(paramsText) ? null : JsonSerializer.Deserialize<ItemParams>(paramsText, paramsOptions),
            Icon: iconText.Length == 0 ? null : iconText));
    }
    return items;
}

/// <summary>
/// Downloads <paramref name="driveUrl"/> (an <c>=IMAGE(...)</c>-style
/// <c>https://lh3.googleusercontent.com/d/&lt;fileId&gt;=w200</c> link) into
/// <paramref name="cacheDir"/> as <c>&lt;fileId&gt;.png</c> — content-addressed by Drive's own file id, so
/// re-running this against an unchanged Sheet re-downloads nothing (the file's already there) while a
/// re-generated art asset (new upload = new file id) naturally lands as a fresh file instead of silently
/// overwriting stale bytes under the same name. Returns the <c>/art-cache/&lt;fileId&gt;.png</c> path the
/// client/server both resolve this same directory at (see client/devserver.py's <c>/art-cache/</c> alias
/// and client.nginx.conf's matching one, mirroring how <c>shared/maps</c> already serves both sides
/// without either talking to Google Drive directly) — null (no caching attempted) if the source is empty
/// or doesn't look like that URL shape.
/// </summary>
static async Task<string?> CacheArtAsync(string? driveUrl, string cacheDir, HttpClient http)
{
    if (string.IsNullOrWhiteSpace(driveUrl)) return null;
    const string marker = "/d/";
    var idx = driveUrl.IndexOf(marker, StringComparison.Ordinal);
    if (idx < 0) return null;
    var rest = driveUrl[(idx + marker.Length)..];
    var eq = rest.IndexOf('=');
    var fileId = eq >= 0 ? rest[..eq] : rest;
    var localPath = Path.Combine(cacheDir, $"{fileId}.png");
    if (!File.Exists(localPath))
    {
        var bytes = await http.GetByteArrayAsync(driveUrl);
        await File.WriteAllBytesAsync(localPath, bytes);
    }
    return $"/art-cache/{fileId}.png";
}

static async Task<List<NpcTemplate>> ReadNpcs(SheetsService sheets, string spreadsheetId, string artCacheDir, HttpClient artHttp)
{
    var lootByNpc = ReadLoot(sheets, spreadsheetId);
    var merchantStockByNpc = ReadMerchantStock(sheets, spreadsheetId);
    // Column layout: TemplateId, Name, Image, ImageLink, BlobLink, RingLink, Location, InspectText, Level,
    // Stats (JSON — the shared BattleSystem Stats struct at this Level, authored directly as Health/
    // AttackDamage/etc — no MinDamage/MaxDamage roll, every combat number comes straight from BattleSystem),
    // StatsPerLevel (JSON — same Stats shape, this template's own per-level growth), Params (JSON —
    // everything else: wander/aggro tuning, Kind/Job dispatch, work-cycle timing, attack-profile overrides,
    // on-hit CC). Only non-default (non-zero/false) fields are ever written into a Stats/StatsPerLevel/
    // Params cell — see [[feedback_no_zero_values_in_json_tables]].
    var rows = GetRows(sheets, spreadsheetId, "Npcs!A2:L");
    var npcs = new List<NpcTemplate>();
    // JsonStringEnumConverter so Stats'/Params' enum fields (Kind, ...) read as text
    // ("Civilian") like every other enum column in this sheet, not a bare number — it still accepts numeric
    // values too, so existing numeric data round-trips.
    var paramsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true, Converters = { new JsonStringEnumConverter() } };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var templateId = int.Parse(Cell(row, 0));
        var imageText = Cell(row, 2);
        var imageLinkText = Cell(row, 3);
        var blobLinkText = Cell(row, 4);
        var ringLinkText = Cell(row, 5);
        var inspectText = Cell(row, 7);
        var levelText = Cell(row, 8);
        var statsText = Cell(row, 9);
        var statsPerLevelText = Cell(row, 10);
        var paramsText = Cell(row, 11);
        // ImageLink/BlobLink/RingLink are rewritten to the local art-cache path returned by CacheArtAsync
        // (downloading the file there first if it isn't cached yet already) — the client/server never hit
        // Drive directly at runtime, only this sync step does.
        var cachedImageLink = await CacheArtAsync(imageLinkText, artCacheDir, artHttp);
        var cachedBlobLink = await CacheArtAsync(blobLinkText, artCacheDir, artHttp);
        var cachedRingLink = await CacheArtAsync(ringLinkText, artCacheDir, artHttp);
        npcs.Add(new NpcTemplate(
            TemplateId: templateId,
            Name: Cell(row, 1),
            LocationMapId: ParseMapIdOrDefault(Cell(row, 6)),
            InspectText: string.IsNullOrWhiteSpace(inspectText) ? null : inspectText,
            Level: string.IsNullOrWhiteSpace(levelText) ? 1 : int.Parse(levelText, CultureInfo.InvariantCulture),
            Image: string.IsNullOrWhiteSpace(imageText) ? null : imageText,
            ImageLink: cachedImageLink,
            BlobLink: cachedBlobLink,
            RingLink: cachedRingLink,
            Loot: lootByNpc.TryGetValue(templateId, out var loot) ? loot.ToArray() : null,
            MerchantStock: merchantStockByNpc.TryGetValue(templateId, out var stock) ? stock.ToArray() : null,
            Stats: ParseNpcStats(statsText, paramsOptions),
            StatsPerLevel: ParseNpcStats(statsPerLevelText, paramsOptions),
            Params: ParseNpcParams(paramsText, paramsOptions)));
    }
    return npcs;
}

// Reads the Stats cell — Health/AttackDamage/etc authored directly, straight from the shared BattleSystem
// Stats struct. No MinDamage/MaxDamage/MaxHp shape: every combat number is a single BattleSystem stat.
static Stats ParseNpcStats(string statsText, JsonSerializerOptions options) =>
    string.IsNullOrWhiteSpace(statsText) ? default : JsonSerializer.Deserialize<Stats>(statsText, options);

static NpcParams ParseNpcParams(string paramsText, JsonSerializerOptions options) =>
    string.IsNullOrWhiteSpace(paramsText) ? new NpcParams() : JsonSerializer.Deserialize<NpcParams>(paramsText, options);

// Column layout: TemplateId, Name, Image, ImageLink, BlobLink, RingLink, LocationMapId, ZoneName, GatherMs,
// RespawnMs, YieldItemTemplateId, YieldMinCount, YieldMaxCount, Population, Size — Image/ImageLink/BlobLink/
// RingLink sit right after Name (same position as Npcs' own layout), Size trails at the very end.
static async Task<List<ResourceNodeTemplate>> ReadResourceNodes(SheetsService sheets, string spreadsheetId, string artCacheDir, HttpClient artHttp)
{
    var rows = GetRows(sheets, spreadsheetId, "ResourceNodes!A2:O");
    var nodes = new List<ResourceNodeTemplate>();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var imageText = Cell(row, 2);
        var imageLinkText = Cell(row, 3);
        var blobLinkText = Cell(row, 4);
        var ringLinkText = Cell(row, 5);
        var zoneName = Cell(row, 7);
        var sizeText = Cell(row, 14);
        var cachedImageLink = await CacheArtAsync(imageLinkText, artCacheDir, artHttp);
        var cachedBlobLink = await CacheArtAsync(blobLinkText, artCacheDir, artHttp);
        var cachedRingLink = await CacheArtAsync(ringLinkText, artCacheDir, artHttp);
        nodes.Add(new ResourceNodeTemplate(
            TemplateId: int.Parse(Cell(row, 0)),
            Name: Cell(row, 1),
            GatherMs: long.Parse(Cell(row, 8)),
            RespawnMs: long.Parse(Cell(row, 9)),
            YieldItemTemplateId: int.Parse(Cell(row, 10)),
            YieldMinCount: int.Parse(Cell(row, 11)),
            YieldMaxCount: int.Parse(Cell(row, 12)),
            LocationMapId: ParseMapIdOrDefault(Cell(row, 6)),
            ZoneName: string.IsNullOrWhiteSpace(zoneName) ? null : zoneName,
            Population: ParseIntOrDefault(Cell(row, 13)),
            Image: string.IsNullOrWhiteSpace(imageText) ? null : imageText,
            ImageLink: cachedImageLink,
            BlobLink: cachedBlobLink,
            RingLink: cachedRingLink,
            Size: ParseIntOrDefault(sizeText)));
    }
    return nodes;
}

// Column layout: TemplateId, Name, ResultItemTemplateId, OreCost, CoalCost, CraftMs (A-F, the NPC Blacksmith's recipe), then the
// player-crafting columns: Ingredients (G, "itemId:count,itemId:count", blank = not player-craftable), StationNpcTemplateId (H,
// blank = 0 = craft anywhere), MinLevel (I, blank = 0). The new cells are parsed tolerantly: a Sheet without the G-I headers
// (or with blank cells) reads as the defaults.
static List<RecipeTemplate> ReadRecipes(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "Recipes!A2:I");
    var recipes = new List<RecipeTemplate>();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        recipes.Add(SheetRows.Recipe(row)); // the one shared parser, tools/Shared/SheetRows.cs (LocationSync reads the same cells through it)
    }
    return recipes;
}

static List<PoiSpawnerTemplate> ReadPoiSpawners(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "PointsOfInterest!A2:F");
    var poiSpawners = new List<PoiSpawnerTemplate>();
    // Case-insensitive so the Sheet's authored camelCase keys (e.g. "reinforcementDelayMs") match
    // PoiSpawnerParams' PascalCase properties without requiring authors to type them out in full.
    var paramsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var paramsText = Cell(row, 5);
        poiSpawners.Add(new PoiSpawnerTemplate(
            Id: int.Parse(Cell(row, 0)),
            LocationMapId: ParseMapIdOrDefault(Cell(row, 1)),
            ZoneName: Cell(row, 2),
            Kind: Enum.Parse<PoiSpawnerKind>(Cell(row, 3)),
            TemplateId: int.Parse(Cell(row, 4)),
            Params: string.IsNullOrWhiteSpace(paramsText) ? null : JsonSerializer.Deserialize<PoiSpawnerParams>(paramsText, paramsOptions)));
    }
    return poiSpawners;
}

// Column layout: ...(A-O as before, see QuestTemplate's own doc comment)..., Text (P — plain narrative text,
// no art-cache involvement, same as Description), Image (Q — a Sheet-only =IMAGE() preview convenience
// column a content author can type by hand; GameDataSync never reads it, mirrors Npcs'/Items' own Image
// column position immediately before ImageLink), ImageLink (R — the one actually downloaded via
// CacheArtAsync, same one-ImageLink-field-no-crop pattern as ReadItems above, not ReadNpcs' three-link one),
// TurnInNpcTemplateId (S — 0/blank = the giver), CompletionText (T — blank = none), RewardSkillTemplateId (U — a
// global skill_casts.json id, blank = 0 = none), GrantItemTemplateIds (V — comma list of ItemTemplate ids handed out
// on accept, blank = none), Repeat (W — None/Daily/Rotating, blank = None).
static async Task<List<QuestTemplate>> ReadQuests(SheetsService sheets, string spreadsheetId, string artCacheDir, HttpClient artHttp)
{
    var rows = GetRows(sheets, spreadsheetId, "Quests!A2:W");
    var quests = new List<QuestTemplate>();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var quest = SheetRows.Quest(row); // the one shared parser, tools/Shared/SheetRows.cs (LocationSync reads the same cells through it)
        quests.Add(quest with { ImageLink = await CacheArtAsync(quest.ImageLink, artCacheDir, artHttp) });
    }
    return quests;
}

// Replaces the six old Read* functions (HazardZones/WindZones/Triggers/Fixtures/Machinery/TrackSigns) —
// all six tables were consolidated into one Triggers Sheet tab, disambiguated by TriggerType/SubType
// (see TriggerSubType's doc comment for the full per-value geometry/behavior table).
static List<TriggerTemplate> ReadTriggers(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "Triggers!A2:I");
    var triggers = new List<TriggerTemplate>();
    // Case-insensitive so the Sheet's authored camelCase keys (e.g. "tickMs") match TriggerParams' PascalCase
    // properties without requiring authors to type "TickMs" by hand.
    var paramsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var zoneNameText = Cell(row, 5);
        var radiusText = Cell(row, 6);
        var valueText = Cell(row, 7);
        var paramsText = Cell(row, 8);
        triggers.Add(new TriggerTemplate(
            TemplateId: int.Parse(Cell(row, 0)),
            Name: Cell(row, 1),
            TriggerType: Enum.Parse<TriggerType>(Cell(row, 2)),
            SubType: Enum.Parse<TriggerSubType>(Cell(row, 3)),
            LocationMapId: ParseMapIdOrDefault(Cell(row, 4)),
            ZoneName: string.IsNullOrWhiteSpace(zoneNameText) ? null : zoneNameText,
            Radius: string.IsNullOrWhiteSpace(radiusText) ? 0 : double.Parse(radiusText, CultureInfo.InvariantCulture),
            Value: string.IsNullOrWhiteSpace(valueText) ? null : valueText,
            Params: string.IsNullOrWhiteSpace(paramsText) ? null : JsonSerializer.Deserialize<TriggerParams>(paramsText, paramsOptions)));
    }
    return triggers;
}

/// <summary>Comma-separated quest ids (e.g. "13,14") into an array, or null if blank — see <see cref="QuestTemplate.ExtraRequiresQuestIds"/>. Whitespace around each id is tolerated so "13, 14" also parses.</summary>
static int[] ParseIntList(string text) =>
    string.IsNullOrWhiteSpace(text) ? null : text.Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries).Select(int.Parse).ToArray();

static int ParseIntOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : int.Parse(text);
static long ParseLongOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : long.Parse(text);
static double ParseDoubleOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? 0 : double.Parse(text, CultureInfo.InvariantCulture);
// Blank Location column = the game's one playable map, "dion_world" (GameMaps.Default, which is also WorldConfig.DefaultMap on the server).
// It used to mean the retired "starter_village"; a blank row must land on the playable map, never on a map that
// no longer exists.
static string ParseMapIdOrDefault(string text) => string.IsNullOrWhiteSpace(text) ? GameMaps.Default : text;

// Column layout: TemplateId, Stats (JSON — AttackDamage/Armor/AttackSpeed/etc., the same shared BattleSystem
// Stats struct NPCs/players carry into combat — see EquipmentTemplate's own doc comment), IsRanged, AttackRange.
static List<EquipmentTemplate> ReadEquipment(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "Equipment!A2:D");
    var equipment = new List<EquipmentTemplate>();
    // Case-insensitive so the Sheet's authored PascalCase/camelCase keys both match Stats' PascalCase
    // fields, same convention every other JSON-blob column in this sync tool already uses.
    var statsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var statsText = Cell(row, 1);
        var isRangedText = Cell(row, 2);
        var attackRangeText = Cell(row, 3);
        equipment.Add(new EquipmentTemplate(
            TemplateId: int.Parse(Cell(row, 0)),
            Stats: string.IsNullOrWhiteSpace(statsText) ? new Stats() : JsonSerializer.Deserialize<Stats>(statsText, statsOptions),
            IsRanged: !string.IsNullOrWhiteSpace(isRangedText) && bool.Parse(isRangedText),
            AttackRange: string.IsNullOrWhiteSpace(attackRangeText) ? 0 : double.Parse(attackRangeText, CultureInfo.InvariantCulture)));
    }
    return equipment;
}

// Skills tab: one row per BattleSystem engine skill — Id/Name/Class are plain columns, Definition is a
// single JSON-text cell holding {"triggers": [...], "subjects": [...], "required_buffs": [...]} in the
// exact snake_case shape BattleSystemDeserializer.ParseSkill expects (see SkillSystem.md / the worked
// examples in tests/BattleSystem*Tests.cs) — a pragmatic choice given that shape is an inherently
// nested/recursive effect tree, not something that flattens cleanly into rigid columns the way
// Equipment/Npcs' own flat rows do. Buffs a skill needs are authored embedded in that same blob's
// "required_buffs" array (not a separate Buffs tab) — BattleContext.AddSkill already registers them from
// there, so a standalone buffs table would just be one more place to keep in sync for no benefit. Written
// straight through as a JsonNode (not deserialized into a C# Skill/Trigger/Effect object graph first) since
// those are the ported engine's own hand-rolled-parser types, not meant to round-trip through
// System.Text.Json's normal attribute-driven (de)serialization.
static JsonArray ReadSkills(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "Skills!A2:D");
    var result = new JsonArray();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var skillId = Cell(row, 0);
        var definitionText = Cell(row, 3);
        var obj = string.IsNullOrWhiteSpace(definitionText) ? new JsonObject() : (JsonObject)JsonNode.Parse(definitionText)!;
        obj["id"] = skillId; // column A is authoritative — overrides anything the blob might also carry
        result.Add(obj);
    }
    return result;
}

// SkillCasts tab: one row per skill's cast profile — TemplateId/SkillId/Name/Class/ManaCost/CastTimeMs/
// CooldownMs/Range are plain columns, Params is a JSON blob (ground-targeting/projectile flags, plus the
// handful of per-skill orchestration numbers — MeleeStandoff/KnockbackDistance/RootMs/DashSpeed — that only
// charge/frost_nova use) — same "flat columns + one JSON catch-all" split as Npcs/PointsOfInterest/Triggers.
// See SkillCastParams' own doc comment for what each field means.
static List<SkillCastTemplate> ReadSkillCasts(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "SkillCasts!A2:I");
    var result = new List<SkillCastTemplate>();
    // Case-insensitive so the Sheet's authored camelCase keys (e.g. "isGroundTargeted") match
    // SkillCastParams' PascalCase properties without requiring authors to type them out in full.
    var paramsOptions = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var paramsText = Cell(row, 8);
        result.Add(new SkillCastTemplate(
            TemplateId: int.Parse(Cell(row, 0)),
            SkillId: Cell(row, 1),
            Name: Cell(row, 2),
            Class: Cell(row, 3),
            ManaCost: int.Parse(Cell(row, 4)),
            CastTimeMs: long.Parse(Cell(row, 5)),
            CooldownMs: long.Parse(Cell(row, 6)),
            Range: double.Parse(Cell(row, 7), CultureInfo.InvariantCulture),
            Params: string.IsNullOrWhiteSpace(paramsText) ? null : JsonSerializer.Deserialize<SkillCastParams>(paramsText, paramsOptions)));
    }
    return result;
}

static Dictionary<int, List<LootEntry>> ReadLoot(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "NpcLoot!A2:E");
    var byNpc = new Dictionary<int, List<LootEntry>>();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var npcTemplateId = int.Parse(Cell(row, 0));
        var entry = new LootEntry(
            TemplateId: int.Parse(Cell(row, 1)),
            Chance: double.Parse(Cell(row, 2), CultureInfo.InvariantCulture),
            MinCount: int.Parse(Cell(row, 3)),
            MaxCount: int.Parse(Cell(row, 4)));

        if (!byNpc.TryGetValue(npcTemplateId, out var list))
            byNpc[npcTemplateId] = list = new List<LootEntry>();
        list.Add(entry);
    }
    return byNpc;
}

/// <summary>A specific Merchant's own extra stock, on top of every item's global <see cref="ItemTemplate.MerchantStock"/> seed — see <see cref="MerchantStockEntry"/>. Same join-by-NpcTemplateId shape as <see cref="ReadLoot"/>.</summary>
static Dictionary<int, List<MerchantStockEntry>> ReadMerchantStock(SheetsService sheets, string spreadsheetId)
{
    var rows = GetRows(sheets, spreadsheetId, "MerchantStock!A2:D");
    var byNpc = new Dictionary<int, List<MerchantStockEntry>>();
    foreach (var row in rows)
    {
        if (row.Count == 0 || string.IsNullOrWhiteSpace(Cell(row, 0))) continue;
        var npcTemplateId = int.Parse(Cell(row, 0));
        var entry = new MerchantStockEntry(
            NpcTemplateId: npcTemplateId,
            ItemTemplateId: int.Parse(Cell(row, 1)),
            Stock: int.Parse(Cell(row, 2)),
            RequiresQuestId: ParseIntOrDefault(Cell(row, 3)));

        if (!byNpc.TryGetValue(npcTemplateId, out var list))
            byNpc[npcTemplateId] = list = new List<MerchantStockEntry>();
        list.Add(entry);
    }
    return byNpc;
}

// UNFORMATTEDVALUE, not the default FORMATTED_VALUE: the sheet's locale renders numbers with a comma
// decimal separator (e.g. "0,15"), which would break invariant-culture parsing below.
static IList<IList<object>> GetRows(SheetsService sheets, string spreadsheetId, string range)
{
    var request = sheets.Spreadsheets.Values.Get(spreadsheetId, range);
    request.ValueRenderOption = SpreadsheetsResource.ValuesResource.GetRequest.ValueRenderOptionEnum.UNFORMATTEDVALUE;
    var response = request.Execute();
    return response.Values ?? new List<IList<object>>();
}

// Convert.ToString (not object.ToString()) so a boxed double still formats with '.' under InvariantCulture
// regardless of the process's own current culture.
static string Cell(IList<object> row, int index) => index < row.Count ? Convert.ToString(row[index], CultureInfo.InvariantCulture) ?? "" : "";
