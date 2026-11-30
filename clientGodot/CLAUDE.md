# clientGodot - the Godot 4.7 game client (FROZEN, secondary)

**Status (2026-10-27, owner decision): `clientJS` is the main client; this one is frozen.** No new features are ported here, its unit tests are not part of
the default checks (run them only when a change touches `clientGodot/**`), and nothing in the repo may depend on it for gameplay. What stays alive:
the map bake (`res://tools/bake_map.tscn`, used by map-agent `publish`), the gallery, the map tour / overview tools and the e2e scene. Read the
rest of this file as the manual for those tools. The player-facing client, its agent harness and its rules: `clientJS/CLAUDE.md`.

Architecture, the UI sheet and testing: [README.md](README.md). Feature docs: [docs/world-3d.md](docs/world-3d.md) (billboards, camera,
picking, web rules, headless facts), [docs/ground.md](docs/ground.md), [docs/sprites.md](docs/sprites.md).

## Running and checking (from the repo root)

* Godot: `C:\Tools\Godot\Godot_v4.7.2-stable_win64_console.exe` (the `.sh` scripts default to it, `GODOT=` overrides); `godot` below means it.
* Run the client: `godot --path clientGodot` (the real server must be up, see the README).
* `bash clientGodot/tests/run_tests.sh [test_models test_net ...]` - unit tests, the args are test file names. Sees no pixels, no real renderer, no live server.
* `bash clientGodot/tools/validate_scenes.sh` - loads and instantiates every scene, fails on engine/script errors. It runs the dummy renderer: it does NOT
  compile spatial shaders (a shader typo passes), so after touching a shader or the map's look read the PNGs the gallery writes.
* `godot --path clientGodot res://tools/gallery.tscn` - offline screenshots to `tools/out/`; needs a real window (not `--headless`); asserts nothing.
* `godot --path clientGodot res://tools/map_tour.tscn -- <out_dir> --map=<id> [--tiers= --region= | --at=x,y]` - offline tour of a whole map's walkable area in overlapping
  1600x900 shots per tier, plus `index.json` with each shot's world position (the artist audit's camera; options in its header). Needs a real window;
  `--dry-run` (works under `--headless`) prints the shot count, and it refuses more than `--max-shots` (400): a big map needs `--region` batches.
  The shots are rectangles of `view-h / zoom` world px.
* `godot --path clientGodot res://tools/map_overview.tscn -- [--map= --region=x,y,w,h --size=WxH --out=]` - the whole map (or a region) strictly from above with the real
  `GroundView`, one PNG `overview_parchment.png` in `tools/out/` (options in its header, docs/ground.md "The parchment look"); needs a real window.
* `godot --path clientGodot res://tools/e2e.tscn` - end to end against the LIVE server (+ Docker postgres); none of the checks above run it. It needs a real window
  that takes your real mouse and keyboard, deletes `user://auth.cfg`, and leaves `E2E<digits>` guest accounts in the dev DB (its volume is shared by every checkout).

## Rules

* Every world <-> scene/screen coordinate conversion goes through `WorldSpace`, picking through `WorldPicker`; never build a `Vector3` from a world point yourself.
* UI is scenes; repeated UI is a prefab scene: buttons inherit `ui/components/buttons/app_button.tscn`, dialogs `dialog_card.tscn`, windows `modal_window.tscn`.
  Only a bare Label/Panel fully defined by the theme stays plain. The look is `ui/theme/game_theme.tres`, edited by hand (never re-run `tools/build_theme.gd` over it).
* Before adding "another one of X" (a tooltip, a chip row, a status bar) find the view that already does the job and extract a shared piece instead of copying it.
* A change to the wire protocol is mirrored in `src/net` and its `test_net` tests; server round trips live in `headlessClient/tests/integration.test.js`
  (`cd headlessClient && npm test`, live server, registers `test_<ts>@example.com` accounts).
* A new world visual must fit the web budget ("Web rules" in docs/world-3d.md). The web export (export, serve, phone URL) is [docs/web-build.md](docs/web-build.md); a non-resource file read from `res://` needs an `include_filter` entry in `export_presets.cfg`.

## GDScript and Godot gotchas

* The server sends explicit JSON `null`s and `int(null)` / `float(null)` / `String(null)` are script errors: `Wire.strip_nulls` runs at the boundary (router, REST, map JSON), so downstream `d.get(key, default)` means "absent or null".
* JSON numbers parse as floats (`{-5: x}.has(-5.0)` is false): ids go through `Wire.id()`; every integer field is SENT as an int (the .NET server's `GetInt32()` rejects `5.0`).
* NPC ids are negative (`-1` is a real NPC): "no id" is `Wire.NO_ID`, never `-1`.
* A `--script` main loop compiles before the autoloads register (`Identifier not found: Clock`), so tools that touch project classes are scenes (`res://tools/foo.tscn`); `run_tests.gd` works because it `load()`s tests after `await process_frame`. An erroring `_init` there never reaches `quit()` and hangs forever.
* Lingering `Godot_*_console.exe` processes from hung runs make later runs hang or exit 58: `Get-Process Godot_v4.7.2* | Stop-Process -Force` in PowerShell (no `pkill` in Git Bash).
* Run long Godot jobs with `run_in_background` and Monitor the log: a foreground call over ~60 s is moved to the background and `sleep N` chains are blocked.
* Godot resolves `localhost` to `::1` and does not fall back to IPv4 (Kestrel and python's `http.server` are IPv4-only): `Config` rewrites it to `127.0.0.1`.
* Derived scripts must call `super._ready()` (every `DialogCard` subclass); hand-written `.tscn` (inherited scenes, `%UniqueName`, theme variations via `*/base_type`) loads fine without uids.
* Tooltips: the engine popup reads theme type `TooltipPanel/panel` (do not make it a PanelContainer variation); a custom one needs a non-empty `tooltip_text` plus `_make_custom_tooltip` on the control.
* Anchored "grow both" Controls drift when `reset_size()` repeats: center by hand, `position = (viewport - size) / 2` (`ModalWindow._refit`).
* A Label with ellipsis overrun has min width 0 and collapses in an HBox unless `size_flags_horizontal = EXPAND_FILL`.
* A GDScript string literal never contains a REAL newline (write the escape): with `core.autocrlf` the checkout turns it into CRLF and `contains(...)` stops matching (`SpriteSetDef.is_valid_id`).
* Headless Godot runs rewrite `*.png.import` with LF, which git shows as modified: `git checkout -- <those files>`.

## Lessons

One line each, added by agents as the root CLAUDE.md "Lessons" section says; the curator folds them into the
rules above or removes them.

- `sed -i` in Git Bash strips the CRs of CRLF working-tree files (a `sed -i ... *.gd` made 70 files LF): edit with the Edit tool or a byte-safe script; if it happened, convert them back (`git ls-files --eol` lists `w/lf` files).
- A bake's freshness hash is the client.json plus `LOOK_BAKE_VERSION` only: a shader or noise change that keeps the version leaves the committed bake "fresh" but wrong. After such a change run `map-agent bake <map> --force` then `publish` (or bump the version).
- A new `class_name` script is unknown to a tool run until `godot --headless --path clientGodot --import` has refreshed the class cache (`run_tests.sh` does it; `res://tools/*.tscn` runs do not).
- `git checkout -- <file>.png.import` can leave Godot's LF rewrite showing as modified (core.autocrlf, empty `git diff`): delete those files, then `git checkout --` them.
- Working-tree files are CRLF (`core.autocrlf`, git shows LF): a script that edits them must read and write bytes (or `newline=''`) and keep each file's own endings; a Python text-mode rewrite flips them to CRLF/LF silently, and a "normalise" pass rewrites every file in the tree (restore with a byte replace, never `git checkout` over other work).
