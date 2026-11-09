# clientGodot — Godot port of the WebMmorpg client

The game client: a native Godot 4 app that talks to the game server over REST auth and the `/ws` JSON protocol. Written in
typed GDScript, **Godot 4.7** (GL Compatibility renderer; the world is a 3D scene of camera-facing billboards seen by an orthographic camera
straight above, the map drawn as a parchment map; the UI is 2D; web export must work). Agents: read [CLAUDE.md](CLAUDE.md) before touching files here.

```
godot --path clientGodot            # run it  (or open clientGodot/project.godot in the editor and press F5)
```

## Where does it connect?

Resolved at startup by the `Config` autoload ([src/core/config.gd](src/core/config.gd)), first hit wins:

| source | example |
|---|---|
| command line (after `--`) | `godot --path clientGodot -- --server=http://192.168.1.5:5000 --static=http://192.168.1.5:8080` |
| page URL query (web build only) | `http://host:8082/?server=http://host:5000&static=http://host:8082`; a phone needs `https://host:8443/?server=https://host:5443&static=https://host:8443` ([docs/web-build.md](docs/web-build.md)) |
| environment | `WEBRPG_SERVER_URL`, `WEBRPG_STATIC_URL` |
| `user://client.cfg` | `[network]` `server=...` `static=...` |
| default | debug build / editor → `http://localhost:5000` + `http://localhost:8080`; release → the `darxeagle.com` deployment |

With a stored login, `-- --enter` (or `--enter=<character name>`) goes straight into the world instead of stopping at the character list;
`tools/record_client.ps1` does that and records it with the engine's movie writer (`--write-movie`).

The same order also picks **which bundled sprite set the players wear**: `--player-set=<id>` (after `--`), `WEBRPG_PLAYER_SET`,
`[sprites]` `player_set=...` in `user://client.cfg`, default `warlord` (`Config.player_set`; an id that does not match the
set-id pattern `^[a-z][a-z0-9_]{2,40}$` is ignored with a warning, because it becomes part of a `res://assets/player/<id>/set.json`
path). Only `warlord` is bundled now (the alternative player sets were removed on 2026-10-20; they are in git history).

"static" is the origin that serves `/maps/<id>/<id>.client.json` and `/art-cache/*.png` (the `static` nginx service of
`docker-compose.yml`, port 8080). When running from the repo (editor / `--path clientGodot`) these two folders are read
**straight from `../shared/`**, so for local play you only need the game server. Downloaded assets are cached in
`user://asset_cache`.

Against the **real server** (`docker compose up -d postgres`, then `dotnet run --project server/src`) just run the
client; `localhost` is rewritten to `127.0.0.1` on purpose: Godot resolves `localhost` to IPv6 first and doesn't fall back
to IPv4 the way a browser does, while Kestrel and `devserver.py` listen on IPv4 only. `-- --trace-net` prints every packet
type sent/received.


## Architecture

No class owns everything: models, views, the socket, targeting, the hotbar, input and the reconnect loop are split along
these seams:

```
server ──ws──▶ NetworkClient ──▶ Session.router ──▶ handlers/*  ──writes──▶  GameState (models, signals)
                                                                                   │ signals
player ──mouse/keys──▶ WorldInput ─▶ WorldClickController ─┐                       ▼
HUD buttons ──signals──▶ GameHud ──────────────────────────┴▶ GameCommands ──▶ views (world scene + HUD scenes)
```

* **Models** (`src/model/`) are plain `RefCounted` data with change signals. They never draw and never touch the
  network. `GameState` bundles them; `WorldModel` owns everything in view and emits spawn/despawn signals.
* **Views follow models.** HUD panels and the world listen to model signals and re-render; nothing pokes a view from
  a long chain of `if msg.type == ...` branches.
* **Packet handlers** (`src/app/handlers/`) register the packet types they own in a `MessageRouter`:
  `WorldHandlers`, `CombatHandlers`, `PlayerHandlers`, `DialogHandlers`, plus the lobby routes in `Session`.
* **Commands** (`src/net/game_commands.gd`) are the player's whole outgoing vocabulary, one method per packet.
* **Controllers** are small and testable: `TargetingController`, `HotbarController`, `WorldClickController`, and for the
  joystick scheme `StickMoveController` (stick -> `MoveDir` / `StopMove`), `AutoAttackController` (Auto-attack, on the client)
  and `AutoBattleLink` (the switch to the server-side Auto-battle); see [Input and controls](#input-and-controls).
* **`App`** ([src/app/app.gd](src/app/app.gd)) is only the screen state machine (login → characters → game), reconnect and
  the guest-account claim flow.
* **Shared pieces instead of copies:** `ActorModel` (the base of `PlayerModel` and `NpcModel`),
  `TokenView` (the billboard-token base shared by NPCs, players, resource nodes and loot), `BuffChip`/`BuffChipRow`,
  `TooltipBox` (skills, buffs, items and NPC info all use it), `ListRow` (shop buy/sell, gossip). Before building
  "another one of X" (a tooltip, a chip row, a status bar) look for the view that already does the job and extend or extract
  it, so both call sites behave alike by construction.
* **Wire protocol:** outgoing packets exist only as `GameCommands` methods and incoming ones are decoded by the handlers; a
  protocol change is mirrored in `src/net` and its `test_net` tests (`Wire` strips JSON nulls and normalises ids; the traps
  are in [CLAUDE.md](CLAUDE.md)).

```
src/core      Clock (server-time offset), Config, Assets (art/map loader + cache), Fmt          [autoloads]
src/model     data models + GameState/WorldModel/TargetingState; ControlSettings (scheme, auto mode, Auto-battle skills) and
              AutopilotState (what the badge says); HintStore (seen onboarding hints, the on/off switch, the hint on screen)
src/logic     pure helpers: WorldSpace (THE 2D world <-> 3D scene mapping), SwingMath, SkillUiMath, TokenSizing, PlateFade,
              OkLab (the colour distance of the ground lookups), StatsFormat, tooltip text builders,
              SpriteSetDef (an animated sprite set: parser, validator, addressing) and ActorAnimator (which cell of it an actor shows right now);
              the joystick scheme's StickGesture, StickMath, MoveInput, PointerInput, TargetPicker; HintCatalog (the onboarding hint table)
src/net       NetworkClient (WebSocketPeer), AuthClient (REST + token file), GameCommands, MessageRouter
src/app       App, Session, handlers/, TargetingController, HotbarController, WorldClickController, StickMoveController,
              AutoAttackController, AutoBattleLink, HintDirector, ItemUseController
src/world     world.tscn (WorldView) + CameraRig, WorldPicker, WorldInput, the token views (TokenView, BillboardBody,
              ShadowBatch, ProcTextures, ProcSpriteSet, actor/npc/player/resource/loot/shot views), WorldOverlay (2D plates),
              GroundView + GroundMeshBuilder (the ground: zones are colours, painted by the parchment shaders with procedural noise;
              GroundCover, see "Ground"), MapLook (the one parchment look) with FootprintMeshBuilder + the marks builders
              (roofs, rocks, forests), ParchmentPaper, MapBake + BakedMapView (the pre-baked map), GroundMarker + pool (decals, effects),
              RenderBands, shaders/
ui/theme      game_theme.tres  — the whole look
ui/components reusable scenes: ModalWindow, ListRow, ItemCell, HotbarSlot, BuffChip, TooltipBox, SkillCheckRow, ToastLine, ToggleStrip (a radio row of toggle buttons), LogCard (a journal entry), ... (+ GlowPulse, the shared fading glow)
  joystick/   OnScreenStick: the on-screen stick (its disc and knob are theme styles)
  buttons/    AppButton (+ButtonFx motion) and its variants: primary / secondary / danger / small / ...
  labels/     error / hint / title labels, NoteLabel + StatLine (built in code via .make())
  bars/       StatBar, StatRow (+ hp / mp / exp rows)
  dialogs/    DialogCard: centered card over a scrim; login, account link, confirm, new character inherit it
ui/hud        in-game HUD scenes, assembled in game_hud.tscn (incl. the joystick scheme's ControlsPanel and AutopilotBadge)
ui/modals     inventory / shop / craft / gossip / quest dialogue / quest log / settings / journal (inherit modal_window.tscn)
ui/screens    login + character select (+ the new-character dialog)
ui/sheet      StageFrame: the fixed-size "screen" the UI sheet uses to show anchored scenes; WorldStage: the real
              world scene on a throwaway session in a SubViewport (the sheet's "WORLD TOKENS")
ui/ui_sheet   the UI sheet (below)
tests/        headless unit tests (WorldTestCase: the shared base of the tests that run in the real world scene)
tools/        validators, screenshots, E2E run
```

## The 3D world

The 3D world: billboards, camera, picking, render bands. See [docs/world-3d.md](docs/world-3d.md).

## Ground

Ground colour zones and the parchment look: the palette, feather skirts, quality tiers, paper, footprints, marks, baked maps. See [docs/ground.md](docs/ground.md).

## Animated sprite sets (one row of frames + a mirror)

Animated sprite sets: ONE row of frames drawn facing right, mirrored by the client for left; set format, facing rule, playback, bundled sets. See [docs/sprites.md](docs/sprites.md).

## Input and controls

Two **control schemes**, switched at runtime in **☰ -> Settings -> Controls** (`ControlSettings.scheme`, a model: no
I/O, change signals). The first run starts in *Joystick* on phones and tablets (OS feature `mobile`, or the web export
running in an Android / iOS browser) and in *Mouse* everywhere else; a touch laptop deliberately stays on Mouse
(`Config.default_control_scheme`).

* **Mouse** (the original): left-click selects, right-click acts or walks, hotbar keys `1`-`9`/`0`, `Esc` cancels an armed
  ground skill. The camera never turns: the **mouse wheel zooms** (up = closer) and middle click or `Home` resets the zoom; on a touch screen (Joystick scheme)
  **two fingers on the world pinch-zoom** (docs/ground.md "Top-down").
* **Joystick** (desktop and landscape touch; a portrait phone layout is out of scope):
  * **The stick** (`OnScreenStick`, `ui/components/joystick/`): a fixed base at the bottom-left, just above the chat,
    always visible at low opacity (brighter while touched); its hit area is 200x200 px of the 1600x900 reference layout,
    its dead zone 15 %. It gives a direction only (always full speed), re-read against the camera basis every frame. A real
    mouse can drive it with the left button. **WASD and the arrow keys** steer too (ignored while a text field has the
    keyboard). Both sources merge in `Session.move_input`; `StickMoveController` turns that into the
    `MoveDir {dir: 0..359}` packet (an immediate send on a turn of 6 degrees or more, otherwise every 400 ms, never faster
    than 10 Hz) and one `StopMove` on release (see `docs/PROTOCOL.md`; the server clips the walk at obstacles, no
    pathfinding). A cast, an attack or a click on something while the stick is held makes the stick yield until it is
    released and pressed again. The stick lets go of its pointer when it is hidden, the app loses focus or a window opens.
  * **Auto-attack / Auto-battle** (`ControlsPanelView`, bottom-right above the guest nag): two toggle buttons forming a radio
    group over `ControlSettings.auto_mode` (pressing the lit one turns it off). `AutopilotBadgeView` (just above the stick)
    says what the lit one is doing, from `AutopilotState.text()`. What a mode is called, how it is stored and where it runs
    lives in one table, `ControlSettings.MODES` (the buttons, the badge and the cfg file read it).
    * **Auto-attack** runs on the client (`AutoAttackController`, policy in `AutoAttackController.TUNING`: engage within 200 px,
      let go beyond 350 px, fight 250 ms after the stick is released) and is effective only in the joystick scheme: with
      the stick idle, the character attacks a nearby monster. It never casts a skill. It is remembered across restarts.
    * **Auto-battle** runs on the **server** (a per-character driver: it seeks monsters around where it was switched on,
      fights, retaliates, casts the ticked skills) and **keeps going while the player is offline**: closing the client, a
      dropped connection, Log Out and Switch Character do not stop it. It works in any scheme (switching to the mouse scheme
      does not stop it), its button and badge show whenever it is on - a mouse client that logs in to a character that was
      left fighting sees it lit and can stop it - and it is never remembered by the client: **the server is the only truth**.
      `AutoBattleLink` (the only code that talks about it) sends `SetAutoBattle {enabled, skills}`, with the ticked skills
      (hotbar skills only, ascending), whenever the intent or the skills differ from what the server was last told. The button
      lights at once and the badge says *starting*; every toggle is answered by an `AutoBattleStatus` (`ack` echoes the
      request), later ones report what it is doing (*seeking*, *fighting*, *paused (moving / casting / gathering / manual
      attack / interacting)*) or why it stopped (*stopped: died / map changed / timeout / error*, a refusal reads the same).
      No answer within 3 s (a closed socket looks the same) turns it off locally with *stopped: no response*. The first status
      after every login (`AutoBattleStatus` is always in the burst after `Spawned`) re-learns the truth: `enabled: true` turns
      the mode on and adopts the server's skills, without sending anything back. Entering or leaving the world forgets the
      local intent silently (`ControlSettings.drop_battle` announces itself first, `per_session_mode_dropping`), so neither
      sends a word. If the server hands the character to a newer login it sends `SessionReplaced`: the app does **not**
      reconnect, it returns to the login screen with a message. Switching between the two modes is ordered in
      `Session._setup_controls` (Auto-attack's `AttackStop` goes out before `SetAutoBattle`).
  * **Settings window** (`SettingsModal`): the *Mouse* / *Joystick* choice and the **Auto-battle skills** list (a
    `SkillCheckRow` per real hotbar skill: no auto-attack swings, no monster skills; the skills travel with the toggle, stay
    on this device in `user://client.cfg`). A ticked skill wears a small "auto" mark on its hotbar slot wherever Auto-battle is
    on screen (the joystick scheme, or any scheme while it runs).
  * **Touch**: a tap on a monster / NPC / player / loot / node *selects* it, a tap on what is already selected *acts* (attack,
    talk, pick up, gather); a tap on empty ground clears the target and never walks. A ground skill: tap its hotbar slot
    (the reticle appears at the player's feet), then tap the world to cast there; tapping the armed slot again cancels (so
    does `Esc`). A finger stays a tap wherever it moves and fires where it lifts. With the mouse in this scheme everything works as before, and a right-click on
    empty ground still walks, but only while the stick is not driving.
  * **Multi-touch** (a finger on the stick and another on a hotbar slot or on Auto-battle) relies on how the engine reports
    touches. With `emulate_mouse_from_touch` (pinned to `true` in `project.godot`, so the dependency is visible) the first
    finger down arrives as a real touch event AND as an emulated mouse event, every other finger only as a touch event.
    `PointerInput` is the one place that sorts this out: `is_primary_press` is true for a real left press or a real touch
    press and never for the emulated mouse event, and `claim_press(control, event)` additionally swallows the mouse twin so
    a `Button`'s own click cannot fire a second time. The stick, the hotbar slots and the two auto buttons use it, so each
    tap acts exactly once and a second finger is never deaf. The tests send touches through `Input.parse_input_event`, i.e.
    through the engine's real emulation.
* **Persistence**: `user://client.cfg`, section `[controls]` (`scheme`, `auto_mode` = `off` / `attack`, `auto_skills` = the ticked
  skill template ids), via the `Config` autoload (`read_prefs` / `write_prefs` keep every other section). `Session`
  applies it before any view binds and saves on every change. Per device, not per character.

**Why a custom stick, and why WASD is polled.** Godot 4.7 ships a native `VirtualJoystick` node; `OnScreenStick` was kept
because the engine node reports through input actions / its own signals rather than one continuous vector, and this stick
needs what the node does not give: single-pointer ownership (a second finger is refused: `StickGesture`), `cancel()` when
it is hidden / the app loses focus / a window opens, arbitration with the HUD by hit-test (it only takes a press that lands
on it) and `ignore_presses_this_frame` for the tap that dismisses a window's backdrop. WASD and the arrows are polled each
frame (`Input.is_physical_key_pressed`, merged into `Session.move_input`) rather than being `InputMap` actions read with
`Input.get_vector`: the text-field guard (no steering while a chat box has the keyboard) needs the poll, and the project has
no `InputMap` convention (the hotbar keys and Esc are all read as keys), so WASD would be the lone action set.

What is **not** verified: all of it on a real touchscreen (multi-touch hardware, palm rejection, the web export's touch
handling, how the stick *feels*); the tests and the gallery drive synthetic events and layouts. Likewise Auto-battle against
the real server (the tests answer `SetAutoBattle` with hand-made `AutoBattleStatus` packets; `tools/e2e.gd` has an
`auto_battle` step and a still-on-after-reconnect check for it, but needs the server). Only the
hotbar slots and the two auto buttons are touch-twin aware: other HUD buttons (the top bar, the windows) still read the
emulated mouse, so they answer to the first finger only, which is fine since opening a window lets go of the stick anyway.

## Onboarding hints

One short Russian line above the hotbar ("Кликните правой кнопкой по монстру, чтобы атаковать.") that teaches the next thing a new
player has not done yet. Client-only (DECISIONS.md D6, language Q1: the hint texts are Russian, the rest of the UI stays English).

* **The table** is `HintCatalog.ROWS` (`src/logic/hint_catalog.gd`): `id` (the stored name, never rename), `when` (a condition),
  `text` (a String, or `{mouse, joystick}` when the two control schemes act differently), `priority`, `ttl`, optional `after` and
  `dismiss`. **A new hint is one row**; a new condition is one entry in `HintDirector.CONDITIONS` plus its method (a poll over the
  `GameState`: an NPC's quest marker has no signal, so polling at 5 Hz beats listening), a new `dismiss` event is a name in
  `HintDirector.EVENTS` plus a `note_event` call. An NPC window (`StationModel`, listed by `GameState.stations()`) needs no
  CONDITIONS line: its `<kind>_open` is a condition and its `<kind>_closed` a `note_event`, both from the list.
* **`HintDirector`** (`src/app/hint_director.gd`, built in `Session._setup_controls`, ticked by the `AutopilotTimer`) picks what shows:
  one at a time, at least 20 s of quiet after one ended, never twice, the best-priority row whose `after` are seen and whose `when`
  holds *now* (so what waited and lost its moment is simply not picked), and a showing hint stays until its `ttl` or one of its
  `dismiss` events (the player doing the thing; the same events make a not-yet-shown hint count as learned). Nothing shows during the first 3 s
  after entering the world, while the spawn burst lands.
* **`HintStore`** (`state.hints`, plain data) holds the seen ids, the Show-hints switch and the hint on screen; `HintLineView`
  (`ui/hud/hint_line.tscn`, an inherited `ToastLine` inside the Hotbar's VBox, so the phone layout moves it for free) draws it.
* **Storage:** `user://client.cfg` section `hints_<characterId>` = `seen` (ids) + `off`, loaded by `Session.enter_game` right after
  `begin_session` and saved on every change. A character with no record that is already level 3+ or has a completed quest is a
  *veteran*: judged once, 3 s after entering, everything is marked seen silently. Settings -> **Подсказки**: "Показывать подсказки" and
  "Сбросить подсказки".
* **`ToastLine`** (`ui/components/toast_line.tscn`) is the shared fading line: `show_text(text, seconds)`, `show_sticky(text)`,
  `clear()`. The hotbar's "No target" / "Not enough mana" flash is one too.

Not verified: how the hint line looks and wraps on a real phone, and the wording against real players.

## Learned skills: locked slots, the ceremony, the number keys

The server decides which skills the character knows (DECISIONS.md D8/C1, `docs/PROTOCOL.md` "Skills"); the hotbar only shows it.

* **State** (`HotbarModel`): `SkillCatalog` entries carry `unlockLevel` (0 = from the start, N = learned at level N, -1 = grant only);
  `LearnedSkills {skills}` (in the Spawned burst after the catalog, and again after every change) replaces `learned` as a whole
  (`PlayerHandlers`). `displayed_skills()` is what the bar draws: the learned skills (usable) and the not yet learned ones with
  `unlockLevel > 0` (a **locked slot**: dimmed, lock mark, "Ур. N" instead of the mana cost, tooltip "Откроется на уровне N").
  A grant-only skill stays off the bar until it is learned, and the auto-attack swings and monster skills never get a slot.
  **No `LearnedSkills` ever received (an older server) = the old behaviour**: every catalog entry shown and usable, none locked.
* **Keys:** `HotbarController.KEY_TO_SLOT` maps `1`-`9`, `0` (and the numpad) to the n-th DISPLAYED slot, then to its templateId
  (`template_for_key`); a hidden skill takes no key, a locked slot keeps its own. Activating a locked slot (click or key) sends
  nothing and flashes "Откроется на уровне N"; a hidden one is ignored silently.
* **Auto-battle:** the Settings checkbox list is `usable_skills()` (learned only; all of them in the fallback). Nothing ticks a
  new skill by itself. `AutoBattleLink` still sends the stored ticks, learned or not: the server checks "learned" at every cast, so a
  ticked skill joins the rotation the moment it is learned.
* **Ceremony:** `SkillLearned {skillId, name, source, level}` -> `HotbarModel.note_learned` (set up to date) -> signal
  `skill_learned(skill)`. `HotbarView` shows a `SkillToast` (`ui/hud/skill_toast.tscn`, a `ToastLine` in the bigger `SkillToastPanel`
  look, 3 s): "Новый навык: <name>! Клавиша N" (no key part in the phone layout or the joystick scheme), and the slot pulses
  (`HotbarSlot.pulse`, the shared `GlowPulse` helper that also does the level-up glow of `PlayerStatusView`). The `LearnedSkills` that
  follows changes nothing when the set is the same, so the bar is not rebuilt under the pulse. `HintDirector` takes the same signal as
  the event/condition `skill_learned` (hint row `skill_learned`, above `level_up`).
* **Quests:** `QuestObjectiveText.reward_line` appends "Навык: <name>" when `rewardSkillName` is present.

Not verified: the lock glyph is an emoji (like the item icons: fine on desktop, a web export has no system fonts), and none of it
against the real server or a touch screen.

## Using items, and the newer quest objectives

The server decides every use (DECISIONS.md D9, `docs/PROTOCOL.md` "Items, healing and regeneration"); the client asks and displays.

* **Asking:** `GameCommands.use_item(objectId)` (`UseItem`). Three ways in: the **Использовать** button in the inventory window's
  detail bar (next to Equip; shown when `InventoryModel.is_usable(item)`, i.e. the item carries a `use` dict and is in the bag; disabled
  as "Использовать (N с)" while its cooldown group cools down), a **double click** on a bag cell (`ItemCell.double_clicked`; selects the
  stack and uses it, and the swallowed second press does not toggle the selection), and **`Q`** (`WorldInput` -> `ItemUseController.use_first_usable`:
  the first usable stack whose group is not cooling down, else the first one so the server answers; "Нечего использовать" when the bag
  holds none; ignored on the phone layout).
* **Answers:** `ItemUsed` starts the group's cooldown in `InventoryModel.item_cooldowns` (display only, by `cooldownGroup`, anchored on the
  arrival time) and flashes "<name>: +N HP" itself when `healed` (the HP actually gained, absent = 0) is above 0 (`PlayerHandlers`; the
  `ActorHealed` that comes with it only moves the HP bar, so a regeneration tick never flashes). `ItemUseRejected.reason` -> the flash line, all texts in
  `ItemUseText`. `Inventory` items keep the raw `use` dict (absent = not usable; the server's null is stripped).
* **`ActorHealed {objectId, amount, hp, maxHp}`** (an item, a level-up's full heal, passive regeneration) goes where `CombatHit.targetHp`
  goes: `ActorModel.set_health(hp, maxHp)` on the healed actor (`CombatHandlers`; an actor out of view is ignored), so the HUD bar and the
  plates follow, a level-up's new max HP included.
* **Hints:** `usable_in_bag` (condition: a usable stack in the bag; dismissed by the `item_used` event; the joystick variant has no `Q`).
* **Objectives:** `QuestObjectiveText.OBJECTIVE_KINDS` (`kind -> {verb, any}`) has the six newer kinds in English like the rest of the table (Equip, Use, Sell,
  Buy, Craft, Reach); `has_objective` is true for every kind in it, and a null target name reads its `any` text ("Sell: any item"),
  so the tracker, the log card and the quest window all show a counter and a bar for them.

Not verified: any of it against the real server (the tests feed hand-made packets), the look of the Use button and its cooldown text on a
real window beyond the gallery shots `05a`/`05b`, a double click on a real touch screen.

## The journal: discovery log and achievements

One window, ☰ menu -> **Журнал** (`TopBarView.journal_requested` -> `DiscoveryModal.toggle`; the top bar is full on phones, so no button there). Russian, like
the other onboarding texts (DECISIONS.md Q1). The server pushes everything, nothing is requested (`docs/PROTOCOL.md`); all four packets are owner-only.

* **Packets** (`PlayerHandlers` -> `DiscoveryModel`, `state.discovery`, wiped with the session): `DiscoveryLog {total, discovered, entries: [{id, name, xp, discovered}]}`
  and `AchievementLog {entries: [{id, name, description, unlocked, title}]}` replace their list as a whole (spawn burst and after every change);
  `DiscoveryUnlocked {id, name, xp}` and `AchievementUnlocked {id, name, title}` are one-shots that only fire the model's signals (the fresh log that follows does the updating).
  `title` is absent or null when the achievement grants none; `total` / `discovered` fall back to what the entries say.
* **Window** (`ui/modals/discovery_modal`): a `ToggleStrip` (Открытия / Достижения; the Settings window's Mouse / Joystick choice is the same prefab), an exp-style
  `StatRow` "N/total" on top (discoveries found / total; achievements earned / listed), then one `LogCard` per entry in the server's order. A card not earned yet is dimmed
  (`LogCard.DIM_ALPHA`) but **keeps its name** (the list tells the player what is left to find; no "???"): "Не открыто · +60 XP" / "Не получено", the title an
  achievement grants shows as "Титул: X" before and after. An empty section shows a `NoteLabel` and hides the bar. All built texts are in `DiscoveryText`.
* **Toasts:** no new toast system. `DiscoveryUnlocked` -> "Открыто: <name> (+<xp> XP)" (just the name at the level cap, where the server pays no XP), `AchievementUnlocked` -> "Достижение: <name> (титул: <title>)" go to the
  hotbar's ceremony line (`%SkillToast`, 3 s) through `HotbarView._show_ceremony`, which stacks a toast that lands while another is still up (up to
  `TOAST_MAX_LINES`) instead of replacing it; the skill ceremony uses the same call.

Not verified: against the real server (the tests feed hand-made packets), how the window and the stacked toast look on a real phone, a long list (30+ cards) on a small screen.

## The UI sheet — tuning the look in the editor

All UI is scenes, not code. **[ui/ui_sheet.tscn](ui/ui_sheet.tscn)** shows every UI prefab of the game once: buttons,
fields and labels, bars, slots and cells, rows/cards/buff chip/tooltip, all six windows, the dialogs, every HUD piece
(on a 1280x720 stage, each placed by its own anchors: the joystick scheme's stick, Auto-attack / Auto-battle buttons and
status badge too), both screens and the world's tokens (`ui/sheet/world_stage.tscn`:
a 960x540 SubViewport running the real `world.tscn` on a throwaway offline `Session`, with a ground, a wall, NPCs of every
hostility, four animated NPCs on a synthetic sprite set, two players, resource nodes, loot, a shot, an AoE ring and the aim
reticle). Open it in the editor to see
them; press **F6** to fill the data-driven ones with sample values (cooldown shade, selected cell, control-effect chip,
hotbar skills, tracked quests, character cards, the world's sample entities, a deflected stick with Auto-battle lit, its
badge and a skill wearing the "auto" mark...) and to show the windows/dialogs that
hide themselves when they load (preview-only nodes are in the group `sheet_preview`: F6 opens or shows exactly those).

**What is a prefab and what is not.** A node is its own scene when it is more than a theme variation: a script, a
size, an alignment, a flag, or several nodes together. A bare `Label` / `PanelContainer` that only carries
`theme_type_variation` stays a plain node - the theme is already the single source of its look (the sheet lists those
under "TEXT STYLES"). To see where a node comes from, look for the clapperboard icon next to it in the Scene dock:
click it to open the prefab, right-click -> *Editable Children* to look inside.

* **Colors / fonts / borders / per-state looks** -> `ui/theme/game_theme.tres` (Theme editor). Elements pick a look with
  `theme_type_variation` (`PrimaryButton`, `DangerButton`, `HudPanel`, `BuffChipControl`, ...).
* **Sizes / layout / structure** -> the prefab scene. Change one and every screen using it follows.
* **Buttons** (`ui/components/buttons/`) all *inherit* `app_button.tscn` (a `Button` + a `ButtonFx` child); a variant
  only sets its theme variation, size and alignment. `ButtonFx` is the hover/press motion (grow on hover, squeeze while
  held; only `scale` is animated, `disabled` buttons do not move) - tune `hover_scale` / `press_scale` / `duration` on
  the `Fx` node, or drop a `ButtonFx` under any `BaseButton` (item cell, hotbar slot and character slot already have one).
* **Dialogs** (login, account link, confirm, new character) *inherit* `ui/components/dialogs/dialog_card.tscn`
  (scrim + centered panel + title + a `Content` column) and add their widgets under `Content`. A script of such a
  scene `extends DialogCard` and must call `super._ready()` first.
* **Windows** (`ui/modals/*.tscn`) *inherit* `modal_window.tscn`, so the frame/title/close button are styled once and
  each window only adds its body. `ModalManager` gives them exclusivity, the shared dimming backdrop, click-outside and
  Escape to close.
* **Labels and bars built in code** use factories instead of `Label.new()`: `NoteLabel.make("No quests")`,
  `StatLine.make("Attack Damage: +5")`; bars are `StatBar` instances, `StatRow` for a bar + its number.
* `tools/build_theme.gd` generated the first `game_theme.tres`; **the `.tres` is the source of truth now** - don't re-run
  the generator over hand edits.

## Testing

```
tests/run_tests.sh                          # headless unit tests: models, logic, wire format, packet handlers,
                                            #   controllers, click decisions, WorldSpace / camera rig / picker, the 3D world
                                            #   (tokens, animated sprite sets, plates, ground and footprints, markers), UI prefabs (test_prefabs),
                                            #   the joystick scheme (stick, Auto-attack, the Auto-battle link, touch input driven
                                            #   through the engine's own input pipeline)
tests/run_tests.sh test_models test_net     # a subset (test file names without .gd)
tools/validate_scenes.sh                    # loads + instantiates every .tscn, fails on any engine/script error
                                            #   (dummy renderer: spatial shaders are NOT compiled, look at the gallery PNGs)
godot --path clientGodot res://tools/gallery.tscn      # offline visual check: PNGs of every screen/window -> tools/out/
godot --path clientGodot res://tools/e2e.tscn          # end to end against a LIVE server (see below)
godot --path clientGodot res://tools/e2e.tscn -- --steps=combat,chat   # a subset (login + enter always run)
```

* **`tools/gallery.gd`** boots the real main scene, skips the network by feeding hand-written packets to the router and
  screenshots the login/character screens, the world + HUD and every window: handy after touching a theme, a scene or a shader
  (it needs a real window, not `--headless`, and reads `shared/` for the map and art).
  Three extra world shots check the 3D scene: `04a_tokens_closeup` (the cluster around the player, cropped and doubled),
  `04c_aim_near_house` (an armed ground skill's reticle on a house wall) and
  `04e_sprite_states` (idle, walk, wind-up, strike, gather, hit side by side); and
  `ground_<flat|lite|paint>_<view>` (village centre, house block, territory junction, map edge, a big
  field, a 2x crop) for the three ground quality tiers.
  The quest window's views have shots too (`08_quest_offer`, then `quest_in_progress`, `quest_completion`, `quest_completion_no_text`,
  `quest_log_turn_in`); `-- <out_dir> --only=quest` writes just those.
  The `11*` shots check the joystick scheme's layout: the HUD with the stick deflected and Auto-battle on (`11_joystick_hud`,
  close-ups of both corners, the idle stick), the Settings window and the same HUD in a 4:3 window (`11d_joystick_hud_4x3`).
  The gallery and the E2E run (like the test runner) both call `Config.use_scratch_cfg(...)`, which points `Config.cfg_path` at a
  throwaway file, so they never read or write the player's own `[controls]`.
* **`tools/e2e.gd`** drives the real screens and controllers through their public signals against a running REAL server
  (the steps its data can't exercise are skipped: buying with 0 gold, equipping an empty bag): guest login, character creation, entering the world, moving, quest giver + accept, shop
  buy, equip/unequip, fighting a monster to death (XP), hotbar cooldown, chat, Auto-battle on / off (the server
  answers each toggle), and a dropped connection followed by the automatic reconnect (with Auto-battle still on afterwards:
  the character keeps fighting, the first status after the login says so). It prints `ok`/`FAIL` per check and exits with the
  number of failures.
  `-- tools/out --server=http://127.0.0.1:5000` points it at another server. It creates guest accounts and characters
  named `E2E<digits>` in the server's database (the dev database volume is shared by every checkout), deletes the stored
  login `user://auth.cfg`, and a real window gets real mouse/keyboard input, so don't touch it while it runs.

GDScript and Godot traps this port hit (so they stay fixed): see [CLAUDE.md](CLAUDE.md).

## Behaviour notes

* **Guest login** is an explicit button on the login screen. A guest sees "Log in to save your progress"; its button opens
  an in-game email/password dialog that claims the guest's characters (the `guestAccessToken` claim).
* There is **no itch.io OAuth popup** (`window.open` + `postMessage` between itch iframes): it only exists inside the
  itch.io HTML5 embed, which this client is not. Email/password and guest cover login.
* Keys on the world: `1`-`9`, `0` the hotbar slots, `Q` use the first usable bag item, `Home` / middle click reset the zoom, `Esc` cancels an armed ground skill.
* Chat: **Enter** focuses the chat box; sending hands the keyboard back so the hotbar keys work immediately; clicking
  the world also releases it.
* A dropped connection only auto-reconnects once a session had actually been established, and a server that is merely
  *unreachable* at startup does not wipe the stored login (only a session the server rejected is forgotten).
* **Crafting window** (`ui/modals/craft_modal`, `CraftModel`, fed by `CraftOpen`, English like the shop): one `ListRow` per recipe (its `add_detail` lines: "Makes: X",
  one `StatLine` "name have/need" per ingredient, red while short, "Requires level N" when `meetsLevel` is false) and a Craft button that is off while
  `canCraft` is false (the server decides; range is not part of it). Opened by the gossip menu's `Craft` row (`OpenCraft {npcId}`; a lone station
  opens it straight from `InteractNpc`); Craft sends `CraftItem {npcId, recipeId}` and the server answers with a fresh `CraftOpen` that re-renders the rows.
  The EXP bar reads full with "MAX" when `ExpUpdate.maxLevel` says the level is the cap (no field = no cap, as before). Hint row `craft_opened`.
* **Quest window** (`ui/modals/quest_dialogue_modal`, fed by `NpcDialogue`): shown only when the NPC has exactly one quest in play
  (`offerable` + `active`), in three views. Offer: spoken text, reward, "Accept". In progress: objective, progress bar, "Report to
  <NPC>" when `turnInNpcName` names somebody else, a disabled "In progress" button. Completion (`readyToTurnIn`): the finisher's
  `completionText` (no prose block when it is absent or empty), the reward and a primary "Complete Quest" button that sends
  `TurnInQuest`. `active[]` lists the quests THIS NPC finishes, which can differ from the ones it gives. The client never closes the
  window on a click (a refused accept must stay visible); the server's `NpcDialogueClose {npcId}`, sent only after a successful
  accept or turn-in, closes it (`QuestModel.close_dialogue_of`, ignored when another NPC's window is open). The quest log cards
  show "Turn in to <NPC>" (ready) or "Report to <NPC>" from `QuestLog`'s `turnInNpcName` / `readyToTurnIn`; every new field is
  optional and an older server just shows no hint. A quest may have **no objective** (`objectiveKind: "None"`, no target name,
  `progress`/`target` 0/0 and not to be trusted, `readyToTurnIn` true from the accept, finisher always another NPC): the one test is
  `QuestObjectiveText.has_objective`, and for such a quest no view shows an objective line, a progress bar or "0/0". The offer shows
  "Hand in to <NPC>" (when the offer carries `turnInNpcName`), the log card "Turn in to <NPC>" and the HUD tracker "Turn in to <NPC>"
  under the quest name; the giver never shows it again (it lists in `active[]` only at the finisher, where it opens the completion view). Window texts are English, the quest text itself comes from the server.
* Selecting a player that then despawns clears the selection.
* Emoji item icons rely on the OS font fallback (fine on desktop; a **web export has no system fonts**, so replace them
  with icon textures — `src/logic/item_icons.gd` is the one place).
