extends Node
## Where the client finds the game server and the static art/map files.
## (Autoload: no class_name on purpose.)
##
## The web client derived its URLs from the page it was served from. A native client has no page, so
## resolution order is (first hit wins):
##   1. command line (after `--`):  --server=http://host:5000  --static=http://host:8080
##   2. environment:                WEBRPG_SERVER_URL / WEBRPG_STATIC_URL
##   3. user://client.cfg           [network] server=... static=...
##   4. defaults: debug builds / the editor -> local dev stack (server :5000, client/devserver.py :8080);
##      release builds -> the permanent darxeagle.com deployment (see ITCH_DEPLOY.md).
## A WEB export has no command line, so the page's URL query string stands in for it: `?server=http://host:5000&static=http://host:8082`
## is the same as `-- --server=... --static=...` (every key of this file works that way, `?ground=paint&bake=off` too; see
## query_to_args and docs/web-build.md). It is read only in a web build, so the desktop client is unchanged.
##
## The ground quality tier is a setting too (`--ground=flat|lite|paint`, WEBRPG_GROUND_QUALITY, `[ground] quality=` in the
## cfg file, same order; a name or 0/1/2).
##
## (For a web build, whose command line is the page's query string, the order above is: query, command line, ...; see user_args.)
##
## So is which bundled sprite set the players wear (`--player-set=<id>`, WEBRPG_PLAYER_SET, `[sprites] player_set=` in the
## cfg file, same order): the folder under res://assets/player/, default "warlord"; an id that is not a valid set id is ignored.
##
## The cfg file is also where the player's own preferences live (the `[controls]` section: control scheme, auto mode,
## auto-battle skills): read_prefs / write_prefs load the file, touch ONE section and save it back, so every other
## section (`[network]`, `[world]`...) survives a preference write.

const LOCAL_SERVER := "http://localhost:5000"
const LOCAL_STATIC := "http://localhost:8080"
const PROD_SERVER := "https://webrpg-server.darxeagle.com"
const PROD_STATIC := "https://webrpg.darxeagle.com"
## Ground quality tiers (GroundView): flat colour zones / the zone colour with soft watercolour borders (two noise reads) / the full painted look.
const GROUND_FLAT := 0
const GROUND_LITE := 1
const GROUND_PAINT := 2
## The tiers' names, indexed by tier: what `--ground=` takes, and what the tools print.
const GROUND_TIER_NAMES := ["flat", "lite", "paint"]
const DESKTOP_GROUND_QUALITY := GROUND_PAINT
## The web default is PROVISIONAL: the conservative LITE until the web export has been measured on a weak device (the web export runs in a
## desktop browser now, docs/web-build.md, but no phone has timed it, so every web cost figure is still an estimate). Change this one constant once it is known.
const WEB_GROUND_QUALITY := GROUND_LITE
## The baked parchment map (`bake`, MapBake / BakedMapView): `on` (the default) shows a map's shipped tile pyramid when it has a fresh one, `off` always renders the look live.
const BAKE_ON := "on"
const BAKE_OFF := "off"

## The bundled player sprite set used when none is chosen (res://assets/player/<id>/).
const DEFAULT_PLAYER_SET := "warlord"
const DEFAULT_CFG_PATH := "user://client.cfg"

## REST base, e.g. http://localhost:5000 (no trailing slash).
var api_base: String = ""
## WebSocket endpoint derived from api_base, e.g. ws://localhost:5000/ws.
var ws_url: String = ""
## Origin that serves /maps/... and /art-cache/... (no trailing slash).
var static_base: String = ""
## Print every packet type sent/received (`-- --trace-net` or WEBRPG_TRACE_NET=1): a debugging aid for protocol issues.
var trace_net: bool = false
## Absolute path of the repo's shared/ directory when running next to it (dev), else "".
## Assets.fetch_bytes reads /maps/ and /art-cache/ straight from here before touching the network.
var shared_dir: String = ""
## Ground quality tier (GROUND_FLAT / GROUND_LITE / GROUND_PAINT): what GroundView draws, unless told otherwise.
var ground_quality: int = DESKTOP_GROUND_QUALITY
## `--bake=on|off` / `?bake=` / WEBRPG_BAKE / `[world] bake=`: BAKE_ON or BAKE_OFF.
var map_bake: String = BAKE_ON
## `--fps` / `?fps=1` / WEBRPG_FPS: show the FPS and draw-call overlay (FpsOverlay).
var show_fps: bool = false
## The safe ground tier (`?safe=1|0` / `--safe` / WEBRPG_SAFE; automatic on a weak GPU, GpuInfo.decide_safe): the flat ground and no baked map (what `?ground=flat&bake=off` does), for a GPU
## that draws the painted ground as nothing. `gpu_info` is what GpuInfo.read found (the overlay shows it).
var safe_mode: bool = false
var gpu_info: Dictionary = {}
## Token style override (`--tokens=<id>`, env WEBRPG_TOKEN_STYLE, `[world] tokens=`): `auto` = the map look's own (TokenStyle.DEFAULT in the
## shipped look), anything else is a TokenStyle id (an unknown id falls back to auto, see WorldView.token_style_for).
var token_style: String = "auto"
## Id of the bundled sprite set every player wears (res://assets/player/<id>/set.json), see Assets.player_set_path.
var player_set: String = DEFAULT_PLAYER_SET
## The phone layout (ViewScale): UI scaled by CSS px instead of stretched from 1600x900, the camera at the viewport's own scale instead of the 16:9 reference,
## a higher nearest zoom and a closer start zoom. On by itself in a web export on a phone (ViewScale.is_phone_layout); `--phone=1|0` / `?phone=1|0` forces it
## either way, and `?uiscale=1.2` (CSS px per logical UI px, ViewScale.css_scale) turns it on with that scale.
var phone_layout: bool = false
## Automatic login inside a Telegram Mini App (App._start_telegram): on whenever the page has `initData`; `?tglogin=0` / `--tglogin=0` switches it off (tests).
var telegram_autologin: bool = true
## `?uiscale=` / `--uiscale=`: CSS px per logical UI px of the phone layout, 0 = fit the screen (ViewScale.css_scale).
var ui_scale_override: float = 0.0
## The settings file. A var so a test can point it at a throwaway `user://test_*.cfg` instead of the player's real one.
var cfg_path: String = DEFAULT_CFG_PATH


func _ready() -> void:
	var server := ""
	var static_url := ""

	trace_net = OS.get_environment("WEBRPG_TRACE_NET") != ""
	var args := user_args()
	for arg in args:
		if arg == "--trace-net":
			trace_net = true
		elif arg.begins_with("--server="):
			server = arg.substr("--server=".length())
		elif arg.begins_with("--static="):
			static_url = arg.substr("--static=".length())

	if server == "":
		server = OS.get_environment("WEBRPG_SERVER_URL")
	if static_url == "":
		static_url = OS.get_environment("WEBRPG_STATIC_URL")

	var cfg := ConfigFile.new()
	if cfg.load(cfg_path) == OK:
		if server == "":
			server = String(cfg.get_value("network", "server", ""))
		if static_url == "":
			static_url = String(cfg.get_value("network", "static", ""))
	set_ground_quality(parse_ground_quality(_setting(cfg, args, "ground", "WEBRPG_GROUND_QUALITY", "ground", "quality")))
	map_bake = parse_bake(_setting(cfg, args, "bake", "WEBRPG_BAKE", "world", "bake"))
	show_fps = parse_flag(_setting(cfg, args, "fps", "WEBRPG_FPS", "debug", "fps")) or args.has("--fps")
	gpu_info = GpuInfo.read()
	safe_mode = GpuInfo.decide_safe("1" if args.has("--safe") else _setting(cfg, args, "safe", "WEBRPG_SAFE", "debug", "safe"), gpu_info)
	if safe_mode:
		set_ground_quality(GROUND_FLAT)
		map_bake = BAKE_OFF
	token_style = _setting(cfg, args, "tokens", "WEBRPG_TOKEN_STYLE", "world", "tokens").strip_edges().to_lower()
	if token_style == "":
		token_style = "auto"
	set_player_set(_setting(cfg, args, "player-set", "WEBRPG_PLAYER_SET", "sprites", "player_set"))
	var ui_scale := _setting(cfg, args, "uiscale", "WEBRPG_UI_SCALE", "ui", "scale")
	ui_scale_override = float(ui_scale) if ui_scale.is_valid_float() else 0.0
	phone_layout = parse_phone_layout(_setting(cfg, args, "phone", "WEBRPG_PHONE", "ui", "phone"), _page_css_size())
	telegram_autologin = parse_telegram_autologin(_setting(cfg, args, "tglogin", "WEBRPG_TGLOGIN", "telegram", "autologin"))

	var dev := OS.is_debug_build()
	if server == "":
		server = LOCAL_SERVER if dev else PROD_SERVER
	if static_url == "":
		static_url = LOCAL_STATIC if dev else PROD_STATIC

	set_endpoints(server, static_url)
	shared_dir = _find_shared_dir()


## The arguments every setting is read from: the command line after `--`, plus, in a web build, the page's query string as
## `--key=value` arguments (a web export has no command line; the query comes last so it wins).
func user_args() -> PackedStringArray:
	var args := OS.get_cmdline_user_args()
	args.append_array(query_to_args(_page_query()))
	return args


## `window.location.search` of the hosting page in a web build, "" everywhere else (and when the page cannot be asked).
func _page_query() -> String:
	if not OS.has_feature("web"):
		return ""
	var query: Variant = JavaScriptBridge.eval("window.location.search", true)
	return String(query) if query != null else ""


## A URL query string (`?server=http://h:5000&ground=paint&trace-net`) as command-line style arguments (`--server=http://h:5000`,
## `--ground=paint`, `--trace-net`). Values are percent-decoded; a key that is not lower-case letters, digits, `-` or `_` is dropped
## (it becomes part of a flag name), and so is a pair without a key. The leading `?` and a `#fragment` are ignored.
func query_to_args(query: String) -> PackedStringArray:
	var out := PackedStringArray()
	var text := query.get_slice("#", 0)
	if text.begins_with("?"):
		text = text.substr(1)
	for pair in text.split("&", false):
		var eq := pair.find("=")
		var key := (pair if eq < 0 else pair.substr(0, eq)).uri_decode().strip_edges()
		if not _is_query_key(key):
			continue
		out.append("--" + key if eq < 0 else "--%s=%s" % [key, pair.substr(eq + 1).uri_decode()])
	return out


func _is_query_key(key: String) -> bool:
	if key == "":
		return false
	for i in key.length():
		var c := key.unicode_at(i)
		if not ((c >= 97 and c <= 122) or (c >= 48 and c <= 57) or c == 45 or c == 95):
			return false
	return true


## Whether the phone layout applies: `text` 1 / true / on or 0 / false / off decides; anything else lets the platform and the UI-scale override decide
## (a `?uiscale=` alone turns it on, otherwise ViewScale.is_phone_layout asks the feature tags and the touch screen). `css_size` is the page's size.
func parse_phone_layout(text: String, css_size: Vector2) -> bool:
	match text.strip_edges().to_lower():
		"1", "true", "on", "yes":
			return true
		"0", "false", "off", "no":
			return false
	if ui_scale_override > 0.0:
		return true
	if TelegramEnv.in_telegram():   # a Telegram Mini App (web/telegram_shell.html) is always the phone layout
		return true
	return ViewScale.is_phone_layout(OS.has_feature("web"), Callable(OS, "has_feature"), DisplayServer.is_touchscreen_available(), css_size)


## `window.innerWidth x innerHeight` of the hosting page in a web build (CSS px), Vector2.ZERO everywhere else.
func _page_css_size() -> Vector2:
	if not OS.has_feature("web"):
		return Vector2.ZERO
	var text: Variant = JavaScriptBridge.eval("window.innerWidth + ',' + window.innerHeight", true)
	var parts := String(text).split(",") if text != null else PackedStringArray()
	return Vector2(float(parts[0]), float(parts[1])) if parts.size() == 2 else Vector2.ZERO


func set_ground_quality(tier: int) -> void:
	ground_quality = clamp_ground_quality(tier)


## `tier` limited to the existing tiers.
func clamp_ground_quality(tier: int) -> int:
	return clampi(tier, GROUND_FLAT, GROUND_PAINT)


## The tier named by `text` ("flat", "lite", "paint", or 0/1/2, any case; numbers are clamped), or this platform's default
## for an empty or unrecognised one.
func parse_ground_quality(text: String) -> int:
	return _parse_tier(text, GROUND_TIER_NAMES, WEB_GROUND_QUALITY, DESKTOP_GROUND_QUALITY)


## BAKE_OFF for off / 0 / false / no, BAKE_ON for anything else (an empty text included: baking is the default).
func parse_bake(text: String) -> String:
	return BAKE_OFF if text.strip_edges().to_lower() in ["off", "0", "false", "no"] else BAKE_ON


## True for 1 / true / on / yes.
func parse_flag(text: String) -> bool:
	return text.strip_edges().to_lower() in ["1", "true", "on", "yes"]


## Whether Telegram auto login is allowed: on unless `text` is 0 / false / off / no (any case).
func parse_telegram_autologin(text: String) -> bool:
	return not text.strip_edges().to_lower() in ["0", "false", "off", "no"]


## A tier by name or number (numbers clamped to the names' range), else the platform's default.
func _parse_tier(text: String, names: Array, web_default: int, desktop_default: int) -> int:
	var word := text.strip_edges().to_lower()
	var named := names.find(word)
	if named >= 0:
		return named
	if word.is_valid_int():
		return clampi(int(word), 0, names.size() - 1)
	return web_default if OS.has_feature("web") else desktop_default


## One setting, in the order every client setting follows: a `--<flag>=value` argument (the last wins), else the environment
## variable, else `[section] key` of `cfg`; "" when none is set.
func _setting(cfg: ConfigFile, args: PackedStringArray, flag: String, env_var: String, section: String, key: String) -> String:
	var prefix := "--%s=" % flag
	var value := ""
	for arg in args:
		if arg.begins_with(prefix):
			value = arg.substr(prefix.length())
	if value == "":
		value = OS.get_environment(env_var)
	if value == "":
		value = String(cfg.get_value(section, key, ""))
	return value


## Chooses the bundled player set by id. An empty id means the default; an id that is not a valid set id (it becomes part of a res://
## path) is refused with one warning and the default stays. Returns whether `id` was taken as given.
func set_player_set(id: String) -> bool:
	if id == "":
		player_set = DEFAULT_PLAYER_SET
		return true
	if not SpriteSetDef.is_valid_id(id):
		push_warning("Config: player set %s is not a valid set id (%s): using %s" % [var_to_str(id), SpriteSetDef.ID_PATTERN, DEFAULT_PLAYER_SET])
		player_set = DEFAULT_PLAYER_SET
		return false
	player_set = id
	return true
# --- preferences (cfg_path) -------------------------------------------------------------------------------------

## Points cfg_path at `user://<file_name>`, a throwaway, and deletes whatever an earlier run left there: a test run or a
## tool (the gallery, the E2E run) that starts a Session must neither read nor write the player's own settings file.
func use_scratch_cfg(file_name: String) -> void:
	cfg_path = "user://" + file_name
	DirAccess.remove_absolute(ProjectSettings.globalize_path(cfg_path))


## Every stored key of a section ({} when the file or the section is missing).
func read_prefs(section: String) -> Dictionary:
	var cfg := ConfigFile.new()
	var out := {}
	if cfg.load(cfg_path) != OK or not cfg.has_section(section):
		return out
	for key in cfg.get_section_keys(section):
		out[key] = cfg.get_value(section, key)
	return out


## Sets several keys of one section with a single load + save. The rest of the file is kept as it was; a file that
## exists but cannot be parsed is left alone (false) rather than overwritten with a near-empty one.
func write_prefs(section: String, values: Dictionary) -> bool:
	var cfg := ConfigFile.new()
	var err := cfg.load(cfg_path)
	if err != OK and err != ERR_FILE_NOT_FOUND:
		push_warning("Config: %s could not be read (%s); preferences not saved" % [cfg_path, error_string(err)])
		return false
	for key in values:
		cfg.set_value(section, String(key), values[key])
	return cfg.save(cfg_path) == OK


## Which control scheme a first run starts in: the joystick on phones and tablets (OS feature `mobile`, or the web
## export running in an Android / iOS browser), the mouse everywhere else. Deliberately NOT "has a touchscreen": a
## touch laptop stays on the mouse.
func default_control_scheme() -> StringName:
	return scheme_for_features(Callable(OS, "has_feature"))


## The pure half of default_control_scheme: `has_feature` answers "does the platform have this feature tag?".
func scheme_for_features(has_feature: Callable) -> StringName:
	for tag in ["mobile", "web_android", "web_ios"]:
		if has_feature.call(tag):
			return ControlSettings.SCHEME_JOYSTICK
	return ControlSettings.SCHEME_MOUSE


func set_endpoints(server: String, static_url: String) -> void:
	api_base = _prefer_ipv4_loopback(server.rstrip("/"))
	static_base = _prefer_ipv4_loopback(static_url.rstrip("/"))
	ws_url = api_base.replace("https://", "wss://").replace("http://", "ws://") + "/ws"


## Godot resolves "localhost" to ::1 first and (unlike a browser) does not fall back to IPv4, but the dev servers
## (Kestrel on 0.0.0.0, python's http.server) listen on IPv4 only, so "localhost" would just be "connection refused".
## Pointing at 127.0.0.1 directly is the same machine without the trap.
func _prefer_ipv4_loopback(url: String) -> String:
	for scheme in ["http://", "https://"]:
		if url.begins_with(scheme + "localhost"):
			var rest := url.substr((scheme + "localhost").length())
			if rest == "" or rest.begins_with(":") or rest.begins_with("/"):
				return scheme + "127.0.0.1" + rest
	return url


func _find_shared_dir() -> String:
	# Only meaningful when the project sits inside the repo (editor / `godot --path clientGodot`).
	var candidate := ProjectSettings.globalize_path("res://").path_join("../shared").simplify_path()
	if DirAccess.dir_exists_absolute(candidate.path_join("art-cache")) \
			or DirAccess.dir_exists_absolute(candidate.path_join("maps")):
		return candidate
	return ""
