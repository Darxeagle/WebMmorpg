class_name StickMoveController
extends RefCounted
## Turns the merged joystick input (MoveInput: on-screen stick + WASD) into the MoveDir / StopMove packet stream.
##
## tick(now_ms, cam_basis) runs every frame (WorldInput) and is the only thing that talks to the server:
##   - press edge (the vector went from zero to something): TargetingController.begin_manual_move() + one MoveDir at once;
##   - while held: the direction is re-derived from the CAMERA every tick (the camera may be turning under a steady
##     thumb) and re-sent per StickMath.should_send (a turn of >= 6 deg, 400 ms keepalive, never more than 10 Hz);
##   - release edge: exactly one StopMove.
## The server walks a ~1 s leg per MoveDir and clips it at obstacles; nothing is predicted here.
##
## It stays out of the way of anything the player does by hand while the stick is held (decision: the LATER action wins):
## when an own skill cast or gather channel starts, an attack target is set or an interact begins, it YIELDS: it sends
## nothing more, not even a StopMove on release, until the stick is released and pressed again. It is silent (but still
## counts as held) while the character is Rooted / Feared / Charging, where the server would refuse the move anyway - after
## cancelling the attack, which is why a refused press is not sent at all.

## The stick went from released to held / back (physical edges, whether or not anything is sent). Auto-attack pauses
## on the first and resumes (after its debounce) on the second.
signal engaged
signal released

## Statuses under which a move is refused by the server (ClaimsMovementControl): nothing is sent.
const SILENT_STATUSES := ["Root", "Fear", "Charging"]
## After the release, the stick still "drives" until the character has actually stopped (the MoveStop on its way),
## but never longer than this: it keeps the move marker from flashing and a ground click out of the way.
const SETTLE_MS := 500.0

var _state: GameState
var _commands: GameCommands
var _targeting: TargetingController
var _input: MoveInput

var _held := false
var _yielded := false
## begin_manual_move() went out for this press.
var _prepared := false
## A MoveDir went out for this press: only then is there anything to stop on release.
var _started := false
var _sent_deg := 0.0
var _sent_ms := -INF
var _settle_deadline := -INF
## The gather channel the press started from; a different one means the player began gathering by hand.
var _base_channel_start := -1.0
## A hotbar skill (not an auto-attack swing) was cast since the press.
var _manual_cast_seen := false


func _init(state: GameState, commands: GameCommands, targeting: TargetingController, input: MoveInput) -> void:
	_state = state
	_commands = commands
	_targeting = targeting
	_input = input
	state.reset_done.connect(reset)


## Whether the stick is physically held (a yielded or silenced stick still is).
func is_held() -> bool:
	return _held


## Whether a held stick gave way to something the player did by hand.
func has_yielded() -> bool:
	return _yielded


## Forgets everything without sending a packet (a new session, a map change, a lost connection, the app lost focus):
## the server's leg ends by itself within a second. Emits `released` when the stick was held, so whoever paused for it
## does not wait for an edge that will never come.
func reset() -> void:
	var was_held := _held
	_held = false
	_yielded = false
	_prepared = false
	_started = false
	_manual_cast_seen = false
	_sent_ms = -INF
	_settle_deadline = -INF
	_state.stick_driving = false
	if was_held:
		released.emit()


## Hook for CastStarted of the local player: a skill cast by hand while the stick is held wins over the stick. An
## auto-attack swing does not count (one can still be on its way from before the press, when the server has not yet
## seen the move that cancels it).
func on_own_cast_started(template_id: int) -> void:
	if _held and _state.hotbar.is_manual_skill(template_id):
		_manual_cast_seen = true


func tick(now_ms: float, cam_basis: Basis) -> void:
	var me := _state.self_player
	if me == null:
		if _held or _state.stick_driving:
			reset()
		return

	var v := _input.vector()
	if v.length_squared() > 0.0 and not _held:
		_press(me)
	elif v.length_squared() <= 0.0 and _held:
		_release(now_ms)
	_update_settle(now_ms, me)
	if not _held or _yielded:
		return
	if _is_silenced():
		return

	var dir := WorldSpace.ground_dir_from_screen(cam_basis, v)
	if dir == Vector2.ZERO:
		return
	if not _prepared:
		_prepared = true
		_targeting.begin_manual_move()
	if _has_other_action(me):
		_yielded = true
		_refresh_driving()
		return

	# Until a MoveDir has actually gone out, every try counts as a send for pacing (a dead socket is retried at 10 Hz,
	# not once per frame); the very first try of a press is never held back.
	var deg := StickMath.compass_degrees(dir)
	var due := now_ms - _sent_ms >= StickMath.MIN_GAP_MS if not _started else StickMath.should_send(_sent_deg, deg, _sent_ms, now_ms)
	if due:
		_started = _commands.move_dir(StickMath.server_degrees(dir)) or _started
		_sent_deg = deg
		_sent_ms = now_ms


func _press(me: PlayerModel) -> void:
	_held = true
	_yielded = false
	_prepared = false
	_started = false
	_manual_cast_seen = false
	_sent_ms = -INF
	_settle_deadline = -INF
	_base_channel_start = me.channel_start
	_refresh_driving()
	engaged.emit()


func _release(now_ms: float) -> void:
	var stop := _started and not _yielded and not _is_silenced()
	_held = false
	_yielded = false
	_prepared = false
	_started = false
	_manual_cast_seen = false
	_sent_ms = -INF
	if stop:
		_commands.stop_move()
		_settle_deadline = now_ms + SETTLE_MS
	_refresh_driving()
	released.emit()


## Anything the player started by hand since the press: a skill cast, a gather channel, an attack target, an interact.
## (begin_manual_move cleared the attack anchor and the interact ring, so whatever is set now is new.)
func _has_other_action(me: PlayerModel) -> bool:
	var t := _state.targeting
	return _manual_cast_seen or me.channel_start != _base_channel_start \
			or t.attack_target_id != TargetingState.NO_ID or t.has_interact()


func _is_silenced() -> bool:
	for status in SILENT_STATUSES:
		if _state.buffs.has_status(status):
			return true
	return false


func _update_settle(now_ms: float, me: PlayerModel) -> void:
	if _settle_deadline > -INF and (now_ms >= _settle_deadline or not me.is_moving):
		_settle_deadline = -INF
		_refresh_driving()


func _refresh_driving() -> void:
	_state.stick_driving = (_held and not _yielded) or _settle_deadline > -INF
