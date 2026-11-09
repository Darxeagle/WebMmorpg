class_name ShotView
extends Node3D
## An in-flight shot: a ranged auto-attack / homing skill (ProjectileModel: follows its target's live position) or a
## dodgeable skillshot (SkillshotModel: fixed straight line from launch). The server owns the lifecycle (ProjectileEnd /
## SkillshotEnd remove the view); this just interpolates.
##
## shot_view.tscn: the node origin is the shot's ground position (WorldSpace.to_3d, every frame), and %Body, the same
## BillboardBody tokens use, shows a camera-facing disc of the model's radius / colour / outline, lifted SHOT_HEIGHT_PX up
## the screen axis (chest height of a 72 px figure) so it flies over its ground point. The ground point keeps a small blob
## shadow in the shared ShadowBatch (WorldView tracks the view), which is what shows where a dodgeable skillshot really
## is. Not a TokenView: no selection, no plate, and not pickable (it has no pick_rect_px()).

## How high the disc flies above its ground position, px up the screen axis.
const SHOT_HEIGHT_PX := 36.0
## The smallest blob shadow a shot casts, px.
const MIN_SHADOW_RADIUS_PX := 4.0

var _projectile: ProjectileModel = null
var _skillshot: SkillshotModel = null
var _state: GameState = null
var _radius := 0.0


func bind_projectile(p: ProjectileModel, state: GameState) -> void:
	_projectile = p
	_state = state
	_style(p.radius, p.color, p.has_outline, p.outline_color)
	_update_position()


func bind_skillshot(s: SkillshotModel, state: GameState) -> void:
	_skillshot = s
	_state = state
	_style(s.radius, s.color, s.has_outline, s.outline_color)
	_update_position()


## False until a model has been bound; an unbound shot (a bare scene) shows nothing and casts no shadow.
func is_bound() -> bool:
	return _state != null


## Server position (px) of the shot's ground point: where it is along its flight right now, or wherever the node stands
## while unbound.
func ground_position() -> Vector2:
	var server_now := Clock.server_now_ms()
	if _skillshot != null:
		return _skillshot.position_at(server_now)
	if _projectile != null:
		# Homes toward wherever the target is RIGHT NOW (the server never computes a 2D path either).
		var target := _state.resolve_entity(_projectile.target_id)
		var end := target.position_at(Clock.now_ms(), Clock.offset_ms) if target != null else _projectile.origin
		return _projectile.position_at(end, server_now)
	return WorldSpace.to_world(position)


## Radius (px) of the shot's blob shadow: about the disc's, never under MIN_SHADOW_RADIUS_PX; 0 while unbound.
func shadow_radius_px() -> float:
	return maxf(_radius, MIN_SHADOW_RADIUS_PX) if is_bound() else 0.0


## The disc (for tests and tools).
func body() -> BillboardBody:
	return get_node("%Body") as BillboardBody


func _process(_delta: float) -> void:
	if is_bound():
		_update_position()


func _update_position() -> void:
	position = WorldSpace.to_3d(ground_position())


# The model's look, set once: a filled disc with the outline as its edge (a stroke of alpha 0 draws none).
func _style(radius: float, color: Color, has_outline: bool, outline_color: Color) -> void:
	_radius = radius
	var b := body()
	b.show_disc(radius, color, outline_color if has_outline else Color(color, 0.0))
	b.set_lift(SHOT_HEIGHT_PX)
