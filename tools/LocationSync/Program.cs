using System.Text.Json;
using System.Text.Json.Serialization;
using Google.Apis.Auth.OAuth2;
using Google.Apis.Services;
using Google.Apis.Sheets.v4;
using Google.Apis.Sheets.v4.Data;

// Syncs per-location "location-data.json" files (one per shared/maps/<mapId>/ folder) against the
// "WebrpgConfig" Google Sheet — the layer that sits ABOVE GameDataSync (which still does its own separate,
// unchanged Sheet -> Data/config/*.json pull for the server to load). See README.md for the full design
// rationale: full-tab rewrite (never a row-position edit) and the LocationId*1,000,000 id namespace that
// lets a location's JSON be authored in total isolation from every other location's data.
//
// Usage: dotnet run --project tools/LocationSync -- <push|pull|diff> [spreadsheetId] [serviceAccountKeyPath] [mapsDir]
//        dotnet run --project tools/LocationSync -- build [mapsDir] [outputDir]      (offline, no Google access)

const string DefaultSpreadsheetId = "1RulQ0rtBS_p59YyD8ZJqFFNM2oBaH4njxA5njcORwnw";
const int LocationIdMultiplier = ConfigBuilder.LocationIdMultiplier;

if (args.Length == 0 || (args[0] != "push" && args[0] != "pull" && args[0] != "diff" && args[0] != "build"))
{
    Console.Error.WriteLine("Usage: dotnet run --project tools/LocationSync -- <push|pull|diff> [spreadsheetId] [serviceAccountKeyPath] [mapsDir]");
    Console.Error.WriteLine("       dotnet run --project tools/LocationSync -- build [mapsDir] [outputDir]");
    return 1;
}

if (args[0] == "build") return Build(args);

var command = args[0];
var spreadsheetId = args.Length > 1 ? args[1] : DefaultSpreadsheetId;
var keyPath = args.Length > 2 ? args[2] : Environment.GetEnvironmentVariable("GOOGLE_APPLICATION_CREDENTIALS") ?? Path.Combine(AppContext.BaseDirectory, "service-account.json");
var mapsDir = args.Length > 3 ? args[3] : Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "shared", "maps"));

if (!File.Exists(keyPath))
{
    Console.Error.WriteLine($"Service account key not found at '{keyPath}'. See tools/LocationSync/README.md for setup.");
    return 1;
}

#pragma warning disable CS0618 // FromFile is deprecated in favor of a stream-based CredentialFactory API with no simple sync equivalent; fine for a one-shot CLI tool.
// diff only ever reads; push/pull both need write access (pull only reads today, but shares the credential
// setup with push rather than a third scope variant for one extra permission it doesn't use).
var scope = command == "diff" ? SheetsService.Scope.SpreadsheetsReadonly : SheetsService.Scope.Spreadsheets;
var credential = GoogleCredential.FromFile(keyPath).CreateScoped(scope);
#pragma warning restore CS0618
var sheets = new SheetsService(new BaseClientService.Initializer { HttpClientInitializer = credential, ApplicationName = "LocationSync" });

var jsonOptions = ConfigBuilder.LocationJson;

return command switch
{
    "push" => Push(),
    "pull" => Pull(),
    "diff" => Diff(),
    _ => 1
};

int Push()
{
    EnsureLocationsTabExists();

    var files = ConfigBuilder.LoadLocationFiles(mapsDir);
    if (files.Count == 0)
    {
        Console.WriteLine($"No location-data.json files found under {mapsDir} — nothing to push.");
        return 0;
    }

    var registry = SheetIo.GetRows(sheets, spreadsheetId, TableSchemas.LocationsRange).Select(TableSchemas.LocationFromRow).ToList();
    var nextLocationId = registry.Count == 0 ? 1 : registry.Max(l => l.LocationId) + 1;

    for (var i = 0; i < files.Count; i++)
    {
        var (path, data) = files[i];
        if (data.LocationId != 0) continue;

        var assigned = data with { LocationId = nextLocationId };
        files[i] = (path, assigned);
        File.WriteAllText(path, JsonSerializer.Serialize(assigned, jsonOptions));
        Console.WriteLine($"Assigned LocationId {nextLocationId} to '{assigned.MapId}' ({path})");
        nextLocationId++;
    }

    // Registry reflects every tracked location's *current* MapId/DisplayName, not just newly-assigned ones
    // — a game-designer renaming DisplayName locally should see that reflected on the next push too.
    foreach (var (_, data) in files)
    {
        var entry = new LocationEntry(data.LocationId, data.MapId, data.DisplayName);
        var idx = registry.FindIndex(l => l.LocationId == data.LocationId);
        if (idx >= 0) registry[idx] = entry; else registry.Add(entry);
    }
    registry.Sort((a, b) => a.LocationId.CompareTo(b.LocationId));
    SheetIo.ReplaceRows(sheets, spreadsheetId, TableSchemas.LocationsSheetName, TableSchemas.LocationsColumnCount, registry.Select(TableSchemas.LocationToRow).ToList());
    Console.WriteLine($"Locations: {registry.Count} total.");

    var locations = files.Select(f => ConfigBuilder.StampMap(f.data)).ToList();

    PushTable(TableSchemas.Items, locations, d => d.Items);
    PushTable(TableSchemas.Npcs, locations, d => d.Npcs);
    PushTable(TableSchemas.NpcLoot, locations, d => d.NpcLoot);
    PushTable(TableSchemas.MerchantStock, locations, d => d.MerchantStock);
    PushTable(TableSchemas.Equipment, locations, d => d.Equipment);
    PushTable(TableSchemas.ResourceNodes, locations, d => d.ResourceNodes);
    PushTable(TableSchemas.Recipes, locations, d => d.Recipes);
    PushTable(TableSchemas.PoiSpawners, locations, d => d.PoiSpawners);
    PushTable(TableSchemas.Quests, locations, d => d.Quests);
    PushTable(TableSchemas.Triggers, locations, d => d.Triggers);

    return 0;
}

int Pull()
{
    var registry = SheetIo.GetRowsOrEmpty(sheets, spreadsheetId, TableSchemas.LocationsRange).Select(TableSchemas.LocationFromRow).ToList();
    if (registry.Count == 0)
    {
        Console.WriteLine("No locations registered in the Locations tab — nothing to pull.");
        return 0;
    }

    var allItems = TryParseAll(TableSchemas.Items);
    var allNpcs = TryParseAll(TableSchemas.Npcs);
    var allNpcLoot = TryParseAll(TableSchemas.NpcLoot);
    var allMerchantStock = TryParseAll(TableSchemas.MerchantStock);
    var allEquipment = TryParseAll(TableSchemas.Equipment);
    var allResourceNodes = TryParseAll(TableSchemas.ResourceNodes);
    var allRecipes = TryParseAll(TableSchemas.Recipes);
    var allPoiSpawners = TryParseAll(TableSchemas.PoiSpawners);
    var allQuests = TryParseAll(TableSchemas.Quests);
    var allTriggers = TryParseAll(TableSchemas.Triggers);

    foreach (var loc in registry)
    {
        var offset = -(loc.LocationId * LocationIdMultiplier);

        var data = new LocationData(
            LocationId: loc.LocationId,
            MapId: loc.MapId,
            DisplayName: loc.DisplayName,
            Npcs: NonEmpty(Bucket(TableSchemas.Npcs, allNpcs, loc.LocationId).Select(n => TableSchemas.Npcs.Offset(n, offset)).ToList()),
            NpcLoot: NonEmpty(Bucket(TableSchemas.NpcLoot, allNpcLoot, loc.LocationId).Select(n => TableSchemas.NpcLoot.Offset(n, offset)).ToList()),
            MerchantStock: NonEmpty(Bucket(TableSchemas.MerchantStock, allMerchantStock, loc.LocationId).Select(n => TableSchemas.MerchantStock.Offset(n, offset)).ToList()),
            Items: NonEmpty(Bucket(TableSchemas.Items, allItems, loc.LocationId).Select(n => TableSchemas.Items.Offset(n, offset)).ToList()),
            Equipment: NonEmpty(Bucket(TableSchemas.Equipment, allEquipment, loc.LocationId).Select(n => TableSchemas.Equipment.Offset(n, offset)).ToList()),
            ResourceNodes: NonEmpty(Bucket(TableSchemas.ResourceNodes, allResourceNodes, loc.LocationId).Select(n => TableSchemas.ResourceNodes.Offset(n, offset)).ToList()),
            Recipes: NonEmpty(Bucket(TableSchemas.Recipes, allRecipes, loc.LocationId).Select(n => TableSchemas.Recipes.Offset(n, offset)).ToList()),
            PoiSpawners: NonEmpty(Bucket(TableSchemas.PoiSpawners, allPoiSpawners, loc.LocationId).Select(n => TableSchemas.PoiSpawners.Offset(n, offset)).ToList()),
            Quests: NonEmpty(Bucket(TableSchemas.Quests, allQuests, loc.LocationId).Select(n => TableSchemas.Quests.Offset(n, offset)).ToList()),
            Triggers: NonEmpty(Bucket(TableSchemas.Triggers, allTriggers, loc.LocationId).Select(n => TableSchemas.Triggers.Offset(n, offset)).ToList()));

        var dir = Path.Combine(mapsDir, loc.MapId);
        Directory.CreateDirectory(dir);
        var outPath = Path.Combine(dir, "location-data.json");
        File.WriteAllText(outPath, JsonSerializer.Serialize(data, jsonOptions));
        Console.WriteLine($"Pulled '{loc.MapId}' (LocationId {loc.LocationId}) -> {outPath}");
    }

    return 0;
}

int Diff()
{
    var files = ConfigBuilder.LoadLocationFiles(mapsDir);
    var registry = SheetIo.GetRowsOrEmpty(sheets, spreadsheetId, TableSchemas.LocationsRange).Select(TableSchemas.LocationFromRow).ToList();
    var nextLocationId = registry.Count == 0 ? 1 : registry.Max(l => l.LocationId) + 1;

    var locations = new List<LocationData>();
    foreach (var (path, data) in files)
    {
        if (data.LocationId != 0) { locations.Add(ConfigBuilder.StampMap(data)); continue; }
        Console.WriteLine($"'{data.MapId}' has no LocationId yet — push would assign {nextLocationId} ({path})");
        locations.Add(ConfigBuilder.StampMap(data with { LocationId = nextLocationId }));
        nextLocationId++;
    }

    DiffTable(TableSchemas.Items, locations, d => d.Items);
    DiffTable(TableSchemas.Npcs, locations, d => d.Npcs);
    DiffTable(TableSchemas.NpcLoot, locations, d => d.NpcLoot);
    DiffTable(TableSchemas.MerchantStock, locations, d => d.MerchantStock);
    DiffTable(TableSchemas.Equipment, locations, d => d.Equipment);
    DiffTable(TableSchemas.ResourceNodes, locations, d => d.ResourceNodes);
    DiffTable(TableSchemas.Recipes, locations, d => d.Recipes);
    DiffTable(TableSchemas.PoiSpawners, locations, d => d.PoiSpawners);
    DiffTable(TableSchemas.Quests, locations, d => d.Quests);
    DiffTable(TableSchemas.Triggers, locations, d => d.Triggers);

    return 0;
}

void EnsureLocationsTabExists()
{
    var spreadsheet = sheets.Spreadsheets.Get(spreadsheetId).Execute();
    if (spreadsheet.Sheets.Any(s => s.Properties.Title == TableSchemas.LocationsSheetName)) return;

    sheets.Spreadsheets.BatchUpdate(new BatchUpdateSpreadsheetRequest
    {
        Requests = new List<Request>
        {
            new() { AddSheet = new AddSheetRequest { Properties = new SheetProperties { Title = TableSchemas.LocationsSheetName } } }
        }
    }, spreadsheetId).Execute();

    var header = new ValueRange { Values = new List<IList<object>> { new List<object> { "LocationId", "MapId", "DisplayName" } } };
    var update = sheets.Spreadsheets.Values.Update(header, spreadsheetId, $"{TableSchemas.LocationsSheetName}!A1");
    update.ValueInputOption = SpreadsheetsResource.ValuesResource.UpdateRequest.ValueInputOptionEnum.RAW;
    update.Execute();
    Console.WriteLine($"Created '{TableSchemas.LocationsSheetName}' tab.");
}

List<T>? NonEmpty<T>(List<T> list) => list.Count > 0 ? list : null;

/// <summary>Every already-typed row (see <see cref="TryParseAll{T}"/>) owned by <paramref name="locationId"/>'s range — used only by Pull, which only ever deals in successfully-parsed rows.</summary>
List<T> Bucket<T>(TableSchema<T> schema, List<T> all, int locationId)
{
    var start = locationId * LocationIdMultiplier;
    var end = start + (LocationIdMultiplier - 1);
    return all.Where(r => schema.OwnerId(r) >= start && schema.OwnerId(r) <= end).ToList();
}

/// <summary>
/// Parses every row this branch's schema understands, silently skipping any it doesn't (e.g. an enum value
/// only a still-unmerged branch's Contracts define, like <c>QuestObjectiveKind.Track</c>) — a row this
/// schema can't even represent could never be one this tool itself wrote (everything this tool writes uses
/// only this branch's own valid values), so it can only ever be someone else's legacy content, never a
/// tracked location's own row. Used by Pull, which only needs rows it can fully understand anyway (it's
/// reconstructing this branch's own JSON shape); Push/Diff use <see cref="ComputeTargetRows{T}"/> instead,
/// which preserves an unparseable row's raw cells untouched rather than dropping it.
/// </summary>
List<T> TryParseAll<T>(TableSchema<T> schema)
{
    var result = new List<T>();
    foreach (var row in SheetIo.GetRows(sheets, spreadsheetId, schema.Range))
    {
        try { result.Add(schema.FromRow(row)); }
        catch { /* not this branch's schema to own — see doc comment */ }
    }
    return result;
}

/// <summary>
/// The exact full tab content push writes (and diff compares against the sheet's current content):
/// every current row NOT owned by any of <paramref name="locations"/>'s own (now-assigned) LocationId,
/// preserved as its ORIGINAL raw cells — untouched, not even round-tripped through this schema's own
/// ToRow/FromRow, so a legacy row can never be subtly reformatted by a push it wasn't part of — plus every
/// location's own rows, offset into its namespace and freshly serialized. A current row this schema can't
/// even parse (see <see cref="TryParseAll{T}"/>'s doc comment) is unconditionally legacy — kept exactly as
/// found rather than dropped, which is what makes push/diff safe to run against a sheet that already has
/// content from a schema this branch doesn't fully know yet.
/// </summary>
List<List<object>> ComputeTargetRows<T>(TableSchema<T> schema, List<LocationData> locations, Func<LocationData, List<T>?> selector)
{
    var ranges = locations.Select(l => (start: l.LocationId * LocationIdMultiplier, end: l.LocationId * LocationIdMultiplier + (LocationIdMultiplier - 1))).ToList();

    var kept = new List<(int sortKey, List<object> cells)>();
    foreach (var raw in SheetIo.GetRows(sheets, spreadsheetId, schema.Range))
    {
        int ownerId;
        try { ownerId = schema.OwnerId(schema.FromRow(raw)); }
        catch { kept.Add((int.MinValue, raw.ToList())); continue; } // unparseable -> always legacy, see TryParseAll's doc comment

        if (!ranges.Any(rng => ownerId >= rng.start && ownerId <= rng.end))
            kept.Add((ownerId, raw.ToList()));
    }

    foreach (var loc in locations)
    {
        var offset = loc.LocationId * LocationIdMultiplier;
        foreach (var item in selector(loc) ?? new List<T>())
        {
            var offsetItem = schema.Offset(item, offset);
            kept.Add((schema.OwnerId(offsetItem), schema.ToRow(offsetItem)));
        }
    }

    return kept.OrderBy(x => x.sortKey).Select(x => x.cells).ToList();
}

void PushTable<T>(TableSchema<T> schema, List<LocationData> locations, Func<LocationData, List<T>?> selector)
{
    var target = ComputeTargetRows(schema, locations, selector);
    SheetIo.ReplaceRows(sheets, spreadsheetId, schema.SheetName, schema.ColumnCount, target);
    Console.WriteLine($"  {schema.SheetName}: {target.Count} rows written.");
}

/// <summary>Diff key: <see cref="TableSchema{T}.Key"/> re-derived from the row's parsed form when possible (needed for a join table like NpcLoot, where column A alone — the owning NPC — isn't unique); an unparseable legacy row (see <see cref="ComputeTargetRows{T}"/>) falls back to its own full raw content, which is never expected to collide with anything real.</summary>
void DiffTable<T>(TableSchema<T> schema, List<LocationData> locations, Func<LocationData, List<T>?> selector)
{
    string KeyOf(List<object> row)
    {
        try { return schema.Key(schema.FromRow(row)); }
        catch { return "raw:" + string.Join("|", row); }
    }

    var current = SheetIo.GetRows(sheets, spreadsheetId, schema.Range).Select(r => r.ToList()).ToList();
    var target = ComputeTargetRows(schema, locations, selector);

    var currentByKey = current.ToDictionary(KeyOf);
    var targetByKey = target.ToDictionary(KeyOf);

    // Sheets round-trips a number as `double` even though a freshly-computed row holds `int`/`bool` —
    // boxed cross-type equality treats those as different, so compare their string form instead (matching
    // how every value is already parsed back out via SheetIo.Cell) rather than the raw boxed objects.
    string RowText(List<object> row) => string.Join(String.Empty, row.Select(c => Convert.ToString(c, System.Globalization.CultureInfo.InvariantCulture) ?? ""));

    var added = targetByKey.Keys.Except(currentByKey.Keys).ToList();
    var removed = currentByKey.Keys.Except(targetByKey.Keys).ToList();
    var changed = targetByKey.Keys.Intersect(currentByKey.Keys)
        .Where(k => RowText(targetByKey[k]) != RowText(currentByKey[k]))
        .ToList();

    if (added.Count == 0 && removed.Count == 0 && changed.Count == 0)
    {
        Console.WriteLine($"  {schema.SheetName}: no changes ({current.Count} rows).");
        return;
    }


    Console.WriteLine($"  {schema.SheetName}: +{added.Count} -{removed.Count} ~{changed.Count} (currently {current.Count} rows, would become {target.Count})");
    foreach (var k in added) Console.WriteLine($"    + {k}");
    foreach (var k in removed) Console.WriteLine($"    - {k}");
    foreach (var k in changed) Console.WriteLine($"    ~ {k}");
}

// Offline: location-data.json files -> server/src/Data/config/*.json (see ConfigBuilder). No Sheet, no credentials.
int Build(string[] a)
{
    var repoRoot = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", ".."));
    var maps = Path.GetFullPath(a.Length > 1 ? a[1] : Path.Combine(repoRoot, "shared", "maps"));
    var outDir = Path.GetFullPath(a.Length > 2 ? a[2] : Path.Combine(repoRoot, "server", "src", "Data", "config"));

    var files = ConfigBuilder.LoadLocationFiles(maps);
    if (files.Count == 0)
    {
        Console.Error.WriteLine($"No location-data.json files under {maps} - nothing to build.");
        return 1;
    }

    ConfigBuilder.BuiltConfig built;
    try { built = ConfigBuilder.Build(files.Select(f => f.data)); }
    catch (InvalidDataException ex) { Console.Error.WriteLine(ex.Message); return 1; }

    IReadOnlySet<int>? skillCasts = null;
    IReadOnlySet<int>? playerSkillCasts = null;
    var skillCastsPath = Path.Combine(outDir, "skill_casts.json");
    if (File.Exists(skillCastsPath))
    {
        var skillCastRows = JsonSerializer.Deserialize<List<SkillCastTemplate>>(File.ReadAllText(skillCastsPath), new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
        skillCasts = skillCastRows.Select(s => s.TemplateId).ToHashSet();
        playerSkillCasts = skillCastRows.Where(s => s.IsPlayerSkill()).Select(s => s.TemplateId).ToHashSet();
    }

    var errors = ConfigBuilder.Validate(built, skillCasts, Path.Combine(maps, "..", "art-cache"), playerSkillCasts, Path.Combine(maps, "..", "sprites"));
    if (errors.Count > 0)
    {
        Console.Error.WriteLine($"{errors.Count} problem(s), nothing written:");
        foreach (var e in errors) Console.Error.WriteLine("  " + e);
        return 1;
    }

    ConfigBuilder.Write(built, outDir);
    foreach (var (path, data) in files) Console.WriteLine($"Built from '{data.MapId}' (LocationId {data.LocationId}) {path}");
    Console.WriteLine($"Wrote {built.Items.Count} items, {built.Npcs.Count} npcs, {built.Equipment.Count} equipment, {built.ResourceNodes.Count} resource nodes, {built.Recipes.Count} recipes, {built.PoiSpawners.Count} POI spawners, {built.Quests.Count} quests, {built.Triggers.Count} triggers to {outDir} (skills.json / skill_casts.json untouched)");
    return 0;
}
