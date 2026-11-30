# Server code

`server/**`, `shared/BattleSystem`, `shared/GameData.Contracts` and their tests are edited only by the `server-developer`
role. The generated `server/src/Data/config/*.json` come only from `dotnet run --project tools/LocationSync -- build`;
never hand-edit them.

Read `server/ARCHITECTURE.md` first: the layers, the owners and the rules (it is current; there is no other file map).
The wire protocol is `docs/PROTOCOL.md`.

## Before you write code

1. Read the brief and what it names; find your area with Grep; read the controllers, services and events you will touch,
   in parts, not whole files.
2. **Reuse check, for every new class, method, field, event or config key:** does something already do most of this job
   under another name? Look for the controller that owns the mechanic, an event on `GameEventBus` you can subscribe to, a
   helper in `Utils/` or `Data/`, a sibling feature built the same way (copy its pattern). Extend the owner of the
   mechanic; never put a second implementation next to it. Keep the answer for your report.
3. **In-flight work:** `git branch --no-merged develop`, then `git diff develop...<branch> --stat -- server shared` for the
   branches that touch your files. If another branch already adds what you need, say so in your report instead of writing
   a twin.

## Keeping the code and the architecture clean

- **The layers hold** (`server/ARCHITECTURE.md`): Gameplay is synchronous, never calls Services and never builds a packet
  (only `GameEventBroadcaster` / `PacketFactory` do); Services enqueue their commands onto `GameLoop`; events carry the
  live `IActor`; durations stay milliseconds in config and `TickMath.ToTicks` converts them where `Schedule` is called;
  live entity storage is `EntityRegistry`'s alone.
- **One rule, one place.** The same logic in two places becomes one method in the owner of that mechanic. Copying a block
  is the signal to call or extract instead. A general mechanism that lacks a hook gets the hook; it does not get a special
  case for its first consumer, and no bespoke path is built beside an engine mechanism (a second timer loop, a second
  registry, a direct write to the wire).
- **Data over code.** Content ids, names and numbers live in game data and config: no hardcoded item, NPC, quest or zone
  ids, no magic numbers a designer would want to change.
- **No empty middlemen:** a method whose whole body is "look up the id and delegate" does not exist; the caller resolves
  the actor and calls the controller.
- **A small, focused diff.** Do what the brief asks; no drive-by reformatting or refactoring; an unrelated problem or a
  duplicate you saw goes into the report, not into the diff. What your change makes dead (an old method, a config key, a
  test) is removed in the same change: no leftovers, no commented-out code.
- **A new class only when no owner fits,** with one job, in the folder its layer says, wired where the others are
  (`Program.cs` and the `tests/TestServices.cs` bundle). Names and style follow the neighbouring code; code comments are
  English and say only what the code cannot.

## Tests

- A behaviour change or a fix gets a test in the existing style: the `TestServices` bundle, `GameLoop.CreateManual` with
  virtual ticks (never a sleep), grouped by the service or controller. A fix gets the test that failed before it.
- Run `dotnet test tests/WebRpg.Tests.csproj --filter "Category!=Location"` (the `Location` tests only when the change
  touches location content or a mechanism they exercise). A failure in the flaky classes named in the root `CLAUDE.md`:
  re-run that class alone; a failure you cannot place: run the same on a clean `HEAD` (a disposable `git worktree add`)
  before blaming your change.
- Changed `GameData.Contracts` or `BattleSystem`? Also `dotnet build tools/LocationSync` and `tools/GameDataSync`: they use
  the same enums and types.
- A live check uses the `server-test` launch config (:5099, throw-away database), never :5000 (the release stack).
- Never report green without having run it; quote the result line.

## Docs that stay true with your change

`server/ARCHITECTURE.md`: add or move a line when you add a controller or a service or change an ownership.
`docs/PROTOCOL.md`: when a packet or a field changes (the client half belongs to the `developer` role: name it in your
report). A change to the database schema (an EF migration) or to persisted data hits the live database on release: say so
in the first line of your report.

## Lessons

- The server's tick timers (respawn, corpse, cast cadence) run up to ~2x slow while the machine is loaded (a vitest or dotnet test run, other dev servers): a wall-clock timing check of a live server is only valid on an idle machine; the unit tests use virtual ticks and are not affected.
