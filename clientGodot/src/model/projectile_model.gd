class_name ProjectileModel
extends RefCounted
## Visual-only: the server resolves hits purely as scalar distance travelled vs the live distance to a
## (possibly moving) target and never computes a 2D position for the shot. This reconstructs a plausible
## flight path from just the launch point/time and speed, homing toward wherever the target is *right now*
## each frame (the target's position is re-supplied by the caller, not cached here).

const DEFAULT_COLOR := Color("#ffe066")

var id: int = 0
var attacker_id: int = 0
var target_id: int = 0
var origin := Vector2.ZERO
## Server-clock ms.
var launch_time: float = 0.0
## units/sec
var speed: float = 0.0
var radius: float = 4.0
var color: Color = DEFAULT_COLOR
var has_outline := false
var outline_color: Color = Color.WHITE


static func from_launch(p: Dictionary) -> ProjectileModel:
	var m := ProjectileModel.new()
	m.id = Wire.id(p.get("projectileId", 0))
	m.attacker_id = Wire.id(p.get("attackerId", 0))
	m.target_id = Wire.id(p.get("targetId", 0))
	m.origin = Wire.vec(p.get("origin"))
	m.launch_time = float(p.get("launchTime", 0))
	m.speed = float(p.get("speed", 0))
	if p.get("radius") != null:
		m.radius = float(p["radius"])
	m.color = Wire.color(p.get("color"), DEFAULT_COLOR)
	if p.get("outlineColor") != null:
		m.has_outline = true
		m.outline_color = Wire.color(p["outlineColor"], Color.WHITE)
	return m


## Point along the straight line from `origin` to `end` (the target's current position) reached after however
## long has elapsed since launch, clamped so it never overshoots `end`.
func position_at(end: Vector2, server_now: float) -> Vector2:
	var traveled := speed * maxf(0.0, server_now - launch_time) / 1000.0
	var delta := end - origin
	var dist := delta.length()
	var t := minf(1.0, traveled / dist) if dist > 0.0 else 1.0
	return origin + delta * t


## Angle from `origin` toward `end`; recomputed each call so it stays pointed at a moving target.
func angle_to(end: Vector2) -> float:
	return (end - origin).angle()
