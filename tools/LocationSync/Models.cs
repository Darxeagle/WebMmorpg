/// <summary>
/// One row in the new "Locations" sheet tab — the ID-namespace registry every per-location JSON file is
/// keyed against. <see cref="LocationId"/> is assigned once (auto, on a location's first push) and never
/// reused; every entity id a location authors is written to the sheet as <c>LocationId * 1_000_000 +
/// localId</c> (see IdOffset.cs), so two locations' own small, human-friendly local ids can never collide
/// on the sheet regardless of authoring order. Deliberately separate from every pre-existing location's
/// data (see LocationSync's own README) — old locations keep the small sequential ids they already have;
/// only locations synced through this tool from now on get a LocationId at all.
/// </summary>
public record LocationEntry(int LocationId, string MapId, string DisplayName);

/// <summary>
/// One location's complete authored game-data payload — the source of truth a game-designer edits
/// directly as JSON (<c>shared/maps/&lt;mapId&gt;/location-data.json</c>) instead of touching Sheet cells
/// by hand. Every id in every array below is LOCAL to this file (starts at 1, own private per-table
/// counter) — LocationSync's push command offsets every id (primary AND cross-reference) by this
/// location's own <see cref="LocationId"/> * 1,000,000 when writing to the sheet, and pull reverses the
/// same offset when regenerating this file from the sheet. <see cref="LocationId"/> is 0 until the first
/// push, which assigns the next free id and writes it back into this same file — a game-designer never
/// has to pick or coordinate one. Every array is optional (null/omitted) — a location that authors no
/// Recipes, say, simply leaves that array out. <see cref="NpcTemplate.LocationMapId"/>/
/// <see cref="ResourceNodeTemplate.LocationMapId"/>/<see cref="PoiSpawnerTemplate.LocationMapId"/> on each
/// row are ignored on push (always overwritten with this file's own <see cref="MapId"/> before writing) —
/// redundant to author per-row when the whole file is already one location, but left as whatever value
/// naturally round-trips back in on pull (it'll already be correct) rather than stripped out, since
/// stripping would need a sentinel/nullable that the field's real (non-nullable) type doesn't have.
/// </summary>
public record LocationData(
    int LocationId,
    string MapId,
    string DisplayName,
    List<NpcTemplate>? Npcs = null,
    List<NpcLootRow>? NpcLoot = null,
    List<MerchantStockEntry>? MerchantStock = null,
    List<ItemTemplate>? Items = null,
    List<EquipmentTemplate>? Equipment = null,
    List<ResourceNodeTemplate>? ResourceNodes = null,
    List<RecipeTemplate>? Recipes = null,
    List<PoiSpawnerTemplate>? PoiSpawners = null,
    List<QuestTemplate>? Quests = null,
    List<TriggerTemplate>? Triggers = null);

/// <summary>
/// Flat "NpcLoot" sheet-tab row — <see cref="NpcTemplate.Loot"/>'s <see cref="LootEntry"/> lacks the owning
/// NPC's id (it's nested under that NPC once loaded), but the sheet/JSON row needs it explicit, the same
/// join shape <see cref="MerchantStockEntry"/> already uses for the same NPC-owned-rows-in-a-flat-tab
/// problem.
/// </summary>
public record NpcLootRow(int NpcTemplateId, int ItemTemplateId, double Chance, int MinCount = 1, int MaxCount = 1);
