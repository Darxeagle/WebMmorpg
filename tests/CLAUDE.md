# Tests (`tests/`)

The server suite: xUnit on .NET 9, `tests/WebRpg.Tests.csproj` (about 115 `*.cs` files, about 1000 tests). It references the server project and compiles
`tools/LocationSync`'s offline build code straight in (for `LocationSyncBuildTests`). Tests of server code follow `server/CLAUDE.md` (virtual ticks, never a sleep).

## Commands

| What | Command |
|---|---|
| Default / regression (everything but locations) | `dotnet test tests/WebRpg.Tests.csproj --filter "Category!=Location"` |
| One class while iterating | `dotnet test tests/WebRpg.Tests.csproj --filter "FullyQualifiedName~<ClassName>"` |
| Location content tests | same with `--filter "Category=Location"`: only when a change touches location content or a mechanism they exercise |
| Unfiltered | `dotnet test tests/WebRpg.Tests.csproj`: the slowest path; a last check after a broad change (a controller many tests use) |
| clientJS units (no browser, no server) | `cd clientJS && node node_modules/vitest/vitest.mjs run` |
| Frozen Godot client units (headless, no server) | `clientGodot/tests/run_tests.sh [test_models ...]` and `clientGodot/tools/validate_scenes.sh`: only when a change touches `clientGodot/**` |
| headlessClient units (no server) | `cd headlessClient && npx vitest run tests/worldModel.test.js` |
| headlessClient integration (needs a server) | `cd headlessClient && npm test` (runs both files in `headlessClient/tests/`) |

`headlessClient/tests/integration.test.js` drives REST auth and the `/ws` protocol over real round trips (auth, characters, ping, movement, combat, skills,
learned skills and item use, crafting). Every run registers throw-away accounts `test_<timestamp>@example.com`, so no database clean-up is needed. It runs
against the live world: targets come from the packets, and a test that needs a live monster SKIPs with the reason when none can be engaged. Run it against the
`server-test` launch config only (:5099, throw-away database; its PostgreSQL comes from `docker compose up -d postgres`), never against :5000 (the release stack):
`WEBMMORPG_HTTP_BASE=http://127.0.0.1:5099 WEBMMORPG_WS_URL=ws://127.0.0.1:5099/ws npm test`. Its timing is wall-clock against a live server: valid on an idle machine only.
The real clientJS against a real server (browser, screenshots) is `clientJS/CLAUDE.md`'s agent harness (`clientJS/tools/agent/scenarios/first-hour.mjs`; needs `server-test` + `clientjs`).
The frozen Godot client's end-to-end run, `godot --path clientGodot res://tools/e2e.tscn`, needs a window and creates guest accounts `E2E<digits>` in the server's database.

## How the suite is organised

- `tests/*.cs`: the engine tests, one class per service, controller or mechanic (quests, merchants, POI spawners, hazards, triggers, interactables, skills, movement, NavMesh,
  auth, the bot / engagement messages, ...). This is the default run.
- `tests/Locations/<Name>/<Name>Tests.cs` (today only `Dion/DionTests.cs`): `[Trait("Category", "Location")]` content / wiring smoke tests of one location's real shipped data
  (the zones and points a row names exist, POI rows spawn the right counts, the quest chain links up, one end-to-end playthrough). They do not re-prove generic engine
  behaviour. They are written together with the location's content; do not edit them unless the brief says so.
- `shared/BattleSystem` has no test project: its pure logic is unit-tested here with inline JSON skills (`BattleSystem*Tests.cs`; `FixedRandom` in `BattleSystemTestHelpers.cs`
  forces a chance outcome), and `SkillCastTests.cs` drives the shipped skills through the real server pipeline (`SkillsController`, real NPCs, ticks, mana, cooldowns, projectiles).
- **`TestServices.Build(...)`** (`tests/TestServices.cs`) returns a `TestServiceBundle`: every service and controller wired like `server/src/Program.cs`, an in-memory EF database
  per bundle, and optional config overrides (`combatConfig`, `lootConfig`, `skillConfig`, ...). `realTimeLoop: true` (a real background tick thread) is only for the
  concurrency tests (`ConcurrencyTests`, one in `CharacterServiceTests`). A new controller or service is added to this bundle in the same change as `Program.cs`.
- **`GameLoop.CreateManual()`** (what `Build` uses): `Enqueue` runs inline; `bundle.Loop.Tick()` / `AdvanceTicks(n)` fires everything scheduled (a tick is 33 ms: movement
  arrival, cast resolution, respawn, wander, aggro); `bundle.Loop.Clock.CurrentTick` is the time. Game time in a test is ticks; the few `Task.Delay`s only wait for
  fire-and-forget database writes or a real tick thread, never for game time.
- **Test data:** no hard-coded template ids. `HearthData` looks the shipped config up by name or by shape (`Item`, `Npc`, `Quest(predicate, what)`, `Poi(kind)`, `AnyMonsterId`,
  `NpcWithoutQuests(slot)`, `CompletePrerequisites`) and throws naming what is missing. `TestConfig.BaseConfigDir` is the shipped config plus the test-only rows the content no
  longer carries (crafting recipes and station templates, ids from 9100001 / 9200001); `TestConfig.Reload()` replaces a bare `GameData.Load`. `QuestDataOverlay` /
  `TriggerDataOverlay` add synthetic rows on top of the shipped ones (ids far outside the real range, unique per class); `TestClock` sets `WallClock.UtcNow` for the UTC-day rules.
- **Kits:** `AutoBattleTestKit` (flat private 4000x4000 maps through `LoadMaps`, harmless stationary mobs with their AI parked, `Ticks` / `RunUntil` / `Casting`),
  `EngagementTestKit` and `BotTestKit` (the bot-message tests), `TestMaps.LoadRealMap(mapId, tempRootName)` (the real compiled map from `shared/maps`),
  `RecordingWebSocket` (`ConnectionManagerTests`: fake sockets).
- **Process-wide statics** (`GameData`, `MapData`, `WallClock`) with xUnit running classes in parallel: a class that loads a map (`MapData.Load`, `LoadMaps`, `LoadRealMap`), calls
  `GameData.Load` itself, or uses an overlay or `TestClock` is `[Collection("MapData tests")]` or `[Collection("GameData overlay tests")]` (both non-parallel, run after the
  parallel classes, never overlap each other). Each class that hangs synthetic quests on a shipped NPC takes its own `NpcWithoutQuests(slot)` and its own quest ids.

## Healthy patterns, bloat, gaps

- **Prove a generic mechanism once**, in the shared file that owns it (`QuestTests`, `MerchantTests`, `PoiSpawnerTests`, `HazardControllerTests`, `TriggerControllerTests`,
  `InteractableControllerTests`, ...). A location file only checks that its own data wires up (read the config / `GameData` instead of simulating) plus ONE end-to-end playthrough.
  Bloat is N files that differ only in NPC / item / quest ids and re-run the same assertions against the same controller (15 location files once were 54% of the suite): one
  generic proof, thin data checks everywhere else.
- **Keep both a unit test and an integration proof** when they sit at different layers: a pure test of a library or formula (synthetic fixture, no server) next to a test
  through `TestServices.Build()` with real ticks proving the server wires the mechanism in (`BattleSystemExecuteTests` + `SkillCastTests`' `Execute_*`). The integration test
  proves "the right skill fired with a correct-shaped effect", not the unit test's numeric edge cases (a smell to trim only when you touch the file anyway).
- **A gap is the opposite of bloat:** a mechanism unit-tested at the library level with no proof the server invokes it. Add one test per mechanism, in the file that owns the
  subsystem, in its style (no new file for one test). If the wiring turns out broken, that is a bug to file, not something to patch in the game code.
- Fixture monsters and civilians use local synthetic templates (fast timings, high HP, AI parked) so a rebalance of the shipped content cannot break them.
- **Audit:** `wc -l tests/*.cs` and `grep -c "\[Fact\]\|\[Theory\]"` per file to spot outliers; read two similar-looking files in full and compare method by method (identical
  method names across files = the tell); classify overlap (cross-layer is fine, same layer on reskinned data is bloat); report test and line counts before / after.
- Known gaps (checked 2026-11-07): of the 19 skills in `server/src/Data/config/skills.json`, `pixies_grace_aura` is named by no test and `arcane_barrier` only by
  `NpcSpellcasterManaCostTests` (mana cost). The ComboPoint / Bloodthirst / FieryBlade tests use inline JSON skills, not shipped ones: library tests by design, not a gap.

## Flaky under load

`NpcSkillTests` (`GoreCharge_*`), `CivilianNpcTests` (`HunterCivilian_EngagesNearbyMonster_*`), `MerchantTests` (`HunterCivilian_*`), `EquipmentStatsTests`
(`DefenseBonus_ReducesDamageTakenFromNpc`), `SkillCastTests` (`HomingSkillshot_FizzlesImmediately_*`) fail intermittently while the machine is busy and pass alone. Re-run the
class alone before concluding anything; do not file a bug for each occurrence. Not root-caused. Unverified lead: they assert on tight tick budgets (30 ticks for an 800 ms cast)
while `ActorBase.Position` and `MovementController.InterruptMovement` interpolate on the real clock (`DateTimeOffset.UtcNow`), so a position read
after `AdvanceTicks` depends on real elapsed time. Tests with a fixed `Task.Delay` (`ConcurrencyTests` on the real loop; `Task.Delay(300)` waiting for a fire-and-forget persist in
`CharacterServiceTests`, `PlayerServiceQuestPersistenceTests`, `RepeatableQuestTests`) are wall-clock by construction: poll for the result instead when you write a new one.
