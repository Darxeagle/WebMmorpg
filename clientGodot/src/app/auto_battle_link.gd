class_name AutoBattleLink
extends RefCounted
## The client's whole side of Auto-battle. The fighting itself is a driver on the SERVER (it picks monsters, attacks, casts
## the ticked skills, and keeps going while the player is offline); this is the only code that tells it to start or stop,
## and the only code that reads what it answers (AutoBattleStatus).
##
## The local idea of "it is on" is `controls.auto_mode == BATTLE` (the button, the hotbar marks). The link keeps that in
## step with the server:
##   - The INTENT is that mode. Whenever it, or the skills to cast, differ from what the server was last told (switched on,
##     switched off, ticked skills changed while on), the full state goes out: SetAutoBattle {enabled, skills}. The scheme
##     does not matter: switching to the mouse scheme never stops it.
##   - Optimistic: the button lights at once and the badge says "starting" until the server answers. One ON is in flight at
##     a time (a newer ON, or a changed skill list, waits for the answer and goes out then); an OFF is never held back; the
##     latest intent wins.
##   - Every toggle is answered by exactly one AutoBattleStatus carrying `ack`. Answers to older toggles are ignored: only
##     the one that settles the newest says where things stand. No answer for ANSWER_TIMEOUT_MS (a closed socket and a failed
##     send look the same) -> back to OFF, one best-effort OFF, "stopped: no response".
##   - The SERVER is the only truth. An unsolicited `enabled: true` (a login that attached to a character that was left
##     fighting) turns the local mode to BATTLE WITHOUT echoing a packet and adopts the skills the server is casting;
##     an `enabled: false` while we believe it is on (it died, changed map, timed out, was refused) turns it off locally,
##     again without echoing, and the badge says why.
##   - A dropped connection changes nothing here: the character keeps fighting, and the next login's first status
##     confirms it or clears it. At a session boundary (entering or leaving the world, ControlSettings.drop_battle) and on
##     reset_done the local intent is forgotten WITHOUT sending anything - Log Out and Switch Character say nothing about
##     Auto-battle either, the character is meant to keep fighting.
##
## Auto-attack (AutoAttackController) is a different mode; the order the two react to a switch in is Session._setup_controls's.

## How long a toggle may stay unanswered.
const ANSWER_TIMEOUT_MS := 3000.0

## Where "now" (client ms) comes from for events that carry no time of their own. A test that drives tick() with made-up
## times swaps in a matching fake.
var clock: Callable = Clock.now_ms

var _state: GameState
var _controls: ControlSettings
var _commands: GameCommands

## What the server was last told (or told us): running or not, and the skill list that went with it.
var _told_on := false
var _told_skills: Array[int] = []
## Toggles sent that have not been answered yet (an AutoBattleStatus with `ack`), and since when the wait has gone on.
var _unanswered := 0
var _waiting_since := 0.0
## True while the link itself changes ControlSettings (adopting what the server says, giving up): that change is the
## server's word, not the player's, and must not be echoed back.
var _applying := false


func _init(state: GameState, commands: GameCommands) -> void:
	_state = state
	_controls = state.controls
	_commands = commands
	# Bound methods, not lambdas: a lambda captures `self` strongly and would keep the link and the whole GameState alive.
	_controls.changed.connect(_sync)
	_controls.per_session_mode_dropping.connect(_on_session_mode_dropping)
	state.reset_done.connect(reset)


# --- queries (tests) ------------------------------------------------------------------------------------------------

## Whether the server is believed to be running Auto-battle (as last told, or as it told us).
func is_on() -> bool:
	return _told_on


## Whether a toggle is waiting for its answer.
func is_waiting() -> bool:
	return _unanswered > 0


# --- what the rest of the client tells us -----------------------------------------------------------------------------

## Called ~5 times a second (Session's Timer) with client time in ms: gives up on a toggle that is never answered.
func tick(now_ms: float) -> void:
	if _unanswered > 0 and now_ms - _waiting_since >= ANSWER_TIMEOUT_MS:
		_give_up()


## AutoBattleStatus {enabled, status, reason, targetId?, skills?, ack?}: the server's word, owner-only. Sent on every
## toggle (`ack` echoes the request), on every change of what the driver is doing, and once in the burst after Spawned.
func on_status(p: Dictionary) -> void:
	var enabled := Wire.flag(p, "enabled")
	if p.has("ack") and _unanswered > 0:
		_unanswered -= 1
		_waiting_since = _now()
	if _unanswered > 0:
		# More answers are on their way, so this one describes a state we have already moved on from - unless it is plainly
		# the running driver reporting (a status change that beat the answer to our ON).
		if enabled and _told_on:
			_show(p)
		return
	_settle(p, enabled)
	_sync()


## Forgets the local intent without sending anything: a new world entry, leaving the world.
func reset() -> void:
	_told_on = false
	_told_skills = []
	_unanswered = 0


## ControlSettings.drop_battle announces itself BEFORE it switches the mode off (see per_session_mode_dropping): by the time
## `changed` tells us the intent is gone, there is nothing left to tell the server.
func _on_session_mode_dropping(_mode: int) -> void:
	reset()


# --- the server's word ----------------------------------------------------------------------------------------------

## Nothing is outstanding: `p` says where things stand.
func _settle(p: Dictionary, enabled: bool) -> void:
	if enabled:
		if _told_on:
			_show(p)
		elif _controls.auto_mode == ControlSettings.AutoMode.BATTLE:
			_told_on = true   # it runs although our last word was OFF; _sync re-sends the skills if they differ
			_show(p)
		else:
			_adopt(p)
	elif _told_on:
		_stopped(Wire.text(p, "reason"))
	# else: the confirmation of an OFF we sent, or a redundant status - nothing to say (a "stopped: ..." stays up)


## The server runs Auto-battle that this client did not ask for (a login to a character that was left fighting): turn the
## local mode on and take over the skills it is casting. No packet goes back.
func _adopt(p: Dictionary) -> void:
	_applying = true
	if p.get("skills") is Array:
		_controls.set_auto_skills(p["skills"])
	_controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_applying = false
	_told_on = true
	_told_skills = _wanted_skills()
	_show(p)


## The server says it is off while we believed it on: refused, died, changed map, timed out. Off locally, no echo.
func _stopped(reason: String) -> void:
	_told_on = false
	_set_mode_off()
	_state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STOPPED, reason)


func _show(p: Dictionary) -> void:
	_state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.status_from_wire(Wire.text(p, "status")),
			Wire.text(p, "reason"))


# --- the player's word ----------------------------------------------------------------------------------------------

## Brings the server in line with the intent. Runs on every ControlSettings change and after every settled answer.
func _sync() -> void:
	if _applying:
		return
	if _controls.auto_mode != ControlSettings.AutoMode.BATTLE:
		if _told_on:
			_send_off()
		return
	if _unanswered > 0:
		return   # one toggle in flight at a time: the answer runs this again
	var skills := _wanted_skills()
	if _told_on and skills == _told_skills:
		return
	_send_on(skills)


func _send_on(skills: Array[int]) -> void:
	var starting := not _told_on
	_told_on = true
	_told_skills = skills
	_commands.set_auto_battle(true, skills)   # a failed send is just an answer that never comes (tick gives up)
	_await_answer()
	if starting:
		_state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STARTING)


func _send_off() -> void:
	_told_on = false
	if _commands.set_auto_battle(false, _told_skills):
		_await_answer()
	_state.autopilot.clear_if(ControlSettings.AutoMode.BATTLE)


## No answer in time: the server is not listening (a closed socket, a dead connection). The button goes dark and the badge
## says so; one OFF is tried anyway in case the ON got through.
func _give_up() -> void:
	_unanswered = 0
	var was_on := _controls.auto_mode == ControlSettings.AutoMode.BATTLE
	_told_on = false
	_set_mode_off()
	_commands.set_auto_battle(false, _told_skills)
	if was_on:
		_state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STOPPED, "no response")


# --- bookkeeping ----------------------------------------------------------------------------------------------------

func _await_answer() -> void:
	if _unanswered == 0:
		_waiting_since = _now()
	_unanswered += 1


## The ticked skills Auto-battle may cast, ascending: the hotbar skills among them (the catalog also lists auto-attack
## swings and monster skills, which are not the player's to choose). A tick on a skill that is not learned yet is still sent:
## the server checks "learned" at every cast, so the skill joins the rotation the moment it is learned, with no resend.
## Nothing ticks a new skill by itself - only the player's own tick (Settings lists learned skills only) or the stored list.
func _wanted_skills() -> Array[int]:
	var skills: Array[int] = []
	for skill_id in _controls.auto_skills:
		if _state.hotbar.is_manual_skill(skill_id):
			skills.append(skill_id)
	return skills


func _set_mode_off() -> void:
	if _controls.auto_mode != ControlSettings.AutoMode.BATTLE:
		return
	_applying = true
	_controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	_applying = false


func _now() -> float:
	return float(clock.call())
