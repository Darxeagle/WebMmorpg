class_name AuthClient
extends Node
## REST auth + token storage. Port of AuthController.js.
##
## Every call returns { ok: bool, body: Dictionary, status: int, error: String } instead of throwing. login()/
## register() deliberately do NOT save the response: whether it is safe to depends on AuthResult.outcome (a
## guest-claiming login can come back "switched", which needs a user confirmation first), which only the caller
## (App._complete_auth_claim) decides. guest_login() is the one that DOES save immediately: a fresh guest is never
## a claim scenario, so there is no outcome to branch on.
##
## Not ported: the itch.io OAuth popup/iframe flow (window.open + postMessage). It only exists inside the itch.io
## HTML5 embed; a native Godot client signs in with email/password or plays as a guest.

const DEFAULT_STORAGE_PATH := "user://auth.cfg"
const REQUEST_TIMEOUT_SEC := 15.0

## Where the session lives (overridable so tests never touch the real login).
var storage_path: String = DEFAULT_STORAGE_PATH


func register(email: String, password: String) -> Dictionary:
	var body := {"email": email, "password": password}
	body.merge(guest_claim_fields())
	return await _post("/api/auth/register", body, "register failed")


func login(email: String, password: String) -> Dictionary:
	var body := {"email": email, "password": password}
	body.merge(guest_claim_fields())
	return await _post("/api/auth/login", body, "login failed")


## Bootstraps a brand-new anonymous guest session (no body, nothing to claim) and saves it.
func guest_login() -> Dictionary:
	var res := await _post("/api/auth/guest", null, "guest login failed")
	if res["ok"]:
		save_tokens(res["body"])
	return res


## Telegram Mini App login: sends the page's raw `initData` (the server verifies its signature) and saves the session, like a guest login
## (no claim: there is nothing to merge). `telegram_id` (the page's unverified user id, "" if unknown) is stored beside the tokens only to
## know that this is a Telegram session. The initData itself is never stored.
func login_telegram(init_data: String, telegram_id: String = "") -> Dictionary:
	var res := await _post("/api/auth/telegram", {"initData": init_data}, "telegram login failed")
	if res["ok"]:
		save_tokens(res["body"], telegram_id if telegram_id != "" else "-")
	return res


## Best-effort server-side session invalidation, then forget the tokens locally.
func logout_server() -> void:
	var stored := load_tokens()
	if not stored.is_empty():
		await _post("/api/auth/logout", {"sessionId": stored.get("sessionId", "")}, "logout failed")
	logout()


func logout() -> void:
	var cfg := ConfigFile.new()
	cfg.save(storage_path)   # an empty file == no stored session


func save_tokens(payload: Dictionary, telegram_id: String = "") -> void:
	# ASP.NET Core's JSON casing isn't certain (the web client dual-reads); accept both.
	var cfg := ConfigFile.new()
	cfg.set_value("auth", "telegram_id", telegram_id)
	cfg.set_value("auth", "access_token", String(Wire.either(payload, "accessToken", "AccessToken", "")))
	cfg.set_value("auth", "session_id", String(Wire.either(payload, "sessionId", "SessionId", "")))
	cfg.set_value("auth", "is_guest", bool(Wire.either(payload, "isGuest", "IsGuest", false)))
	cfg.save(storage_path)


## { accessToken, sessionId, isGuest } or {} when nothing is stored.
func load_tokens() -> Dictionary:
	var cfg := ConfigFile.new()
	if cfg.load(storage_path) != OK:
		return {}
	var token := String(cfg.get_value("auth", "access_token", ""))
	if token == "":
		return {}
	return {
		"accessToken": token,
		"sessionId": String(cfg.get_value("auth", "session_id", "")),
		"isGuest": bool(cfg.get_value("auth", "is_guest", false)),
		"telegramId": String(cfg.get_value("auth", "telegram_id", "")),
	}


func has_session() -> bool:
	var t := load_tokens()
	return not t.is_empty() and t.get("sessionId", "") != ""


func get_access_token() -> String:
	return String(load_tokens().get("accessToken", ""))


func get_session_id() -> String:
	return String(load_tokens().get("sessionId", ""))


## True when the stored session belongs to an anonymous guest account.
func is_guest() -> bool:
	return bool(load_tokens().get("isGuest", false))


## True when the stored session came from a Telegram login (the Mini App has no logout: Telegram is the identity).
func is_telegram() -> bool:
	return String(load_tokens().get("telegramId", "")) != ""


## Guest-claim fields to merge into a login/register body, only when the CURRENTLY stored session is itself a
## guest's (read BEFORE any save could replace it). Empty otherwise, so a plain body is unaffected.
func guest_claim_fields() -> Dictionary:
	if not is_guest():
		return {}
	return {"guestAccessToken": get_access_token(), "guestSessionId": get_session_id()}


func _post(path: String, body: Variant, fallback_error: String) -> Dictionary:
	var req := NetHttp.new_request()
	req.timeout = REQUEST_TIMEOUT_SEC
	add_child(req)

	var headers := PackedStringArray(["Content-Type: application/json"])
	var payload := JSON.stringify(body) if body != null else ""
	var err := req.request(Config.api_base + path, headers, HTTPClient.METHOD_POST, payload)
	if err != OK:
		req.queue_free()
		return {"ok": false, "body": {}, "status": 0, "error": "could not reach server (%s)" % error_string(err)}

	var res: Array = await req.request_completed   # [result, response_code, headers, body]
	req.queue_free()

	if int(res[0]) != HTTPRequest.RESULT_SUCCESS:
		return {"ok": false, "body": {}, "status": 0, "error": "could not reach server (%s)" % Config.api_base}

	var status := int(res[1])
	var parsed: Variant = JSON.parse_string((res[3] as PackedByteArray).get_string_from_utf8())
	var parsed_body: Dictionary = Wire.strip_nulls(parsed) if parsed is Dictionary else {}
	if status < 200 or status >= 300:
		var message := String(parsed_body.get("message", fallback_error))
		return {"ok": false, "body": parsed_body, "status": status, "error": message}
	return {"ok": true, "body": parsed_body, "status": status, "error": ""}
