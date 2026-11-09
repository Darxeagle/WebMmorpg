using System.Text.Json;
using System.Text.Json.Serialization;
using static SheetIo;

/// <summary>
/// One table's full read/write/identity contract, so push/pull/diff can drive all nine tables through the
/// same generic loop instead of nine near-duplicate hand-rolled blocks. <see cref="OwnerId"/> is the field
/// that determines which location's <c>[LocationId*1_000_000, +999_999]</c> range a row falls in — the
/// table's own primary key for most tables, but the *owning* NPC's id for a join table (NpcLoot/MerchantStock)
/// that has no primary key of its own. <see cref="Key"/> is a display/diff identity (may combine more than
/// <see cref="OwnerId"/> alone, e.g. a join row's owner+item pair) — never used for location-range checks.
/// </summary>
class TableSchema<T>
{
    public required string SheetName;
    public required int ColumnCount;
    public required Func<T, List<object>> ToRow;
    public required Func<IList<object>, T> FromRow;
    public required Func<T, int> OwnerId;
    public required Func<T, string> Key;
    public required Func<T, int, T> Offset;
    public string Range => $"{SheetName}!A2:{ColumnLetter(ColumnCount)}";
}

static class TableSchemas
{
    // Case-insensitive so a Params cell's authored camelCase keys (e.g. "reinforcementDelayMs") match
    // PoiSpawnerParams' PascalCase properties without requiring authors to type them out in full.
    // JsonStringEnumConverter so NpcParams' Kind/Job read as text ("Civilian") like every other enum column,
    // not a bare number — still accepts numeric values too, so existing numeric data round-trips.
    private static readonly JsonSerializerOptions ParamsJsonOptions = new() { PropertyNameCaseInsensitive = true, Converters = { new JsonStringEnumConverter() } };

    // Only non-default (non-zero/false/null) fields are ever written into a Stats/StatsPerLevel/Params
    // cell — see [[feedback_no_zero_values_in_json_tables]]. Every ToRow that serializes one of these
    // catch-all JSON blobs uses this, not JsonSerializerOptions.Default.
    private static readonly JsonSerializerOptions WriteJsonOptions = new() { Converters = { new JsonStringEnumConverter() }, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingDefault };


    // 14 columns (A-N): TemplateId, Name, Image, ImageLink, BlobLink, RingLink, Stackable, MaxStack,
    // EquipSlot, Price, MerchantStock, InspectText, Params (JSON, only non-default fields written, blank = not usable —
    // see ItemParams), Icon (inventory icon key, snake_case, blank = none; the LAST column so no existing column moves: the Sheet owner
    // adds the header N to the Items tab before the first push, until then GameDataSync reads a missing N as blank) — Image/ImageLink/BlobLink/RingLink sit right after Name,
    // same position as Npcs'/ResourceNodes' own art-link columns (see ItemTemplate's own doc comment).
    public static readonly TableSchema<ItemTemplate> Items = new()
    {
        SheetName = "Items",
        ColumnCount = 14,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.TemplateId, t.Name, t.Image ?? "", t.ImageLink ?? "", t.BlobLink ?? "", t.RingLink ?? "",
            t.Stackable, t.MaxStack, t.EquipSlot?.ToString() ?? "",
            t.Price, t.MerchantStock, t.InspectText ?? "",
            t.Params == null ? "" : JsonSerializer.Serialize(t.Params, WriteJsonOptions),
            t.Icon ?? ""
        },
        FromRow = row => new ItemTemplate(
            TemplateId: ParseIntOrDefault(Cell(row, 0)),
            Name: Cell(row, 1),
            Image: string.IsNullOrWhiteSpace(Cell(row, 2)) ? null : Cell(row, 2),
            ImageLink: string.IsNullOrWhiteSpace(Cell(row, 3)) ? null : Cell(row, 3),
            BlobLink: string.IsNullOrWhiteSpace(Cell(row, 4)) ? null : Cell(row, 4),
            RingLink: string.IsNullOrWhiteSpace(Cell(row, 5)) ? null : Cell(row, 5),
            Stackable: ParseBoolOrDefault(Cell(row, 6)),
            MaxStack: ParseIntOrDefault(Cell(row, 7)),
            EquipSlot: string.IsNullOrWhiteSpace(Cell(row, 8)) ? null : Enum.Parse<EquipSlot>(Cell(row, 8)),
            Price: ParseIntOrDefault(Cell(row, 9)),
            MerchantStock: ParseIntOrDefault(Cell(row, 10)),
            InspectText: string.IsNullOrWhiteSpace(Cell(row, 11)) ? null : Cell(row, 11),
            Params: string.IsNullOrWhiteSpace(Cell(row, 12)) ? null : JsonSerializer.Deserialize<ItemParams>(Cell(row, 12), ParamsJsonOptions),
            Icon: string.IsNullOrWhiteSpace(Cell(row, 13)) ? null : Cell(row, 13).Trim())
    };

    // 12 columns (A-L): TemplateId, Name, Image, ImageLink, BlobLink, RingLink, Location, InspectText,
    // Level, Stats (JSON — the shared BattleSystem Stats struct at this Level, authored directly as Health/
    // AttackDamage/etc, no MinDamage/MaxDamage roll), StatsPerLevel (JSON — same Stats shape, this
    // template's own per-level growth), Params (JSON — on-hit CC and everything else) — matches
    // GameDataSync.ReadNpcs exactly. Only non-default fields are ever written into a Stats/StatsPerLevel/
    // Params cell (WriteJsonOptions above) — see [[feedback_no_zero_values_in_json_tables]].
    public static readonly TableSchema<NpcTemplate> Npcs = new()
    {
        SheetName = "Npcs",
        ColumnCount = 12,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.TemplateId, t.Name, t.Image ?? "", t.ImageLink ?? "", t.BlobLink ?? "", t.RingLink ?? "",
            t.LocationMapId, t.InspectText ?? "", t.Level,
            JsonSerializer.Serialize(t.Stats, WriteJsonOptions), JsonSerializer.Serialize(t.StatsPerLevel, WriteJsonOptions), JsonSerializer.Serialize(t.Params, WriteJsonOptions)
        },
        FromRow = row =>
        {
            var statsText = Cell(row, 9);
            var statsPerLevelText = Cell(row, 10);
            var paramsText = Cell(row, 11);
            return new NpcTemplate(
                TemplateId: ParseIntOrDefault(Cell(row, 0)),
                Name: Cell(row, 1),
                LocationMapId: Cell(row, 6),
                InspectText: string.IsNullOrWhiteSpace(Cell(row, 7)) ? null : Cell(row, 7),
                Level: string.IsNullOrWhiteSpace(Cell(row, 8)) ? 1 : ParseIntOrDefault(Cell(row, 8)),
                Image: string.IsNullOrWhiteSpace(Cell(row, 2)) ? null : Cell(row, 2),
                ImageLink: string.IsNullOrWhiteSpace(Cell(row, 3)) ? null : Cell(row, 3),
                BlobLink: string.IsNullOrWhiteSpace(Cell(row, 4)) ? null : Cell(row, 4),
                RingLink: string.IsNullOrWhiteSpace(Cell(row, 5)) ? null : Cell(row, 5),
                Stats: string.IsNullOrWhiteSpace(statsText) ? default : JsonSerializer.Deserialize<Stats>(statsText, ParamsJsonOptions),
                StatsPerLevel: string.IsNullOrWhiteSpace(statsPerLevelText) ? default : JsonSerializer.Deserialize<Stats>(statsPerLevelText, ParamsJsonOptions),
                Params: string.IsNullOrWhiteSpace(paramsText) ? new NpcParams() : JsonSerializer.Deserialize<NpcParams>(paramsText, ParamsJsonOptions));
        }
    };

    public static readonly TableSchema<NpcLootRow> NpcLoot = new()
    {
        SheetName = "NpcLoot",
        ColumnCount = 5,
        OwnerId = t => t.NpcTemplateId,
        Key = t => $"{t.NpcTemplateId}:{t.ItemTemplateId}",
        Offset = IdOffset.Offset,
        ToRow = t => new List<object> { t.NpcTemplateId, t.ItemTemplateId, t.Chance, t.MinCount, t.MaxCount },
        FromRow = row => new NpcLootRow(
            NpcTemplateId: ParseIntOrDefault(Cell(row, 0)),
            ItemTemplateId: ParseIntOrDefault(Cell(row, 1)),
            Chance: ParseDoubleOrDefault(Cell(row, 2)),
            MinCount: ParseIntOrDefault(Cell(row, 3)),
            MaxCount: ParseIntOrDefault(Cell(row, 4)))
    };

    public static readonly TableSchema<MerchantStockEntry> MerchantStock = new()
    {
        SheetName = "MerchantStock",
        ColumnCount = 4,
        OwnerId = t => t.NpcTemplateId,
        Key = t => $"{t.NpcTemplateId}:{t.ItemTemplateId}",
        Offset = IdOffset.Offset,
        ToRow = t => new List<object> { t.NpcTemplateId, t.ItemTemplateId, t.Stock, t.RequiresQuestId },
        FromRow = row => new MerchantStockEntry(
            NpcTemplateId: ParseIntOrDefault(Cell(row, 0)),
            ItemTemplateId: ParseIntOrDefault(Cell(row, 1)),
            Stock: ParseIntOrDefault(Cell(row, 2)),
            RequiresQuestId: ParseIntOrDefault(Cell(row, 3)))
    };

    // 4 columns (A-D): TemplateId, Stats (JSON — AttackDamage/Armor/AttackSpeed/etc., the same shared
    // BattleSystem Stats struct NPCs/players carry into combat), IsRanged, AttackRange — matches
    // GameDataSync.ReadEquipment exactly.
    public static readonly TableSchema<EquipmentTemplate> Equipment = new()
    {
        SheetName = "Equipment",
        ColumnCount = 4,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object> { t.TemplateId, JsonSerializer.Serialize(t.Stats, WriteJsonOptions), t.IsRanged, t.AttackRange },
        FromRow = row => new EquipmentTemplate(
            TemplateId: ParseIntOrDefault(Cell(row, 0)),
            Stats: string.IsNullOrWhiteSpace(Cell(row, 1)) ? new Stats() : JsonSerializer.Deserialize<Stats>(Cell(row, 1), ParamsJsonOptions),
            IsRanged: ParseBoolOrDefault(Cell(row, 2)),
            AttackRange: ParseDoubleOrDefault(Cell(row, 3)))
    };

    // 15 columns (A-O), the exact layout GameDataSync.ReadResourceNodes reads: TemplateId, Name, Image, ImageLink,
    // BlobLink, RingLink, LocationMapId, ZoneName, GatherMs, RespawnMs, YieldItemTemplateId, YieldMinCount,
    // YieldMaxCount, Population, Size. (This schema used to be a 10-column layout without art or Size, which
    // GameDataSync would have mis-read after a push.)
    public static readonly TableSchema<ResourceNodeTemplate> ResourceNodes = new()
    {
        SheetName = "ResourceNodes",
        ColumnCount = 15,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.TemplateId, t.Name, t.Image ?? "", t.ImageLink ?? "", t.BlobLink ?? "", t.RingLink ?? "",
            t.LocationMapId, t.ZoneName ?? "", t.GatherMs, t.RespawnMs, t.YieldItemTemplateId,
            t.YieldMinCount, t.YieldMaxCount, t.Population, t.Size
        },
        FromRow = row => new ResourceNodeTemplate(
            TemplateId: ParseIntOrDefault(Cell(row, 0)),
            Name: Cell(row, 1),
            GatherMs: ParseLongOrDefault(Cell(row, 8)),
            RespawnMs: ParseLongOrDefault(Cell(row, 9)),
            YieldItemTemplateId: ParseIntOrDefault(Cell(row, 10)),
            YieldMinCount: ParseIntOrDefault(Cell(row, 11)),
            YieldMaxCount: ParseIntOrDefault(Cell(row, 12)),
            LocationMapId: Cell(row, 6),
            ZoneName: string.IsNullOrWhiteSpace(Cell(row, 7)) ? null : Cell(row, 7),
            Population: ParseIntOrDefault(Cell(row, 13)),
            Image: string.IsNullOrWhiteSpace(Cell(row, 2)) ? null : Cell(row, 2),
            ImageLink: string.IsNullOrWhiteSpace(Cell(row, 3)) ? null : Cell(row, 3),
            BlobLink: string.IsNullOrWhiteSpace(Cell(row, 4)) ? null : Cell(row, 4),
            RingLink: string.IsNullOrWhiteSpace(Cell(row, 5)) ? null : Cell(row, 5),
            Size: ParseIntOrDefault(Cell(row, 14)))
    };

    // 9 columns (A-I): TemplateId, Name, ResultItemTemplateId, OreCost, CoalCost, CraftMs (the NPC Blacksmith's recipe, A-F),
    // then the player-crafting columns: Ingredients (G, "itemId:count,itemId:count", blank = not player-craftable),
    // StationNpcTemplateId (H, blank/0 = craft anywhere), MinLevel (I, blank/0 = none). Blank G-I cells read as the defaults.
    public static readonly TableSchema<RecipeTemplate> Recipes = new()
    {
        SheetName = "Recipes",
        ColumnCount = 9,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.TemplateId, t.Name, t.ResultItemTemplateId, t.OreCost, t.CoalCost, t.CraftMs,
            t.Ingredients ?? "", t.StationNpcTemplateId == 0 ? "" : t.StationNpcTemplateId, t.MinLevel == 0 ? "" : t.MinLevel
        },
        FromRow = SheetRows.Recipe // the one shared parser (tools/Shared/SheetRows.cs), also used by GameDataSync
    };

    public static readonly TableSchema<PoiSpawnerTemplate> PoiSpawners = new()
    {
        SheetName = "PointsOfInterest",
        ColumnCount = 6,
        OwnerId = t => t.Id,
        Key = t => t.Id.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.Id, t.LocationMapId, t.ZoneName, t.Kind.ToString(), t.TemplateId,
            JsonSerializer.Serialize(t.Params, WriteJsonOptions)
        },
        FromRow = row => new PoiSpawnerTemplate(
            Id: ParseIntOrDefault(Cell(row, 0)),
            LocationMapId: Cell(row, 1),
            ZoneName: Cell(row, 2),
            Kind: Enum.Parse<PoiSpawnerKind>(Cell(row, 3)),
            TemplateId: ParseIntOrDefault(Cell(row, 4)),
            Params: string.IsNullOrWhiteSpace(Cell(row, 5)) ? null : JsonSerializer.Deserialize<PoiSpawnerParams>(Cell(row, 5), ParamsJsonOptions))
    };

    // 23 columns (A-W): ...(A-O as before)..., Text, Image, ImageLink, TurnInNpcTemplateId (S), CompletionText (T),
    // RewardSkillTemplateId (U — a global skill_casts.json id, blank = 0 = none), GrantItemTemplateIds (V — comma list
    // of ItemTemplate ids, blank = none), Repeat (W — None/Daily/Rotating, blank = None) — see QuestTemplate's own doc comment.
    // Column Q ("Image") is a Sheet-only convenience column: a content author can type e.g. "=IMAGE(R2)" into
    // it by hand for a visual thumbnail while authoring (mirroring the spirit of Npcs'/Items' own Image
    // column's position immediately before ImageLink, even though its content convention differs there) —
    // GameDataSync/LocationSync never read or write anything meaningful into it, ToRow always writes it
    // blank so a push never clobbers a hand-typed formula with real data (there is none to write).
    public static readonly TableSchema<QuestTemplate> Quests = new()
    {
        SheetName = "Quests",
        ColumnCount = 23,
        OwnerId = t => t.Id,
        Key = t => t.Id.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.Id, t.Name, t.Description, t.GiverNpcTemplateId, t.RequiresQuestId,
            t.ObjectiveKind.ToString(), t.ObjectiveTemplateId, t.ObjectiveCount,
            t.RewardGold, t.RewardItemTemplateId, t.RewardItemCount,
            t.InProgressDescription ?? "", IntListText(t.ExtraRequiresQuestIds), t.RewardExp, t.MinLevel,
            t.Text ?? "", "", t.ImageLink ?? "",
            t.TurnInNpcTemplateId, t.CompletionText ?? "", t.RewardSkillTemplateId == 0 ? "" : t.RewardSkillTemplateId,
            IntListText(t.GrantItemTemplateIds), t.Repeat == QuestRepeat.None ? "" : t.Repeat.ToString()
        },
        FromRow = SheetRows.Quest // the one shared parser (tools/Shared/SheetRows.cs), also used by GameDataSync
    };

    // 9 columns (A-I): TemplateId, Name, TriggerType, SubType, LocationMapId, ZoneName, Radius, Value,
    // Params (JSON) — matches GameDataSync.ReadTriggers exactly. Value's meaning varies by SubType (see
    // TriggerSubType's own doc comment). Two SubTypes carry a row id as text in Value (SpawnAmbush: an
    // NpcTemplateId; ToggleHazard: the linked Trigger TemplateId): IdOffset.Offset shifts exactly those two
    // (per-SubType logic), so location-data.json holds LOCAL ids there like everywhere else. Params
    // (GroupId, PointOrder, ...) are never offset.
    public static readonly TableSchema<TriggerTemplate> Triggers = new()
    {
        SheetName = "Triggers",
        ColumnCount = 9,
        OwnerId = t => t.TemplateId,
        Key = t => t.TemplateId.ToString(),
        Offset = IdOffset.Offset,
        ToRow = t => new List<object>
        {
            t.TemplateId, t.Name, t.TriggerType.ToString(), t.SubType.ToString(), t.LocationMapId,
            t.ZoneName ?? "", t.Radius, t.Value ?? "", JsonSerializer.Serialize(t.Params, WriteJsonOptions)
        },
        FromRow = row => new TriggerTemplate(
            TemplateId: ParseIntOrDefault(Cell(row, 0)),
            Name: Cell(row, 1),
            TriggerType: Enum.Parse<TriggerType>(Cell(row, 2)),
            SubType: Enum.Parse<TriggerSubType>(Cell(row, 3)),
            LocationMapId: Cell(row, 4),
            ZoneName: string.IsNullOrWhiteSpace(Cell(row, 5)) ? null : Cell(row, 5),
            Radius: ParseDoubleOrDefault(Cell(row, 6)),
            Value: string.IsNullOrWhiteSpace(Cell(row, 7)) ? null : Cell(row, 7),
            Params: string.IsNullOrWhiteSpace(Cell(row, 8)) ? null : JsonSerializer.Deserialize<TriggerParams>(Cell(row, 8), ParamsJsonOptions))
    };

    // "Locations" tab: the id-namespace registry itself. Not offset (LocationId is the offset key, not a
    // value that gets offset), so it's handled separately from the nine content tables above rather than
    // through the generic per-location push/pull loop.
    public const string LocationsSheetName = "Locations";
    public const int LocationsColumnCount = 3;
    public static string LocationsRange => $"{LocationsSheetName}!A2:{ColumnLetter(LocationsColumnCount)}";

    public static List<object> LocationToRow(LocationEntry l) => new() { l.LocationId, l.MapId, l.DisplayName };

    public static LocationEntry LocationFromRow(IList<object> row) => new(
        LocationId: ParseIntOrDefault(Cell(row, 0)),
        MapId: Cell(row, 1),
        DisplayName: Cell(row, 2));
}
