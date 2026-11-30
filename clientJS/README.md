# clientJS - the browser / Telegram Mini App client

The main game client (since 2026-10-27; `clientGodot/` is frozen and kept as a secondary client, see `.claude/design/clientjs-main/DECISIONS.md`). A pure-JavaScript client; how an agent runs, drives and screenshots it is in [CLAUDE.md](CLAUDE.md).
It talks to the same server (REST auth + the `/ws` JSON protocol), draws the baked map of each location as a tile
pyramid, and renders everything else with PixiJS (WebGL). Goals: **fast load** and **cheap runtime** inside Telegram's
WebView on mid/low-end phones.

Design notes and every decision with its reason: `.claude/design/client-js/DECISIONS.md`
(research reports next to it in `reports/`). This README is the how-to and the status.

## Run it

```bash
cd clientJS
npm install                 # once: pixi.js (runtime), esbuild + vitest (dev). Nothing else.
node tools/dev.mjs 8200     # build in watch mode + dev server
```

Open `http://localhost:8200/?server=http://localhost:8200` (the game server must be running on port 5000, see the
root README). The dev server serves `dist/`, mounts `../shared/{maps,art-cache,sprites}` like `static.nginx.conf`, and
**proxies `/api` and `/ws` to the game server** (`WEBRPG_DEV_SERVER=host:port` changes the target). The proxy exists
because the game server's CORS allow-list only has ports 8080, 8082 and 8443.

| command | what |
|---|---|
| `node tools/dev.mjs [port]` | dev build (unminified, source maps) + server, default port 8090 |
| `node tools/build.mjs` | production build into `dist/`: code splitting, content-hashed names, prints raw / gzip / brotli per file |
| `node node_modules/vitest/vitest.mjs run` | unit tests (no browser, no server needed) |

`CLIENTJS_OUT=<dir>` makes `build.mjs` / `dev.mjs` write somewhere other than `dist/` (use it when several builds
run at the same time). Demos: `/demo/render.html` (renderer + baked map with fake sprites) and `/demo/world.html`
(the world with the real handlers and controllers, `?offline=1` for a fake world).

URL flags: `?server=<url>` / `?static=<url>` (game server / static host), `?perf=1` (measurement overlay),
`?tglogin=0` (no automatic Telegram login), `?trace-net` (log packet types), `?tgfullscreen=0|1`, `?enter=1` (the bot's "Enter the game" button: an
account with exactly one character skips the lobby and enters it, once per page life; none or several characters show the lobby as usual, `app/appFlow.js` `directEntryId`).
Defaults without flags: a local dev host uses `http://<same host>:5000` and its own origin; any other host uses the
production URLs of the Godot client.

## Telegram

`src/telegram/shell.js` ports the page shell of `clientGodot/web/telegram_shell.html` (expand, header/background
colour `#d9b774`, no swipe-to-close, fullscreen on Android/iOS, safe-area insets as CSS variables, `ready()`).
Login: inside Telegram the client posts `initData` to `POST /api/auth/telegram` on every start; outside Telegram
there are email/password, guest, and guest-claim (same as Godot). The server needs `Telegram:BotToken` and the
Mini App's origin in `WEBRPG_CORS_ORIGINS` (deployment steps: `clientGodot/docs/telegram-mini-app.md`).
**None of this has run inside a real Telegram client yet.**

Bot engagement strip (`.claude/design/bot-engagement/DECISIONS.md` D3 / D6): when the server says the Telegram bot cannot write to the player
(`AuthResult.botReachable === false`, kept in `session.botReach`), an in-canvas strip under Telegram's header asks them to allow the bot
(`WebApp.requestWriteAccess`, then `ReportWriteAccess`) or to open its Start link, after the first level-up or 5 minutes of play (at once on every later launch once it was shown on this device).
Pressing either button turns the strip into a prompt that hangs as the FIRST row of the HUD quest tracker («Разрешите боту отправлять сообщения»,
`gui/hud/botBanner.js` + `questTracker.pin`) for the rest of that launch, and a tap on it ALWAYS asks Telegram's popup (only a client too old for the popup gets the
chat link) until the bot can write; the next launch starts with the big strip again (the press is not remembered). It asks `RequestBotReachability` every 30 s while either shows and
on Telegram's `activated` event, never shows outside Telegram, and is gone for the page life once the bot can write. One flag per Telegram user in localStorage
(`webrpg.botBannerSeen.<id>`) remembers "the strip was shown". A player who BLOCKED the bot (`AuthResult.botBlocked`, `BotReachability.blocked`) gets the strip at once, with only the "open bot"
button, and a tap on the quest entry opens the chat (the block is lifted there); a block reported later by a poll (also asked on Telegram's `activated` event) brings back a prompt that had gone. Code: `model/botReachability.js`, `logic/botBanner.js`, `app/controllers/botBannerController.js`, `gui/hud/botBanner.js`. Its texts and
timing are the designer's (`shared/bot/engagement/`): the client carries a generated copy, `src/data/botBanner.json`, because the release
image builds `clientJS` alone; after the designer edits those files run `node tools/syncBotBanner.mjs` (a vitest fails on drift). The sync also turns the
bot's Telegram HTML (tags, entities) into plain text once, so the copy holds exactly what the canvas draws.

Auto quests (`.claude/design/auto-hero/BRIEF.md`; `docs/PROTOCOL.md` "Auto quests"): a quest with no giver that the server itself offers a hero when a condition holds. `AutoQuestOffers` (the WHOLE offered list, sent in the
spawn burst and whenever it changes, handled in `app/handlers/dialogHandlers.js`) lands in `model/questModel.js` `autoOffers`. Each offer is a glowing row at the top of the quest tracker («Новое задание» over the quest
name, `gui/hud/autoQuestRows.js`, a `questTracker.pin` row on `TrackerNote` with a breathing `Glow` halo), there exactly while the list holds the quest. A tap on it makes the HUD emit `openAutoQuest(questId)`; the windows
(`gui/windows/questDialogue.js` `showAuto`) open the ordinary quest-offer window with no NPC (title «Новое задание», the quest text, picture link, rewards), and Accept sends `AcceptAutoQuest {questId}`. The server
answers with `QuestLog` and a shorter offer list, not an `NpcDialogueClose`, so the window and the row follow the list. After that it is an ordinary quest of the tracker (a hand-in at its finisher).

## Serving it publicly (Telegram test)

The permanent Cloudflare tunnel already maps `webrpg.darxeagle.com` -> the static nginx container (port 8080) and
`webrpg-server.darxeagle.com` -> the game server (port 5000). To serve the client at `https://webrpg.darxeagle.com/play/` (the registered Mini App URL; `/js/` is an alias and the Godot web export moves to `/play-godot/`):

```bash
node clientJS/tools/build.mjs
docker compose -p webmmorpg -f docker-compose.yml -f tools/docker-compose.playjs.yml up -d --no-deps static
```

This recreates only the `static` container (keeps `/play/`, the main checkout's maps/art/sprites, and adds this
worktree's `shared/maps` as the fallback plus `clientJS/dist` at `/js/`). The game server must run on port 5000 from
a checkout that has the code you want. The page talks to `https://webrpg-server.darxeagle.com`, which already allows
the origin `https://webrpg.darxeagle.com`. The Mini App URL in BotFather stays `https://webrpg.darxeagle.com/play/?server=...&static=...`. Telegram auto login needs the bot token on the server machine (never in a chat or a
commit): `cd server/src && dotnet user-secrets set "Telegram:BotToken" "<token>"`, then restart the server. Without
it the endpoint answers 503 and the login screen offers email / guest. A public deployment exposes the dev database
to anyone with the URL (see `clientGodot/docs/telegram-mini-app.md`, "Security").

## Layout

```
src/boot.js        first chunk: paints the login screen, loads the game on demand
src/app/           App (screen state machine), game modules, packet handlers, controllers (stick, auto-attack, auto-battle, ...)
src/net/           config, auth REST, WebSocket, reconnect, commands (the outgoing vocabulary), router, session, clock
src/model/         plain models with Godot-named events (no DOM, no network)
src/logic/         pure helpers (stats text, swing maths, stick maths, tooltips ...)
src/ui/            plain-DOM lobby screens (login, characters, guest link, confirm), components, viewport, theme.css (no framework)
src/gui/           the in-game interface drawn INSIDE the Pixi canvas (HUD, windows, chat, stick, on-screen keyboard); gameGui.js assembles it
src/world/         game world: draw-list builder, sprites + animator, picking, pointer/keyboard input, camera
src/bake/          baked-map manifest, LOD choice, tile cache/loader, flat fallback for maps without a bake
src/render/        the only code that imports PixiJS: WorldRenderer, textures, DPR ladder
src/perf/          ?perf=1 overlay and marks
src/i18n/          the localization runtime: t / tn / tid, language detection, the pseudo-language, the language list (languages.js)
locales/ui.csv     every string the client shows: one row per id, one column per language (id,ru,en,note)
tools/i18n/        the CSV reader, the esbuild plugin that turns the table into language tables, and the check (npm run i18n:check)
```

In game NOTHING of the DOM may overlap the animated canvas (Telegram's Android WebView hides the canvas under any DOM element, D21):
the lobby screens are `display: none` while the world runs, the debug badge, fps counter, `?perf=1` overlay and connection strip are
drawn in the canvas, and anything DOM that must appear (the debug panel, the guest account dialog) pauses the world while it is open
(`world.pause(reason)` / `resume(reason)`).

Rules: models never touch DOM or network; the game code builds a plain draw list and the renderer draws it
(Pixi stays swappable); packets are decoded in `src/app/handlers`, sent through `session.commands` only.

## Localization

Every word a player reads is a string id, never a literal in the code. The texts live in ONE file, `locales/ui.csv` (UTF-8, columns
`id,ru,en,note`; a spreadsheet opens it as it is). `en` is always complete and is the fallback; an empty `ru` cell means "not translated yet"
and the player sees English there (never an empty button). `note` is for translators: where the string shows, what each `{placeholder}` is.

```js
import { t, tn, tid } from '../i18n/index.js';
t('window.shop.title')                        // a text
t('quest.report_to', { name: npc.name })      // "Report to {name}"
tn('inventory.item_count', 3)                 // plural: rows inventory.item_count.one / .few / .many / .other ({count} is filled in)
tid('item.use.button')                        // an id kept in DATA (a catalog row) and passed to t() later; the check counts it as used
```

* Call `t()` when a widget is BUILT or its text is set, never at module level (the tables arrive before the first screen, not before the modules
  are evaluated): a text constant becomes a function (`offlineText()`), or the constant holds an id marked with `tid()`.
* One sentence is one id with placeholders; never glue sentence parts in code (`'Report to ' + name`), word order differs between languages.
  Plural words always go through `tn` (Russian has four forms; the language's `Intl.PluralRules` pick one).
* Which language: `?lang=` in the URL, the player's saved choice (the language control: Settings window, login card), inside Telegram the
  user's `language_code`, else `navigator.language`, else English. A language change reloads the page. `?lang=xx` is the pseudo-language:
  every English string in brackets, accented and 30 % longer, computed at run time. Any word on screen that is NOT in brackets is hard-coded;
  a cut-off one overflows in Russian too.
* The tables are generated in memory from the CSV by an esbuild plugin (`tools/i18n/esbuildPlugin.mjs`): the dev server rebuilds when the CSV
  changes, nothing is generated into the source tree. Only the current language and English are downloaded.
* New language = one new column in `locales/ui.csv` + one line in `src/i18n/languages.js` (the code, the language's own name). Nothing else.
* `npm run i18n:check` (also a vitest file, so the normal test run fails on it): an id used in code but missing from the table, an empty `en`
  cell, placeholders that differ between languages, a plural family without its forms, `t()` at module level, and any literal that reads like
  player text and is not behind an id. A literal that is deliberately not translated carries `// i18n-ok: why` on its line or the line above.
* Text in a box of fixed size (a button of a given width, a round or square button, a hotbar slot, a window title, a bag caption) must not run
  out of it in a language with longer words: give the `Label` `fitMin` (UI px): the font shrinks from the style's size down to `fitMin`, a word
  is never broken in the middle, and only below the floor is an over-wide word cut with an ellipsis. `Button` does it by itself for a given `w`,
  a square and a slot; a new fixed-width label does it with `fitMin`. Look at the new gui in `?lang=xx` at `--size=390x844`.
* Section headers go through `caption()` (`gui/windows/parts.js`): capitals are made by the code, a table cell's own case does not matter.
* Not translated on purpose: texts the SERVER sends (quest and item names, NPC lines, chat, error messages of the API), the debug panel, the
  agent / admin tools, log lines.
* Tests start in English with the real table (`tests/setup/i18n.js`); a test that needs another language calls `useLanguage('ru')`
  (`tests/helpers/locale.js`).

## Maps

A map with a committed bake (`shared/maps/<id>/<id>.bake/`) is drawn from its WebP tiles (512 px, three levels of
detail), fetched lazily: only the 8 KB manifest, then the tiles in view (at most one GPU upload per frame, 48 MiB
cap). The bake is made by the Godot tool (`godot --path clientGodot res://tools/bake_map.tscn -- --map=<id>`), not by
this client. A map without a bake, or with a failing one, is drawn by a simple flat fallback from
`<id>.client.json`.

## Measuring

`?perf=1` shows (drawn in the canvas while the world runs) frame time (avg / p95), draw calls, resident tiles, texture MiB, heap, and marks for boot, bundle
parsed, renderer ready, first tile, first frame (`window.__perf`). `node tools/build.mjs` prints the bundle sizes.
All numbers taken on a desktop are a proxy; phone numbers need a real device inside Telegram.

## Parity with the Godot client

Done: login (email, guest, guest-claim, Telegram), character list/create, world with baked map, entities with
sprites/halo/plates, mouse and joystick schemes, on-screen stick, auto-attack, auto-battle (server), targeting, hotbar,
skills incl. ground aim, chat, buffs, quests tracker, inventory/shop/gossip/quest/settings windows,
reconnect, session replaced, perf overlay.

Onboarding tolerance slice (the server's learned skills and use-item, `.claude/design/onboarding/DECISIONS.md` D5): the hotbar shows learned
and locked skills only (locked = dimmed, "Ур. N", a press flashes "Откроется на уровне N"; the number keys count the displayed slots; no
`LearnedSkills` received = every catalog skill as before), a 3 s "Новый навык: <name>!" toast on `SkillLearned`, the "Использовать" button
in the inventory (`UseItem`, `ItemUsed` / `ItemUseRejected` / `ActorHealed`), the new objective verbs and the "Навык:" reward part. NOT
ported yet: nothing of the onboarding list.

Onboarding port (`.claude/design/clientjs-main/`): crafting (gossip "Craft" row, craft window, `CraftOpen` / `CraftItem`), the journal (discovery log + achievements, "Журнал" in the hamburger menu, one-shot toasts), repeatable-quest tag / "done today" / times completed (the bounty board is the same quest windows), the "MAX" exp bar from `ExpUpdate.maxLevel`, the item cooldown countdown on the Use button, the Q key (quick-use potion), and the Russian hint line (device-local, once per character). Windows and HUD pieces are drawn in the canvas like the rest.

Known gaps / differences:
- Cast and channel arcs are drawn as a bar under the HP bar; the aim reticle is a solid ring; no walk sway.
- No Canvas2D fallback: without WebGL2 the client shows an error.
- Portrait (a phone held upright) has its own gui layout since the vertical-UI work: `core/uiScale.js` `isPortrait` / `guiScaleFor`, bottom-sheet windows, the Lineage-style
  inventory, a portrait HUD; decisions in `.claude/design/vertical-ui/DECISIONS.md`. Not verified on a real phone or in Telegram's WebView.
- Not verified anywhere: a real phone, Telegram's WebView, touch multi-touch, soft keyboard, real emoji fallback on old
  Android, phone FPS and memory.
- NPC animated sprite sets (`/sprites/index.json`) are read but today's index is empty, so that path is untested.
- The Warlord set is ONE row of four frames facing right (a 37 KB PNG; a WebP conversion is a later step): the figure is mirrored by the heading's
  left / right (`facingLeft`, the owner's 1-degree rule: within 1 degree of straight up or down it keeps its last facing), it never turns to face the
  viewer or turn its back. Same rule as `clientGodot` (`docs/sprites.md`).
- Dion (`dion_world`, with the Hearthfield story and content) is the only map (new characters start there; there is no teleport). Its committed bake is about 30 MB on disk (WebP tile pyramid), so a client only ever downloads the tiles near the view.
