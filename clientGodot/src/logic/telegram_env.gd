class_name TelegramEnv
extends RefCounted
## What the hosting page says about running as a Telegram Mini App (web/telegram_shell.html, docs/telegram-mini-app.md). The shell exposes
## `window.__tg` (`inTelegram`, `platform`, `initData`, `user`) and `window.__tgSafeArea` (`top`, `right`, `bottom`, `left`, CSS px: the strips that
## Telegram's own buttons or a device cut-out may cover). Everywhere but a web export, and in a plain browser, every answer here is "no" / zero.
## The parsing and the unit conversion are pure and tested (tests/test_telegram_env.gd); only the two `JavaScriptBridge` reads are not.

## Largest inset taken from the page, per side, in CSS px (a garbage value must not eat the screen).
const MAX_INSET_CSS := 200.0
## The server's character-name rule (CharacterService.NamePattern: ^[A-Za-z0-9_]{3,16}$).
const MIN_NAME_LENGTH := 3
const MAX_NAME_LENGTH := 16


## True when the page is a Telegram Mini App (the shell's `window.__tg.inTelegram`). The phone layout switches on by itself then.
static func in_telegram() -> bool:
	if not OS.has_feature("web"):
		return false
	return String(_eval("(window.__tg && window.__tg.inTelegram) ? '1' : ''")) == "1"


## The platform Telegram reports ("android", "ios", "tdesktop", "weba", ...), "" outside Telegram.
static func platform() -> String:
	if not in_telegram():
		return ""
	return String(_eval("String((window.__tg && window.__tg.platform) || '')"))


## The safe-area insets in CSS px as (left, top, right, bottom), ZERO outside Telegram.
static func safe_insets_css() -> Vector4:
	if not in_telegram():
		return Vector4.ZERO
	var text: Variant = _eval("(function(){var s=window.__tgSafeArea||{};return [s.left,s.top,s.right,s.bottom].map(function(v){return Number(v)||0;}).join(',');})()")
	return parse_insets(String(text) if text != null else "")


## The safe-area insets in logical UI px (left, top, right, bottom) for `window`'s current scale (what a Control's offsets are in).
static func safe_insets_logical(window: Window) -> Vector4:
	var insets := safe_insets_css()
	if insets == Vector4.ZERO:
		return insets
	var dpr: Variant = _eval("window.devicePixelRatio")
	return to_logical(insets, float(dpr) if dpr != null else 1.0, window.content_scale_factor)


## "left,top,right,bottom" (CSS px, as the shell reports them) as a Vector4. Anything unparsable is 0; each side is limited to 0..MAX_INSET_CSS.
static func parse_insets(text: String) -> Vector4:
	var parts := text.split(",")
	if parts.size() != 4:
		return Vector4.ZERO
	var out := Vector4.ZERO
	for i in 4:
		var part := parts[i].strip_edges()
		out[i] = clampf(float(part), 0.0, MAX_INSET_CSS) if part.is_valid_float() else 0.0
	return out


## CSS-px insets in logical UI px: a CSS px is `dpr` window px and a logical px is `factor` window px (Window.content_scale_factor).
static func to_logical(css_insets: Vector4, dpr: float, factor: float) -> Vector4:
	return css_insets * (maxf(dpr, 0.5) / maxf(factor, 1e-3))


## The raw launch data string the hosting page got from Telegram (`window.__tg.initData`), "" outside a web export or when the page has none.
## The server checks its signature (POST /api/auth/telegram); never store or log it.
static func init_data() -> String:
	if not OS.has_feature("web"):
		return ""
	return String(_eval("String((window.__tg && window.__tg.initData) || '')"))


## The Telegram user the page announces (`window.__tg.user`, UNVERIFIED: only good for a default name and for display), {} when there is none.
static func user() -> Dictionary:
	if not OS.has_feature("web"):
		return {}
	var text: Variant = _eval("(window.__tg && window.__tg.user) ? JSON.stringify(window.__tg.user) : ''")
	return parse_user(String(text) if text != null else "")


## A Telegram user object as JSON text -> Dictionary; anything that is not a JSON object is {}.
static func parse_user(json_text: String) -> Dictionary:
	if json_text == "":
		return {}
	var json := JSON.new()
	if json.parse(json_text) != OK:
		return {}
	return json.data if json.data is Dictionary else {}


## The Telegram user id as a decimal string ("" when the user has none). Ids are 52-bit numbers: a JSON float, shown without a decimal point.
static func user_id(user_dict: Dictionary) -> String:
	var id: Variant = user_dict.get("id", null)
	if id is float or id is int:
		return str(int(id))
	return ""


## What the character-name field starts with for a Telegram user: the first name, else the username, cut down to what the server accepts
## (letters, digits, underscore, 3..16 characters; spaces become underscores). "" when neither gives at least MIN_NAME_LENGTH usable characters.
static func suggested_character_name(user_dict: Dictionary) -> String:
	for key in ["first_name", "username"]:
		var cleaned := _clean_name(String(user_dict.get(key, "")))
		if cleaned.length() >= MIN_NAME_LENGTH:
			return cleaned
	return ""


static func _clean_name(raw: String) -> String:
	var out := ""
	for ch in raw.strip_edges():
		if ch == " ":
			out += "_"
		elif (ch >= "a" and ch <= "z") or (ch >= "A" and ch <= "Z") or (ch >= "0" and ch <= "9") or ch == "_":
			out += ch
	return out.substr(0, MAX_NAME_LENGTH)


static func _eval(code: String) -> Variant:
	return JavaScriptBridge.eval(code, true)
