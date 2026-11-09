class_name Session
extends Node
## One logged-in play session: the socket, the auth client, the shared GameState, and the glue that turns server
## packets into model changes. This is the non-visual half of the old AppController; screens/flow live in App,
## HUD<->command wiring in GameUiController, mouse input in WorldInput.
##
## The lobby exchanges (auth / character list / create / select) are request/response over the same socket as
## everything else, so each pairs a RequestSlot with the reply the router resolves it with.

## An AuthResult failure arrived on an already-authenticated socket (session expired / revoked mid-game).
signal session_rejected(message: String)
## The server handed this character to another connection (SessionReplaced) and is about to close this socket: the app
## must not reconnect (that would just take it back, and the two clients would fight over it).
signal session_replaced

## The socket closed. `intentional` is true for a deliberate disconnect.
signal connection_closed(intentional: bool)

const CONNECT_TIMEOUT_SEC := 10.0
## How often the auto modes look at the world (5 Hz): Auto-attack's upkeep and the Auto-battle link's answer timeout.
const AUTOPILOT_TICK_SEC := 0.2
## The cfg section the player's control preferences live in (Config.read_prefs / write_prefs).
const CONTROLS_PREF_SECTION := "controls"
## The cfg section of a character's hints is this + the character id (per character, per device).
const HINTS_PREF_SECTION_PREFIX := "hints_"

var net: NetworkClient
var auth: AuthClient
var commands: GameCommands
var targeting: TargetingController
var hotbar_controller: HotbarController
## The quick-use key's choice of a bag item to use.
var item_use: ItemUseController
var state := GameState.new()
var router := MessageRouter.new()
## Every direction source of the joystick scheme (on-screen stick, WASD) merges here; the stick controller reads it.
var move_input: MoveInput
## Turns move_input into MoveDir / StopMove. WorldInput ticks it every frame.
var stick: StickMoveController
## Auto-attack: the client-side stand-to-fight mode. Ticks at 5 Hz from a child Timer.
var auto_attack: AutoAttackController
## Auto-battle: the toggle to the server-side driver, and its answers. Ticks at 5 Hz from the same Timer.
var auto_battle: AutoBattleLink
## Onboarding hints: which one is on screen. Ticks at 5 Hz from the same Timer (state.hints holds what it decides).
var hint_director: HintDirector

var _connect_generation := 0
## The cfg section the character in play keeps its hints in ("" while none is: nothing is saved then).
var _hint_section := ""
var _auth_slot := RequestSlot.new()
var _char_list_slot := RequestSlot.new()
var _char_create_slot := RequestSlot.new()
var _char_select_slot := RequestSlot.new()

# Handler modules must outlive _ready (the router only holds Callables, which don't keep a RefCounted alive
# unless they are bound methods, but holding the instances makes ownership explicit).
var _handlers: Array = []


func _ready() -> void:
	net = NetworkClient.new()
	net.name = "NetworkClient"
	add_child(net)
	auth = AuthClient.new()
	auth.name = "AuthClient"
	add_child(auth)

	commands = GameCommands.new(net)
	targeting = TargetingController.new(state, commands)
	hotbar_controller = HotbarController.new(state, commands)
	item_use = ItemUseController.new(state, commands)
	_setup_controls()

	net.connected.connect(_on_net_connected)
	net.message_received.connect(_on_message)
	net.closed.connect(_on_net_closed)

	_register_lobby_routes()
	for handler in [WorldHandlers.new(self), CombatHandlers.new(self), PlayerHandlers.new(self), DialogHandlers.new(self)]:
		handler.register(router)
		_handlers.append(handler)


# --- controls: stick, autopilot, preferences ------------------------------------------------------------------

# The stored preferences are applied BEFORE the connections below, so applying them is not itself saved, and before any
# view binds (App._ready runs after this node's own): the HUD's first look at state.controls is already the player's.
func _setup_controls() -> void:
	state.controls.apply_dict(Config.read_prefs(CONTROLS_PREF_SECTION), Config.default_control_scheme())

	move_input = MoveInput.new()
	stick = StickMoveController.new(state, commands, targeting, move_input)
	# THE ordering contract of the two auto modes: Auto-attack is built BEFORE the Auto-battle link, and signals call their
	# connections in connection order, so on `controls.changed` Auto-attack reacts first. Switching from an Auto-attack fight
	# to Auto-battle therefore sends its AttackStop before the link's SetAutoBattle(on); the reverse switch sends the OFF at
	# once. (Pinned by test_session_controls; the other places only point here.)
	auto_attack = AutoAttackController.new(state, commands, targeting)
	auto_battle = AutoBattleLink.new(state, commands)
	stick.engaged.connect(func(): auto_attack.set_manual_input(true, Clock.now_ms()))
	stick.released.connect(func(): auto_attack.set_manual_input(false, Clock.now_ms()))
	state.controls.scheme_changed.connect(func(_scheme: StringName): move_input.clear())
	state.reset_done.connect(move_input.clear)
	# Persist on every change, not at exit: App may reload the scene (a guest account claim), and a crash keeps it too.
	state.controls.changed.connect(_save_control_prefs)

	hint_director = HintDirector.new(state)
	state.reset_done.connect(func(): _hint_section = "")   # the new character's record is loaded by enter_game
	state.hints.changed.connect(_save_hint_prefs)

	var timer := Timer.new()
	timer.name = "AutopilotTimer"
	timer.wait_time = AUTOPILOT_TICK_SEC
	timer.timeout.connect(func():
		var now := Clock.now_ms()
		auto_attack.tick(now)
		auto_battle.tick(now)
		hint_director.tick(now))
	add_child(timer)
	timer.start()


func _save_control_prefs() -> void:
	Config.write_prefs(CONTROLS_PREF_SECTION, state.controls.to_dict())


## The character's stored hints (seen ids, the Show-hints switch) replace the fresh ones begin_session left. Loading is not a change
## to save: a character without a record stays without one until the director has looked at it (HintDirector's veteran rule).
func load_hint_prefs(character_id: int) -> void:
	_hint_section = HINTS_PREF_SECTION_PREFIX + str(character_id)
	state.hints.apply_dict(Config.read_prefs(_hint_section))


func _save_hint_prefs() -> void:
	if _hint_section != "":
		Config.write_prefs(_hint_section, state.hints.to_dict())


## CastStarted of the local player: the stick yields to a skill cast by hand, Auto-attack waits it out.
func on_own_cast_started(skill_id: int, server_cast_start: float, server_cast_end: float) -> void:
	stick.on_own_cast_started(skill_id)
	auto_attack.on_own_cast_started(skill_id, server_cast_start, server_cast_end)


## MapChanged: nothing of the old map's held input carries over (Auto-attack's fight goes with the selection, which the
## handler clears; Auto-battle's stop comes from the server as a status).
func on_map_changed() -> void:
	_drop_held_input()


## The app or its window lost focus (PointerInput.is_focus_loss): a key or finger released meanwhile would never be seen,
## so drop the held input.
func on_focus_lost() -> void:
	_drop_held_input()


func _notification(what: int) -> void:
	if PointerInput.is_focus_loss(what) and stick != null:
		on_focus_lost()


## Forgets whatever holds the character walking (the stick, WASD) without sending a packet: the server's current leg ends
## by itself within a second.
func _drop_held_input() -> void:
	stick.reset()
	move_input.clear()


# --- lobby: connect, list, create, select ---------------------------------------------------------------------

## Opens the socket, authenticates the ACCOUNT (no character yet: that's the lobby state on the connection until
## SelectCharacter), then fetches the character list. Returns { ok, characters: Array, error, offline }, where
## `offline` marks a connectivity failure (server unreachable) as opposed to the server rejecting the session.
func connect_and_list_characters() -> Dictionary:
	close_connection()
	_auth_slot.begin()
	_connect_generation += 1
	var generation := _connect_generation
	var err := net.connect_to_server()
	if err != OK:
		_reject_all_pending("could not connect", true)
	else:
		# A server that never answers (down, firewalled) would otherwise leave the socket CONNECTING for ages.
		get_tree().create_timer(CONNECT_TIMEOUT_SEC).timeout.connect(func():
			if generation == _connect_generation and _auth_slot.pending:
				_auth_slot.reject("connection timed out", true)
				net.disconnect_from_server())

	var auth_result := await _auth_slot.wait()
	if not auth_result["ok"]:
		return {"ok": false, "characters": [], "error": auth_result["error"], "offline": auth_result.get("offline", false)}

	var list_result := await request_character_list()
	if not list_result["ok"]:
		return {"ok": false, "characters": [], "error": list_result["error"], "offline": list_result.get("offline", false)}
	return {"ok": true, "characters": list_result["value"], "error": "", "offline": false}


func request_character_list() -> Dictionary:
	_char_list_slot.begin()
	net.request_character_list()
	return await _char_list_slot.wait()


## Resolves to { ok, value: the CharacterCreateResult message, error }.
func create_character(character_name: String) -> Dictionary:
	_char_create_slot.begin()
	net.create_character(character_name)
	return await _char_create_slot.wait()


## SelectCharacter then enter the world: resets the game state for the new character, starts loading its map, and
## sends `Spawned` (the server then pushes the nearby-entity + inventory/quests/skills burst). Returns { ok, error }.
func enter_game(character_id: int) -> Dictionary:
	_char_select_slot.begin()
	net.select_character(character_id)
	var res := await _char_select_slot.wait()
	if not res["ok"]:
		return {"ok": false, "error": res["error"]}

	var msg: Dictionary = res["value"]
	if not bool(msg.get("success", false)):
		return {"ok": false, "error": Wire.text(msg, "message", "Failed to select character")}

	# Before begin_session: views read it when the new player model is announced.
	state.is_guest = auth.is_guest()
	state.is_telegram = auth.is_telegram()
	var selected_id := Wire.id(msg.get("characterId", 0))
	state.begin_session(selected_id)
	load_hint_prefs(selected_id)
	# The server is the source of truth for "which map is this character on" - there is no per-player current map
	# client-side, so the load can't start any earlier than here (CharacterSelectResult is the first to say).
	var map_id := Wire.text(msg, "mapId", "dion_world")
	state.current_map_id = map_id
	load_map(map_id)
	commands.spawned()
	return {"ok": true, "error": ""}


## Deliberate close (logout, character switch, reconnect-before-retry, going back to the login screen).
func close_connection() -> void:
	net.disconnect_from_server()
	_reject_all_pending("connection closed", true)
	targeting.clear_target()
	state.close_windows()


## Fire-and-forget async map load; ignored if the character has already moved on to another map by the time it lands.
func load_map(map_id: String) -> void:
	var map := await MapModel.load_map(map_id)
	if map == null:
		push_error("Failed to load map \"%s\"" % map_id)
		return
	if state.current_map_id == map_id:
		state.world.set_map(map)


# --- routing --------------------------------------------------------------------------------------------------

## The socket is open: authenticate the account if a connect is waiting on it.
func _on_net_connected() -> void:
	if _auth_slot.pending:
		net.auth_over_ws(auth.get_access_token(), auth.get_session_id())


## Lobby packets are the only ones meaningful without a character in play (plus SessionReplaced, which is about the
## connection itself).
const LOBBY_PACKETS := ["AuthResult", "CharacterList", "CharacterCreateResult", "CharacterSelectResult", "SessionReplaced"]


func _on_message(msg: Dictionary) -> void:
	# Game packets can arrive while no character is in play (the real server creates the actor at SelectCharacter, so
	# nearby spawns may land before we have begun the session; also stragglers after returning to the lobby). Every
	# game handler assumes state.self_player exists, so they are dropped here instead of erroring one by one.
	if not state.is_in_game() and not LOBBY_PACKETS.has(String(msg.get("type", ""))):
		return
	router.dispatch(msg)


func _on_net_closed(intentional: bool) -> void:
	_drop_held_input()
	_reject_all_pending("connection closed", true)
	connection_closed.emit(intentional)


func _register_lobby_routes() -> void:
	router.on("AuthResult", func(msg: Dictionary):
		if _auth_slot.pending:
			if bool(msg.get("success", false)):
				_auth_slot.resolve()
			else:
				_auth_slot.reject(Wire.text(msg, "message", "auth failed"))
		elif not bool(msg.get("success", false)):
			session_rejected.emit(Wire.text(msg, "message", "session expired")))
	router.on("CharacterList", func(msg: Dictionary):
		_char_list_slot.resolve(msg.get("payload", {}).get("characters", [])))
	router.on("CharacterCreateResult", func(msg: Dictionary): _char_create_slot.resolve(msg))
	router.on("CharacterSelectResult", func(msg: Dictionary): _char_select_slot.resolve(msg))


func _reject_all_pending(error: String, offline: bool = false) -> void:
	for slot in [_auth_slot, _char_list_slot, _char_create_slot, _char_select_slot]:
		(slot as RequestSlot).reject(error, offline)
