using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

/// <summary>
/// Entry point for every config table authored in the "WebrpgConfig" Google Sheet (Items/Npcs/NpcLoot/
/// Equipment tabs) and synced to <c>Data/config/*.json</c> by the standalone GameDataSync tool
/// (<c>tools/GameDataSync</c>). <see cref="Load"/> must run once at startup before anything reads a
/// template — <see cref="Program"/> calls it before any spawn routine. Static, the same
/// access pattern the old hardcoded <c>ItemCatalog</c> used, rather than a DI singleton: there's nothing
/// to inject except a file path resolved once at startup.
/// </summary>
public static class GameData
{
    private static Dictionary<int, ItemTemplate> _items = new();
    private static Dictionary<int, NpcTemplate> _npcs = new();
    private static Dictionary<int, EquipmentTemplate> _equipment = new();
    private static Dictionary<int, ResourceNodeTemplate> _resourceNodes = new();
    private static Dictionary<int, RecipeTemplate> _recipes = new();
    private static Dictionary<int, PoiSpawnerTemplate> _poiSpawners = new();
    private static Dictionary<int, QuestTemplate> _quests = new();
    private static Dictionary<int, TriggerTemplate> _triggers = new();
    private static Dictionary<int, SkillCastTemplate> _skillCasts = new();
    private static Dictionary<string, SkillCastTemplate> _skillCastsBySkillId = new();

    public static void Load(string configDir)
    {
        var options = new JsonSerializerOptions { PropertyNameCaseInsensitive = true };
        var items = JsonSerializer.Deserialize<List<ItemTemplate>>(File.ReadAllText(Path.Combine(configDir, "items.json")), options) ?? new();
        var npcs = JsonSerializer.Deserialize<List<NpcTemplate>>(File.ReadAllText(Path.Combine(configDir, "npcs.json")), options) ?? new();
        var equipment = JsonSerializer.Deserialize<List<EquipmentTemplate>>(File.ReadAllText(Path.Combine(configDir, "equipment.json")), options) ?? new();
        var resourceNodes = JsonSerializer.Deserialize<List<ResourceNodeTemplate>>(File.ReadAllText(Path.Combine(configDir, "resourcenodes.json")), options) ?? new();
        var recipes = JsonSerializer.Deserialize<List<RecipeTemplate>>(File.ReadAllText(Path.Combine(configDir, "recipes.json")), options) ?? new();
        var poiSpawners = JsonSerializer.Deserialize<List<PoiSpawnerTemplate>>(File.ReadAllText(Path.Combine(configDir, "poispawners.json")), options) ?? new();
        var quests = JsonSerializer.Deserialize<List<QuestTemplate>>(File.ReadAllText(Path.Combine(configDir, "quests.json")), options) ?? new();
        var triggers = JsonSerializer.Deserialize<List<TriggerTemplate>>(File.ReadAllText(Path.Combine(configDir, "triggers.json")), options) ?? new();
        var skillCasts = JsonSerializer.Deserialize<List<SkillCastTemplate>>(File.ReadAllText(Path.Combine(configDir, "skill_casts.json")), options) ?? new();
        _items = items.ToDictionary(i => i.TemplateId);
        _npcs = npcs.ToDictionary(n => n.TemplateId);
        _equipment = equipment.ToDictionary(e => e.TemplateId);
        _resourceNodes = resourceNodes.ToDictionary(r => r.TemplateId);
        _recipes = recipes.ToDictionary(r => r.TemplateId);
        _poiSpawners = poiSpawners.ToDictionary(p => p.Id);
        _quests = quests.ToDictionary(q => q.Id);
        _triggers = triggers.ToDictionary(t => t.TemplateId);
        _skillCasts = skillCasts.ToDictionary(s => s.TemplateId);
        _skillCastsBySkillId = skillCasts.ToDictionary(s => s.SkillId);
    }

    public static ItemTemplate GetItem(int templateId) => _items.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>All known items — a Merchant NPC enumerates these at spawn to seed its <see cref="NpcActor.ItemStock"/> from each one's <see cref="ItemTemplate.MerchantStock"/>, rather than looking one up at a time.</summary>
    public static IReadOnlyCollection<ItemTemplate> GetItems() => _items.Values;
    public static NpcTemplate GetNpc(int templateId) => _npcs.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>All known NPC templates — <see cref="NpcController.SpawnFlavorNpcs"/> enumerates these to place every template, rather than looking one up at a time.</summary>
    public static IReadOnlyCollection<NpcTemplate> GetNpcs() => _npcs.Values;
    public static EquipmentTemplate GetEquipment(int templateId) => _equipment.TryGetValue(templateId, out var t) ? t : null;
    public static ResourceNodeTemplate GetResourceNode(int templateId) => _resourceNodes.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>All known resource node templates — ResourceNodeController.SpawnFlavorNodes enumerates these to place every template with a zone and population, rather than looking one up at a time.</summary>
    public static IReadOnlyCollection<ResourceNodeTemplate> GetResourceNodes() => _resourceNodes.Values;

    /// <summary>All craftable recipes — a Blacksmith enumerates these to find one it can currently afford, rather than looking up a single one by id.</summary>
    public static IReadOnlyCollection<RecipeTemplate> GetRecipes() => _recipes.Values;

    public static RecipeTemplate GetRecipe(int templateId) => _recipes.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>All authored POI camps — PoiSpawnerController.SpawnPointsOfInterest enumerates these to build the map's corner camps, rather than hardcoding which zone gets which mechanic.</summary>
    public static IReadOnlyCollection<PoiSpawnerTemplate> GetPoiSpawners() => _poiSpawners.Values;

    public static QuestTemplate GetQuest(int id) => _quests.TryGetValue(id, out var t) ? t : null;

    /// <summary>All authored quests — QuestController/PacketFactory filter these by giver NPC/player progress rather than looking one up at a time.</summary>
    public static IReadOnlyCollection<QuestTemplate> GetQuests() => _quests.Values;

    /// <summary>Single row lookup — HazardController/InteractableController/QuestController resolve a row referenced by id (e.g. a ToggleHazard row's <c>Value</c>, an event's TriggerId) rather than scanning <see cref="GetTriggers"/>.</summary>
    public static TriggerTemplate GetTrigger(int templateId) => _triggers.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>Every row from the consolidated Triggers tab (former HazardZones/WindZones/Triggers/Fixtures/Machinery/TrackSigns) — TriggerController sweeps every swept row each tick rather than looking one up at a time; see <see cref="TriggerTemplate"/>/<see cref="TriggerSubType"/> for how <see cref="TriggerType"/>/<see cref="TriggerSubType"/> disambiguate what each row means.</summary>
    public static IReadOnlyCollection<TriggerTemplate> GetTriggers() => _triggers.Values;

    /// <summary>Wire-protocol lookup — <see cref="SkillsController"/> resolves a cast against the network's int <c>skillId</c> (really this table's <see cref="SkillCastTemplate.TemplateId"/>) first, same numeric-key convention every other GameData table uses.</summary>
    public static SkillCastTemplate GetSkillCast(int templateId) => _skillCasts.TryGetValue(templateId, out var t) ? t : null;

    /// <summary>
    /// Engine-join lookup — <see cref="SkillCastTemplate.SkillId"/> is the string key <see cref="BattleContext.GetSkill"/>
    /// itself uses, so <see cref="SkillsController"/> needs this secondary index (keyed differently from every
    /// other GameData table, all of which key by a numeric TemplateId) once it already has a cast profile via
    /// <see cref="GetSkillCast(int)"/> and wants the matching engine <c>Skill</c> definition.
    /// </summary>
    public static SkillCastTemplate GetSkillCastBySkillId(string skillId) => _skillCastsBySkillId.TryGetValue(skillId, out var t) ? t : null;

    /// <summary>All authored skill cast profiles — mirrors <see cref="GetItems"/>'s "enumerate rather than look up one at a time" role, e.g. for a future "send the player their known skill list" packet.</summary>
    public static IReadOnlyCollection<SkillCastTemplate> GetSkillCasts() => _skillCasts.Values;
}
