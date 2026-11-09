class_name TargetingController
extends RefCounted
## Selection / interaction targeting actions: the part of the old AppController that decides what a click does to
## the TargetingState AND tells the server about it (attack start/stop, gather stop). The state itself (and its
## change signals) lives in TargetingState.

## The player (or the stick) is about to walk somewhere by hand: see begin_manual_move.
signal manual_move_started

var _state: GameState
var _commands: GameCommands


func _init(state: GameState, commands: GameCommands) -> void:
	_state = state
	_commands = commands


## Right-click select + auto-attack. The server owns approach/cast/repeat, so this is a single-shot intent;
## retargeting is handled server-side too (a fresh AttackStart replaces the old intent). Re-clicking the SAME
## target we're already attacking is a no-op, otherwise it would cancel and restart the cast every time.
## `force` (Ctrl/Shift) is honored server-side for a working Civilian and for a player that isn't already
## Flagged/PK; it is sent unconditionally and the server silently no-ops anything else.
## `resend` skips that dedup for a caller that KNOWS the server dropped the attack (Auto-attack after a stick walk or a
## skill cast by hand): the client's attack anchor is cleared on every own CastInterrupted, so it is not proof of anything either way.
## Returns false only when the AttackStart could not be sent (socket down): the anchor is then left unset so it is not
## mistaken for a running attack.
func set_target(id: int, force: bool = false, resend: bool = false) -> bool:
	var t := _state.targeting
	# Remembered even when the dedup below returns: re-clicking the same already-attacked target with a different
	# force value should still update what a later hotbar skill press reads.
	t.target_force = force
	if t.is_attacking(id) and not resend:
		return true
	t.set_target(id, true, force)
	t.clear_interact()   # combat and interaction targets are mutually exclusive
	if _commands.attack_start(id, force):
		return true
	t.clear_attack_target()
	return false


## Stops the running swing but keeps the selection (clear_target drops both). The attack anchor goes with it, so the
## next set_target on the same monster sends AttackStart again.
func stop_attack() -> bool:
	_state.targeting.clear_attack_target()
	return _commands.attack_stop()


## What every hand-driven walk does first, whichever input drives it (a ground right-click, the joystick): the server
## cancels the attack by itself when the move arrives, but a gather channel is stopped defensively, the interaction ring
## goes (the walk abandons whatever was being approached) and the attack anchor is forgotten right away instead of
## whenever the server's CastInterrupted comes back. The selection stays: walking away does not deselect.
func begin_manual_move() -> void:
	_commands.gather_stop()
	_state.targeting.clear_interact()
	_state.targeting.clear_attack_target()
	manual_move_started.emit()


## Left-click select-only: highlights the target (the same selection the hotbar's target skills read) without
## ever starting an auto-attack. Stops a running swing when switching away, so the highlighted target and the
## server's actual swing target never silently diverge.
func select_target(id: int) -> void:
	var t := _state.targeting
	if t.target_id == id:
		return
	if t.has_target():
		_commands.attack_stop()
	t.set_target(id, false, false)
	t.clear_interact()


func clear_target() -> void:
	var t := _state.targeting
	# Best-effort cleanup, not a user-facing action: sends are no-ops while the socket is mid-reconnect.
	if t.has_target():
		_commands.attack_stop()
	# Defensive, like the server's own cancels: harmless if nothing was being gathered.
	_commands.gather_stop()
	t.clear_target()
	t.clear_interact()


## The yellow ring on whichever npc / ground item / resource node was just right-clicked to interact with.
## Purely a local UI cursor, never confirmed back by the server.
func set_interact(kind: StringName, id: int) -> void:
	_state.targeting.set_interact(kind, id)


func clear_interact() -> void:
	_state.targeting.clear_interact()


## Our own cast stopped for any reason (auto-attack is a real cast too): the selection survives, but the
## attack dedup anchor must go or a re-click on the same target would never resend AttackStart.
func on_own_cast_stopped() -> void:
	_state.targeting.clear_attack_target()
