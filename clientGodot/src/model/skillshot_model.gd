class_name SkillshotModel
extends RefCounted
## Visual-only: a real, physically-travelled, DODGEABLE skillshot. Direction is fixed at launch (toward wherever
## the aim point was AT THAT INSTANT) and never recomputed, so a target that dodges is a genuine miss on both
## sides. Homing skill casts use ProjectileModel instead.

const DEFAULT_COLOR := Color("#ffe066")

var id: int = 0
var caster_id: int = 0
var origin := Vector2.ZERO
## Server-clock ms.
var launch_time: float = 0.0
## units/sec
var speed: float = 0.0
var radius: float = 4.0
var color: Color = DEFAULT_COLOR
var has_outline := false
var outline_color: Color = Color.WHITE
## Unit direction; zero for a degenerate origin == aimPoint shot, which then never travels (matches the server's guard).
var direction := Vector2.ZERO


static func from_launch(p: Dictionary) -> SkillshotModel:
	var m := SkillshotModel.new()
	m.id = Wire.id(p.get("skillshotId", 0))
	m.caster_id = Wire.id(p.get("casterId", 0))
	m.origin = Wire.vec(p.get("origin"))
	m.launch_time = float(p.get("launchTime", 0))
	m.speed = float(p.get("speed", 0))
	if p.get("radius") != null:
		m.radius = float(p["radius"])
	m.color = Wire.color(p.get("color"), DEFAULT_COLOR)
	if p.get("outlineColor") != null:
		m.has_outline = true
		m.outline_color = Wire.color(p["outlineColor"], Color.WHITE)
	var aim := Wire.vec(p.get("aimPoint"))
	var delta := aim - m.origin
	m.direction = delta.normalized() if delta.length() > 0.0 else Vector2.ZERO
	return m


## Position after however long has elapsed since launch. No max-distance clamp: the server's SkillshotEnd packet
## removes the model at the right moment (server owns the lifecycle, client only interpolates).
func position_at(server_now: float) -> Vector2:
	var traveled := speed * maxf(0.0, server_now - launch_time) / 1000.0
	return origin + direction * traveled
