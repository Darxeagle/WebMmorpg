class_name App
extends Node
## Root of the client: the screen state machine (login -> character select -> game), connection lifecycle and the
## guest-account claim flow. What was AppController's "screens / reconnect / auth" half; everything else it used to do
## lives elsewhere now (server packets -> src/app/handlers, HUD wiring -> GameHud, clicks -> WorldClickController).

const MAX_RECONNECT_ATTEMPTS := 8

var _reconnecting := false
## True from a successful enter_game until we are back in the lobby/login. Decides whether an unexpected drop should
## re-enter the character afterwards (the web client keyed this off a model that survived a character switch).
var _in_game := false
## True once an authenticated socket has been up (lobby or game) and until we return to the login screen: only then is
## an unexpected close a "dropped session" worth auto-reconnecting. A failed first connect just reports its error.
var _was_connected := false
var _last_error := ""
var _last_offline := false
## The character list of the last successful `_connect_and_list` (for `--enter`).
var _listed_characters: Array = []

@onready var session: Session = %Session
@onready var world: WorldView = %World
@onready var login_screen: LoginScreen = %LoginScreen
@onready var character_screen: CharacterSelectScreen = %CharacterSelectScreen
@onready var hud: GameHud = %GameHud
@onready var lobby_confirm: ConfirmDialog = %LobbyConfirm
@onready var conn_banner: Control = %ConnBanner


func _ready() -> void:
	add_child(ViewScaler.new())   # the phone layout's UI scale (a no-op on a desktop)
	if Config.show_fps:
		add_child(FpsOverlay.new())   # `?fps=1` / `--fps`: frame rate, frame time and draw calls
	world.bind(session)
	hud.bind(session)

	session.connection_closed.connect(_on_connection_closed)
	session.session_rejected.connect(func(_message: String): _show_login())
	session.session_replaced.connect(_on_session_replaced)

	login_screen.login_requested.connect(_on_login_requested)
	login_screen.register_requested.connect(_on_register_requested)
	login_screen.guest_requested.connect(_on_guest_requested)

	character_screen.enter_world_requested.connect(func(id: int): _enter_game(id))
	character_screen.create_requested.connect(_on_create_character_requested)
	character_screen.logout_requested.connect(_logout)

	hud.change_character_requested.connect(func(): _connect_and_list())
	hud.logout_requested.connect(_logout)
	hud.link_account_requested.connect(hud.account_link.open_dialog)
	hud.account_link_login_requested.connect(_on_link_login_requested)
	hud.account_link_register_requested.connect(_on_link_register_requested)

	_start.call_deferred()


func _start() -> void:
	var init_data := TelegramEnv.init_data() if Config.telegram_autologin else ""
	if init_data != "":
		await _start_telegram(init_data)
		return
	if session.auth.has_session():
		if await _connect_and_list():
			await _enter_from_cmdline()
			return
		# Only a session the server REJECTED is worth forgetting; if it was merely unreachable the stored login is
		# still good (the web client wiped it on any failure, so a server restart logged everyone out).
		if not _last_offline:
			session.auth.logout()
		_show_login()
		login_screen.set_error("Cannot reach the server. Check your connection and try again." if _last_offline else _last_error)
		return
	_show_login()


## Automatic login of a Telegram Mini App (docs/telegram-mini-app.md "Automatic login"): the page's `initData` goes to the server, which verifies
## Telegram's signature and answers with the session of that Telegram user's account (created on the first visit). A fresh session on every
## start, so a stored session of someone else (another Telegram user, a guest) is replaced. On any failure the normal login screen shows
## with a short message. A new account has no character: the create dialog opens with the Telegram first name as the suggestion.
func _start_telegram(init_data: String) -> void:
	login_screen.open_status("Telegram login...")
	var tg_user := TelegramEnv.user()
	var res := await session.auth.login_telegram(init_data, TelegramEnv.user_id(tg_user))
	if not res["ok"]:
		push_warning("Telegram login failed: %s" % res["error"])
		_show_login()
		login_screen.set_error(telegram_failure_text(int(res["status"]), String(res["error"])))
		return
	if not await _connect_and_list():
		_show_login()
		login_screen.set_error("Cannot reach the server. Check your connection and try again." if _last_offline else _last_error)
		return
	if _listed_characters.is_empty():
		character_screen.open_create_modal(TelegramEnv.suggested_character_name(tg_user))
	else:
		await _enter_from_cmdline()


## The line the login screen shows when the automatic Telegram login did not work (the plain forms below stay usable).
static func telegram_failure_text(status: int, server_message: String) -> String:
	match status:
		0:
			return "Cannot reach the server. Check your connection and try again."
		503:
			return "Telegram login is not set up on this server. Use email or guest."
		401:
			return "Telegram login was refused (open the game again from Telegram). Use email or guest."
		_:
			return "Telegram login failed (%s). Use email or guest." % (server_message if server_message != "" else "error %d" % status)


# --- screens ------------------------------------------------------------------------------------------------------

func _show_login() -> void:
	_in_game = false
	_was_connected = false
	session.close_connection()
	world.set_active(false)
	hud.set_active(false)
	character_screen.hide()
	login_screen.open_screen()


## Opens the socket, authenticates the account, then shows the character list. Returns whether that worked; on failure
## the caller decides what to show (it may be the login screen with the error).
func _connect_and_list() -> bool:
	var res := await session.connect_and_list_characters()
	if not res["ok"]:
		_last_error = res["error"]
		_last_offline = res.get("offline", false)
		return false
	_was_connected = true
	_in_game = false
	session.state.end_session()   # back in the lobby: no character in play
	world.set_active(false)
	hud.set_active(false)
	login_screen.hide()
	_listed_characters = res["characters"]
	character_screen.set_characters(res["characters"])
	character_screen.set_error("")
	character_screen.set_guest_mode(session.auth.is_guest() or session.auth.is_telegram())   # neither has a Logout button
	character_screen.open_screen()
	return true


## `-- --enter` (the first character) or `-- --enter=<name>`: after a restored login go straight into the world instead of
## stopping at the character list (recordings, demos). Without a stored login the login screen shows as usual.
func _enter_from_cmdline() -> void:
	for arg in OS.get_cmdline_user_args():
		if arg != "--enter" and not arg.begins_with("--enter="):
			continue
		var wanted := arg.substr("--enter=".length()) if arg.begins_with("--enter=") else ""
		for c in _listed_characters:
			if wanted == "" or String(c.get("name", "")) == wanted:
				await _enter_game(Wire.id(c.get("id", 0)))
				return
		push_warning("--enter: no character%s to enter" % ("" if wanted == "" else " named \"%s\"" % wanted))


func _enter_game(character_id: int) -> bool:
	var res := await session.enter_game(character_id)
	if not res["ok"]:
		character_screen.set_error(res["error"])
		return false
	_in_game = true
	login_screen.hide()
	character_screen.hide()
	world.set_active(true)
	hud.set_active(true)
	return true


func _logout() -> void:
	await session.auth.logout_server()
	_show_login()


# --- reconnect ----------------------------------------------------------------------------------------------------

## The server gave this character to another connection (a newer login) and is closing this socket. Going back to the login
## screen first makes the close below an intentional one that nobody reconnects after: reconnecting would take the character
## straight back from the newer login, and the two clients would keep taking it from each other.
func _on_session_replaced() -> void:
	_show_login()
	login_screen.set_error("This character was logged in from another place, so this session was closed.")


## Fires on every socket close. Only an unexpected drop (network blip, server-side kick), NOT a deliberate disconnect
## from logout / character switch / our own retry, triggers an auto-reconnect; otherwise a normal logout would
## immediately reconnect itself.
func _on_connection_closed(intentional: bool) -> void:
	if intentional or _reconnecting or not _was_connected:
		return
	_reconnecting = true
	conn_banner.show()

	var was_in_game := _in_game and session.state.self_player != null
	var character_id := session.state.self_player.id if was_in_game else Wire.NO_ID

	for attempt in range(1, MAX_RECONNECT_ATTEMPTS + 1):
		await get_tree().create_timer(minf(1.0 * attempt, 8.0)).timeout
		if await _connect_and_list():
			if was_in_game and character_id != Wire.NO_ID:
				await _enter_game(character_id)
			_reconnecting = false
			conn_banner.hide()
			return
		push_warning("reconnect attempt %d failed: %s" % [attempt, _last_error])

	_reconnecting = false
	conn_banner.hide()
	# A Mini App has its launch data still: log in as the Telegram user again (a restarted server forgot every session) instead of asking for a login.
	var init_data := TelegramEnv.init_data() if Config.telegram_autologin else ""
	if init_data != "":
		await _start_telegram(init_data)
		return
	session.auth.logout()
	_show_login()
	login_screen.set_error("Failed to restore the connection. Please log in again.")


# --- login / register / guest -------------------------------------------------------------------------------------

func _on_login_requested(email: String, password: String) -> void:
	login_screen.set_error("")
	login_screen.set_busy(true)
	var res := await session.auth.login(email, password)
	if not res["ok"]:
		login_screen.set_error(res["error"])
	elif await _complete_auth_claim(res["body"]):
		if not await _connect_and_list():
			login_screen.set_error(_last_error)
	login_screen.set_busy(false)


func _on_register_requested(email: String, password: String) -> void:
	login_screen.set_error("")
	login_screen.set_busy(true)
	var res := await session.auth.register(email, password)
	if not res["ok"]:
		login_screen.set_error(res["error"])
	elif not _has_session_in(res["body"]):
		# The ordinary non-guest case: the server answers a bare {message: "registered"} with no session.
		login_screen.set_error("Registration successful, please log in")
	elif await _complete_auth_claim(res["body"]):
		if not await _connect_and_list():
			login_screen.set_error(_last_error)
	login_screen.set_busy(false)


func _on_guest_requested() -> void:
	login_screen.set_error("")
	login_screen.set_busy(true)
	var res := await session.auth.guest_login()
	if not res["ok"]:
		login_screen.set_error(res["error"])
	elif await _connect_and_list():
		# A fresh guest always has 0 characters: skip straight to naming one instead of making them click "+".
		if (res["body"] as Dictionary).size() > 0 and character_screen.visible:
			character_screen.open_create_modal()
	else:
		login_screen.set_error(_last_error)
	login_screen.set_busy(false)


func _on_create_character_requested(character_name: String) -> void:
	character_screen.set_create_error("")
	if character_name == "":
		character_screen.set_create_error("Enter a name")
		return
	character_screen.set_create_busy(true)
	var res := await session.create_character(character_name)
	if not res["ok"]:
		character_screen.set_create_error(res["error"])
	else:
		var msg: Dictionary = res["value"]
		if not bool(msg.get("success", false)):
			character_screen.set_create_error(Wire.text(msg, "message", "Could not create character"))
		else:
			character_screen.close_create_modal()
			var list := await session.request_character_list()
			if list["ok"]:
				character_screen.set_characters(list["value"])
	character_screen.set_create_busy(false)


# --- guest account claim ------------------------------------------------------------------------------------------

func _has_session_in(body: Dictionary) -> bool:
	return Wire.either(body, "accessToken", "AccessToken") != null


## Shared by every place that can receive a claim-bearing result (a login/register made while the CURRENTLY stored
## session is a guest's), so the outcome branching lives exactly once.
##
## "switched": the server made ZERO changes: it is an ordinary login to the target account, but the caller's own guest
## account (holding GuestCharacterCount characters) would be left behind. Confirm first; if declined do nothing at all
## (no save, the guest session stays fully usable). If confirmed: invalidate the abandoned guest session while its own
## tokens are still stored, save the new session and restart the app so all in-memory state starts clean.
##
## Any other outcome ("merged", or none for a plain login/register): always safe to adopt immediately.
## Returns true if the caller should go on to use the newly saved session.
func _complete_auth_claim(result: Dictionary) -> bool:
	var outcome := String(Wire.either(result, "outcome", "Outcome", ""))
	if outcome == "switched":
		var count := int(Wire.either(result, "guestCharacterCount", "GuestCharacterCount", 0))
		var proceed := await lobby_confirm.ask(
				"You have %d guest character(s) that will be left behind if you switch accounts. Continue?" % count, "Continue")
		if not proceed:
			return false
		await session.auth.logout_server()
		session.auth.save_tokens(result)
		get_tree().reload_current_scene()
		return true
	session.auth.save_tokens(result)
	return true


func _on_link_login_requested(email: String, password: String) -> void:
	var dialog := hud.account_link
	dialog.set_error("")
	dialog.set_busy(true)
	var res := await session.auth.login(email, password)
	await _finish_account_link(res)
	dialog.set_busy(false)


func _on_link_register_requested(email: String, password: String) -> void:
	var dialog := hud.account_link
	dialog.set_error("")
	dialog.set_busy(true)
	var res := await session.auth.register(email, password)
	if res["ok"] and not _has_session_in(res["body"]):
		dialog.set_error("Registered, but the guest could not be linked. Log in instead.")
	else:
		await _finish_account_link(res)
	dialog.set_busy(false)


# The in-game continuation of a claim: a "merged" outcome does a soft in-place restart of the SAME character (it mirrors
# the reconnect sequence: connect, list, enter) instead of showing a character list.
func _finish_account_link(res: Dictionary) -> void:
	var dialog := hud.account_link
	if not res["ok"]:
		dialog.set_error(res["error"])
		return
	var outcome := String(Wire.either(res["body"], "outcome", "Outcome", ""))
	if not await _complete_auth_claim(res["body"]):
		return   # declined a switch: stay exactly as-is, still playing as the guest
	if outcome == "switched":
		return   # the app is already restarting
	dialog.close_dialog()
	var character_id := session.state.self_player.id if session.state.self_player != null else Wire.NO_ID
	if await _connect_and_list() and character_id != Wire.NO_ID:
		await _enter_game(character_id)
