class_name AutopilotState
extends RefCounted
## What the auto mode is doing right now, for the HUD badge next to the stick. Runtime only (never persisted). Two writers,
## one per mode: AutoAttackController (mode ATTACK) and AutoBattleLink (mode BATTLE, relaying what the server says). `mode`
## is the ControlSettings.AutoMode this status belongs to, so a STOPPED status can still say which mode stopped after the
## mode itself has gone back to OFF - and so a writer can clear only its own status (clear_if), whichever order the two
## react to a switch in.

enum Status {
	IDLE,      ## nothing to do (mode off, or no monster in reach)
	SEEKING,   ## Auto-battle looking for its next monster
	FIGHTING,  ## has a target and is attacking / about to
	PAUSED,    ## the player took over (reason: "moving", "casting", "gathering", "manual attack", "interacting")
	STOPPED,   ## the mode is off and says why (reason: "died", "map changed", "timeout", "no response", ...)
	STARTING,  ## Auto-battle was switched on and the server has not answered yet
}

## How the server names a status (AutoBattleStatus.status) in terms of Status. Anything else reads as IDLE ("waiting").
const WIRE_STATUS := {
	"seeking": Status.SEEKING,
	"fighting": Status.FIGHTING,
	"paused": Status.PAUSED,
	"stopped": Status.STOPPED,
}

signal status_changed(status: int, reason: String)

var mode: int = ControlSettings.AutoMode.OFF
var status: int = Status.IDLE
var reason: String = ""


static func status_from_wire(wire: String) -> int:
	return int(WIRE_STATUS.get(wire, Status.IDLE))


## Emits status_changed only when something differs from the current state.
func set_status(new_mode: int, new_status: int, new_reason: String = "") -> void:
	if new_mode == mode and new_status == status and new_reason == reason:
		return
	mode = new_mode
	status = new_status
	reason = new_reason
	status_changed.emit(status, reason)


func reset() -> void:
	set_status(ControlSettings.AutoMode.OFF, Status.IDLE, "")


## Clears the status only if it belongs to `owner_mode`: a writer that stops must not wipe what the other one has said (a
## BATTLE "stopped: died" survives Auto-attack going off, an Auto-attack status survives Auto-battle going off).
func clear_if(owner_mode: int) -> void:
	if mode == owner_mode:
		reset()


## The badge text: "Auto-battle: fighting", "Auto-attack: paused (moving)", "Auto-battle stopped: died"; "" when there
## is nothing to show (mode off and not stopped).
func text() -> String:
	return AutopilotState.describe(mode, status, reason)


static func describe(for_mode: int, for_status: int, for_reason: String = "") -> String:
	var label := ControlSettings.label_of(for_mode)
	if label == "":
		return ""
	match for_status:
		Status.SEEKING:
			return "%s: seeking" % label
		Status.FIGHTING:
			return "%s: fighting" % label
		Status.PAUSED:
			return "%s: paused (%s)" % [label, for_reason] if for_reason != "" else "%s: paused" % label
		Status.STOPPED:
			return "%s stopped: %s" % [label, for_reason] if for_reason != "" else "%s stopped" % label
		Status.STARTING:
			return "%s: starting" % label
		_:
			return "%s: waiting" % label
