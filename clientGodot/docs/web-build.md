# Web build (HTML5 / WebAssembly) for a phone on the LAN

The client exports to the web with the Compatibility renderer (WebGL 2). This page is how to export it, serve it and open it from a phone
on the same Wi-Fi. Status: built and run in the Claude desktop app's built-in browser (login screen, guest login, character
creation, the village, the parchment look; see "What was and was not verified"). Never run on a real phone yet (a phone needs https: "A phone needs https").

## Prerequisites

* Godot 4.7.2 with its **web export templates** in `%APPDATA%\Godot\export_templates\4.7.2.stable\` (`web_nothreads_release.zip` etc. and
  `version.txt`). They come from the official `Godot_v4.7.2-stable_export_templates.tpz`
  (<https://github.com/godotengine/godot-builds/releases/tag/4.7.2-stable>, 1.28 GB; check it against that release's `SHA512-SUMS.txt`);
  only the `templates/web_*.zip` files and `templates/version.txt` are needed, put them flat into the folder above. No other platform's
  templates are installed.
* Python 3 (standard library only) for the server script.
* The game server running and reachable from the phone: `dotnet run --project server/src` listens on `0.0.0.0:5000` already; for a phone
  it must also listen on https (`:5443`, see "A phone needs https").
* `openssl` for the self-signed certificate (Git for Windows ships `C:\Program Files\Git\usr\bin\openssl.exe`).

## Export

```bash
GODOT=/c/Tools/Godot/Godot_v4.7.2-stable_win64_console.exe
mkdir -p clientGodot/build/web && : > clientGodot/build/.gdignore    # keeps the editor from importing the exported PNGs (build/ is git-ignored)
$GODOT --headless --path clientGodot --import                                  # once, or after adding assets
$GODOT --headless --path clientGodot --export-release "Web" build/web/index.html
```

`clientGodot/export_presets.cfg` holds the one preset, **Web**: thread support OFF (single-threaded build, so the page needs no
`Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` headers and any plain static server works), GDExtension support off, PWA off,
canvas resize policy *adaptive*, a custom HTML shell (`html/custom_html_shell` = `res://web/telegram_shell.html`: Godot's default shell plus Telegram Mini App support that stays
inert outside Telegram, see [telegram-mini-app.md](telegram-mini-app.md)), output `clientGodot/build/web/index.html` (`build/` is git-ignored). Result (about 46 MB, mostly the engine):

| file | size |
|---|---|
| `index.wasm` | 39.5 MB |
| `index.pck` | 6.7 MB (scenes, scripts, shaders, theme, `assets/` ground / player art) |
| `index.js`, `index.html`, icons, audio worklets | < 0.4 MB |

The preset excludes `tests/`, `tools/`, `docs/`, `build/`, `*.md`, `*.uid` from the pack. What the game needs at run time stays in: scenes,
scripts, shaders, the theme, and `res://assets/` (the bundled `warlord` player sprite set). A web
export packs only imported resources by default, so the preset's `include_filter` (`assets/*.json` and two levels below) adds the one data
file the game reads with `FileAccess` from `res://`, the player set's `assets/player/warlord/set.json`; without it the players silently wear
the static sprite (the first export missed it). Any new non-resource file read from `res://` needs a matching include.

**What is NOT in the pack, on purpose:** the maps and the NPC art. In the editor `Assets` reads `../shared/` straight from disk
(`Config.shared_dir`); a web export cannot see outside `res://`, so there `Assets` falls back to HTTP against `Config.static_base`:
`/maps/<id>/<id>.client.json`, `/art-cache/*.png`, `/sprites/...`. The static
server below provides exactly that, from the working tree's `shared/`, so a map re-published with the map-agent is picked up with no
re-export (maps and sprite indexes are never cached by the client or by the server script).

## Serve

```bash
python tools/serve_web.py   # http 0.0.0.0:8082 + https 0.0.0.0:8443; serves clientGodot/build/web/ at / and shared/{maps,art-cache,sprites} at /maps /art-cache /sprites
```

`tools/serve_web.py` (standard library only; `--port`, `--tls-port`, `--bind`, `--build`, `--shared`, `--cert`, `--key` override the defaults;
port `0` switches a listener off, e.g. `--port 0` for https only) copies the nginx layout of
`static.nginx.conf`, adds the page itself, sends `.wasm` as `application/wasm`, `Access-Control-Allow-Origin: *` and `Cache-Control: no-cache`
(the browser keeps a copy but revalidates it by `Last-Modified` / `ETag`: an unchanged build costs a 304, not 46 MB).
**Compression:** the `.wasm`, `.pck`, `.js` and `.html` of the build are gzipped once (level 9) into `clientGodot/build/web_gz/` (git-ignored, refreshed when the source is newer,
warmed in a thread at startup, `--gz-dir` to move it, `--gz-dir ""` to switch it off) and sent with `Content-Encoding: gzip`, `Vary: Accept-Encoding` and the compressed `Content-Length` to a
browser that accepts gzip: `index.wasm` 39.5 MB -> 10.1 MB, `index.pck` 6.68 MB -> 6.40 MB (Godot already packs it), `index.js` 280 KB -> 68 KB, so the first load is about 17 MB instead of 46 MB.
No brotli: it is not in the standard library and nothing is installed for it.
So **one origin** (`http://<ip>:8082` or `https://<ip>:8443`) is both the page and the static data. Port 8082, not 8081: 8081 is the Docker
`map-editor` container (and 8080 the Docker `static` nginx, which serves the main checkout's `shared/`, not necessarily this branch's maps).
The https listener starts only when the certificate below exists.

## A phone needs https (self-signed certificate)

Godot web builds only run in a **secure context** (https, or http on `localhost`). Opening `http://192.168.1.2:8082/` on a phone shows
"The following features required to run Godot projects on the Web are missing: Secure Context". The fix without any public exposure,
tunnel or third-party service: a self-signed certificate for the LAN address, used by both the static script and the game server.

1. **Certificate** (once, again when the LAN address changes; valid 825 days):
   ```bash
   bash tools/make_dev_cert.sh            # or: bash tools/make_dev_cert.sh 192.168.1.77
   ```
   It writes `clientGodot/build/certs/dev.crt`, `dev.key` (for `serve_web.py`) and `dev.pfx` (for Kestrel, password `webrpg-dev`), with
   subject alternative names `IP:<lan ip>`, `IP:127.0.0.1`, `DNS:localhost`. `build/` is git-ignored (`clientGodot/.gitignore`): **never commit
   the key**. If the address changes, add the new origins to `WEBRPG_CORS_ORIGINS` too and update the launch configuration's pfx path if the checkout moved.
2. **Static + page over https**: `python tools/serve_web.py` (https on 8443; plain http on 8082 stays for the desktop / localhost).
3. **The game server over https too**, otherwise the https page cannot call `http://` REST or `ws://` (mixed content is blocked). The same single
   server listens on both ports; the launch configuration **`server-https`** in `.claude/launch.json` runs
   ```
   dotnet run --project server/src -- --urls "http://0.0.0.0:5000;https://0.0.0.0:5443" --Kestrel:Certificates:Default:Path=<repo>/clientGodot/build/certs/dev.pfx --Kestrel:Certificates:Default:Password=webrpg-dev
   ```
   Start `server-https` instead of `server`, never both (one process, one DB). `Program.cs` reads the command-line `urls` setting because its
   `UseUrls` call would otherwise ignore `--urls`; `WEBRPG_URLS` still wins when set. The client turns `https://` into `wss://` by itself
   (`Config.ws_url`); `/ws` is the same endpoint on both ports.
4. **Firewall**: ports **8443** and **5443** are new; Windows asks once for each program (Python, dotnet) on private networks, allow it.
   Nothing in the repo changes firewall rules.

## Open it on the phone

Find the computer's LAN address (`ipconfig`, the Wi-Fi or Ethernet adapter, not the `172.x` virtual ones), then on the phone (same Wi-Fi).
The phone must accept the self-signed certificate **once per origin (host + port)**: the game server (5443) and the page (8443) are two
origins and the browser asks for each separately. A fetch or WebSocket to an origin whose certificate was never accepted just fails (the
login screen shows a network error), it never asks, so do the steps in this order:

1. Open `https://192.168.1.2:5443/` (the game server; a 404 or an empty page is fine) and accept the warning:
   * Chrome (Android / iOS): "Your connection is not private" -> **Advanced** -> **Proceed to 192.168.1.2 (unsafe)**.
   * Safari (iOS): "This Connection Is Not Private" -> **Show Details** -> **visit this website** -> **Visit Website** (iOS may ask for the
     device passcode). Firefox: **Advanced...** -> **Accept the Risk and Continue**.
2. Open `https://192.168.1.2:8443/` and accept it the same way (the page and the static data).
3. Open the game: `https://192.168.1.2:8443/?server=https://192.168.1.2:5443&static=https://192.168.1.2:8443`

General form: `https://<ip>:8443/?server=https://<ip>:5443&static=https://<ip>:8443`. Plain http still works on the computer itself
(`http://127.0.0.1:8082/?server=http://127.0.0.1:5000&static=http://127.0.0.1:8082`; `localhost` is a secure context).

**Zero-code alternative, Android Chrome only** (no certificate, everything stays plain http): on the phone open
`chrome://flags/#unsafely-treat-insecure-origin-as-secure`, add `http://192.168.1.2:8082`, set it to **Enabled**, **Relaunch**, then open
`http://192.168.1.2:8082/?server=http://192.168.1.2:5000&static=http://192.168.1.2:8082` (the plain `server` configuration is enough).
**iOS Safari has no such flag: https is mandatory there.**

### Phone layout (UI scale, camera scale, zoom range)

The project stretches `canvas_items` / `expand` from 1600x900. On a 390x844 CSS px portrait phone that is a scale of 0.24 and a 1600x3460 logical viewport: a tiny UI, and (the
16:9 reference width must stay visible) a camera that shows MORE world the narrower the screen is. The **phone layout** (`Config.phone_layout`) replaces that, in a web export only:

* **When**: the browser is a phone (feature tags `mobile` / `web_android` / `web_ios`), or a touch screen whose shorter side is under 700 CSS px (`ViewScale.is_phone_layout`).
  a Telegram Mini App always (`TelegramEnv.in_telegram`), `?phone=1` / `?phone=0` force it either way (handy on a desktop browser), `?uiscale=1.2` turns it on with that scale. The desktop client and a desktop browser keep the stretch.
* **UI scale** (`ViewScale`, applied by `ViewScaler` on the main window, again on every resize / rotation): `content_scale_size` is zero, `content_scale_factor` = `css scale x devicePixelRatio`,
  where the CSS scale is the fit of the screen to 560 x 420 logical px (0.4 .. 1.3 CSS px per UI px, `?uiscale=` overrides). A 390x844 phone gets about 0.70 (a 560 x 1210 logical viewport),
  a 844x390 one 0.93; the canvas is rendered at the device pixel ratio, so a 2-3x screen stays sharp.
* **HUD** (`PhoneHud`, `ui/hud/phone_hud.gd`): the hotbar wraps into rows of 48 px slots (2 rows of 10 + 7 at 560 px), the stick, the chat, the Auto buttons, the guest nag and the autopilot badge stack up
  from its top (stick and chat left, buttons right), the target panel sits under the player status, windows shrink to the screen width. The chat is dropped on a short landscape screen.
  Not tuned: landscape is cramped (the hotbar and the stick take most of a 420 px height); other HUD widgets keep their desktop offsets.
* **Camera** (`CameraRig.fit_reference_width` false): the visible world follows the real viewport height at the desktop's scale (a world px is `zoom` viewport px), so portrait shows a narrower, taller
  strip instead of a zoomed-out view.
* **Zoom**: the nearest zoom is `ZOOM_MAX_PHONE` 3.0 (the desktop's wheel is limited to `ZOOM_MAX` 2.0); the far end is 0.18 everywhere. A map starts at zoom 0.7
  (`PHONE_START_ZOOM`; the map's own start zoom 0.4 draws a character 29 px tall) and reset returns there. Beyond zoom 1 the sprites are magnified and soft.

### Query string = command line

A web export has no command line, so the **query string is the command line**: `Config` (web builds only, through `JavaScriptBridge`)
turns every `?key=value` into `--key=value`, so every setting of the README's "Where does it connect?" works: `server`, `static`, `ground` (`flat|lite|paint`), `tokens`, `player-set`, `phone` (`1|0`), `uiscale`, `bake` (`on|off`: the baked parchment map, see docs/ground.md "Baked maps"; tiles are fetched lazily from `/maps/<id>/<id>.bake/`, make sure the static host serves `.webp`), `fps` (`1`: a small overlay with the frame rate, frame time and draw calls, then a ground line (baked: LOD, tiles drawn, requested / decoded / failed; live: tier, whether the ground mesh was built, triangle counts, the paper rectangle; and a `FALLBACK:` note when it dropped to a simpler path) and a GPU line (renderer string, WebGL2 fragment-uniform / texture-unit / varying / texture-size limits, safe mode), for comparing builds and diagnosing a phone), `safe` (`1|0`: the safe ground tier, flat ground and no baked map, i.e. `?ground=flat&bake=off`; it switches on by itself when `GpuInfo` finds weak WebGL2 limits, `?safe=0` forces it off), and a bare `?trace-net`. Without a query a
release web build points at the `darxeagle.com` deployment, like any release build. The desktop client does not read the page and is
unchanged. Pure parsing: `Config.query_to_args`, tested in `tests/test_config.gd`.

A black world (UI and character, no ground) on the web means the map has not arrived or built yet: `?fps=1` then says `ground none (no map)` while `MapModel.load_map` is still fetching, `ground baked ... tiles 0` while tiles are on their way. Requests under `/maps/` (the map JSON, its bake manifest and tiles, the registries) are *urgent* in `Assets` (they skip the 6-slot queue the sprite downloads wait in; behind that queue the map arrived many seconds late on a phone), a bake that draws no tile for `BakedMapView.GIVE_UP_SECONDS` falls back to the live look (`GroundView` watchdog, for that map for the session), and a painted tier that builds no triangles for a map with ground falls back to the flat one. The freshness hash (`MapBake.hash_bytes`) is computed natively and only for a map that has a bake.

### The server must accept the page origin

The page calls the REST endpoints (`/api/auth/*`) from another origin than the server, so the server's CORS policy must list it. The
policy is the allow-list in `server/src/Program.cs`; it now contains `http://localhost:8082`, `http://127.0.0.1:8082`,
`http://192.168.1.2:8082` and the same three hosts on `https://...:8443`, and **`WEBRPG_CORS_ORIGINS`** (comma-separated origins) adds more
without a code change (a different LAN address, for example `WEBRPG_CORS_ORIGINS=https://192.168.1.77:8443`). **A server that was started before this change must be restarted**: it answers
the preflight for the page origin without an `Access-Control-Allow-Origin` header and the browser then blocks the login. The WebSocket
(`/ws`) does not check the origin.

## Known limits

* **Self-signed https**: accepted by hand per origin (above); a PWA / service worker would not install from an untrusted certificate, so no
  install-to-home-screen and no automatic fullscreen request; use the browser's own "add to home screen" / fullscreen. Mixed content is
  not an issue as long as page, server and static data are all https (or all plain http on localhost).
* **No threads** (single-threaded build, no `SharedArrayBuffer`): everything runs on the main thread; heavy frames cost more than on desktop.
* **No system fonts and no emoji** in a web export (item icons that use emoji need textures, see the README's behaviour notes).
* **Storage**: `user://` is IndexedDB (the stored login, `client.cfg` with the control scheme and Auto-battle skills, the asset cache).
  Private/incognito tabs lose it on close.
* **Size**: the export is about 46 MB; `tools/serve_web.py` gzips the build, so the first load is about 17 MB over Wi-Fi, and later loads revalidate (304) instead of downloading
  (see "Serve"). Brotli would shrink the `.wasm` further but is not available without installing something.
* **Controls**: on the first run the client picks the **Joystick** scheme on Android / iOS browsers (`Config.default_control_scheme`:
  feature tags `web_android` / `web_ios`) and the **Mouse** scheme elsewhere; it can be switched in the menu, Settings, Controls. The joystick
  scheme is the on-screen stick (bottom-left), tap to select / tap again to act (a finger stays a tap wherever it moves; the camera never turns), **two fingers on the open world pinch-zoom** (spread = closer, same 0.18 .. 3.0 range as the phone layout's wheel, about the screen centre; `PinchTracker`
  + `WorldInput`). A pinch needs two fingers that both landed on the world: a finger on the stick or any HUD control is consumed by the GUI, so it cannot start or join one (the stick keeps
  working; a third finger on the world can pinch while the stick is held). The second finger cancels the first one's tap, a third finger and the finger left after a pinch are ignored until they lift, and
  a pinch of less than 12 px of finger distance does not zoom. Joystick scheme only),
  Auto-attack / Auto-battle buttons. In the built-in browser (a desktop user agent) the Mouse scheme was selected, so the joystick HUD was
  not seen in the web build; it exists in the code and is covered by the unit tests (`test_controls*`, `test_stick*`, touch events driven through the engine's pipeline).
* **Performance is unmeasured on a phone.** The built-in browser ran the Walled Town at about 30 fps (software or throttled WebGL in a
  small pane, not representative). The parchment look is not cheap (layered building shapes, heights and holes, the edge
  and wash shaders); on a weak mobile GPU a lower `?ground=lite` (already the web default, `Config.WEB_GROUND_QUALITY`) or `flat`
  is the first thing to try. That constant stays provisional until a phone has measured it.
* Scripting the page: text typed by the browser automation tool reached the Godot canvas unreliably (it showed up late); dispatching
  `KeyboardEvent`s on the `<canvas>` with `javascript_tool` worked. Irrelevant for a person at a phone.

## What was and was not verified

Verified (desktop Chromium-based built-in browser, page `http://127.0.0.1:8082/` against a second server instance on :5001 because the
running :5000 predates the CORS change): the export runs with no errors; `curl` of `index.html`, `index.wasm` (`application/wasm`), `index.pck`,
`/maps/lakeside_monastery/lakeside_monastery.client.json`, `/maps/walled_town/walled_town.client.json`
return 200 with CORS headers on the LAN address (the check also covered `ground_materials.json`, which the client no longer fetches); the login screen renders; **Play as Guest** (CORS preflight 204 + POST 200),
character creation, **Enter World** over the WebSocket, the village with NPCs and the HUD and the parchment look rendered (the map JSON came from the static server). The console showed no errors apart from three
`GroundMaterials: ground zone colour ... matches no material` warnings of the map data (same on desktop; that class is gone since the materials were removed) and some zero-size framebuffer
warnings during the first frames.

Verified for the https phone setup (curl and openssl on the LAN address, no phone): `https://192.168.1.2:8443/` serves `index.html`, `index.wasm`
(`application/wasm`) and the map JSON with CORS headers; the certificate has the SAN `IP:192.168.1.2, IP:127.0.0.1, DNS:localhost` and a client
that trusts it accepts the IP name; a scratch copy of the server (`--urls "http://127.0.0.1:5101;https://0.0.0.0:5543"` plus the
`Kestrel:Certificates:Default` arguments, shared dev DB, stopped afterwards) answered the CORS preflight for `https://192.168.1.2:8443`,
`POST /api/auth/guest` with 200 and an HTTP/1.1 upgrade on `/ws` over TLS with `101 Switching Protocols`.

Not verified: the https page in a browser (the built-in browser cannot accept the certificate), a real phone (touch, the joystick scheme in the browser, thermals, frame rate, memory, the soft keyboard for text fields),
a hosted https page, the browser's behaviour on a slow link, the Lakeside Monastery map in the web build (only its JSON is served).
