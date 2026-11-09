class_name PlayerModel
extends ActorModel
## A player character: the local one (AppState.self_player) or someone else in view.

## Owner-only LevelUp flourish trigger (the real level/exp already arrived via ExpUpdate).
signal level_up

var gold: int = 0
## Owner-only: ExpUpdate is only ever sent to the player it belongs to, so only meaningful on the local player.
var exp: float = 0.0
var exp_to_next: float = 100.0
## The level cap, from ExpUpdate.maxLevel (0 = the server did not say: no cap is assumed). At the cap the EXP bar reads full, "MAX".
var max_level: int = 0
## Owner-only mana. The server only pushes mana on a change (cast cost/refund), not on initial spawn, so it stays
## "unknown" (has_mana == false) until the first update instead of showing a guessed default.
var has_mana := false
var mp: float = 0.0
var max_mp: float = 0.0
## PvP status, public info (PlayerSpawn + FlagStateChanged): purple name while flagged, red once PK.
var is_flagged := false
var is_pk := false


func _init(p_id: int = 0, p_name: String = "") -> void:
	id = p_id
	name = p_name
	# Placeholder until the first PlayerSpawn lands (matches the web client's default).
	pos = Vector2(400, 300)


## Applies a PlayerSpawn payload (self or other player).
func apply_spawn(p: Dictionary) -> void:
	if p.get("name", "") != "":
		name = String(p["name"])
	if p.get("hp") != null:
		hp = float(p["hp"])
	if p.get("maxHp") != null:
		max_hp = float(p["maxHp"])
	if p.get("level") != null:
		level = int(p["level"])
	if p.get("isFlagged") != null:
		is_flagged = bool(p["isFlagged"])
	if p.get("isPk") != null:
		is_pk = bool(p["isPk"])
	if p.get("isMoving", false):
		set_move(Wire.vec(p.get("start")), Wire.vec(p.get("dest")), float(p.get("startTime", 0)),
				float(p.get("arrivalTime", 0)), Wire.opt_vec(p.get("finalDest")))
	else:
		stop_at(Wire.vec(p.get("pos")))
	changed.emit()


func set_mana(p_mp: float, p_max_mp: float) -> void:
	has_mana = true
	mp = p_mp
	max_mp = p_max_mp
	changed.emit()


func set_experience(p_level: int, p_exp: float, p_exp_to_next: float, p_max_level: int = -1) -> void:
	if p_max_level >= 0:   # -1 = the packet did not carry it: keep what we know
		max_level = p_max_level
	level = p_level
	exp = p_exp
	exp_to_next = p_exp_to_next
	changed.emit()


func is_max_level() -> bool:
	return max_level > 0 and level >= max_level


func set_gold(value: int) -> void:
	gold = value
	changed.emit()


func set_flags(flagged: bool, pk: bool) -> void:
	is_flagged = flagged
	is_pk = pk
	changed.emit()
