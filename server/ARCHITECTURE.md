# Server architecture

This describes the layering and conventions the `server/src` code follows, so future changes land in
the right place instead of blurring the boundaries again.

## The three layers

```
Network  ─────►  Services  ─────►  Gameplay
 (async,          (async,           (sync,
  sockets/JSON)    DB/bridge)        autonomous)
              ◄─────────────────────────┘
                 GameEventBus (fire-and-forget)
```

### Gameplay (`Gameplay/`)

The simulation core. **No async methods anywhere in this folder.** It has no idea the network or a
database exist, and it can keep simulating the world by itself (NPC wandering, aggro, respawn timers)
by self-rescheduling through `TickScheduler` — a tick-indexed callback scheduler driven by `GameLoop`
(`Scheduler/`), the single fixed-cadence thread that owns every Gameplay mutation. Durations (cast
time, respawn, wander pauses) still read as milliseconds in config; `TickMath.ToTicks` converts them to
tick counts only at the point a `Schedule` call is made. `GameLoop` is also the only place Services'
commands are allowed to reach Gameplay from (see `Services/` below) — no controller here is ever called
from more than one thread.

- **Entities** (`Gameplay/Entities/`) — thin data holders: `PlayerActor`, `NpcActor`, `MovementState`,
  `HealthState`, `Position`. They carry state and tiny derived helpers (e.g. `ActorBase.Position`
  interpolates from `MovementState`), never behavior or lookups.
- **Controllers** (`Gameplay/Controllers/`) — own a single mechanic and operate purely through
  `IActor`/`IEntity`, never through raw ids:
  - `MovementController` — start/interrupt movement, publishes `ActorMoveStarted`/`ActorMoveStopped`.
  - `CombatController` — damage application/on-hit effects and the regular-attack math (range/speed
    resolution, hit rolling); the cast lifecycle itself (approach, cast-timer, cooldown, repeat) is
    `SkillsController`'s job now — regular attacks are cast as `CastShape.AutoAttack`, the same lifecycle
    every other skill uses, rather than their own bespoke swing loop.
  - `SpatialGridController` — cell-based visibility, publishes `ActorBecameVisible`/`ActorBecameHidden`.
  - `EntityRegistry` — the **sole owner of live entity storage**: the `PlayerActor`/`NpcActor`
    dictionaries live here and nowhere else. It also allocates NPC ids and places entities in the
    spatial grid alongside storage (`AddPlayer`/`RemovePlayer`/`AddNpc` add/remove both the dictionary
    entry and the grid cell together), and resolves any id to its live `IActor` via `Get(id)` (routed
    by `ActorIds.IsNpc`). It does **not** build actors — e.g. `NpcController.CreateNpc` constructs the
    `NpcActor` from a template, then hands it to `EntityRegistry.AddNpc` for storage. Re-placing an
    entity already in storage (a respawn teleport) currently goes straight through
    `SpatialGridController` from `PlayerController`/`NpcController` rather than through the registry,
    since no dictionary change is involved — only the initial add/remove is registry-owned.
  - `PlayerController` / `NpcController` — **policy**, not storage: when to bring a character into the
    world or take it out, the death/respawn rules, NPC spawn tables. They call into
    `MovementController`/`CombatController`/`EntityRegistry` rather than duplicating what those own.
    Assigning an NPC's actual AI (building its `NpcBehaviorContext`, picking its initial behavior) is a
    separate `NpcBehaviorController` — kept apart from `NpcController` so lifecycle policy and
    AI-assignment policy change independently; `NpcController` still calls into it (`Bind`/
    `AssignInitialBehavior`) at spawn/respawn time. It also drops stale NPC aggro on its own by
    subscribing to `ActorRespawned` (any actor teleporting — player death respawn, NPC timed respawn —
    invalidates whatever position an attacker last saw it at), so `PlayerController` doesn't need a
    reference to it at all; it just publishes the `ActorRespawned` event it already publishes for its own reasons.
    A `NpcParams.Harmless` monster gets no behavior at all (it never wanders, aggroes or fights back; `AggroController.AlertAllies` skips it, and `NpcController.IsFlavorSpawnCandidate` never takes it for a placed prop, so its spawner places it).
    `PlayerController` also owns the **away log** of an orphan (a hero that lost its last connection with Auto-battle on):
    `PlayerActor.Away`, an immutable `AwayLog` (when it left, its level then, the kills the orphan itself landed, when it last gained a level, why and
    when the driver stopped). It is opened in `Detach`, counts the killing blows of the orphan on the same `ActorDamaged`
    event that quest kill credit reads, stamps the time of each `PlayerLeveledUp`, records the first `AutoBattleChanged` stop (reason `died`, `timeout`, `error` or `found`), and ends with `Orphaned`. Every change is
    published as `AwayLogChanged` (carrying the whole log, since the actor may be gone by the time it is saved): the opening, a level-up and
    the stop at once, kills through one waiting save scheduled `OrphanConfig.AwayFlushMs` (60 s) after the first unsaved kill.
  - `LevelController` / `LevelingConfig` — XP and levels. Kill XP (`GrantKillExp`, called by `NpcController.HandleDeath`, which first raises `PlayerActor.Kills`) is `MonsterExpPerLevel` x the monster's level x `LevelingConfig.KillExpPercent(|hero level - monster level|)` (the table `KillExpPercentByGap`), in whole points with the fraction carried on the hero (`PlayerActor.KillExpCarry`, not saved); quest XP goes through `GrantExp` unscaled. The curve is `ExpToNextLevel`: 100 + 50 (n - 1) + 25 (n - 1)^2. Kills and level-ups both end in `PlayerExpChanged`, which is what `PlayerService` saves (level, experience and kills together) and `QuestController` re-checks the auto quests on.
  - `QuestController` also owns the **auto quests** (`QuestTemplate.AutoOffer`, no giver): `IsAutoOffered` (level, kills OR minutes since `PlayerActor.CreatedUtc`, "not after quest X", plus the ordinary offerable rules), `AutoOffersFor`, `RefreshAutoOffers` (publishes `AutoQuestsOffered` when the set differs from `PlayerActor.OfferedAutoQuestIds`; run on `PlayerExpChanged` and `PlayerQuestsChanged`) and `TryAcceptAutoQuest` (no NPC, no range; the same private `BeginQuest` as `TryAcceptQuest`). `AutoQuestOfferSweep` (a `PlayerSweepController`, `AutoQuestConfig.SweepIntervalMs`) is its slow tick for the time trigger. The offer packet is built by `PacketFactory.BuildAutoQuestOffersPacket` (the spawn burst sends it too) and `QuestService.AcceptAutoQuestAsync` is the one command; turn-in is the ordinary `TryTurnIn` at `TurnInNpcTemplateId`.
  - `AutoBattleController` also stops a driver whose hero gets an item with `ItemTemplate.StopsAutoBattle` (reason `found`, on `ItemAdded`).
- **Behaviors** (`Gameplay/Behaviors/`) — swappable per-NPC AI (`WanderBehavior`, `AttackBehavior`),
  driven through `NpcBehaviorContext` (a bundle of the controllers above), never touching storage
  directly.
- **Events** (`Gameplay/Events/`) — `GameEventBus` is in-process pub/sub. Gameplay publishes plain
  data events and never references the network layer. Publishing is synchronous/fire-and-forget: a
  subscriber that needs real async work (DB write, network I/O) fires it off itself
  (`_ = SomeAsyncMethod()`) rather than the bus awaiting it, so one slow subscriber can never block
  another. **Events carry the live `IActor`/`IEntity` object involved, not a bare id** (e.g.
  `ActorMoveStopped(IActor Actor, Position Pos)`, `ActorDamaged(IActor? Attacker, IActor Target, ...)`)
  — publishers already have the object in hand (that's who they were just operating on), so this is
  free. A subscriber that needs to tell player from NPC checks `.Type`/pattern-matches
  (`e.Target is PlayerActor`) instead of re-deriving it from the id's sign. Subscribers that build wire
  packets or snapshots (`GameEventBroadcaster`, `PacketFactory`, `ActorSnapshotBuilder`) unpack the
  object back into plain values (`e.Actor.Id`, `e.Pos`) right where the packet is built — the packet
  shape itself is unchanged, only how the handler gets its data changed. This is also why
  `GameEventBroadcaster` no longer needs an `EntityRegistry` dependency: the event already carries what
  it used to look up.

**Rule of thumb:** if a method's whole body is "look up an id, delegate to another controller," it
shouldn't exist. The caller resolves the actor via `EntityRegistry.Get(id)` and calls the controller
directly with that `IActor`.

### Services (`Services/`)

The async bridge between Network and Gameplay. Services take commands from the network layer, do
whatever DB/scope work is needed, and call into Gameplay controllers — they never run a simulation
loop or own gameplay state themselves. Each one is grouped by what it does, not by which network
packet triggers it:

- `CharacterService` — a character's lifecycle on a connection: resolve/validate which character, load
  it from the DB (`PlayerService`), register/remove its actor via `PlayerController`. Also wires
  `PlayerController.Respawned` to persist the post-respawn position. `CreateCharacterAsync` takes an optional start position (the default is the map's spawn point), `IsValidName` is the one rule for character names and `IsNameTakenAsync` the case-insensitive name check (both used by the engagement hero-name generator).
- `MovementService` — move commands and position queries: resolves the actor via `EntityRegistry` and
  calls `MovementController` directly.
- `CombatService` — attack start/cancel via `SkillsController` (regular attacks are a real skill cast,
  `CastShape.AutoAttack`), plus damage/HP queries against `CombatController`, again resolving the actor
  via `EntityRegistry`.
- `PlayerService` — the only class that talks to `Character` DB rows directly (load/persist; level, experience and the kill count are one write, `PersistExpAsync`; the row also holds `CreatedUtc`, set by `CharacterService.CreateCharacterAsync`, null for a hero older than the column). It also owns the **saved away
  log** (six `Away*` columns on `Characters`, mapped to and from `AwayLog` only by `Character.WriteAway` / `Character.ReadAway`, and "has a log" is
  the one `Character.HasAwayLog` expression the database queries and `Character.HasAway` use): it saves each `AwayLogChanged` event, `ClearAwayLogAsync` closes the log, and
  `GetAwayFactsOfAccountAsync` (the account's hero that has a log) reads it back as `AwayFacts` (hero name, level, the log, and the live check "orphan with Auto-battle
  on right now" against `EntityRegistry`) for the bot messages. Away-log writes run one after another in request order, so a late save
  can never land after the clear that closed it. The wholesale-replace saves (inventory, quests, quest-granted skills) are fire-and-forget
  snapshots too, and each kind goes through its own `LatestWriteQueue<characterId>` (`Utils/`): the saves of one hero never overlap (two
  of them used to load the same old rows and the second failed deleting what the first had deleted) and, while one runs, only the newest
  snapshot waiting is written, so the database never ends up with an older one; the returned task completes once that snapshot or a newer
  one is stored, and the tick thread never waits on the database. `CharacterService.AttachOrCreateAsync` clears the log whenever a connection reaches
  a hero (an orphan reclaimed, or a hero loaded after the orphan ended or the server restarted); orphans themselves are not
  restored after a restart, so the saved log just stays as last written until then. `SkillBookController.SkillsUnlockedBetween`
  returns the skills a level range unlocks: the one reading of "unlocked by level" that `Knows`, the level-up announcement and the bot's `AwayCase` share.

**Commands are one-way.** Anything that mutates Gameplay state (`HandleMoveRequestAsync`,
`InterruptMovement`, `HandleAttackStartAsync`, `CancelAttack`, actor registration/removal) enqueues onto
`GameLoop` and returns immediately — it does not block waiting for the tick thread to process it, and
it does not hand a result back to the caller. The client finds out what happened the same way it
already finds out about anything else in this codebase: a `GameEventBus` publish
(`ActorMoveStarted`/`ActorDamaged`/`AttackEnded`/…) that `GameEventBroadcaster` turns into a packet. The
one exception is plain reads with no multi-step invariant (`GetCurrentPosition`, `GetHp`) — simple
`EntityRegistry` lookups stay direct/unqueued since a connecting client needs its own spawn state
synchronously and there's nothing to serialize against.

### Telegram bot contact state (`Bot/`)

Bookkeeping about the Telegram bot, outside the three layers: nothing in Gameplay knows it exists, and it sends nothing itself (the bot service sends; the server only records, decides who is due and answers).

- `BotContactService` — the **sole owner of per-Telegram-user contact state** (`TelegramContacts`, keyed by Telegram id because a bot Start can come before the person ever opens the game; `BotEvents`, append-only). It holds the one definition of "the bot may write to this player first" (`IsReachable`: not blocked, and either pressed Start or — while `Engagement:AllowSuffices` — allowed writes in Telegram's prompt), records the verified Telegram login, the bot's `started` / `blocked` reports and the client's `ReportWriteAccess`, and answers the handshake fields (`GetAuthFieldsAsync`; `botReachable` is null while the player has muted the bot) and the daily numbers (`GetStatsAsync`). For the first-contact messages it also owns mute (`SetMutedAsync`), `LastSeenUtc` (`TouchLastSeenAsync`, called by `WebSocketHandler` after a successful auth and when the connection ends), the bot's `sent` report (`RecordSentAsync`), the hero record (`RecordHeroAsync`), the bare reaction of a name-options ask (`RecordReactionAsync`) and "who is due" (`ReserveDueAsync`: a cheap SQL prefilter, `FindDueCandidatesAsync`, built from `EngagementPolicy.StoredGates` plus "could still get the nudge or has a hero with an away log"; then, per candidate, the hero's `AwayCase` (the live facts from `PlayerService`, passed in as a delegate by `EngagementService` so this class never touches the game, and the kinds already reserved since the hero left); then `EngagementPolicy.Evaluate` on the freshly loaded row; then the reservation, whose `Reserved` event `Detail` is the kind, `levelUp:<level>` for a level-up). The "is the player reachable" rule is written once as the expression `ReachableWhen`: `IsReachable` compiles it and the prefilter sends it to the database. A reservation changes `LastBotMessageUtc`, which is the row's concurrency token, so two parallel `due` calls cannot reserve the same contact; the second save is refused and that contact is skipped. Every login, Start, mute, name-options ask and hero tap goes through one `ApplyReaction`. Same shape as `TelegramLoginService`: a singleton that opens a DbContext scope per call. Every write is one load-mutate-save through `MutateAsync` (`TouchLastSeenAsync` too: it just does not create a missing contact), retried (up to three attempts) when it meets another writer on the same row: a login and a Start creating the row at the same moment, or a write racing a reservation. Blocking and unblocking is one private transition (`SetBlocked`) whoever reports it: a block report, a Start, a failed send with code 403. `TelegramLoginService.LoginAsync` calls it after the account is found; a failure there is logged and never fails the login, and a failing handshake lookup means "no banner", never a refused connection.
- `EngagementPolicy` (static, pure) holds the rules of the bot's messages as functions of a contact row, the hero's away period, the clock and the designer's numbers: `Evaluate` (the one eligibility function: the common gates, then the kinds in priority `killed` > `stopped` > `found` > `levelUp` > `story` > `nudge`; `found` is the stop reason `found`, an item that ends the fight landed in the hero's bag, and says `hero`, `level`, `kills`), `StoredGates` (the gates that are plain facts of the contact row, written once as an expression: the database applies it to find the candidates and `Evaluate` applies the very same expression to the loaded row), `IsEnabledFor` (mode + allowlist, shared by the bot's messages and "create for me"), `InSendWindow`, `SlotsFor` / `GroupFor` (what a message says and which text list applies), and the reaction state machine `Resolve` / `Reaction`. `AwayCase` (pure, with its factory) is the hero side of an `Evaluate`: the `AwayFacts`, where the next level-up message starts, the skills that range unlocked (`SkillBookController.SkillsUnlockedBetween`) and the kinds already sent in this away period, read back from the contact's own `Reserved` events, so there is one source of truth. It reads no database and no world, so the gates are tested as a table.
- `EngagementData` loads the designer's `rules.json` and `names.json` once at startup (`Engagement:DataPath`, or found upward from the content root in development). It checks the shapes and ranges the server depends on (the send window, the nudge, cap, reaction and ignored numbers, the `story` and `events` thresholds, and the name lists with their `variantEndings` and stoplist rule); a missing or invalid file leaves `Available` false with a `Problem` and the server still starts (`due`, `name-options` and `create-hero` then answer 503 while the mode is on).
- `EngagementService` is the part of the first-contact feature that needs the running game: `GetDueAsync` (asks `BotContactService.ReserveDueAsync`, passing `ConnectionManager.IsAccountConnected` so an online player is skipped and `PlayerService.GetAwayFactsOfAccountAsync` for the hero's away facts, and adds each message's buttons; the slots and the text-list `group` come with the reservation) `ProposeNamesAsync` (the three free names a player picks from: two from their own Telegram name, one heroic; the existing hero instead when there is one; a reaction through `BotContactService.RecordReactionAsync`) and `CreateHeroAsync` / its private `CreateAutoHeroAsync` (account via `TelegramLoginService.FindOrCreateAccountAsync`, the same lookup as `ProposeNamesAsync`; the first existing character is the answer when there is one; otherwise a chosen name, which must pass `CharacterService.IsValidName` and be free, or a generated one, through `CharacterService.CreateCharacterAsync` at the start `HeroStart` picked from the living monsters in `EntityRegistry`, `AttachOrCreateAsync`, `AutoBattleService.SetAutoBattleAsync`, `DetachPlayer`, so the hero is an orphan that is already fighting: one creation path for both kinds of name). One gate lets one hero be made at a time: two taps at once make one hero, and two players choosing one name make one hero and one `name_taken`. It creates and starts characters only through the existing services and never touches Gameplay directly. `HeroStart` (pure geometry: most-neighbours animal, never within the hunt radius of a monster that attacks on sight or is more than `EngagementOptions.HeroLevelAllowance` (2) levels above the hero's level), `HeroNameGenerator` (heroic names, stems + endings from `names.json`, and `OwnNameCandidates`, the fixed order of the changes of a player's own name; both validated by `CharacterService.IsValidName`, the one rule for character names, and the stoplist) and `NameTransliteration` (a Telegram name to the Latin base in the game's alphabet) are its pure helpers; the stoplist limits only the names the server offers, never a name the player typed, and for a change of the player's own name it is the whole name only (a heroic name is also refused when it contains a stoplisted word).
- `BotInternalController` (`/internal/bot`: `started`, `blocked`, `stats`, `due`, `sent`, `name-options`, `create-hero`, `mute`) is the HTTP surface the bot service reports to. It is not under `/api/` (the client container's nginx proxies only `/api/` and `/ws`); ONE `BotSecretFilter` on the controller guards every action (constant-time secret compare, 503 while no secret of 32+ characters is configured, 401, a per-IP lock-out after 30 wrong secrets a minute through the existing `SimpleRateLimiter`). Its actions only parse the request and call `BotContactService` or `EngagementService`.
- `BotOptions` / `EngagementOptions` read `Bot:*` and `Engagement:*`; `ToString` cannot leak the secret. `Engagement:Mode` is parsed (unknown = off) and read by `EngagementPolicy.IsEnabledFor` and `ReserveDueAsync`; `Engagement:DataPath` and `Engagement:HeroZone` are read by `EngagementData` and `EngagementService`.
- `WebSocketHandler` only asks the service: the two extra `AuthResult` fields and the account-level `ReportWriteAccess` / `RequestBotReachability` packets (answered with `BotReachability`, built by `PacketFactory`). The wire shapes are in `docs/PROTOCOL.md`.
- Tests: `BotContactServiceTests` (service, options, stats), `BotInternalApiTests` (guard and actions called directly), `BotInternalHttpTests` (the controller on a minimal loopback Kestrel host: route, JSON, 4 KB cap, the nudge endpoints' documented JSON) and `BotWebSocketTests` (the real `WebSocketHandler` driven by a `ScriptedClientSocket`, no network); for the first-contact messages `EngagementPolicyTests` (the pure gates and the reaction state machine), `EngagementDueTests` (reservation, `sent`, mute, reactions, last seen), `EngagementHeroTests` (the hero, its start rule, its name and the name choice, on a private map with the manual game loop), `EngagementNameTests` (the Latin base of a Telegram name and the fixed order of its changes, pure) and `EngagementContractTests` (the committed data files and the designer's validator ranges they must satisfy, the slots and text lists `messages.json` allows each kind, and the bot's stats and `due` fixtures, the latter for every kind); `EngagementAwayPolicyTests` (the away kinds as a table: thresholds, priority, once per period, drop age, gates, slots, group) and `EngagementAwayDueTests` (the same through the database and the real `PlayerService`, the ignored back-off for the new kinds, and a superset check of the SQL prefilter against `Evaluate`); `EngagementHeroTests` also holds the end-to-end checks with a real orphan and the create-hero fixture check; the away log is tested with the orphan lifecycle in `OrphanedPlayerAwayLogTests` (a partial of `OrphanedPlayerTests`, which holds the world and connection fixtures) and `SkillBookTests`. `tests/EngagementTestKit.cs` holds the made-up rules and the wiring.

### Scheduler (`Scheduler/`)

The clock and the single writer thread for the whole world:

- `GameLoop` — an `IHostedService` running one fixed-cadence background loop (`TickClock.TickLengthMs`,
  ~33ms/30Hz). Each tick: drain every `Action` enqueued via `Enqueue` since the last tick, advance
  `TickClock.CurrentTick`, then fire every `TickScheduler` entry now due. No bulk "iterate all entities"
  step exists — NPC AI/movement stays event-driven, exactly as it was before ticks existed. `Enqueue` is
  how Services get their commands onto this thread instead of running on whichever connection's thread
  called in; in test mode (`GameLoop.CreateManual`) it just runs the action inline, since a single test
  has no real thread contention, and `Tick`/`AdvanceTicks` step time forward deterministically instead
  of a real background loop.
- `TickScheduler` — tick-indexed `Schedule`/`Cancel`, the direct replacement for the old wall-clock
  scheduler. Reached only from the tick thread (or inline in test mode), so it uses plain collections,
  not concurrent ones.
- `TickClock` — the current tick and tick length, injected into any Gameplay controller that needs to
  turn a duration into a target tick.
- `TickMath.ToTicks(durationMs, tickLengthMs)` — the ceiling-rounding conversion helper. Config values
  (`CastTimeMs`, `RespawnMs`, `WanderPauseMinMs`/`MaxMs`, `AggroScanMs`, `ApproachRecheckMs`) keep their
  millisecond names/semantics; only the `Schedule` call site converts.

Movement's on-screen interpolation (`ActorBase.Position` / `MovementMath.Interpolate`) is a separate,
purely cosmetic wall-clock read path and is deliberately **not** tick-based — only the scheduling of
discrete events (arrival firing, cast resolution, respawn, wander/aggro timers) moved to ticks. This
means there's a small, accepted skew (up to one tick length) between "the server considers the actor
arrived" and "the client is still interpolating toward the destination."

### Network (`Network/`)

- `WebSocketHandler` — per-connection receive loop; parses JSON packets and calls the Services above.
  Knows nothing about Gameplay internals.
- `ConnectionManager` — routes/broadcasts by character id, reading the spatial grid for "who's nearby." `IsAccountConnected` says whether an account has any live connection (the first-contact messages skip an online player).
- `GameEventBroadcaster` — the **only** subscriber that turns `GameEventBus` events into wire packets
  (via `PacketFactory`). Gameplay code never builds a packet.

## Dependency direction

```
Network → Services → Gameplay
             │            │
             └────────────┘
     (Services call Gameplay controllers directly;
      Gameplay never calls back into Services)

Gameplay ──publish──► GameEventBus ──subscribe──► Services / Network
```

Gameplay is never allowed to depend on Services — that dependency existed briefly during a refactor
(`ActorRegistry` used to be constructed from `PlayerController`/`NpcController`) and was inverted:
`EntityRegistry` now only depends on `SpatialGridController`, so `PlayerController`/`NpcController`
depend on it, not the other way around. This also removed a constructor cycle that used to need
`Lazy<T>` to resolve (`AttackMovementController` and `NpcController` previously took
`Lazy<ActorRegistry>`; now they take `EntityRegistry` directly).

## Testing conventions

`tests/TestServices.cs` wires up the same object graph as `Program.cs` (minus DI) into a
`TestServiceBundle`, so Service-level tests don't each hand-construct the whole controller graph.
Tests are grouped by Service (`MovementServiceTests`, `CombatServiceTests`, `CharacterServiceTests`),
matching the grouping described above rather than by which packet type triggered the behavior.
