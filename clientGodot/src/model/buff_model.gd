class_name BuffModel
extends RefCounted
## Active buffs/status effects of ONE actor, populated from BuffApplied/BuffExpired. Those packets are broadcast
## to everyone nearby, so the game state keeps one BuffModel for the local player's own bar and one per other
## actor for the selected-target panel.
##
## Keyed by buffId; a fresh BuffApplied for an already-active buff just overwrites the entry (refresh/re-stack,
## the server already resolved stacking into a single `stacks` number).

signal changed

## buffId -> { stacks, applied_at, expires_at, status_effect, power }
var _buffs: Dictionary = {}


## status_effect: the buff definition's StatusEffectKind wire name ('Root'|'Fear'|'Charging'|'Slow') or "" for a
## plain stat/DoT buff. power: this instance's own resolved magnitude, 1 except for a zone-based Slow.
func apply(buff_id: String, stacks: int, applied_at: float, expires_at: float, status_effect: String = "", power: float = 1.0) -> void:
	_buffs[buff_id] = {
		"stacks": stacks,
		"applied_at": applied_at,
		"expires_at": expires_at,
		"status_effect": status_effect,
		"power": power,
	}
	changed.emit()


func expire(buff_id: String) -> void:
	if _buffs.erase(buff_id):
		changed.emit()


func clear() -> void:
	_buffs.clear()
	changed.emit()


func is_empty() -> bool:
	return _buffs.is_empty()


## Whether any active buff carries this StatusEffectKind wire name ('Root' | 'Fear' | 'Charging' | 'Slow').
func has_status(status_effect: String) -> bool:
	if status_effect == "":
		return false   # a plain stat buff has no status
	for entry in _buffs.values():
		if entry["status_effect"] == status_effect:
			return true
	return false


## Snapshot as an array of { buff_id, stacks, applied_at, expires_at, status_effect, power }.
func list() -> Array:
	var out: Array = []
	for buff_id in _buffs:
		var entry: Dictionary = (_buffs[buff_id] as Dictionary).duplicate()
		entry["buff_id"] = buff_id
		out.append(entry)
	return out
