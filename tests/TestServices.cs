using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;

/// <summary>
/// The config directory every <see cref="TestServices.Build"/> loads: a copy of the shipped (Hearthfield) config plus the few
/// TEST-ONLY rows that content no longer carries but server mechanics still need a fixture for. Today that is the crafting
/// recipes (the shipped content has no Blacksmith and an empty recipes.json, yet BlacksmithJobBehavior still crafts
/// from <see cref="GameData.GetRecipes"/>). Built once per process into a temp dir; the extra rows use ids far outside the
/// shipped range and are looked up by the tests through <see cref="HearthData"/>-style names or the constants below.
/// </summary>
public static class TestConfig
{
    private static readonly object Gate = new();
    private static string _dir;

    /// <summary>Recipe template ids added on top of the shipped (empty) recipes table; result/cost mirror the old Iron Sword/Iron Helmet/Chainmail recipes.</summary>
    public const int RecipeIronSword = 9100001, RecipeIronHelmet = 9100002, RecipeChainmail = 9100003;

    /// <summary>
    /// PLAYER recipes (Ingredients set) used by CraftingTests, with synthetic station templates (the tests spawn NPCs of these templates).
    /// Basic: Wood Log x4 + Iron Ore x1 -> Wooden Shield at <see cref="StationTemplateId"/>. Helm: Iron Ore x4 + Coal x2 -> Iron Helmet at the same
    /// station, MinLevel 5. Anywhere: Wood Log x2 -> Rusty Dagger with no station. MerchantStation: Coal x1 -> Wood Log at <see cref="MerchantStationTemplateId"/>
    /// (a test Merchant, so the gossip menu has two rows).
    /// </summary>
    public const int RecipeBasic = 9100011, RecipeHelm = 9100012, RecipeAnywhere = 9100013, RecipeMerchantStation = 9100014;
    public const int StationTemplateId = 9200001, MerchantStationTemplateId = 9200002;

    private static readonly List<QuestTemplate[]> ActiveQuestOverlays = new();
    private static readonly List<TriggerTemplate[]> ActiveTriggerOverlays = new();
    private static readonly List<ItemTemplate[]> ActiveItemOverlays = new();

    private static readonly JsonSerializerOptions ReadOptions = new() { PropertyNameCaseInsensitive = true };
    private static readonly JsonSerializerOptions WriteOptions = new() { WriteIndented = true };

    /// <summary>One config table (<paramref name="file"/> in <paramref name="dir"/>) parsed the way GameData parses it; empty when the file holds null.</summary>
    internal static List<T> ReadList<T>(string dir, string file) => JsonSerializer.Deserialize<List<T>>(File.ReadAllText(Path.Combine(dir, file)), ReadOptions) ?? new();

    internal static string ToJson<T>(List<T> rows) => JsonSerializer.Serialize(rows, WriteOptions);

    /// <summary>
    /// (Re)loads GameData from the base config PLUS every <see cref="QuestDataOverlay"/> that is currently alive. Every
    /// <see cref="TestServices.Build"/> goes through here instead of a bare <c>GameData.Load</c>, so a test class that builds a
    /// bundle while another class's overlay is active (xunit runs classes in parallel against this one process-wide static)
    /// does not wipe the other class's synthetic quests out from under it.
    /// </summary>
    public static void Reload()
    {
        lock (Gate)
        {
            var baseDir = BaseConfigDir;
            if (ActiveQuestOverlays.Count == 0 && ActiveTriggerOverlays.Count == 0 && ActiveItemOverlays.Count == 0) { GameData.Load(baseDir); return; }

            var tmp = Path.Combine(Path.GetTempPath(), "webrpg_test_questoverlay_" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(tmp);
            try
            {
                foreach (var file in Directory.EnumerateFiles(baseDir, "*.json"))
                    File.Copy(file, Path.Combine(tmp, Path.GetFileName(file)), overwrite: true);
                var quests = ReadList<QuestTemplate>(baseDir, "quests.json");
                foreach (var overlay in ActiveQuestOverlays) quests.AddRange(overlay); // synthetic ids sit far outside the real range, so no collision
                File.WriteAllText(Path.Combine(tmp, "quests.json"), ToJson(quests));
                var triggers = ReadList<TriggerTemplate>(baseDir, "triggers.json");
                foreach (var overlay in ActiveTriggerOverlays) triggers.AddRange(overlay);
                File.WriteAllText(Path.Combine(tmp, "triggers.json"), ToJson(triggers));
                var items = ReadList<ItemTemplate>(baseDir, "items.json");
                foreach (var overlay in ActiveItemOverlays) items.AddRange(overlay);
                File.WriteAllText(Path.Combine(tmp, "items.json"), ToJson(items));
                GameData.Load(tmp);
            }
            finally { Directory.Delete(tmp, recursive: true); }
        }
    }

    internal static void AddQuestOverlay(QuestTemplate[] quests) { lock (Gate) { ActiveQuestOverlays.Add(quests); Reload(); } }
    internal static void RemoveQuestOverlay(QuestTemplate[] quests) { lock (Gate) { ActiveQuestOverlays.Remove(quests); Reload(); } }
    internal static void AddItemOverlay(ItemTemplate[] items) { lock (Gate) { ActiveItemOverlays.Add(items); Reload(); } }
    internal static void RemoveItemOverlay(ItemTemplate[] items) { lock (Gate) { ActiveItemOverlays.Remove(items); Reload(); } }
    internal static void AddTriggerOverlay(TriggerTemplate[] rows) { lock (Gate) { ActiveTriggerOverlays.Add(rows); Reload(); } }
    internal static void RemoveTriggerOverlay(TriggerTemplate[] rows) { lock (Gate) { ActiveTriggerOverlays.Remove(rows); Reload(); } }

    public static string BaseConfigDir
    {
        get
        {
            lock (Gate)
            {
                if (_dir != null) return _dir;
                var real = Path.Combine(AppContext.BaseDirectory, "Data", "config");
                var dir = Path.Combine(Path.GetTempPath(), "webrpg_test_baseconfig_" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                foreach (var file in Directory.EnumerateFiles(real, "*.json"))
                    File.Copy(file, Path.Combine(dir, Path.GetFileName(file)), overwrite: true);

                var items = ReadList<ItemTemplate>(real, "items.json");
                int ItemId(string name) => items.First(i => i.Name == name).TemplateId;
                var recipes = ReadList<RecipeTemplate>(real, "recipes.json");
                recipes.Add(new RecipeTemplate(RecipeIronSword, "Iron Sword", ItemId("Iron Sword"), OreCost: 3, CoalCost: 1, CraftMs: 3000));
                recipes.Add(new RecipeTemplate(RecipeIronHelmet, "Iron Helmet", ItemId("Iron Helmet"), OreCost: 4, CoalCost: 2, CraftMs: 4000));
                recipes.Add(new RecipeTemplate(RecipeChainmail, "Chainmail", ItemId("Chainmail"), OreCost: 5, CoalCost: 2, CraftMs: 5000));
                string Ing(string a, int an, string b = null, int bn = 0) => $"{ItemId(a)}:{an}" + (b == null ? "" : $",{ItemId(b)}:{bn}");
                recipes.Add(new RecipeTemplate(RecipeBasic, "Craft Shield", ItemId("Wooden Shield"), 0, 0, 0, Ingredients: Ing("Wood Log", 4, "Iron Ore", 1), StationNpcTemplateId: StationTemplateId));
                recipes.Add(new RecipeTemplate(RecipeHelm, "Craft Helmet", ItemId("Iron Helmet"), 0, 0, 0, Ingredients: Ing("Iron Ore", 4, "Coal", 2), StationNpcTemplateId: StationTemplateId, MinLevel: 5));
                recipes.Add(new RecipeTemplate(RecipeAnywhere, "Craft Dagger", ItemId("Rusty Dagger"), 0, 0, 0, Ingredients: Ing("Wood Log", 2)));
                recipes.Add(new RecipeTemplate(RecipeMerchantStation, "Craft Logs", ItemId("Wood Log"), 0, 0, 0, Ingredients: Ing("Coal", 1), StationNpcTemplateId: MerchantStationTemplateId));
                File.WriteAllText(Path.Combine(dir, "recipes.json"), TestConfig.ToJson(recipes));
                return _dir = dir;
            }
        }
    }
}

/// <summary>
/// Adds <paramref name="quests"/> to GameData's quests table ON TOP OF every real quest (not a replace) for the lifetime of
/// this instance, for tests that need a <see cref="QuestObjectiveKind"/> or prerequisite shape no shipped quest happens to
/// have. The overlay is registered with <see cref="TestConfig"/>, which re-applies every live overlay on each
/// <see cref="TestServices.Build"/> reload, so another test class building a bundle in parallel does not wipe it (the
/// construction order relative to Build no longer matters). Additive specifically so a concurrently-running unrelated test
/// that reads a real quest id still sees correct data. Disposing drops this overlay's quests again.
/// </summary>
public sealed class QuestDataOverlay : IDisposable
{
    private readonly QuestTemplate[] _quests;

    public QuestDataOverlay(params QuestTemplate[] quests)
    {
        _quests = quests;
        TestConfig.AddQuestOverlay(_quests);
    }

    public void Dispose() => TestConfig.RemoveQuestOverlay(_quests);
}

/// <summary>
/// The item-table twin of <see cref="QuestDataOverlay"/>: adds <paramref name="items"/> (synthetic ids far outside the real range) on top of the shipped items for the lifetime of this
/// instance, re-applied by every <see cref="TestServices.Build"/> reload. Process-wide like the quest overlay, so a class using it is in a non-parallel collection.
/// </summary>
public sealed class ItemDataOverlay : IDisposable
{
    private readonly ItemTemplate[] _items;

    public ItemDataOverlay(params ItemTemplate[] items)
    {
        _items = items;
        TestConfig.AddItemOverlay(_items);
    }

    public void Dispose() => TestConfig.RemoveItemOverlay(_items);
}

/// <summary>
/// A hand-turned wall clock for the UTC-day rules: installs itself as <see cref="WallClock.UtcNow"/> (the one clock seam) on construction and
/// puts the real clock back on <see cref="Dispose"/>. The process-wide static is why a class using it must be in the non-parallel
/// "GameData overlay tests" collection (nothing else may read the day meanwhile) and must dispose it.
/// </summary>
public sealed class TestClock : IDisposable
{
    public DateTimeOffset Now = new(2026, 10, 27, 12, 0, 0, TimeSpan.Zero);
    public int Day => QuestController.DayIndex(Now);

    public TestClock() => WallClock.UtcNow = () => Now;

    public void NextDay() => Now = Now.AddDays(1);

    /// <summary>Moves forward whole days until <paramref name="ok"/> holds for the new day index.</summary>
    public void AdvanceUntil(Func<int, bool> ok) { for (var i = 0; i < 40 && !ok(Day); i++) NextDay(); if (!ok(Day)) throw new InvalidOperationException("no day within 40 satisfied the condition"); }

    public void Dispose() => WallClock.Reset();
}

/// <summary>
/// The trigger-table twin of <see cref="QuestDataOverlay"/>: adds <paramref name="rows"/> (e.g. synthetic ZoneEnter/PointEnter Discovery Log places)
/// on top of the shipped triggers for the lifetime of this instance, re-applied by every <see cref="TestServices.Build"/> reload. Process-wide like
/// the quest overlay, so a class using it belongs to the "MapData tests" collection (not parallel with the content tests that count the shipped triggers).
/// </summary>
public sealed class TriggerDataOverlay : IDisposable
{
    private readonly TriggerTemplate[] _rows;

    public TriggerDataOverlay(params TriggerTemplate[] rows)
    {
        _rows = rows;
        TestConfig.AddTriggerOverlay(_rows);
    }

    public void Dispose() => TestConfig.RemoveTriggerOverlay(_rows);
}

/// <summary>
/// Name-based lookups into the real shipped (Hearthfield) config, so a test that wants "a stackable item", "a merchant"
/// or "the Oak Tree node" asks for it by its authored NAME instead of hard-coding a TemplateId that changes whenever the
/// content is rebuilt. Loads the real config on first use if nothing has loaded GameData yet (so it is safe in a static
/// initializer, before <see cref="TestServices.Build"/>). A missing name throws with the name, which is the loud failure
/// wanted when the content is renamed.
/// </summary>
public static class HearthData
{
    private static readonly string RealDir = Path.Combine(AppContext.BaseDirectory, "Data", "config");

    // Parsed straight from the shipped json (cached), NOT read from GameData: GameData is a process-wide static that other
    // tests overlay/reload, and a static initializer here can run at any moment relative to that.
    private static readonly Lazy<List<ItemTemplate>> _items = new(() => Read<ItemTemplate>("items.json"));
    private static readonly Lazy<List<NpcTemplate>> _npcs = new(() => Read<NpcTemplate>("npcs.json"));
    private static readonly Lazy<List<QuestTemplate>> _quests = new(() => Read<QuestTemplate>("quests.json"));
    private static readonly Lazy<List<ResourceNodeTemplate>> _nodes = new(() => Read<ResourceNodeTemplate>("resourcenodes.json"));

    private static readonly Lazy<List<PoiSpawnerTemplate>> _pois = new(() => Read<PoiSpawnerTemplate>("poispawners.json"));

    private static List<T> Read<T>(string file) => TestConfig.ReadList<T>(RealDir, file);

    public static IReadOnlyList<ItemTemplate> Items => _items.Value;
    public static IReadOnlyList<NpcTemplate> Npcs => _npcs.Value;
    public static IReadOnlyList<QuestTemplate> Quests => _quests.Value;
    public static IReadOnlyList<ResourceNodeTemplate> Nodes => _nodes.Value;
    public static IReadOnlyList<PoiSpawnerTemplate> Pois => _pois.Value;

    /// <summary>The shipped POI spawner row of <paramref name="kind"/> (lowest id first), optionally narrowed by <paramref name="where"/> (e.g. "a pack with a morale threshold"); throws naming the shape when the content no longer has it.</summary>
    public static PoiSpawnerTemplate Poi(PoiSpawnerKind kind, Func<PoiSpawnerTemplate, bool> where = null) =>
        Pois.OrderBy(p => p.Id).FirstOrDefault(p => p.Kind == kind && (where?.Invoke(p) ?? true))
        ?? throw new InvalidOperationException($"Hearthfield data has no {kind} POI row matching the requested shape");

    /// <summary>A monster template id for tests that just need "some ordinary monster" (the template of the first shipped Scatter row).</summary>
    public static int AnyMonsterId => Poi(PoiSpawnerKind.Scatter).TemplateId;

    public static ItemTemplate Item(string name) => Items.FirstOrDefault(i => i.Name == name)
        ?? throw new InvalidOperationException($"Hearthfield data has no item named '{name}'");

    public static NpcTemplate Npc(string name) => Npcs.FirstOrDefault(n => n.Name == name)
        ?? throw new InvalidOperationException($"Hearthfield data has no NPC named '{name}'");

    /// <summary>First shipped quest matching <paramref name="where"/> (lowest id first); throws naming <paramref name="what"/> when the content no longer has that shape.</summary>
    public static QuestTemplate Quest(Func<QuestTemplate, bool> where, string what) => Quests.OrderBy(q => q.Id).FirstOrDefault(where)
        ?? throw new InvalidOperationException($"Hearthfield data has no quest shaped like: {what}");

    /// <summary>The shipped quest that directly follows <paramref name="quest"/> (RequiresQuestId == quest.Id) from the same giver, or null.</summary>
    public static QuestTemplate SequelOf(QuestTemplate quest) =>
        Quests.OrderBy(q => q.Id).FirstOrDefault(q => q.RequiresQuestId == quest.Id && q.GiverNpcTemplateId == quest.GiverNpcTemplateId);

    /// <summary>The quest-mechanism fixture: a root Kill quest and its same-giver sequel, both handed in at the giver (<see cref="QuestTemplate.TurnInNpcTemplateId"/> 0), so a test can accept and turn in both at one NPC, and the giver's only entry quest (every other quest it gives has a prerequisite), so no unrelated offer shadows the giver's "!" / "?" indicator. Located by shape: a content rebuild that reorders the chain, moves the finishers or gives the giver more quests must not silently change what the mechanism tests drive. A test must still raise its player to <see cref="QuestTemplate.MinLevel"/> (every shipped quest has one) and complete the prerequisites (<see cref="CompletePrerequisites"/>).</summary>
    public static QuestTemplate KillChainRoot() => Quest(
        q => q.Repeat == QuestRepeat.None && q.ObjectiveKind == QuestObjectiveKind.Kill && q.TurnInNpcTemplateId == 0
            && SequelOf(q) is { ObjectiveKind: QuestObjectiveKind.Kill, TurnInNpcTemplateId: 0 }
            && !Quests.Any(o => o.Id != q.Id && o.GiverNpcTemplateId == q.GiverNpcTemplateId && !ConfigBuilder.PrerequisiteIds(o).Any()),
        "Kill quest handed in at its giver, with a same-giver Kill sequel handed in at the giver too, and no other prerequisite-free quest from that giver");

    /// <summary>Marks every prerequisite of <paramref name="quest"/> (RequiresQuestId and ExtraRequiresQuestIds) Completed on <paramref name="player"/>, except the ids in <paramref name="except"/>: lets a test start from the middle of the shipped chain. Does not touch the level: a quest's MinLevel is a separate gate.</summary>
    public static void CompletePrerequisites(PlayerActor player, QuestTemplate quest, params int[] except)
    {
        foreach (var id in ConfigBuilder.PrerequisiteIds(quest).Where(id => !except.Contains(id)))
            player.Quests[id] = new QuestProgress { State = QuestState.Completed };
    }

    /// <summary>A shipped quest-giver-free NPC of the given kind: an NPC no shipped quest is offered by AND none is handed in to (a separate <see cref="QuestTemplate.TurnInNpcTemplateId"/> finisher counts too), so a test can hang its own synthetic quests on it with no real quest leaking into the result.</summary>
    /// <param name="slot">Which questless civilian (0-based). Test classes run in parallel and overlay quests are process-wide, so each class that hangs synthetic quests on such an NPC takes its own slot.</param>
    public static NpcTemplate NpcWithoutQuests(int slot = 0, NpcKind kind = NpcKind.Civilian) => Npcs.OrderBy(n => n.TemplateId)
            .Where(n => n.Params.Kind == kind && !Quests.Any(q => q.GiverNpcTemplateId == n.TemplateId || q.TurnInNpcTemplateId == n.TemplateId))
            .Skip(slot).FirstOrDefault()
        ?? throw new InvalidOperationException($"Hearthfield data has no {kind} without quests (slot {slot})");
}

/// <summary>Everything a test needs to drive the Services layer end-to-end, wired the same way as server/src/Program.cs.</summary>
public class TestServiceBundle : IDisposable
{
    public CharacterService Characters { get; init; }
    public MovementService Movement { get; init; }
    public MovementController MovementCtl { get; init; }
    public CombatService Combat { get; init; }
    public SkillsController SkillCtl { get; init; }
    public SkillService Skills { get; init; }
    public ApproachController Approach { get; init; }
    public SkillshotController Skillshots { get; init; }
    public BuffTickController BuffTicks { get; init; }
    public ManaRegenController ManaRegen { get; init; }
    public HealthRegenController HealthRegen { get; init; }
    public AutoQuestOfferSweep AutoQuestSweep { get; init; }
    public EffectsController Effects { get; init; }
    public BattleContext BattleCtx { get; init; }
    public InventoryService Inventory { get; init; }
    public InventoryController InventoryCtl { get; init; }
    public ItemUseController ItemUse { get; init; }
    public LootService Loot { get; init; }
    public LootController LootCtl { get; init; }
    public MerchantService Merchant { get; init; }
    public CraftingController CraftingCtl { get; init; }
    public CraftingService Crafting { get; init; }
    public QuestController Quests { get; init; }
    public ProgressionController Progression { get; init; }
    public QuestService QuestSvc { get; init; }
    public NpcInteractionController Interactions { get; init; }
    public NpcInteractionService InteractionSvc { get; init; }
    public ResourceNodeController Resources { get; init; }
    public GatherController GatherCtl { get; init; }
    public GatherService Gather { get; init; }
    public ChatController ChatCtl { get; init; }
    public ChatService Chat { get; init; }
    public GameLoop Loop { get; init; }
    public SpatialGridController Grid { get; init; }
    public EntityRegistry Entities { get; init; }
    public NpcController Npcs { get; init; }
    public NpcBehaviorController NpcBehaviors { get; init; }
    public AggroController Aggro { get; init; }
    public FlagController Flag { get; init; }
    public PoiSpawnerController Pois { get; init; }
    public TriggerController Triggers { get; init; }
    public HazardController Hazards { get; init; }
    public InteractableController Interactables { get; init; }
    public InteractMovementController Interact { get; init; }
    public AutoBattleController AutoBattle { get; init; }
    public AutoBattleService AutoBattleSvc { get; init; }
    public PlayerController PlayerCtl { get; init; }
    public PlayerService Players { get; init; }
    public ConnectionManager Connections { get; init; }
    public GameEventBus Events { get; init; }
    public IServiceProvider Provider { get; init; }
    public LevelController Levels { get; init; }
    public SkillBookController SkillBook { get; init; }

    public void Dispose() => Loop.Dispose();
}

/// <summary>
/// Wires up the object graph the Services layer needs (mirrors server/src/Program.cs): Gameplay/Controllers
/// publish to GameEventBus directly (fire-and-forget, never awaited, so they stay synchronous).
/// EntityRegistry is the sole owner of live entity storage/creation and only depends on the spatial
/// grid, so PlayerController/NpcController/SkillsController can all take it directly with no
/// constructor cycle to break. GameLoop is built in test/manual mode (GameLoop.CreateManual) — Enqueue
/// runs its action inline instead of deferring to a real background tick thread, and Loop.AdvanceTicks(n)
/// steps time forward deterministically for anything genuinely scheduled at a future tick.
/// </summary>
public static class TestServices
{
    public static SpatialGridController MakeGrid(GameEventBus events = null) =>
        new SpatialGridController(new SpatialGridOptions { CellSize = 200, ViewRadiusCells = 3 }, events ?? new GameEventBus());

    /// <summary>
    /// <paramref name="realTimeLoop"/>: build a production-mode <see cref="GameLoop"/> (real background
    /// tick thread, started immediately) instead of the default manual/inline mode — for tests that
    /// specifically want to exercise concurrent enqueueing from multiple threads against the tick loop.
    /// </summary>
    public static TestServiceBundle Build(double movementSpeed = 100, SpatialGridController grid = null, IServiceProvider provider = null, bool realTimeLoop = false, LootConfig lootConfig = null, CombatConfig combatConfig = null, WorldConfig worldConfig = null, SkillConfig skillConfig = null, BuffTickConfig buffTickConfig = null, ManaRegenConfig manaRegenConfig = null, ChatConfig chatConfig = null, LevelingConfig levelingConfig = null, AutoBattleConfig autoBattleConfig = null, OrphanConfig orphanConfig = null, HealthRegenConfig healthRegenConfig = null, CorpseConfig corpseConfig = null)
    {
        TestConfig.Reload();
        var configDir = TestConfig.BaseConfigDir;

        if (provider == null)
        {
            var services = new ServiceCollection();
            services.AddDbContext<GameDbContext>(o => o.UseInMemoryDatabase(Guid.NewGuid().ToString()));
            provider = services.BuildServiceProvider();
        }

        grid ??= MakeGrid();
        var loop = realTimeLoop ? new GameLoop(new TickClock(33), new TickScheduler()) : GameLoop.CreateManual();
        if (realTimeLoop) loop.StartAsync(System.Threading.CancellationToken.None).GetAwaiter().GetResult();
        var scheduler = loop.Scheduler;
        var clock = loop.Clock;
        var scopeFactory = provider.GetRequiredService<IServiceScopeFactory>();
        var events = new GameEventBus();

        worldConfig ??= new WorldConfig();
        var collision = new MapCollisionService();
        var pathfinding = new PathfindingService();
        var battleContext = new BattleContext();
        var movementCtl = new MovementController(scheduler, clock, events, collision, pathfinding, grid, battleContext);
        // The sole owner of Battle mutation (see its own doc comment) — built right after MovementController
        // since it depends on that (for Root/Fear's movement side effect) and everything below depends on it.
        var effects = new EffectsController(events, battleContext, movementCtl);
        var projectiles = new ProjectileController(scheduler, clock, events, movementCtl, effects);
        // Same skills.json this repo's real Program.cs loads at startup — mirrors production wiring so
        // SkillsController tests exercise the actual authored heroic_strike/execute/etc. content, not a
        // parallel synthetic copy. Guarded (not every caller needs it, and it may not exist yet in a build
        // that predates the Sheet -> GameDataSync round-trip) rather than a hard dependency every existing
        // non-skill test would otherwise take on unconditionally.
        var skillsPath = System.IO.Path.Combine(configDir, "skills.json");
        if (System.IO.File.Exists(skillsPath))
            BattleSystemDeserializer.LoadIntoContext(battleContext, System.IO.File.ReadAllText(skillsPath), buffsJson: "[]");
        var combatCtl = new CombatController(events, projectiles, movementCtl, effects, battleContext);
        var entities = new EntityRegistry(grid);

        combatConfig ??= new CombatConfig();
        // EnforceLearnedSkills off: the cast/auto-battle suites cast level-gated skills at level 1 (SkillBookTests turns it on).
        skillConfig ??= new SkillConfig { EnforceLearnedSkills = false };
        // Shared "approach into range, then act" mechanics — see ApproachController's own doc comment. Built once
        // and threaded into both of its callers below, mirroring Program.cs's own registration order
        // (ApproachController before the controllers that depend on it).
        var approachLoop = new ApproachController(scheduler, clock, movementCtl);
        var skillshotCtl = new SkillshotController(scheduler, clock, grid, events);
        // Regular attacks are a real skill cast now (CastShape.AutoAttack) — SkillsController needs
        // CombatController/CombatConfig for that cast's own dynamic range/timing and hit-application math
        // (see CombatController.ResolveAttackProfile/ResolveSwingTiming/ResolveAndApplyAutoAttackHit).
        var skillCtl = new SkillsController(entities, scheduler, clock, events, collision, movementCtl, approachLoop, skillshotCtl, projectiles, grid, battleContext, effects, skillConfig, combatCtl, combatConfig);
        var buffTickCtl = new BuffTickController(scheduler, clock, entities, events, effects, buffTickConfig ?? new BuffTickConfig(), movementCtl);
        var manaRegenCtl = new ManaRegenController(scheduler, clock, entities, events, manaRegenConfig ?? new ManaRegenConfig());
        // Like ManaRegen it is not started here (a test calls HealthRegen.Start()), but it subscribes to ActorDamaged from construction on, so LastCombatTick is always stamped.
        var healthRegenCtl = new HealthRegenController(scheduler, clock, entities, events, healthRegenConfig ?? new HealthRegenConfig());
        var interactMovement = new InteractMovementController(entities, scheduler, clock, approachLoop, events);
        var inventoryCtl = new InventoryController(events);
        var itemUseCtl = new ItemUseController(events, inventoryCtl, clock);
        var lootCtl = new LootController(entities, scheduler, clock, inventoryCtl, lootConfig ?? new LootConfig(), events, interactMovement);
        var resourcesCtl = new ResourceNodeController(entities, scheduler, clock, lootCtl, events, NullLogger<ResourceNodeController>.Instance);
        var gatherCtl = new GatherController(interactMovement, resourcesCtl, inventoryCtl, events);
        var merchantCtl = new MerchantController(events, inventoryCtl, interactMovement);
        var craftingCtl = new CraftingController(events, inventoryCtl, interactMovement);
        var levelsCtl = new LevelController(levelingConfig ?? new LevelingConfig(), events);
        var skillBookCtl = new SkillBookController(events);
        var questCtl = new QuestController(events, inventoryCtl, interactMovement, levelsCtl, grid, skillBookCtl);
        var autoQuestSweep = new AutoQuestOfferSweep(scheduler, clock, entities, questCtl, new AutoQuestConfig()); // like ManaRegen, not started here: a test calls AutoQuestSweep.Start()
        var progressionCtl = new ProgressionController(events, levelsCtl);
        var interactionsCtl = new NpcInteractionController(events, interactMovement);
        var chatCtl = new ChatController(events, clock, chatConfig ?? new ChatConfig());
        var aggroCtl = new AggroController(entities, grid, events);
        var flagCtl = new FlagController(events, scheduler, clock, new FlagConfig());
        var npcBehaviors = new NpcBehaviorController(entities, scheduler, clock, combatCtl, movementCtl, interactMovement, grid, combatConfig, resourcesCtl, lootCtl, merchantCtl, events, skillCtl, aggroCtl);
        var npcs = new NpcController(grid, scheduler, clock, entities, lootCtl, npcBehaviors, events, NullLogger<NpcController>.Instance, levelsCtl, effects, movementCtl, corpseConfig ?? new CorpseConfig());
        var pois = new PoiSpawnerController(entities, npcs, scheduler, clock, effects, aggroCtl, events, NullLogger<PoiSpawnerController>.Instance);
        var triggers = new TriggerController(scheduler, clock, entities, events);
        var hazards = new HazardController(scheduler, clock, entities, events, movementCtl, effects, npcs);
        var interactables = new InteractableController(entities, interactMovement, hazards, events, NullLogger<InteractableController>.Instance);
        var autoBattleCtl = new AutoBattleController(entities, scheduler, clock, events, skillCtl, aggroCtl, interactMovement, autoBattleConfig ?? new AutoBattleConfig(), NullLogger<AutoBattleController>.Instance);
        var playerController = new PlayerController(entities, movementCtl, events, grid, skillCtl, interactMovement, autoBattleCtl, scheduler, clock, orphanConfig ?? new OrphanConfig(), effects);
        // The bundle's worldConfig goes through unchanged: a test that hosts characters on a synthetic map makes it the
        // default map (new WorldConfig { DefaultMapId = ... }), so the production "reset a character saved off the default
        // map" rule never fires for it.
        var players = new PlayerService(scopeFactory, events, NullLogger<PlayerService>.Instance, levelingConfig ?? new LevelingConfig(), entities, worldConfig);
        var connections = new ConnectionManager(grid, closeTimeout: TimeSpan.FromMilliseconds(100)); // routing only: tests give it fake sockets (ConnectionManagerTests.RecordingWebSocket)

        return new TestServiceBundle
        {
            Characters = new CharacterService(scopeFactory, playerController, players, loop, entities, connections, movementSpeed: movementSpeed),
            Connections = connections,
            Movement = new MovementService(entities, movementCtl, loop, NullLogger<MovementService>.Instance),
            MovementCtl = movementCtl,
            Combat = new CombatService(entities, combatCtl, skillCtl, loop),
            Levels = levelsCtl,
            SkillBook = skillBookCtl,
            SkillCtl = skillCtl,
            Skills = new SkillService(skillCtl, entities, loop),
            Approach = approachLoop,
            Skillshots = skillshotCtl,
            BuffTicks = buffTickCtl,
            Effects = effects,
            ManaRegen = manaRegenCtl,
            HealthRegen = healthRegenCtl,
            AutoQuestSweep = autoQuestSweep,
            BattleCtx = battleContext,
            Inventory = new InventoryService(inventoryCtl, itemUseCtl, entities, loop),
            ItemUse = itemUseCtl,
            InventoryCtl = inventoryCtl,
            Loot = new LootService(lootCtl, entities, loop),
            LootCtl = lootCtl,
            Merchant = new MerchantService(merchantCtl, entities, loop),
            CraftingCtl = craftingCtl,
            Crafting = new CraftingService(craftingCtl, entities, loop),
            Quests = questCtl,
            Progression = progressionCtl,
            QuestSvc = new QuestService(questCtl, entities, loop),
            Interactions = interactionsCtl,
            InteractionSvc = new NpcInteractionService(interactionsCtl, entities, loop),
            Resources = resourcesCtl,
            GatherCtl = gatherCtl,
            Gather = new GatherService(gatherCtl, entities, loop),
            ChatCtl = chatCtl,
            Chat = new ChatService(chatCtl, entities, loop),
            Loop = loop,
            Grid = grid,
            Entities = entities,
            Npcs = npcs,
            NpcBehaviors = npcBehaviors,
            Aggro = aggroCtl,
            Flag = flagCtl,
            Pois = pois,
            Triggers = triggers,
            Hazards = hazards,
            Interactables = interactables,
            Interact = interactMovement,
            AutoBattle = autoBattleCtl,
            AutoBattleSvc = new AutoBattleService(autoBattleCtl, entities, loop),
            PlayerCtl = playerController,
            Players = players,
            Events = events,
            Provider = provider
        };
    }
}
