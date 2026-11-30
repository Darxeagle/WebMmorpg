# WebMmorpg

**The main game client is `clientJS`** (plain JS + PixiJS, browser and Telegram Mini App; `clientJS/CLAUDE.md`). `clientGodot` is frozen (no new features, not in the default checks); it is still the home of the map bake, gallery and tour tools (`clientGodot/CLAUDE.md`).

Documentation (READMEs, notes, decision logs, doc comments) is written in **English**. The owner chats in Russian, and texts players read are Russian.

## Tests

```bash
dotnet test tests/WebRpg.Tests.csproj --filter "Category!=Location"
```

That is the default run. `tests/Locations/**` (trait `Category=Location`) are per-location content tests: run them only when a change touches location content or a mechanism they exercise directly. Flaky under load, each passes in isolation (not root-caused): `NpcSkillTests`, `CivilianNpcTests`, `MerchantTests`' `HunterCivilian_*`, `EquipmentStatsTests`, `SkillCastTests`: re-run a failure there filtered to its class before blaming your change. Client unit tests: `cd clientJS && node node_modules/vitest/vitest.mjs run`. More in `tests/CLAUDE.md`.

A `CLAUDE.md` in a folder (`clientJS/`, `clientGodot/`, `art/`, `server/`, `tools/map-agent/`, `game-design/`, `tests/`) loads when you work there: the rules and checks of that area live in it, not here.

## Who does what

Roles are agents in `.claude/agents/`. Any chat calls them in the background.

| Role | Does | Knowledge lives in |
|---|---|---|
| **product-manager** | what to build next and why: priorities, roadmap, briefs, acceptance, launch | `product/` |
| **game-designer** | mechanics, balance, quests, NPCs, story, player texts, location content and data | `game-design/` |
| **level-designer** | a map's topology and look (`tools/map-agent`) | `tools/map-agent/CLAUDE.md` |
| **artist** | characters, icons, UI and map pictures; the graphics audit (always a separate run) | `art/CLAUDE.md` |
| **server-developer** | all server code; strict: reuse, no duplication; reports the classes added and the places changed | `server/CLAUDE.md` |
| **developer** | all other code: clients, tools, web, the Telegram bot | the `CLAUDE.md` of the folder |
| **tester** | tests, bug hunting, root cause in `bugs/`; never patches game code | `tests/CLAUDE.md` |
| **player** | plays the game as a player: the headless client or the real client | its file |
| **curator** | keeps docs, memory, skills and agent files small and true; proposes, changes on the owner's go | its file |

The owner opens a chat in a role with `/product`, `/designer`, `/developer`, `/artist` or `/curator` after `/clear`.

## How a chat runs a task

- **The owner's words decide.** "Сделай", "выполни", "построй", "реализуй", "добавь", "исправь", "разработай" = execute to a working result; never ask "shall I build it?". "Придумай", "продумай", "проработай", "предложи", "давай придумаем", "как бы нам", "нужно добиться", "что если" = discussion: a short take with one recommendation; an idea worth keeping goes to the role's list (`product/ROADMAP.md` "Ideas for later", `game-design/IDEAS.md`); nothing is built.
- **The chat calls the roles it needs as background agents, without asking the owner.** Independent agents run in parallel, dependent ones one after another; one agent per area at a time. A brief: the goal, a checkable done criterion, the files to read, the report at most ~30 lines, no progress messages; questions to the owner come back in the report.
- **The chat does not do the work itself:** no reading or grepping code beyond what a brief needs. It checks a result from the report's test line and change summary, sends a checker agent when in doubt, and answers the owner in a few lines in Russian. A one-sentence change outside the server is done directly, without an agent.
- **A worktree** when the owner says so, or when the chat judges a task long or parallel to other work.
- Ask the owner only what has no safe default, once, in one batch. Search with Grep, read big files in parts, cut command output.

## Hard rules

- **Never hand-edit `shared/maps/*`**, not even one line: change the map-agent work copy and `publish` again.
- **Server code is edited only by server-developer**: `server/**`, `shared/BattleSystem`, `shared/GameData.Contracts` and their tests. The generated `server/src/Data/config/*.json` come only from `LocationSync build`.
- **Nobody commits, pushes, merges or publishes unless the owner asks** (publish: on the owner's request or confirmation).
- **Temporary files** (pictures, scratch renders, logs, throwaway scripts) go to `.claude/temp/<feature>/<stream>/` (git-ignored, never committed), not into tracked folders and not into the session scratchpad; delete a feature's folder when it ships. Commit a picture only when a committed document links to it.

## Before committing graphics changes

If a change touches how the map looks (`clientJS/src/render/**`, `clientJS/src/bake/**`, `clientGodot/src/world/**`, a map's `.client.json`) and the owner asks to commit, run `python -B art/scripts/visual_audit_state.py status` first. On STALE or NEVER say the visual audit has not been run on these graphics and offer it (the `artist` role, audit mode); never start it unasked: it is slow.

## Lessons

When something cost a retry more than once, record it in this order: (1) a check that catches it (a test, a validator, a guard in a script); (2) one line in the **Lessons** section of the `CLAUDE.md` of the folder it concerns (create a short one there if none exists; this file only holds rules every session needs); (3) nowhere, if it was a one-off. Each Lessons section stays under ~30 lines; the curator folds them into the rules or removes them. A preference of the owner is not a lesson: it goes to Claude's memory.
