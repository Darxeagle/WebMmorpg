class_name ActorModel
extends RefCounted
## Shared state of everything the server describes as a moving, damageable actor (players and NPCs).
## The web client had PlayerModel and NpcModel as two near-verbatim copies of this; here they both extend it.
##
## Movement is server-authoritative: the server sends one "leg" (start, dest, startTime, arrivalTime) and the
## client just interpolates between them against the server clock, so position_at() is a pure function of time.

## Emitted when something the HUD displays (hp, level, mana, exp, gold, flags...) changed.
signal changed

var id: int = 0
var name: String = ""
var pos := Vector2.ZERO
var hp: float = 100.0
var max_hp: float = 100.0
## Public info; rides along on every PlayerSpawn/NpcSpawn.
var level: int = 1
## Client-only: the world direction (server px) of the last move that went anywhere, ZERO until the first one. The sprite
## flip is decided from it against the camera's right (WorldSpace.facing_left), which keeps the last facing for a walk
## straight along the view axis and works whatever the camera's orientation.
var facing_dir := Vector2.ZERO

var is_moving := false
var move_start := Vector2.ZERO
var move_dest := Vector2.ZERO
## Where the WHOLE walk ends; `move_dest` is only the current leg's corner for a pathfound route.
var move_final_dest := Vector2.ZERO
var move_start_time: float = 0.0
var move_arrival_time: float = 0.0

## Interaction channel (gather...) set on whoever is channeling, drawn as an arc over that actor.
## -1.0 = none; timestamps are server-clock ms.
var channel_start: float = -1.0
var channel_end: float = -1.0
## Skill cast bar (auto-attack included), same convention as the channel fields.
var cast_start: float = -1.0
var cast_end: float = -1.0

# Client-only, kept from the combat packets for the sprite animation (ActorAnimator): the model never draws from them.
## The skill of the current / last cast as the catalog names it ("auto_attack_melee") and its class ("Combat"), both resolved
## once per cast from the SkillCatalog ("" = not in the catalog). (Who the cast was aimed at is not kept: the handler turns the
## caster toward it when the packet arrives, see CombatHandlers.)
var cast_skill_id: String = ""
var cast_class: String = ""
## When this actor last took a hit (server-clock ms, -1 = never).
var last_hit_ms: float = -1.0


## `final_dest` is a Vector2, or null to fall back to `dest` (e.g. a world-state snapshot spawn packet).
func set_move(start: Vector2, dest: Vector2, start_time: float, arrival_time: float, final_dest: Variant = null) -> void:
	move_start = start
	move_dest = dest
	move_final_dest = final_dest if final_dest is Vector2 else dest
	move_start_time = start_time
	move_arrival_time = arrival_time
	is_moving = true
	if dest != start:
		facing_dir = dest - start


func stop_at(p: Vector2) -> void:
	pos = p
	is_moving = false


## Interpolated position at `client_now` (client clock ms) given the server clock offset.
func position_at(client_now: float, server_offset: float) -> Vector2:
	if not is_moving:
		return pos
	var local_now := client_now + server_offset
	var duration := move_arrival_time - move_start_time
	var t := 1.0 if duration <= 0.0 else clampf((local_now - move_start_time) / duration, 0.0, 1.0)
	return move_start.lerp(move_dest, t)


func set_hp(value: float) -> void:
	hp = value
	changed.emit()


## Both halves of an authoritative health reading (ActorHealed: hp and maxHp) in one change notification. A max of 0 or less is
## not a reading (the old max stays).
func set_health(new_hp: float, new_max_hp: float) -> void:
	hp = new_hp
	if new_max_hp > 0.0:
		max_hp = new_max_hp
	changed.emit()


func set_cast(start_ms: float, end_ms: float) -> void:
	cast_start = start_ms
	cast_end = end_ms


## What the current cast is (skill id / class as the catalog names them, "" if unknown).
func set_cast_info(skill_id: String, skill_class: String) -> void:
	cast_skill_id = skill_id
	cast_class = skill_class


func clear_cast() -> void:
	cast_start = -1.0
	cast_end = -1.0
	cast_skill_id = ""
	cast_class = ""


func set_channel(start_ms: float, end_ms: float) -> void:
	channel_start = start_ms
	channel_end = end_ms


## A hit landed on this actor at `server_ms` (server clock).
func note_hit(server_ms: float) -> void:
	last_hit_ms = server_ms


## Turns to look from `from` toward `to` (both server px); nothing changes when they are the same point.
func face_toward(from: Vector2, to: Vector2) -> void:
	if to.distance_squared_to(from) > 1.0:
		facing_dir = to - from


## Speed (px/s) of the current leg, from its length and duration; 0 when it has no duration.
func leg_speed_px_s() -> float:
	var seconds := (move_arrival_time - move_start_time) / 1000.0
	return move_start.distance_to(move_dest) / seconds if seconds > 0.0 else 0.0
