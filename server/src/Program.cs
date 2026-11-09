using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using System.Text;

var builder = WebApplication.CreateBuilder(args);
// `dotnet user-secrets` (the Telegram bot token, see TelegramOptions) is loaded whatever the environment is: `dotnet run` here starts in Production,
// where the framework would skip it. Environment variables and the command line are added again after it so they still win.
builder.Configuration.AddUserSecrets(System.Reflection.Assembly.GetExecutingAssembly(), optional: true);
builder.Configuration.AddEnvironmentVariables();
builder.Configuration.AddCommandLine(args);
// Listen on every interface (LAN + localhost), not just loopback. WEBRPG_URLS overrides the address so a second checkout's
// server can run next to one already holding :5000. UseUrls in code beats ASPNETCORE_URLS / --urls, so the command-line
// "urls" setting is read here too: `-- --urls "http://0.0.0.0:5000;https://0.0.0.0:5443"` plus
// `--Kestrel:Certificates:Default:Path=... --Kestrel:Certificates:Default:Password=...` serves a phone's https page (the `server-https`
// launch configuration, clientGodot/docs/web-build.md).
builder.WebHost.UseUrls(Environment.GetEnvironmentVariable("WEBRPG_URLS") ?? builder.Configuration["urls"] ?? "http://0.0.0.0:5000");
builder.Services.AddControllers();
builder.Services.AddDbContext<GameDbContext>(options => options.UseNpgsql(builder.Configuration.GetConnectionString("DefaultConnection")));
var jwtSecret = JwtService.ReadSecret(builder.Configuration, builder.Environment); // refuses to start outside Development with a missing, short or placeholder key
builder.Services.AddSingleton<JwtService>(new JwtService(jwtSecret));
builder.Services.AddHttpClient(); // AuthController.Itch's server-to-server call to api.itch.io/profile

builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.MapInboundClaims = false; // keep "sub" claim name as-is
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = false,
            ValidateAudience = false,
            ValidateIssuerSigningKey = true,
            IssuerSigningKey = new SymmetricSecurityKey(Encoding.ASCII.GetBytes(jwtSecret)),
            ValidateLifetime = false,       // accessToken never expires
            RequireExpirationTime = false
        };
    });
builder.Services.AddAuthorization();
builder.Services.AddSingleton<SessionStore>();
builder.Services.AddSingleton(new TickClock(tickLengthMs: 33)); // ~30Hz
builder.Services.AddSingleton<TickScheduler>();
builder.Services.AddSingleton<GameLoop>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<GameLoop>());
builder.Services.AddSingleton<SpatialGridOptions>(_ =>
{
    var opts = new SpatialGridOptions();
    builder.Configuration.GetSection("SpatialGrid").Bind(opts);
    return opts;
});
builder.Services.AddSingleton<SpatialGridController>();
builder.Services.AddSingleton<ConnectionManager>();
builder.Services.AddSingleton<GameEventBus>();
builder.Services.AddSingleton<CombatConfig>();
builder.Services.AddSingleton<LevelingConfig>();
// Player XP/level-up policy — depends only on LevelingConfig/GameEventBus above, so registered early,
// before NpcController/PlayerService/QuestController below, which all take it as a constructor dependency
// (kill XP, load/persist a returning character's level, and quest RewardExp respectively).
builder.Services.AddSingleton<LevelController>();
// Instance-scoped registry of Skill/Buff definitions from the ported BattleSystem engine — one shared
// instance for the whole server, same lifetime as CombatConfig, so every actor's combat resolution uses
// the same definitions. Empty for now (regular attack builds its DamageEffect inline, no registered
// skills yet) — this is where future skill/buff content gets registered via BattleSystemDeserializer.
builder.Services.AddSingleton<BattleContext>();
builder.Services.AddSingleton<WorldConfig>();
builder.Services.AddSingleton<MapCollisionService>();
builder.Services.AddSingleton<PathfindingService>();
builder.Services.AddSingleton<MovementController>();
// The sole place a live actor's Battle gets mutated by combat (see its own doc comment) — depends on
// MovementController (for Root/Fear's movement side effect dispatch), never the reverse, so registered
// right after it and before every controller below that resolves/applies a BattleSystem effect.
builder.Services.AddSingleton<EffectsController>();
// Ranged auto-attacks' in-flight shots — depends only on the scheduler/clock/bus/EffectsController above
// (not CombatController, which hands ranged hit-frames off to this), so there's no constructor cycle to break.
builder.Services.AddSingleton<ProjectileController>();
// Shared "approach into range, then act" mechanics — the mechanical core InteractMovementController/
// SkillsController both delegate their own approach phase to (see its own doc comment). Depends only on
// the scheduler/clock/movement/bus singletons above, so it's registered here, before its callers below.
builder.Services.AddSingleton<ApproachController>();
builder.Services.AddSingleton<CombatController>();
// Sole owner of live entity storage/creation — everything else that needs to look up or spawn a
// PlayerActor/NpcActor goes through this. Only depends on SpatialGridController, so no constructor
// cycle to break (PlayerController/NpcController depend on it, not the other way around).
builder.Services.AddSingleton<EntityRegistry>();
// Same "one active intent per actor id, approach-then-act" shape SkillsController (below) uses for every
// skill cast, generalized to any IGatherable target instead of combat semantics — GatherController
// (players gathering resource nodes today) is the first caller, a future long NPC/world-object
// interaction could reuse it. Regular attacks no longer get their own bespoke version of this loop
// (the old AttackMovementController) — they're a real skill cast (CastShape.AutoAttack) now, sharing
// SkillsController's own approach-then-act loop below instead.
builder.Services.AddSingleton<InteractMovementController>();
builder.Services.AddSingleton<CorpseConfig>();
builder.Services.AddSingleton<NpcController>();
// Active-player policy: removal, and what losing a socket means for an actor (kept as an orphan while Auto-battle is on,
// timed out after OrphanConfig.MaxOrphanMs) — so it depends on the cast/interact/driver controllers it stops or asks to stop.
builder.Services.AddSingleton<OrphanConfig>();
builder.Services.AddSingleton<PlayerController>();
builder.Services.AddSingleton<PlayerService>();
builder.Services.AddSingleton<CharacterService>();
// Guest-account creation + the merge-or-switch claim decision (POST /api/auth/guest, and the
// GuestAccessToken/GuestSessionId side channel on Login/Register/Itch) — same DI/DbContext-scope shape
// as CharacterService just above, and depends on it directly to reuse ListCharactersAsync.
builder.Services.AddSingleton<GuestAccountService>();
// Telegram Mini App login (POST /api/auth/telegram): verifies Telegram's signed initData with the bot token from configuration (never a repo file) and
// finds/creates the account by Telegram user id. 30 requests a minute per IP.
builder.Services.AddSingleton(TelegramOptions.From(builder.Configuration));
builder.Services.AddSingleton<TelegramLoginService>();
// The Telegram bot service (Bot/): who the bot can write to and how (BotContactService), the secret-guarded /internal/bot API it reports to
// (BotInternalController behind BotSecretFilter; Bot:InternalSecret), and the engagement switches (Engagement:*). EngagementData is the designer's rules.json /
// names.json, read once here (Engagement:DataPath, or found upward from the content root in development); EngagementService is the part that needs the running
// game (who is online, the hero made by "create for me").
builder.Services.AddSingleton(BotOptions.From(builder.Configuration));
builder.Services.AddSingleton(EngagementOptions.From(builder.Configuration));
builder.Services.AddSingleton(sp => EngagementData.Load(sp.GetRequiredService<EngagementOptions>().DataPath, builder.Environment.ContentRootPath));
builder.Services.AddSingleton<BotContactService>();
builder.Services.AddSingleton<EngagementService>();
builder.Services.AddSingleton<BotSecretFilter>();
builder.Services.AddSingleton<MovementService>();
builder.Services.AddSingleton<CombatService>();
builder.Services.AddSingleton<SkillConfig>();
// A traveling skillshot's dumb mover + collision notifier (fireball/arcane_missiles) — depends only on the
// scheduler/clock/grid singletons above, not SkillsController (SkillsController hands impact/fizzle off to
// this via plain callbacks, avoiding a constructor cycle), so it's registered here, before its caller below —
// same "shared mechanic registered before its dependent" convention ApproachController's own comment above
// documents.
builder.Services.AddSingleton<SkillshotController>();
// Skill-cast lifecycle (approach/cast-bar/resolve) — same three-tier Config/Controller/Service DI shape as
// CombatConfig/CombatController/CombatService. Depends on the same BattleContext singleton regular-attack
// damage already resolves through (see the BattleContext registration above and the LoadIntoContext call
// below it must run after), and on EffectsController for actually resolving/applying a skill's effect tree.
builder.Services.AddSingleton<SkillsController>();
builder.Services.AddSingleton<SkillService>();
builder.Services.AddSingleton<BuffTickConfig>();
// Periodic sweep that actually drives buff ticking/duration-expiry for every live actor — EffectsController
// above only ever APPLIES a buff (ApplyResolvedEffect/ApplyEffectSingle); nothing previously called
// UnitModel.BuffDurationsStep/FireDueTicks for a live actor, so this is what makes a DoT actually tick and
// any buff actually expire. Same self-driving-sweep shape as TriggerController (registered further down),
// not an event subscriber, so — like that class — it needs no app.Services.GetRequiredService<T>() force-
// resolve here; TriggerController.Start()'s own call near the bottom of this file is where this class's
// own Start() is called instead, for the same "needs GameData/BattleContext already loaded" reason.
builder.Services.AddSingleton<BuffTickController>();
builder.Services.AddSingleton<ManaRegenConfig>();
// Passive mana regen for players — same self-driving-sweep shape as BuffTickController just above, but
// needs no BattleContext/GameData preconditions, so its own Start() call (near the bottom of this file,
// right after BuffTickController.Start()) can safely run without waiting on any of the loads below.
builder.Services.AddSingleton<ManaRegenController>();
// Passive out-of-combat HP regeneration — the same shared sweep (PlayerSweepController) as mana regen, plus a
// constructor-time ActorDamaged subscription that restarts the quiet spell; started next to ManaRegenController.Start().
builder.Services.AddSingleton<HealthRegenConfig>();
builder.Services.AddSingleton<HealthRegenController>();
builder.Services.AddSingleton<FlagConfig>();
// PvP Flag/PK mechanic — reacts to ActorDamaged the same event-subscriber shape PlayerController/
// NpcController already use for their own death handling, so it just needs constructing (its constructor
// subscribes) — no Start()/preconditions to run, unlike BuffTickController/ManaRegenController above.
builder.Services.AddSingleton<FlagController>();
builder.Services.AddSingleton<InventoryController>();
builder.Services.AddSingleton<ItemUseController>();
builder.Services.AddSingleton<InventoryService>();
builder.Services.AddSingleton<LootConfig>();
builder.Services.AddSingleton<LootController>();
builder.Services.AddSingleton<LootService>();
// Gatherable world objects (trees) — depends on LootController to reuse its ground-item drop/despawn
// lifecycle for gather yields, same as NpcController reuses it for monster loot.
builder.Services.AddSingleton<ResourceNodeController>();
// Player-facing gathering — thin domain layer composing InteractMovementController (approach/channel)
// with ResourceNodeController.Gather (yield) and InventoryController.AddItem (straight into the bag).
builder.Services.AddSingleton<GatherController>();
builder.Services.AddSingleton<GatherService>();
builder.Services.AddSingleton<MerchantController>();
builder.Services.AddSingleton<MerchantService>();
// Player crafting at a station NPC (recipes with Ingredients), instant; the ItemCrafted event feeds Craft quests.
builder.Services.AddSingleton<CraftingController>();
builder.Services.AddSingleton<CraftingService>();
// Which skills a player knows (level unlocks derived from UnlockLevel, quest grants stored) — QuestController grants through it.
builder.Services.AddSingleton<SkillBookController>();
builder.Services.AddSingleton<QuestController>();
builder.Services.AddSingleton<QuestService>();
// The slow tick of the auto quests (the "minutes since the hero was created" trigger moves with the clock); started with the other sweeps below.
builder.Services.AddSingleton<AutoQuestConfig>();
builder.Services.AddSingleton<AutoQuestOfferSweep>();
// Discovery Log (first visit to a ZoneEnter/PointEnter place pays XP) and achievements — event-driven only, so it is force-resolved at startup below.
builder.Services.AddSingleton<ProgressionController>();
// The single server-side decision behind clicking any peaceful NPC — routes to whichever of
// Merchant/QuestController above actually applies, or a gossip menu when more than one
// (or none) does. Needs no instance of those itself; everything it calls into on them is
// public/internal static — see NpcInteractionController's own doc comment.
builder.Services.AddSingleton<NpcInteractionController>();
builder.Services.AddSingleton<NpcInteractionService>();
// Shared scan/alert aggro mechanics (FindNearbyTarget/AlertAllies) — used by individual NPC behaviors via
// NpcBehaviorContext.Aggro, by PoiSpawnerController's pack-wake alert, and by its own ActorDamaged
// subscription (the village-wide guard alarm). Registered before NpcBehaviorController/PoiSpawnerController,
// both of which depend on it.
builder.Services.AddSingleton<AggroController>();
// Wires up an NPC's AI (behavior context + initial behavior) — separate from NpcController, which only
// owns spawn/despawn/respawn lifecycle. Also drops stale NPC aggro on its own by subscribing to
// ActorRespawned, so PlayerController/NpcController don't need to call anything here directly.
builder.Services.AddSingleton<NpcBehaviorController>();
// Corner-of-the-map POI camps (wave/pack/guarded-boss mechanics) — separate from NpcController, which
// only owns the plain per-monster spawn/despawn/respawn lifecycle every other NPC uses.
builder.Services.AddSingleton<PoiSpawnerController>();
// The former six-controller family (HazardZones/WindZones/Triggers/Fixtures/Machinery/TrackSigns), now one
// consolidated Triggers Sheet tab, three classes: TriggerController is the only periodic sweep — pure
// geometry/proximity, publishing generic enter/exit/fire events with no idea what any row's effect does.
builder.Services.AddSingleton<TriggerController>();
// Reacts to TriggerController's events for TriggerType.Hazard rows (DamageOverTime/SlowMovement/WindZone/
// SpawnAmbush/DamageBurst — see TriggerSubType's doc comment), executing the actual effect.
builder.Services.AddSingleton<HazardController>();
// Player-clicked interactables (ShowLore/ToggleHazard) — placed once at startup like resource nodes,
// resolved via the same approach-then-act InteractMovementController gathering uses. Depends on
// HazardController for ToggleHazard's SetEnabled call, so registered after it.
builder.Services.AddSingleton<InteractableController>();
builder.Services.AddSingleton<InteractableService>();
// Proximity chat — depends on nothing but the scheduler/clock/bus singletons already registered above,
// same minimal footprint as ChatController's own doc comment describes (no EntityRegistry/grid access;
// delivery to nearby players is GameEventBroadcaster/ConnectionManager's job, off the sender's own position).
builder.Services.AddSingleton<ChatConfig>();
builder.Services.AddSingleton<ChatController>();
builder.Services.AddSingleton<ChatService>();
// Server-side "play for me" driver (Auto-battle): seeks/fights monsters through SkillsController's own cast
// machinery on a self-rescheduling tick, reacting to ActorRespawned/ActorDespawned/ActorDamaged
// for its stop conditions — so, like AggroController above, it only works if something constructs it at startup
// (force-resolved below). Registered after the skill/aggro/interact singletons it depends on; its Service is the
// thin enqueue wrapper WebSocketHandler talks to.
builder.Services.AddSingleton<AutoBattleConfig>();
builder.Services.AddSingleton<AutoBattleController>();
builder.Services.AddSingleton<AutoBattleService>();
builder.Services.AddSingleton<GameEventBroadcaster>();
builder.Services.AddTransient<WebSocketHandler>();
// register repositories
builder.Services.AddScoped<IUserRepository, EfUserRepository>();

// "local dev" in name only now — also covers the client's own stable Cloudflare Tunnel hostname
// (webrpg.darxeagle.com, served off localhost:8080 but reached from a browser's perspective as this
// separate https origin — see ITCH_DEPLOY.md) now that client and server are split across two
// hostnames on the same tunnel instead of one hostname serving just the server.
// 8082 (http) and 8443 (https) are tools/serve_web.py (the Godot web build served to a phone on the LAN, clientGodot/docs/web-build.md);
// WEBRPG_CORS_ORIGINS (comma separated origins) adds more without a code change, e.g. a phone page on another LAN address.
var localDevOrigins = new[] { "http://localhost:8080", "http://192.168.1.2:8080", "https://webrpg.darxeagle.com",
        "http://localhost:8082", "http://127.0.0.1:8082", "http://192.168.1.2:8082",
        "https://localhost:8443", "https://127.0.0.1:8443", "https://192.168.1.2:8443" }
    .Concat((Environment.GetEnvironmentVariable("WEBRPG_CORS_ORIGINS") ?? "")
        .Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
    .ToArray();
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.SetIsOriginAllowed(origin =>
            localDevOrigins.Contains(origin) ||
            origin.EndsWith(".itch.zone", StringComparison.OrdinalIgnoreCase)) // itch.io's HTML5-game CDN
        .AllowAnyHeader().AllowAnyMethod()));
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

var app = builder.Build();
if (!app.Services.GetRequiredService<TelegramOptions>().Configured)
    app.Logger.LogWarning("Telegram login is disabled: no bot token configured (POST /api/auth/telegram answers 503). Set it with `dotnet user-secrets set \"Telegram:BotToken\" \"<token from @BotFather>\"` in server/src, or the Telegram__BotToken environment variable.");
if (!app.Services.GetRequiredService<BotOptions>().InternalConfigured)
    app.Logger.LogWarning("The bot's internal API is closed: no Bot:InternalSecret of at least {Min} characters (/internal/bot answers 503). Set it with `dotnet user-secrets set \"Bot:InternalSecret\" \"<random string>\"` in server/src, or the Bot__InternalSecret environment variable.", BotOptions.MinSecretLength);
var engagementData = app.Services.GetRequiredService<EngagementData>();
if (!engagementData.Available && app.Services.GetRequiredService<EngagementOptions>().Mode != EngagementMode.Off)
    app.Logger.LogWarning("Engagement mode is on but the engagement data is unusable ({Problem}): /internal/bot/due and /create-hero answer 503. Point Engagement:DataPath (env Engagement__DataPath) at a folder with rules.json and names.json.", engagementData.Problem);
var configDir = Path.Combine(app.Environment.ContentRootPath, "Data", "config");
GameData.Load(configDir); // must run before anything reads an ItemTemplate/NpcTemplate — SpawnFlavorNodes() below is the first caller
// Skill/buff content for the ported BattleSystem engine (see the BattleContext registration above) — must
// run before any traffic, same discipline every other startup-order comment on this page follows, since
// SkillsController.StartCast/CombatController.ResolveDamage both resolve BattleContext.GetSkill/GetBuff on
// the very first cast/hit. Buffs are authored embedded in each skill's own "required_buffs" (see skills.json
// / the Sheet's Skills tab) rather than a separate buffs table, so buffsJson is always empty here —
// BattleContext.AddSkill already registers each skill's required_buffs for you.
var battleContext = app.Services.GetRequiredService<BattleContext>();
BattleSystemDeserializer.LoadIntoContext(
    battleContext,
    File.ReadAllText(Path.Combine(configDir, "skills.json")),
    buffsJson: "[]");
// Skill hotbar tooltip text, composed from the engine's own effect trees (see SkillTooltipFormatter) —
// must run after both GameData.Load (skill_casts.json's TemplateId/SkillId rows) and the LoadIntoContext
// call just above (the Skill/Buff definitions those SkillIds resolve to).
SkillTooltipCache.Build(battleContext);
// Buff hover-tooltip text (name + effect description) for every buff battleContext now knows about —
// same ordering requirement as SkillTooltipCache.Build just above, and must run after it populates
// battleContext (LoadIntoContext), not before.
BuffTooltipCache.Build(battleContext);
// shared/maps lives outside server/src (repo root's shared/) since the same map sources feed the
// editor and, eventually, a compiled client artifact too — not something server/src should own alone.
MapData.Load(Path.Combine(app.Environment.ContentRootPath, "..", "..", "shared", "maps")); // must run before MapCollisionService/MovementController/CombatController handle any traffic
app.Services.GetRequiredService<GameEventBroadcaster>(); // must resolve before any traffic so its bus subscriptions are in place
app.Services.GetRequiredService<PlayerService>(); // same reason — subscribes to ActorMoveStopped for position persistence
app.Services.GetRequiredService<PlayerController>(); // same reason — subscribes to ActorDamaged for player death/respawn policy
app.Services.GetRequiredService<FlagController>(); // same reason — subscribes to ActorDamaged for the PvP Flag/PK mechanic; nothing else depends on it, so it'd never otherwise get constructed
app.Services.GetRequiredService<ProgressionController>(); // same reason — subscribes to TriggerEntered/ActorDamaged/... for the Discovery Log and achievements; nothing else depends on it
app.Services.GetRequiredService<AggroController>(); // same reason — subscribes to ActorDamaged for the village-wide guard alarm
app.Services.GetRequiredService<AutoBattleController>(); // same reason — subscribes to ActorRespawned/ActorDespawned/ActorDamaged to stop or nudge a player's Auto-battle driver
app.Services.GetRequiredService<NpcBehaviorController>(); // same reason — subscribes to ActorRespawned to drop stale NPC aggro
app.Services.GetRequiredService<CharacterService>(); // same reason — wires PlayerController.Respawned to persist the new position
var resourceNodeController = app.Services.GetRequiredService<ResourceNodeController>();
resourceNodeController.SpawnFlavorNodes(); // every authored ResourceNodeTemplate with a real ZoneName/Population — the sole placement path, fully data-driven
var npcController = app.Services.GetRequiredService<NpcController>(); // same reason — subscribes to ActorDamaged for NPC death/respawn
npcController.SpawnFlavorNpcs(); // every Civilian/Merchant/Guard template — the sole placement path, fully data-driven (SpawnPoint/Job.WorkZone/"GateGuard" points)
app.Services.GetRequiredService<PoiSpawnerController>().SpawnPointsOfInterest(); // must run after SpawnFlavorNpcs() — same map/GameData preconditions
app.Services.GetRequiredService<InteractableController>().SpawnDefaults(); // same map/GameData preconditions — reads authored points and Fixture-typed rows; resolving this also constructs its HazardController dependency, so SetEnabled's initial push (ToggleHazard rows) and TriggerController.Start() below both land on a live instance
app.Services.GetRequiredService<TriggerController>().Start(); // same map/GameData preconditions — reads authored zone/point geometry for every swept row
app.Services.GetRequiredService<BuffTickController>().Start(); // same reason — needs BattleContext's skill/buff definitions (loaded above) already in place before its first sweep
app.Services.GetRequiredService<ManaRegenController>().Start(); // needs nothing but DI (no BattleContext/GameData precondition), but starting it here keeps every .Start() call together
app.Services.GetRequiredService<AutoQuestOfferSweep>().Start(); // needs QuestController (and so GameData for its quest lookups) only when it fires, a sweep later
app.Services.GetRequiredService<HealthRegenController>().Start(); // same; resolving it also installs its ActorDamaged subscription (the "quiet for 8 s" timer), so it must happen before traffic
app.UseWebSockets();
app.UseRouting();
app.UseCors();
app.UseAuthentication();
app.UseAuthorization();
app.UseSwagger();
app.UseSwaggerUI();
app.MapControllers();

// WebSocket endpoint
app.Map("/ws", async context =>
{
    if (context.WebSockets.IsWebSocketRequest)
    {
        var ws = await context.WebSockets.AcceptWebSocketAsync();
        var handler = context.RequestServices.GetRequiredService<WebSocketHandler>();
        await handler.HandleAsync(ws);
    }
    else context.Response.StatusCode = 400;
});

app.Run();
