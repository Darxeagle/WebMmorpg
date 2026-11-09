class_name WorldPicker
extends RefCounted
## Turns a screen point into what the player meant in the world: the entity under the cursor (a ray against each
## billboard's rect, nearest to the camera wins, exactly what the depth sort draws on top) and the ground point under it
## (a ray against the ground plane, used for moves and ground-skill aiming). The only code that ray-casts the scene.
## The view is straight down, so every quad is at one depth: the sprite with the largest feet y (drawn on top) wins, and the
## pads below are screen sizes scaled to world px.
##
## Reads the views registry of WorldView, so there is no second list of pickable things: any view in it that answers
## ground_position() and pick_rect_px() can be picked (TokenView and GroundItemView do; shots do not, so they are not
## pickable). The screen point is in the viewport's own coordinates (event.position), which is what
## Camera3D.project_ray_* expects whatever the stretch mode.

## A pick rect grows by this much on every side, and never gets smaller than PICK_MIN_PX, so small things (loot, thin
## sprites) stay easy to click.
const PICK_PAD_PX := 10.0
const PICK_MIN_PX := 32.0
## Equal-depth hits (stacked billboards) resolve by this kind order, the order the 2D hit tests used.
const KIND_PRIORITY := [WorldModel.KIND_NPC, WorldModel.KIND_PLAYER, WorldModel.KIND_ITEM, WorldModel.KIND_NODE]
const TIE_EPS := 1e-3


## One pick: the entity under the cursor (kind == &"" for none) and the ground point under the cursor (null if the ray
## never reaches the ground: the sky, or off the map's far edge).
class Pick:
	extends RefCounted
	var kind: StringName = &""
	var id: int = Wire.NO_ID
	var ground: Variant = null

	func has_hit() -> bool:
		return kind != &""

	## The shape WorldClickController.handle_click_on takes: {kind, id}, or {} for none.
	func hit() -> Dictionary:
		return {"kind": kind, "id": id} if has_hit() else {}


var _camera: Camera3D
var _views: Dictionary   # WorldView's kind -> { id -> view } registry (shared by reference)


func _init(camera: Camera3D, views: Dictionary) -> void:
	_camera = camera
	_views = views


func ground_at(screen: Vector2) -> Variant:
	var origin := _camera.project_ray_origin(screen)
	return WorldSpace.ground_hit(origin, _camera.project_ray_normal(screen))


func pick(screen: Vector2) -> Pick:
	var result := Pick.new()
	var origin := _camera.project_ray_origin(screen)
	var dir := _camera.project_ray_normal(screen)
	result.ground = WorldSpace.ground_hit(origin, dir)

	var frame := WorldSpace.billboard_frame(_camera.global_basis)
	# The sprites are drawn in 2D order (a larger feet y on top), so that, not the distance along the ray, decides among the rects
	# the point is in; the key is the negated server y so that "smaller is better". The pad is in screen px, so it grows
	# with the world px a screen px covers.
	var pad_scale := WorldSpace.px_per_screen_px(_camera)
	var best_t := INF
	var best_rank := KIND_PRIORITY.size()
	for rank in KIND_PRIORITY.size():
		var kind: StringName = KIND_PRIORITY[rank]
		var by_id: Dictionary = _views.get(kind, {})
		for id in by_id:
			var view: Node = by_id[id]
			if not _is_pickable(view):
				continue
			var feet: Vector2 = view.ground_position()
			var t := WorldSpace.ray_quad_t(origin, dir, WorldSpace.to_3d(feet), frame, _padded(view.pick_rect_px(), pad_scale))
			if t < 0.0:
				continue
			var key := -feet.y
			if key < best_t - TIE_EPS or (absf(key - best_t) <= TIE_EPS and rank < best_rank):
				best_t = key
				best_rank = rank
				result.kind = kind
				result.id = id
	return result


static func _is_pickable(view: Node) -> bool:
	return is_instance_valid(view) and not view.is_queued_for_deletion() and view.has_method("pick_rect_px") \
			and (view as Node3D).visible


## Foot-relative rect (y up) grown by the pad, then widened/raised to the minimum click size around its centre column. `px_scale` is the world px
## one screen px covers (WorldSpace.px_per_screen_px): the pad and the minimum are screen sizes, so they grow by it.
static func _padded(rect: Rect2, px_scale: float = 1.0) -> Rect2:
	var r := rect.grow(PICK_PAD_PX * px_scale)
	var min_px := PICK_MIN_PX * px_scale
	if r.size.x < min_px:
		r.position.x -= (min_px - r.size.x) * 0.5
		r.size.x = min_px
	if r.size.y < min_px:
		r.position.y -= (min_px - r.size.y) * 0.5
		r.size.y = min_px
	return r
