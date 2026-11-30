# WebMmorpg

A small real-time online RPG for the browser and for Telegram as a Mini App: top-down 2D, a persistent world with monsters, quests, loot, crafting, a
journal, auto-battle that keeps playing while you are away, and a Telegram bot that calls players back. The game's texts (what players read) are in Russian;
code and documentation are in English (a few older design documents are still in Russian). It is a hobby project that is still changing quickly.

## Stack

* **Server**: C# on .NET 9 (ASP.NET Core, REST for login plus one WebSocket `/ws` with a JSON protocol), PostgreSQL through EF Core, a fixed-tick game loop.
* **Client** (`clientJS`): plain JavaScript and PixiJS 8, built with esbuild; the whole interface is drawn inside one canvas.
* **Telegram bot** (`tools/telegram-bot`): plain Node 20+, no dependencies.
* **Tools**: Node (map toolkit, map editor, test harnesses), Python (picture pipelines), a Godot client kept only as a frozen secondary client.
* **Release**: three Docker images (server, client host, bot) built by `release/publish.ps1`.

## What is in this repository

| Folder | What it is |
|---|---|
| `server/` | the game server (`server/src`), its architecture notes (`server/ARCHITECTURE.md`), auth docs (`server/docs`), SQL and seeding helpers |
| `shared/BattleSystem`, `shared/GameData.Contracts` | C# libraries the server and the data tools share: the skill / buff engine and the game data types |
| `shared/maps` | the game's map `dion_world` (map data, server geometry, the baked tile pyramid) and two small tables the map tools read |
| `shared/art-cache`, `shared/icons`, `shared/sprites` | the pictures the game serves: monster / NPC pictures, item icons, character sprite sets |
| `shared/bot` | the bot's texts, the nudge data (messages, rules, hero names) and its three profile pictures |
| `clientJS/` | the main client: browser and Telegram Mini App (`clientJS/README.md`), with unit tests and a Playwright-based test harness |
| `clientGodot/` | the old Godot client, frozen; still holds the map bake tool that `tools/map-agent` calls |
| `headlessClient/` | a headless client that plays through the same protocol (an MCP server for agents, plus protocol tests) |
| `tools/` | `map-agent` (design and publish maps from JSON), `map-editor`, `world-map`, `telegram-bot`, `GameDataSync` and `LocationSync` (pull game data from the author's Google Sheet into `server/src/Data/config`), dev web servers and compose files |
| `art/` | the picture pipelines' code only: `scripts/` (with tests), `pipelines/` (ComfyUI workflows), `sprites/archetypes.json`, and the area's `CLAUDE.md` |
| `.claude/`, every `CLAUDE.md` | how the project is worked on with Claude Code agents: roles, skills, a hook, launch configs, the rules of each area (see "Working with agents") |
| `docs/` | the wire protocol (`PROTOCOL.md`), icons spec, client auth |
| `release/` | Dockerfiles, nginx config and the compose file of the release stack, and `publish.ps1` |
| `tests/` | the server test suite (xUnit) |
| root files | `docker-compose.yml` (PostgreSQL for development), `static.nginx.conf`, `.mcp.json` (MCP servers for Claude Code: headless client, clientJS harness, map-agent) |

## Quick start (development)

You need .NET 9 SDK, Node 20+ and Docker.

```bash
# 1. PostgreSQL (database webrpg, user and password webrpg, bound to 127.0.0.1:5432)
docker compose up -d postgres

# 2. The schema (the server never migrates by itself); once, and again after a new migration
dotnet tool install --global dotnet-ef
cd server/src && dotnet ef database update && cd ../..

# 3. The server on http://0.0.0.0:5000 (set WEBRPG_URLS=http://127.0.0.1:5000 to keep it on loopback)
dotnet run --project server/src
```

`dotnet run` uses the Development profile (`server/src/Properties/launchSettings.json`), which signs login tokens with the development key in
`appsettings.Development.json`. That key and the database password are public placeholders: **do not expose such a server to the internet**. Any other way of
starting the server is Production and refuses to start without a real `Jwt:Secret`.

```bash
# 4. The client: dev build with watch + a static server that also proxies /api and /ws to the game server
cd clientJS && npm install
node tools/dev.mjs 8200
# open http://localhost:8200/?server=http://localhost:8200      (production build: node tools/build.mjs)
```

New players start in the town of Dion on `dion_world`. The server loads game data from `server/src/Data/config/*.json` and the map from `shared/maps`, so no
game data has to be downloaded.

**The bot** (optional) answers `/start`, `/play`, `/help`, `/notify` and sends the nudges the server asks for. It needs a bot token from @BotFather
(see Secrets below): `node tools/telegram-bot/apply.mjs` (dry run of its profile), `node tools/telegram-bot/bot.mjs` (the service; talks to the real Telegram). Details:
`tools/telegram-bot/README.md`.

**The release stack** (`release/`): `release/docker-compose.yml` runs the server (:5000), the bot and the client host (:8080, the game at `/play/`) from images
`webrpg-server:release`, `webrpg-client:release` and `webrpg-bot:release`. `release/publish.ps1` is the author's own deploy script (Windows PowerShell, Docker, a `develop`
branch that it copies to a `release` branch, the PostgreSQL container of the root compose file): read it before running it, it is a reference for how the images are
built and not a one-click installer. To build one image by hand, run `docker build -f release/Dockerfile.server -t webrpg-server:release .` (and `Dockerfile.client`,
`Dockerfile.bot`) from the root of a clean checkout.

## Tests

```bash
dotnet test tests/WebRpg.Tests.csproj --filter "Category!=Location"     # the server suite (about 1300 tests, an in-memory database: PostgreSQL is not needed)
cd clientJS && node node_modules/vitest/vitest.mjs run                  # client unit tests (no browser, no server)
cd tools/telegram-bot && node --test                                    # the bot, against a fake Telegram and a stub game server
```

More: the map toolkit (`cd tools/map-editor && npm install`, then `cd ../map-agent && npm test`; it borrows the editor's vitest); the picture pipelines (from `art/scripts`:
`python -B -m unittest discover -s sprite_pipeline/tests`, also `-s local_sheet/tests` and `python -B -m unittest test_decor`; Python 3.13 with Pillow, numpy, scipy, requests).
`tests/Locations` (trait `Category=Location`) are per-location content tests: `--filter "Category=Location"`.

Known gaps in the suite, on purpose and still red:

* `ItemIconKeyTests.ShippedItems_*`: 38 items have no icon picture yet.
* `AchievementTests.TheBossRows_*`: the newer bosses have no achievements yet.

Some tests of the picture scripts and the map toolkit skip themselves because they need inputs that are not in this repository (see "Not included"). Some tests of
`art/scripts/sprite_pipeline` are red in the author's own checkout too; that is not investigated yet.

## Secrets

Nothing secret is in the repository, and no tool prints a secret. Keys are read from `dotnet user-secrets` of `server/src` (the `UserSecretsId` is in the project file) or from
environment variables (`__` stands for `:`):

| Key | What for |
|---|---|
| `Jwt:Secret` (`Jwt__Secret`) | signs the players' login tokens; at least 32 characters, required outside Development |
| `Telegram:BotToken` (`Telegram__BotToken`, bot also `WEBRPG_TELEGRAM_BOT_TOKEN`) | Telegram Mini App login and the bot |
| `Bot:InternalSecret` (`Bot__InternalSecret`) | shared by the server and the bot for `/internal/bot`; at least 32 characters |
| `Bot:Username`, `Engagement:Mode`, `Engagement:AllowlistTelegramIds`, `Engagement:BannerEnabled`, `Engagement:AllowSuffices` | bot link and the nudge settings (the mode defaults to `off`) |
| `ConnectionStrings:DefaultConnection` | the database, default `Host=localhost;Database=webrpg;Username=webrpg;Password=webrpg` |
| `OPENAI_API_KEY` | only the picture scripts and `tools/world-map` that call OpenAI |
| `tools/GameDataSync/service-account.json` | a Google service-account key for the author's game-data Sheet (git-ignored; without it the two sync tools do not work) |

Other settings: `WEBRPG_URLS`, `WEBRPG_CORS_ORIGINS` (server), `WEBRPG_SERVER_URL`, `WEBRPG_MINIAPP_URL`, `WEBRPG_BOT_TEXTS`, `WEBRPG_ENGAGEMENT_DATA` (bot).
The default Mini App and server addresses in the client and the bot point at the author's own deployment; override them with the settings above.

## Working with agents

The project is built by its owner chatting with Claude Code. What steers the agents is in this repository, so you can read how it works. Roles are thin agents in
`.claude/agents/` that any chat calls in the background, without asking the owner:

* `product-manager`: what to build next and why (roadmap, briefs, acceptance, launch)
* `game-designer`: mechanics, balance, quests, NPCs, story, player texts, location content
* `level-designer`: a map's topology and look, through `tools/map-agent`
* `artist`: characters, icons, UI and map pictures; the graphics audit is always a separate run
* `server-developer`: the only role that edits server code; strict about reuse
* `developer`: all other code (clients, tools, web, the Telegram bot)
* `tester`: tests, bug hunting, root causes; never patches game code
* `player`: plays the game like a player, through the headless client or the real one
* `curator`: keeps docs, memory, skills and agent files small and true

The rules live in the `CLAUDE.md` of the root (who does what, how a chat runs a task, hard rules such as "nobody commits or publishes unless the owner asks") and of each area
folder (`server/`, `clientJS/`, `clientGodot/`, `art/`, `tests/`, `tools/map-agent/`); an agent reads the one of the folder it works in. `.claude/skills/` holds the commands
that open a chat in a role (`product`, `designer`, `developer`, `artist`, `curator`) and the `publish` and `refactoring` skills. `.claude/hooks/allow_rm_in_project.py` is a hook
that auto-approves a plain `rm` whose targets all sit inside the project. `.claude/launch.json` lists the dev servers the roles start, `.claude/agent-memory/` is the tester's memory.

The roles refer to folders that are not published here (`product/`, `bugs/`, `game-design/`, `.claude/design/`), and `.claude/agents/curator.md` and `game-design/CLAUDE.md` are
not published either: those pointers are dead in this copy.

## Not included

This is a cut of the author's working repository. Left out on purpose: internal design notes, plans and bug logs (`product/`, `bugs/`, `game-design/`, `.claude/design/`) and the
author's machine-local Claude Code settings (`.claude/settings.local.json`); the raw art references, generation outputs, candidates and galleries (`art/` keeps code only); the hero
reference sheets (`art/sprites/sources/heroes`); the retired and archived maps (only `dion_world` ships, plus a few files that tests read). So:

* Some picture-pipeline scripts need inputs you do not have (the nine hero sheets for `forge` and `local_sheet`, the decor library, ComfyUI models) and their tests skip.
* `tools/map-agent`'s bake step needs the Godot editor and an imported `clientGodot` project.
* Many comments and some documents point at internal notes (`.claude/design/...`, `bugs/...`, `product/...`, `game-design/...`) that are not in this repository. They are history
  and rationale only; nothing builds or runs from them.

## License

No license is granted. All rights reserved by the author.

This covers the pictures too (sprites, icons, maps, the Warlord included): they are shown here for reading, not for reuse.
