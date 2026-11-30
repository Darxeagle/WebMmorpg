# clientJS - the main game client

Plain JavaScript + PixiJS 8, runs in a browser and as a Telegram Mini App; the whole interface is drawn INSIDE the one canvas. This is the client players
get. `clientGodot` is frozen (secondary). How it is built, the layout and the status list: [README.md](README.md); every design decision:
`.claude/design/client-js/DECISIONS.md`; the port from Godot's onboarding work: `.claude/design/clientjs-main/DECISIONS.md`.

## Running it (from the repo root)

Two launch configs of `.claude/launch.json` (start them with `preview_start`, never with Bash):

| config | what | port |
|---|---|---|
| `server-test` | the game server of THIS checkout on a throw-away database `webrpg_agent` (the shared dev DB and port 5000 are not touched) | 5099 |
| `clientjs` | `clientJS/tools/dev.mjs 8200 --server=127.0.0.1:5099`: watch build + static server, proxies `/api` and `/ws` to 5099 | 8200 |

First time only (the server never migrates by itself; Postgres from `docker compose` must be up):
`cd server/src && dotnet ef database update --no-build --connection "Host=localhost;Database=webrpg_agent;Username=webrpg;Password=webrpg"`
(again after a server change that adds a migration). Page: `http://localhost:8200/?server=http://localhost:8200` (`&test=1` for the agent hook, `&counter=1` for the fps line, hidden for players). `&tgheader=1` pretends Telegram's header (status bar + Close / menu row) in a plain browser: use it with `--size=390x844` to check the portrait HUD.
Unit tests (no browser, no server): `cd clientJS && node node_modules/vitest/vitest.mjs run`; a fresh worktree has no `node_modules`: make a junction to
the main checkout's (`New-Item -ItemType Junction -Path clientJS\node_modules -Target <main>\clientJS\node_modules`) or run `npm install` in `clientJS`.
Production build: `node clientJS/tools/build.mjs` (do not rebuild `dist/` while the public `/play/` link serves it unless you mean to).

## Agent harness: run, drive, look

The machine's real Chrome (Edge as a fallback; headless by default, on the GPU) driven by **Playwright** (`playwright-core`, no browser download) through
`clientJS/tools/agent/`. The agent acts through real pointer and key events and reads the client's own state. Design and decisions:
`.claude/design/playwright-harness/DECISIONS.md`. First time after a checkout: `cd clientJS && npm install` (in the main checkout, see Lessons).

* `window.__game` (`src/perf/agentHook.js`, installed only when the URL has `?test=1`): `state()` (self, target, hotbar, inventory, quests, dialogue,
  gossip, shop, craft, discovery, chat, toasts, open windows...), `gui()` / `find(text)` (every visible widget with text, tooltip and CSS-px rectangle:
  the GUI has no DOM, so this is how you find a button), `entities()` (NPCs, monsters, players, loot with screen coordinates and quest markers),
  `net(n)` (last packets both ways), `errors()` (the client's error log), `toScreen` / `toWorld`.
* CLI, one command per call, the browser keeps running between calls (a background daemon owns it): `node clientJS/tools/agent/agent.mjs <cmd>`
  (`start [--fresh] [--size=WxH] [--headed]`, `login [--name=]`, `shot [name]`, `state [path]`, `gui [text]`, `ents [name]`, `click <x> <y>|<text>`,
  `tap <name>` / `act <name>`, `goto <wx> <wy>`, `key <Key>`, `type`, `eval`, `waitfor`, `net [--raw]`, `errors`, `stop`; the header of `agent.mjs` lists all).
  Pictures: `.claude/temp/clientjs-agent/<AGENT_ROUND or adhoc>/` (set `AGENT_ROUND=<feature>-<round>`, `AGENT_FEATURE` for the folder above it); open them with the Read tool.
  `errors` also lists what only the browser sees (console errors, uncaught exceptions, failed requests, HTTP >= 400, a closed socket); `net --raw` shows the raw WebSocket frames.
* The same as an MCP server `webmmorpg-js-client` (`.mcp.json`, `clientJS/tools/agent/mcpServer.mjs`) for the **player** agent: tools return a HUD
  summary, `screenshot` returns the image. It stays our thin server on top of Playwright (the official Playwright MCP cannot see a canvas-only GUI and
  is not registered, see D5 of the design notes). Its browser lives inside the MCP process and dies with it; every `start` is a new guest account.
* Scripts: `import { Agent } from './lib.mjs'` (`Agent.start`, `login`, `goto`, `click`, `clickText`, `clickEntity`, `key`, `state`, `waitFor`, `shot`, `errors`, `net`,
  and `stop`: ALWAYS stop it); scenarios live in `clientJS/tools/agent/scenarios/` (`first-hour.mjs`: guest -> Hearthfield onboarding quests, screenshots at each beat).
* `scenarios/first-hour.mjs` status: see `.claude/design/playwright-harness/PROGRESS.md` (last run through Playwright).
* Several agents at the same time: scripts and the MCP server need nothing (each has a private browser and profile); two CLI users need their own
  `AGENT_PORT=9444` (its own daemon, browser and profile). `AGENT_CHANNEL=msedge` / `AGENT_BROWSER=<exe>` pick the browser, `AGENT_GL=swiftshader` software GL.
* The built-in browser pane works too: open the page with `&test=1`, then `javascript_tool` calls `window.__game.state()`.

Controls (mouse scheme, the default): LEFT click selects an NPC / monster, RIGHT click walks and acts (talk, attack, pick up, gather); hotbar `1`-`5`, `Q` uses a
potion, `Enter` opens chat. Windows are modal: `Escape` closes them. Level 1 starts on the Dion town square (the `Spawn` point of `dion_world`, about (172, 245)).

## Rules

* The interface is in-canvas (`src/gui`); NOTHING of the DOM may overlap the animated canvas (Telegram's Android WebView hides it). Lobby screens are DOM and
  `display: none` while in game.
* Packets are decoded in `src/app/handlers`, stored in `src/model` (plain classes, no DOM, no network), sent only through `session.commands`. Views read models
  and emit intents; a window never talks to the network.
* A protocol change is mirrored in `src/net`, `docs/PROTOCOL.md` and the handler tests (`tests/handlers`); explicit JSON nulls are stripped at the router.
* Before adding "another one of X" (a window, a toast, a row) find the widget that already does the job (`gui/windows`, `gui/render`) and reuse it.
* Portrait is a mode of the gui, not a second client: `gui.portrait` (a pure function of the window size, `core/uiScale.js` `isPortrait`, height >= 1.15 x width) flips the
  layout live. The gui is laid out at `guiScaleFor`: upright the native 1080 x 1920 frame (360 x 640 UI px) fitted into the window, the UI space growing along the other axis (D12); landscape a 1920 x 1080 frame fitted and shown at x1.5, and ONLY scaled: every gui size is a fixed number of UI px, there are NO CSS-px floors (D16); the WORLD keeps the landscape `uiScaleFor` (`viewport.current()` has `scale`, `guiScale`,
  `portrait`). Windows have NO landscape layout: every window is one vertical sheet (`gui/windows/frame.js`, 348 UI px wide (the frame's 360 minus margins), bottom right corner; the strip against the right
  edge in a landscape window), touch targets 44 CSS px (`tapSize`). A new window builds one column for `innerW`; never a fixed wide or side-by-side layout. The HUD
  is ONE arrangement (`HudLayout.arrange`) whose pieces and sizes are the mobile upright design; `gui.portrait` and `hud.mobile` (`core/device.js`) only pick the variant, laid out around Telegram's header and bottom bar (D14, D16). Decisions: `.claude/design/vertical-ui/DECISIONS.md`.
* Item pictures are images by the server's `icon` id (`gui/render/itemIcon.js`, `iconStore.js`, `docs/ICONS.md`), never emoji; a missing file is the letter placeholder.
* Single map: Dion (`dion_world`, the Hearthfield story and content) is the only map; do not add map switching.
* The farthest zoom-out is capped per viewport so the screen never shows beyond what the server has spawned (`SERVER_VIEW_RADIUS` = SpatialGrid `CellSize` x `ViewRadiusCells` in `server/src/appsettings.json`, `minZoomFor` in `world/worldSpace.js`). Change the server grid and that constant together (a test checks it).
* Every ported or new player-visible feature gets a vitest file and one pass against the real server with the harness above.
* **No player-visible text in code.** Every word a player reads is an id in `locales/ui.csv` (`id,ru,en,note`), read with `t(id, {placeholders})` / `tn(id, count)` from `src/i18n/index.js`;
  one sentence is one id (no gluing parts), plural words go through `tn`, `t()` runs when a widget is built (never at module level), an id kept in data is marked `tid('...')`.
  A new string = a CSV row with `en` filled exactly and `ru` empty (the game-designer fills it) + the `t()` call; a literal that must stay hard-coded carries `// i18n-ok: why`.
  `npm run i18n:check` (also a vitest file) fails on a missing id, a hard-coded literal, a module-level `t()`, differing placeholders and an incomplete plural family.
  Look at a new gui in `?lang=xx` (the pseudo-language): every word must be in brackets and inside its box (text in a fixed-size box gets `Label` `fitMin`: it shrinks, never overflows; section headers use `caption()`). Server-sent text is not ours to translate. Details: README "Localization".

## Lessons

One line each, added by agents as the root CLAUDE.md "Lessons" section says.

- `server-test` answers 500 on `/api/auth/guest` until the database exists AND is migrated (see "Running it"): check the server log for `database "webrpg_agent" does not exist`.
- Left click does not walk (mouse scheme): use right click (`goto`, `act`); a click that only selects looks like "the click did nothing".
- Under load (a vitest run in parallel) the guest login and the dev server answer in 5-20 s: the harness waits are long on purpose; do not shorten them.
- The harness browser uses the machine's GPU (D3D11 on Windows; `AGENT_GL=swiftshader` forces software WebGL for a box without a GPU, which eats ~50% of a core per browser): the page is capped at 15 fps (`?fps=N`, env `AGENT_FPS`), and you MUST stop it when done (`agent.mjs stop`, `stop` in the MCP, `agent.stop()` in a script). A CLI daemon also exits after 60 idle minutes; a stuck one: kill the `node ... agent.mjs --daemon` process.
- Two CLI users on ONE `AGENT_PORT` share one daemon and browser (a second `start` replaces the first one's page). Give every concurrent CLI user its own `AGENT_PORT`; scripts and the MCP server never share.
- `npm install` run inside a worktree whose `clientJS/node_modules` is a junction REPLACES the junction with a real folder (the main checkout's stays untouched): install in the main checkout, or accept a full local install.
- Do not snap actors, shadows or plates to whole pixels: the map scrolls at sub-pixel positions, so snapped sprites hop against it when the camera moves (owner complaint 2026-10-29); give bodies, shadows and plates the exact world position.
- Check every gui change at BOTH `--size=390x844` (portrait) and `--size=844x390` (landscape); the harness cannot resize a running page from the CLI, a script can (`a.page.setViewportSize`).
- Bash tool commands must be ASCII: put Russian / non-ASCII text into files with the Write tool, never into a heredoc.
- A string `t()` reads at MODULE level (`export const LABEL = t('x')`) is the bare id on screen: the tables load after the modules are evaluated. Make it a function.
