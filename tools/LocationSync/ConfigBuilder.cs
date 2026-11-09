using System.Text.Json;
using System.Text.Json.Serialization;

/// <summary>
/// The OFFLINE path from the tracked <c>shared/maps/&lt;mapId&gt;/location-data.json</c> files to the
/// <c>server/src/Data/config/*.json</c> files the server loads, without touching the Google Sheet:
/// <c>LocationSync build</c>. It applies the same <see cref="IdOffset"/> push would (so the ids the server sees
/// are exactly the ids the Sheet would hold after a push), embeds the flat NpcLoot / MerchantStock rows into their
/// NPCs the way GameDataSync does, rewrites Drive art links to the <c>/art-cache/&lt;fileId&gt;.png</c> paths
/// GameDataSync's CacheArtAsync produces (without downloading anything), and serializes with the same options
/// (indented, default naming, numeric enums) so the files are byte-compatible with GameDataSync's output.
/// Only the eight location-owned tables are written; skills.json and skill_casts.json are not touched.
/// Plain static code with no Google dependency, so the unit tests compile this file directly.
/// </summary>
static class ConfigBuilder
{
    public const int LocationIdMultiplier = 1_000_000;

    /// <summary>How location-data.json is read and written: enums as their names.</summary>
    public static readonly JsonSerializerOptions LocationJson = new() { WriteIndented = true, Converters = { new JsonStringEnumConverter() } };

    /// <summary>GameDataSync's exact output options for the config files: indented, default property names, enums as numbers.</summary>
    public static readonly JsonSerializerOptions ConfigJson = new() { WriteIndented = true };

    public sealed record BuiltConfig(
        List<ItemTemplate> Items,
        List<NpcTemplate> Npcs,
        List<EquipmentTemplate> Equipment,
        List<ResourceNodeTemplate> ResourceNodes,
        List<RecipeTemplate> Recipes,
        List<PoiSpawnerTemplate> PoiSpawners,
        List<QuestTemplate> Quests,
        List<TriggerTemplate> Triggers);

    /// <summary>Every immediate subdirectory of <paramref name="mapsDir"/> that holds a <c>location-data.json</c>.</summary>
    public static List<(string path, LocationData data)> LoadLocationFiles(string mapsDir)
    {
        var results = new List<(string, LocationData)>();
        if (!Directory.Exists(mapsDir)) return results;

        foreach (var dir in Directory.GetDirectories(mapsDir).OrderBy(d => d, StringComparer.Ordinal))
        {
            var path = Path.Combine(dir, "location-data.json");
            if (!File.Exists(path)) continue;
            var data = JsonSerializer.Deserialize<LocationData>(File.ReadAllText(path), LocationJson)
                ?? throw new InvalidDataException($"'{path}' deserialized to null");
            results.Add((path, data));
        }
        return results;
    }

    /// <summary>
    /// The one place a location's own MapId is stamped into its rows' <c>LocationMapId</c> (Npcs, ResourceNodes, PoiSpawners,
    /// Triggers): push, diff and build all go through it so the Sheet and the built config agree.
    /// </summary>
    public static LocationData StampMap(LocationData d) => d with
    {
        Npcs = d.Npcs?.Select(n => n with { LocationMapId = d.MapId }).ToList(),
        ResourceNodes = d.ResourceNodes?.Select(r => r with { LocationMapId = d.MapId }).ToList(),
        PoiSpawners = d.PoiSpawners?.Select(p => p with { LocationMapId = d.MapId }).ToList(),
        Triggers = d.Triggers?.Select(t => t with { LocationMapId = d.MapId }).ToList()
    };

    /// <summary>
    /// Local, authored data -> the final server-side tables. Throws <see cref="InvalidDataException"/> (listing every
    /// problem) for a location without a LocationId, a local id outside 1..999999, or a NpcLoot / MerchantStock row whose
    /// NPC does not exist (it would otherwise be dropped silently when embedding).
    /// </summary>
    public static BuiltConfig Build(IEnumerable<LocationData> locations)
    {
        var problems = new List<string>();
        var items = new List<ItemTemplate>();
        var npcs = new List<NpcTemplate>();
        var equipment = new List<EquipmentTemplate>();
        var nodes = new List<ResourceNodeTemplate>();
        var recipes = new List<RecipeTemplate>();
        var pois = new List<PoiSpawnerTemplate>();
        var quests = new List<QuestTemplate>();
        var triggers = new List<TriggerTemplate>();

        var seenLocationIds = new HashSet<int>();
        foreach (var raw in locations)
        {
            var loc = StampMap(raw);
            if (loc.LocationId <= 0) { problems.Add($"'{loc.MapId}' has no LocationId (0) - assign one before building"); continue; }
            if (!seenLocationIds.Add(loc.LocationId)) { problems.Add($"LocationId {loc.LocationId} is used by two locations ('{loc.MapId}' is the second)"); continue; }
            var offset = loc.LocationId * LocationIdMultiplier;

            void CheckLocal(string table, int id)
            {
                if (id < 1 || id >= LocationIdMultiplier) problems.Add($"{loc.MapId}.{table}: local id {id} is outside 1..{LocationIdMultiplier - 1}");
            }

            foreach (var i in loc.Items ?? new()) { CheckLocal("Items", i.TemplateId); items.Add(ResolveArt(IdOffset.Offset(WithDefaultIcon(i), offset))); }
            foreach (var e in loc.Equipment ?? new()) { CheckLocal("Equipment", e.TemplateId); equipment.Add(IdOffset.Offset(e, offset)); }
            foreach (var r in loc.ResourceNodes ?? new()) { CheckLocal("ResourceNodes", r.TemplateId); nodes.Add(ResolveArt(IdOffset.Offset(r, offset))); }
            foreach (var r in loc.Recipes ?? new()) { CheckLocal("Recipes", r.TemplateId); recipes.Add(IdOffset.Offset(r, offset)); }
            foreach (var p in loc.PoiSpawners ?? new()) { CheckLocal("PoiSpawners", p.Id); pois.Add(IdOffset.Offset(p, offset)); }
            foreach (var q in loc.Quests ?? new()) { CheckLocal("Quests", q.Id); quests.Add(IdOffset.Offset(q, offset) with { ImageLink = ArtCachePath(q.ImageLink) }); }
            foreach (var t in loc.Triggers ?? new()) { CheckLocal("Triggers", t.TemplateId); triggers.Add(IdOffset.Offset(t, offset)); }

            var lootByNpc = (loc.NpcLoot ?? new()).Select(r => IdOffset.Offset(r, offset)).GroupBy(r => r.NpcTemplateId)
                .ToDictionary(g => g.Key, g => g.Select(r => new LootEntry(r.ItemTemplateId, r.Chance, r.MinCount, r.MaxCount)).ToArray());
            var stockByNpc = (loc.MerchantStock ?? new()).Select(r => IdOffset.Offset(r, offset)).GroupBy(r => r.NpcTemplateId)
                .ToDictionary(g => g.Key, g => g.ToArray());

            var locNpcIds = new HashSet<int>();
            foreach (var n in loc.Npcs ?? new())
            {
                CheckLocal("Npcs", n.TemplateId);
                var built = ResolveArt(IdOffset.Offset(n, offset));
                locNpcIds.Add(built.TemplateId);
                npcs.Add(built with
                {
                    Loot = lootByNpc.TryGetValue(built.TemplateId, out var loot) ? loot : null,
                    MerchantStock = stockByNpc.TryGetValue(built.TemplateId, out var stock) ? stock : null
                });
            }
            foreach (var id in lootByNpc.Keys.Where(k => !locNpcIds.Contains(k))) problems.Add($"{loc.MapId}.NpcLoot: no NPC with id {id - offset}");
            foreach (var id in stockByNpc.Keys.Where(k => !locNpcIds.Contains(k))) problems.Add($"{loc.MapId}.MerchantStock: no NPC with id {id - offset}");
        }

        if (problems.Count > 0) throw new InvalidDataException("build failed:\n  " + string.Join("\n  ", problems));

        return new BuiltConfig(
            items.OrderBy(x => x.TemplateId).ToList(),
            npcs.OrderBy(x => x.TemplateId).ToList(),
            equipment.OrderBy(x => x.TemplateId).ToList(),
            nodes.OrderBy(x => x.TemplateId).ToList(),
            recipes.OrderBy(x => x.TemplateId).ToList(),
            pois.OrderBy(x => x.Id).ToList(),
            quests.OrderBy(x => x.Id).ToList(),
            triggers.OrderBy(x => x.TemplateId).ToList());
    }

    /// <summary>
    /// What GameDataSync's CacheArtAsync maps a Sheet art link to, minus the download: a Drive URL
    /// (<c>.../d/&lt;fileId&gt;[=w200]</c>) becomes <c>/art-cache/&lt;fileId&gt;.png</c>; an already-local
    /// <c>/art-cache/...</c> path is kept; blank or any other shape gives null (same as GameDataSync).
    /// </summary>
    // KEEP IN SYNC with tools/GameDataSync/Program.cs (its art-link parse and its file names / serializer options);
    // tests/LocationSyncBuildTests asserts the byte-identity of this builder's output with GameDataSync's.
    public static string? ArtCachePath(string? link)
    {
        if (string.IsNullOrWhiteSpace(link)) return null;
        if (link.StartsWith("/art-cache/", StringComparison.Ordinal)) return link;
        const string marker = "/d/";
        var idx = link.IndexOf(marker, StringComparison.Ordinal);
        if (idx < 0) return null;
        var rest = link[(idx + marker.Length)..];
        var eq = rest.IndexOf('=');
        var fileId = eq >= 0 ? rest[..eq] : rest;
        return $"/art-cache/{fileId}.png";
    }

    /// <summary>A location item with no authored Icon gets <c>&lt;local id&gt;_&lt;snake_case name&gt;</c> (the file name the icon artist uses in shared/icons/items: "1_health_potion"), taken BEFORE the id offset.</summary>
    private static ItemTemplate WithDefaultIcon(ItemTemplate t) =>
        string.IsNullOrWhiteSpace(t.Icon) && ItemTemplate.DefaultIconKey(t.Name) is { } slug ? t with { Icon = $"{t.TemplateId}_{slug}" } : t;

    private static ItemTemplate ResolveArt(ItemTemplate t) => t with { ImageLink = ArtCachePath(t.ImageLink), BlobLink = ArtCachePath(t.BlobLink), RingLink = ArtCachePath(t.RingLink) };
    private static NpcTemplate ResolveArt(NpcTemplate t) => t with { ImageLink = ArtCachePath(t.ImageLink), BlobLink = ArtCachePath(t.BlobLink), RingLink = ArtCachePath(t.RingLink) };
    private static ResourceNodeTemplate ResolveArt(ResourceNodeTemplate t) => t with { ImageLink = ArtCachePath(t.ImageLink), BlobLink = ArtCachePath(t.BlobLink), RingLink = ArtCachePath(t.RingLink) };

    /// <summary>
    /// Cross-reference check of the final tables (what the server will see): duplicate ids, every reference resolves,
    /// quest prerequisites exist and form no cycle, camps/triggers are well-formed. <paramref name="skillCastIds"/>
    /// (the TemplateIds of skill_casts.json), <paramref name="playerSkillCastIds"/> (the subset that are
    /// <see cref="SkillCastTemplate.IsPlayerSkill"/>, for quest skill rewards) and <paramref name="artCacheDir"/> are optional extra checks.
    /// Returns the list of problems (empty = clean).
    /// </summary>
    public static List<string> Validate(BuiltConfig c, IReadOnlySet<int>? skillCastIds = null, string? artCacheDir = null, IReadOnlySet<int>? playerSkillCastIds = null, string? spritesDir = null)
    {
        var errors = new List<string>();
        void Dups(string table, IEnumerable<int> ids)
        {
            foreach (var g in ids.GroupBy(i => i).Where(g => g.Count() > 1)) errors.Add($"{table}: duplicate id {g.Key}");
            foreach (var id in ids.Where(i => i <= 0)) errors.Add($"{table}: non-positive id {id}");
        }
        Dups("Items", c.Items.Select(x => x.TemplateId));
        Dups("Npcs", c.Npcs.Select(x => x.TemplateId));
        Dups("Equipment", c.Equipment.Select(x => x.TemplateId));
        Dups("ResourceNodes", c.ResourceNodes.Select(x => x.TemplateId));
        Dups("Recipes", c.Recipes.Select(x => x.TemplateId));
        Dups("PoiSpawners", c.PoiSpawners.Select(x => x.Id));
        Dups("Quests", c.Quests.Select(x => x.Id));
        Dups("Triggers", c.Triggers.Select(x => x.TemplateId));

        var items = c.Items.GroupBy(x => x.TemplateId).ToDictionary(g => g.Key, g => g.First());
        var npcs = c.Npcs.GroupBy(x => x.TemplateId).ToDictionary(g => g.Key, g => g.First());
        var nodes = c.ResourceNodes.GroupBy(x => x.TemplateId).ToDictionary(g => g.Key, g => g.First());
        var quests = c.Quests.GroupBy(x => x.Id).ToDictionary(g => g.Key, g => g.First());
        var triggers = c.Triggers.GroupBy(x => x.TemplateId).ToDictionary(g => g.Key, g => g.First());
        var equipmentIds = c.Equipment.Select(x => x.TemplateId).ToHashSet();
        // A repeatable quest flips back off Completed when it is re-accepted, so nothing may read its Completed state as a lasting fact (prerequisite, shop gate).
        var repeatableIds = c.Quests.Where(x => x.IsRepeatable).Select(x => x.Id).ToHashSet();

        // Items / Equipment
        foreach (var e in c.Equipment)
            if (!items.ContainsKey(e.TemplateId)) errors.Add($"Equipment {e.TemplateId}: no Items row");
        foreach (var i in c.Items)
        {
            if (i.EquipSlot != null && !equipmentIds.Contains(i.TemplateId)) errors.Add($"Item {i.TemplateId} '{i.Name}': EquipSlot set but no Equipment row");
            if (i.Stackable && i.MaxStack < 2) errors.Add($"Item {i.TemplateId} '{i.Name}': Stackable with MaxStack {i.MaxStack}");
            // The icon-id pattern [a-z0-9_]+ is the same one as ICON_ID in clientJS/src/logic/itemIcons.js and the characters ItemTemplate.DefaultIconKey emits
            // (tests/ItemIconKeyTests.cs checks they agree): change all three together.
            if (!string.IsNullOrWhiteSpace(i.Icon) && !System.Text.RegularExpressions.Regex.IsMatch(i.Icon, "^[a-z0-9_]+$")) errors.Add($"Item {i.TemplateId} '{i.Name}': Icon '{i.Icon}' must be snake_case ([a-z0-9_]+)");
            if (i.Params is { } use)
            {
                var who = $"Item {i.TemplateId} '{i.Name}'";
                if (use.HealHp < 0 || use.HealPct < 0) errors.Add($"{who}: negative heal (HealHp {use.HealHp}, HealPct {use.HealPct})");
                if (use.HealPct > 1) errors.Add($"{who}: HealPct {use.HealPct} is above 1 (it is a fraction of max HP)");
                if (use.CooldownMs < 0) errors.Add($"{who}: negative CooldownMs {use.CooldownMs}");
                if (i.EquipSlot != null) errors.Add($"{who}: Params (usable) on an equippable item");
                if (!i.Stackable) errors.Add($"{who}: Params (usable) on a non-stackable item");
                if (use.CooldownMs > 0 && string.IsNullOrWhiteSpace(use.CooldownGroup)) errors.Add($"{who}: CooldownMs {use.CooldownMs} without a CooldownGroup");
            }
        }

        // NPCs, loot, shops
        foreach (var n in c.Npcs)
        {
            if (n.Params.SkillTemplateId != 0 && skillCastIds != null && !skillCastIds.Contains(n.Params.SkillTemplateId))
                errors.Add($"Npc {n.TemplateId} '{n.Name}': SkillTemplateId {n.Params.SkillTemplateId} is not in skill_casts.json");
            foreach (var l in n.Loot ?? Array.Empty<LootEntry>())
                if (!items.ContainsKey(l.TemplateId)) errors.Add($"Npc {n.TemplateId} '{n.Name}': loot item {l.TemplateId} missing");
            if (n.Loot != null && n.Params.Kind != NpcKind.Monster) errors.Add($"Npc {n.TemplateId} '{n.Name}': loot on a non-monster");
            if (n.Params.Harmless && (n.Params.Kind != NpcKind.Monster || n.Params.Wander != null || n.Params.Aggro != null))
                errors.Add($"Npc {n.TemplateId} '{n.Name}': Harmless is for a Monster that stands still, with no Wander and no Aggro");
            foreach (var s in n.MerchantStock ?? Array.Empty<MerchantStockEntry>())
            {
                if (!items.ContainsKey(s.ItemTemplateId)) errors.Add($"Npc {n.TemplateId} '{n.Name}': shop item {s.ItemTemplateId} missing");
                if (s.RequiresQuestId != 0 && !quests.ContainsKey(s.RequiresQuestId)) errors.Add($"Npc {n.TemplateId} '{n.Name}': shop gate quest {s.RequiresQuestId} missing");
                if (repeatableIds.Contains(s.RequiresQuestId)) errors.Add($"Npc {n.TemplateId} '{n.Name}': shop gate quest {s.RequiresQuestId} is repeatable (re-accepting it would re-lock the item)");
            }
            if (n.MerchantStock != null && n.Params.Kind != NpcKind.Merchant) errors.Add($"Npc {n.TemplateId} '{n.Name}': shop stock on a non-merchant");
            CheckArt($"Npc {n.TemplateId} '{n.Name}'", n.ImageLink, n.BlobLink, n.RingLink);
            CheckSprite($"Npc {n.TemplateId} '{n.Name}'", n.Params.Sprite);
        }
        foreach (var i in c.Items) CheckArt($"Item {i.TemplateId} '{i.Name}'", i.ImageLink, i.BlobLink, i.RingLink);
        foreach (var r in c.ResourceNodes) CheckArt($"ResourceNode {r.TemplateId} '{r.Name}'", r.ImageLink, r.BlobLink, r.RingLink);

        void CheckArt(string who, params string?[] links)
        {
            if (artCacheDir == null) return;
            foreach (var l in links.Where(l => l != null))
                if (!File.Exists(Path.Combine(artCacheDir, Path.GetFileName(l!)))) errors.Add($"{who}: art file {l} not found in {artCacheDir}");
        }

        void CheckSprite(string who, SpriteParams? s)
        {
            if (s == null) return;
            if (string.IsNullOrWhiteSpace(s.Set) || !System.Text.RegularExpressions.Regex.IsMatch(s.Set, "^[a-z][a-z0-9_]{2,40}$")) errors.Add($"{who}: Sprite.Set '{s.Set}' is not a set id (a-z, 0-9, _, 3..41 chars)");
            else if (spritesDir != null && !File.Exists(Path.Combine(spritesDir, s.Set, "set.json"))) errors.Add($"{who}: Sprite.Set '{s.Set}' has no set.json in {spritesDir}");
            if (!(s.Scale > 0 && s.Scale <= 4)) errors.Add($"{who}: Sprite.Scale {s.Scale} must be > 0 and <= 4");
            if (!(s.Brightness > 0 && s.Brightness <= 4)) errors.Add($"{who}: Sprite.Brightness {s.Brightness} must be > 0 and <= 4");
            if (!(s.Contrast >= 0 && s.Contrast <= 4)) errors.Add($"{who}: Sprite.Contrast {s.Contrast} must be >= 0 and <= 4");
            if (double.IsNaN(s.Hue) || double.IsInfinity(s.Hue)) errors.Add($"{who}: Sprite.Hue must be a number");
        }

        // Resource nodes and recipes
        foreach (var r in c.ResourceNodes)
            if (!items.ContainsKey(r.YieldItemTemplateId)) errors.Add($"ResourceNode {r.TemplateId} '{r.Name}': yield item {r.YieldItemTemplateId} missing");
        foreach (var r in c.Recipes)
        {
            var who = $"Recipe {r.TemplateId} '{r.Name}'";
            if (!items.ContainsKey(r.ResultItemTemplateId)) errors.Add($"{who}: result item {r.ResultItemTemplateId} missing");
            if (r.MinLevel < 0) errors.Add($"{who}: negative MinLevel {r.MinLevel}");
            if (!RecipeTemplate.TryParseIngredients(r.Ingredients, out var ingredients))
                errors.Add($"{who}: Ingredients '{r.Ingredients}' is not 'itemId:count,itemId:count' (positive numbers, no repeated item)");
            foreach (var ing in ingredients)
                if (!items.ContainsKey(ing.ItemTemplateId)) errors.Add($"{who}: ingredient item {ing.ItemTemplateId} missing");
            if (r.StationNpcTemplateId != 0)
            {
                if (!npcs.TryGetValue(r.StationNpcTemplateId, out var station)) errors.Add($"{who}: station NPC {r.StationNpcTemplateId} missing");
                else if (station.Params.Kind == NpcKind.Monster) errors.Add($"{who}: station '{station.Name}' is a Monster (a station must be a peaceful NPC)");
                if (!r.IsPlayerCraftable) errors.Add($"{who}: a station without Ingredients (nothing a player could craft)");
            }
            if (r.MinLevel > 0 && !r.IsPlayerCraftable) errors.Add($"{who}: MinLevel without Ingredients (only player recipes have a level gate)");
        }

        // Camps
        foreach (var p in c.PoiSpawners)
        {
            var who = $"PoiSpawner {p.Id} ({p.ZoneName})";
            if (string.IsNullOrWhiteSpace(p.ZoneName)) errors.Add($"{who}: no ZoneName");
            if (!npcs.TryGetValue(p.TemplateId, out var t)) { errors.Add($"{who}: template {p.TemplateId} missing"); continue; }
            if (t.Params.Kind != NpcKind.Monster) errors.Add($"{who}: template '{t.Name}' is not a Monster");
            switch (p.Kind)
            {
                case PoiSpawnerKind.WaveCamp:
                    if (p.Params.Population <= 0 || p.Params.KillsPerSurge <= 0) errors.Add($"{who}: WaveCamp needs Population and KillsPerSurge");
                    break;
                case PoiSpawnerKind.PackAmbush:
                    if (p.Params.PackSize <= 0) errors.Add($"{who}: PackAmbush needs PackSize");
                    break;
                case PoiSpawnerKind.Scatter:
                    if (p.Params.Population <= 0) errors.Add($"{who}: Scatter needs Population");
                    break;
                case PoiSpawnerKind.GuardedBoss:
                    if (p.Params.GuardCount <= 0) errors.Add($"{who}: GuardedBoss needs GuardCount");
                    if (!npcs.TryGetValue(p.Params.BossTemplateId, out var boss)) errors.Add($"{who}: boss {p.Params.BossTemplateId} missing");
                    else if (boss.Params.Kind != NpcKind.Monster) errors.Add($"{who}: boss '{boss.Name}' is not a Monster");
                    break;
            }
        }

        // Triggers
        foreach (var t in c.Triggers)
        {
            var who = $"Trigger {t.TemplateId} '{t.Name}'";
            if (string.IsNullOrWhiteSpace(t.ZoneName)) errors.Add($"{who}: no ZoneName (zone or point name)");
            switch (t.SubType)
            {
                case TriggerSubType.SpawnAmbush:
                    if (!int.TryParse(t.Value, out var npcId) || !npcs.ContainsKey(npcId)) errors.Add($"{who}: SpawnAmbush Value '{t.Value}' is not an NPC id");
                    break;
                case TriggerSubType.ToggleHazard:
                    if (!int.TryParse(t.Value, out var hz) || !triggers.TryGetValue(hz, out var linked) || linked.TriggerType != TriggerType.Hazard || linked.LocationMapId != t.LocationMapId)
                        errors.Add($"{who}: ToggleHazard Value '{t.Value}' is not a Hazard row of the same map");
                    break;
                case TriggerSubType.Discover:
                    if (t.Params.GroupId <= 0 || t.Params.PointOrder <= 0) errors.Add($"{who}: Discover needs GroupId and PointOrder");
                    break;
            }
        }
        foreach (var g in c.Triggers.Where(t => t.SubType == TriggerSubType.Discover).GroupBy(t => t.Params.GroupId))
        {
            var orders = g.Select(t => t.Params.PointOrder).OrderBy(o => o).ToList();
            if (!orders.SequenceEqual(Enumerable.Range(1, orders.Count))) errors.Add($"Discover group {g.Key}: PointOrder values {string.Join(",", orders)} are not 1..{orders.Count}");
        }

        // Quests
        var discoverGroups = c.Triggers.Where(t => t.SubType == TriggerSubType.Discover).GroupBy(t => t.Params.GroupId).ToDictionary(g => g.Key, g => g.Count());
        foreach (var q in c.Quests)
        {
            var who = $"Quest {q.Id} '{q.Name}'";
            if (q.IsAuto)
            {
                // An auto quest has no giver: the game offers it and the hero accepts it with no NPC, so the turn-in NPC is the only NPC it has.
                if (q.GiverNpcTemplateId != 0) errors.Add($"{who}: an auto quest has no giver, GiverNpcTemplateId must be 0 (is {q.GiverNpcTemplateId})");
                if (q.TurnInNpcTemplateId == 0) errors.Add($"{who}: an auto quest needs a TurnInNpcTemplateId (the hero accepts it with no NPC)");
                if (q.AutoOffer!.MinKills < 0 || q.AutoOffer.MinMinutes < 0) errors.Add($"{who}: AutoOffer.MinKills / MinMinutes cannot be negative");
                if (q.AutoOffer.NotAfterQuestId != 0 && !quests.ContainsKey(q.AutoOffer.NotAfterQuestId)) errors.Add($"{who}: AutoOffer.NotAfterQuestId {q.AutoOffer.NotAfterQuestId} missing");
            }
            else if (!npcs.TryGetValue(q.GiverNpcTemplateId, out var giver)) errors.Add($"{who}: giver {q.GiverNpcTemplateId} missing");
            else if (giver.Params.Kind is not (NpcKind.Civilian or NpcKind.Merchant)) errors.Add($"{who}: giver '{giver.Name}' is not a Civilian/Merchant");
            if (q.TurnInNpcTemplateId != 0)
            {
                if (!npcs.TryGetValue(q.TurnInNpcTemplateId, out var finisher)) errors.Add($"{who}: turn-in NPC {q.TurnInNpcTemplateId} missing");
                else if (finisher.Params.Kind is not (NpcKind.Civilian or NpcKind.Merchant or NpcKind.Guard)) errors.Add($"{who}: turn-in NPC '{finisher.Name}' is not a Civilian/Merchant/Guard");
            }
            foreach (var pre in PrerequisiteIds(q))
            {
                if (pre == q.Id) errors.Add($"{who}: requires itself");
                else if (!quests.ContainsKey(pre)) errors.Add($"{who}: prerequisite {pre} missing");
                else if (repeatableIds.Contains(pre)) errors.Add($"{who}: prerequisite {pre} is repeatable (re-accepting it would re-lock this quest)");
            }
            if (q.RewardItemTemplateId != 0 && !items.ContainsKey(q.RewardItemTemplateId)) errors.Add($"{who}: reward item {q.RewardItemTemplateId} missing");
            if (q.RewardItemTemplateId != 0 && q.RewardItemCount <= 0) errors.Add($"{who}: reward item without a count");
            if (q.RewardSkillTemplateId != 0 && skillCastIds != null)
            {
                if (!skillCastIds.Contains(q.RewardSkillTemplateId)) errors.Add($"{who}: reward skill {q.RewardSkillTemplateId} is not in skill_casts.json");
                else if (playerSkillCastIds != null && !playerSkillCastIds.Contains(q.RewardSkillTemplateId)) errors.Add($"{who}: reward skill {q.RewardSkillTemplateId} is not a player skill (auto-attack or monster skill)");
            }
            foreach (var kit in q.GrantItemTemplateIds ?? Array.Empty<int>())
                if (!items.ContainsKey(kit)) errors.Add($"{who}: kit item {kit} missing");
            if (q.ObjectiveKind == QuestObjectiveKind.None)
            {
                // No objective: ready the moment it is accepted, so it only makes sense when it finishes at ANOTHER NPC.
                if (q.ObjectiveTemplateId != 0) errors.Add($"{who}: a None quest has no objective, ObjectiveTemplateId must be 0 (is {q.ObjectiveTemplateId})");
                if (q.ObjectiveCount != 0) errors.Add($"{who}: a None quest has no objective, ObjectiveCount must be 0 (is {q.ObjectiveCount})");
                if (q.TurnInNpcTemplateId == 0) errors.Add($"{who}: a None quest needs a TurnInNpcTemplateId (it would be accepted and handed in at the same NPC at once)");
                else if (q.TurnInNpcTemplateId == q.GiverNpcTemplateId) errors.Add($"{who}: a None quest must finish at a different NPC than its giver (turn-in NPC {q.TurnInNpcTemplateId} is the giver)");
            }
            else if (q.ObjectiveCount <= 0) errors.Add($"{who}: ObjectiveCount {q.ObjectiveCount}");
            // What the objective id must resolve to comes from QuestObjectiveKind.TargetTable() (the one shared definition);
            // the kind-specific extras (target NPC kind, recipe result, trigger sub-type, track group size) follow the existence check.
            var kind = q.ObjectiveKind;
            var objId = q.ObjectiveTemplateId;
            if (kind.ZeroMeansAny() && objId == 0) continue;
            switch (kind.TargetTable())
            {
                case QuestObjectiveTable.Npc:
                    if (!npcs.TryGetValue(objId, out var target)) errors.Add($"{who}: {kind.ToString().ToLowerInvariant()} target {objId} missing");
                    else if (kind == QuestObjectiveKind.Kill && target.Params.Kind != NpcKind.Monster) errors.Add($"{who}: kill target '{target.Name}' is not a Monster");
                    else if (kind == QuestObjectiveKind.Talk && target.Params.Kind is not (NpcKind.Civilian or NpcKind.Merchant)) errors.Add($"{who}: talk target '{target.Name}' is not a Civilian/Merchant");
                    break;
                case QuestObjectiveTable.Resource:
                    if (!nodes.ContainsKey(objId)) errors.Add($"{who}: gather node {objId} missing");
                    break;
                case QuestObjectiveTable.Item:
                    if (!items.ContainsKey(objId)) errors.Add($"{who}: {kind} item {objId} missing");
                    // A named Craft result must be the result of some recipe. recipes.json is empty until player crafting
                    // ships, so the recipe check only applies once the config has any recipe at all (otherwise every Craft quest would fail it).
                    else if (kind == QuestObjectiveKind.Craft && c.Recipes.Count > 0 && c.Recipes.All(r => r.ResultItemTemplateId != objId)) errors.Add($"{who}: Craft item {objId} is not the result of any recipe");
                    break;
                case QuestObjectiveTable.Skill:
                    // A GLOBAL skill_casts.json id (never offset). Must be a player skill: auto-attacks never credit this kind.
                    if (skillCastIds != null)
                    {
                        if (!skillCastIds.Contains(objId)) errors.Add($"{who}: UseSkill skill {objId} is not in skill_casts.json");
                        else if (playerSkillCastIds != null && !playerSkillCastIds.Contains(objId)) errors.Add($"{who}: UseSkill skill {objId} is not a player skill (auto-attack or monster skill)");
                    }
                    break;
                case QuestObjectiveTable.Trigger:
                    if (!triggers.TryGetValue(objId, out var zone)) errors.Add($"{who}: {kind} trigger {objId} missing");
                    else if (zone.SubType is not (TriggerSubType.ZoneEnter or TriggerSubType.PointEnter)) errors.Add($"{who}: {kind} trigger {objId} '{zone.Name}' is a {zone.SubType} row, not a ZoneEnter/PointEnter one");
                    break;
                case QuestObjectiveTable.Group:
                    if (!discoverGroups.TryGetValue(objId, out var signs)) errors.Add($"{who}: no Discover trigger with GroupId {objId}");
                    else if (signs < q.ObjectiveCount) errors.Add($"{who}: needs {q.ObjectiveCount} signs but group {objId} has {signs}");
                    break;
            }
        }

        // Prerequisite graph must be acyclic
        var state = new Dictionary<int, int>(); // 1 = on the stack, 2 = done
        bool Cycle(int id)
        {
            if (state.TryGetValue(id, out var s)) return s == 1;
            state[id] = 1;
            if (quests.TryGetValue(id, out var q))
                foreach (var pre in PrerequisiteIds(q))
                    if (quests.ContainsKey(pre) && pre != id && Cycle(pre)) return true;
            state[id] = 2;
            return false;
        }
        foreach (var q in c.Quests)
            if (Cycle(q.Id)) { errors.Add($"Quest prerequisites contain a cycle through quest {q.Id}"); break; }

        return errors;
    }

    public static IEnumerable<int> PrerequisiteIds(QuestTemplate q)
    {
        if (q.RequiresQuestId != 0) yield return q.RequiresQuestId;
        foreach (var e in q.ExtraRequiresQuestIds ?? Array.Empty<int>()) yield return e;
    }

    /// <summary>Writes the eight location-owned config files (GameDataSync's file names) into <paramref name="outputDir"/>.</summary>
    // KEEP IN SYNC with tools/GameDataSync/Program.cs (same file names and ConfigJson options); see LocationSyncBuildTests.
    public static void Write(BuiltConfig c, string outputDir)
    {
        Directory.CreateDirectory(outputDir);
        File.WriteAllText(Path.Combine(outputDir, "items.json"), JsonSerializer.Serialize(c.Items, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "npcs.json"), JsonSerializer.Serialize(c.Npcs, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "equipment.json"), JsonSerializer.Serialize(c.Equipment, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "resourcenodes.json"), JsonSerializer.Serialize(c.ResourceNodes, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "recipes.json"), JsonSerializer.Serialize(c.Recipes, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "poispawners.json"), JsonSerializer.Serialize(c.PoiSpawners, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "quests.json"), JsonSerializer.Serialize(c.Quests, ConfigJson));
        File.WriteAllText(Path.Combine(outputDir, "triggers.json"), JsonSerializer.Serialize(c.Triggers, ConfigJson));
    }
}
