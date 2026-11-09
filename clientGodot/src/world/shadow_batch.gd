class_name ShadowBatch
extends MultiMeshInstance3D
## Every token's blob shadow in ONE draw: a MultiMesh of flat ground quads (shaders/blob_shadow.gdshader), one instance
## per registered view, rewritten each frame from the views themselves (pull model, no second list of positions). It must
## sit at the world origin (world.tscn %Shadows), since instance transforms are server positions mapped by WorldSpace.
##
## Contract of a registered view (TokenView and ShotView implement it): a Node3D answering ground_position() -> Vector2
## (server px) and shadow_radius_px() -> float (0 = no shadow: unbound, depleted, nothing shown). WorldView calls
## track(view) right after adding each view to the tree: the view is registered and leaves the batch by itself when it
## leaves the tree (the views know nothing about the batch). A hidden view keeps its instance with alpha 0.
##
## Token style (TokenStyle.shadow, set_style): the SAME multimesh and material draw a round blob (today), a soft ellipse cast toward the map's light
## whose length follows the figure's height, or a flat base disc in the token's own colour. A view may also answer shadow_height_px() -> float
## (the figure's height; 0 or absent = a round blob) and shadow_color() -> Color (its hostility / hue colour, for the base disc).
##
## Note: MultiMesh data does not round-trip in the headless dummy renderer, so tests check the registry and the pure
## instance_transform / instance_alpha maths, not read-back transforms.

## Strength of a shadow at its centre.
const SHADOW_ALPHA := 0.35
## A cast shadow reaches this far (x the feet radius) behind the feet, and is this wide (x the radius) to each side.
const CAST_BACK := 0.9
const CAST_WIDTH := 1.0
## A shadowless instance still gets a (tiny) non-degenerate transform.
const MIN_DIAMETER_PX := 0.1

## How the shadows are drawn; WorldView hands the look's token style over (TokenStyle.DEFAULT = the plain black blob).
var style: TokenStyle = TokenStyle.DEFAULT

var _views: Array[Node3D] = []
var _allocated := -1


func _ready() -> void:
	# Run after the views moved this frame (they process in tree order; this one goes last whatever its place).
	process_priority = 100
	# The draw tier is set in one place (RenderBands), like every other blended world material.
	RenderBands.own_material(self, RenderBands.SHADOW)


## Takes `new_style`'s shadow: the material's mode and colours, and the shape each instance is written with from the next frame on.
func set_style(new_style: TokenStyle) -> void:
	style = new_style if new_style != null else TokenStyle.DEFAULT
	var material := material_override as ShaderMaterial
	if material == null:
		return
	# SPRITE (the token's own shadow in its quad) leaves the batch to the plain blob, which then only the shots keep.
	material.set_shader_parameter("shadow_mode", float(style.shadow) if style.shadow != TokenStyle.Shadow.SPRITE else 0.0)
	material.set_shader_parameter("tint", style.shadow_tint())
	material.set_shader_parameter("rim_width", style.base_rim)


## Registers `view` (a view already in the tree) and unregisters it automatically when it leaves the tree. Tracking a view
## twice is one entry; a view that does not answer the contract is refused with an error.
func track(view: Node3D) -> void:
	register(view)
	if not has_view(view):
		return
	var leave := unregister.bind(view)
	if not view.tree_exiting.is_connected(leave):
		view.tree_exiting.connect(leave, CONNECT_ONE_SHOT)


func register(view: Node3D) -> void:
	if not (view.has_method("ground_position") and view.has_method("shadow_radius_px")):
		push_error("ShadowBatch: %s does not answer ground_position() / shadow_radius_px()" % view)
		return
	if not _views.has(view):
		_views.append(view)


func unregister(view: Node3D) -> void:
	_views.erase(view)


func has_view(view: Node3D) -> bool:
	return _views.has(view)


## Views currently registered.
func registered_count() -> int:
	return _views.size()


func _process(_delta: float) -> void:
	for i in range(_views.size() - 1, -1, -1):
		if not is_instance_valid(_views[i]):
			_views.remove_at(i)
	if _views.size() != _allocated:
		_allocated = _views.size()
		multimesh.instance_count = _allocated
	for i in _views.size():
		var view := _views[i]
		var radius: float = view.shadow_radius_px()
		var alpha := instance_alpha(radius, view.is_visible_in_tree()) * (style.shadow_alpha / SHADOW_ALPHA if style.shadow == TokenStyle.Shadow.CAST else 1.0)
		match style.shadow:
			TokenStyle.Shadow.CAST:
				var height: float = view.shadow_height_px() if view.has_method("shadow_height_px") else 0.0
				var shape := cast_shape(radius, style.cast_length_px(height))
				multimesh.set_instance_transform(i, cast_transform(view.ground_position(), shape))
				multimesh.set_instance_color(i, Color(shape["feet_u"], 0.0, 0.0, alpha))
			TokenStyle.Shadow.BASE:
				var color: Color = view.shadow_color() if view.has_method("shadow_color") else Color(0.0, 0.0, 0.0, 0.0)
				var own := color.a > 0.0   # a token with a colour of its own gets its ring; scenery, loot and shots a plain ink wash
				if not own:
					color = style.shadow_tint()
				multimesh.set_instance_transform(i, instance_transform(view.ground_position(), radius * (style.base_radius if own else 1.0)))
				multimesh.set_instance_color(i, Color(color.r, color.g, color.b, alpha * (style.base_alpha / SHADOW_ALPHA) * (1.0 if own else 0.6)))
			_:
				# BLOB, and SPRITE for what draws no shadow of its own (a shot, a token without art yet): the round blob.
				var drawn_in_quad: bool = style.shadow == TokenStyle.Shadow.SPRITE and view.has_method("shadow_in_quad") and view.shadow_in_quad()
				multimesh.set_instance_transform(i, instance_transform(view.ground_position(), radius))
				multimesh.set_instance_color(i, Color(0.0, 0.0, 0.0, 0.0 if drawn_in_quad else alpha))


## The instance transform of a shadow of `radius_px` under `ground_pos`: the unit ground quad scaled to the diameter.
static func instance_transform(ground_pos: Vector2, radius_px: float) -> Transform3D:
	return WorldSpace.flat_disc_transform(ground_pos, maxf(2.0 * radius_px, MIN_DIAMETER_PX))


## The shape of a CAST shadow for a token whose feet shadow has `radius_px` and whose figure throws a shadow `length_px` long (TokenStyle.cast_length_px):
## the ellipse runs from CAST_BACK x radius behind the feet to radius + length ahead of them along the light, CAST_WIDTH x radius wide on each side.
## Returns {semi_major, semi_minor, offset (the ellipse centre's distance from the feet along the light), feet_u (the feet's place along the long
## axis, 0..1: what the shader fades from)}, all in px.
static func cast_shape(radius_px: float, length_px: float) -> Dictionary:
	var r := maxf(radius_px, MIN_DIAMETER_PX * 0.5)
	var back := CAST_BACK * r
	var front := r + maxf(length_px, 0.0)
	var semi_major := (back + front) * 0.5
	var offset := (front - back) * 0.5
	return {"semi_major": semi_major, "semi_minor": CAST_WIDTH * r, "offset": offset, "feet_u": 0.5 - offset / (2.0 * semi_major)}


## The transform of a CAST shadow (cast_shape) under `ground_pos`: the unit ground quad stretched to the ellipse, its long axis turned toward
## `light` (a unit vector in server px, TokenStyle.LIGHT_DIR) and its centre moved along it.
static func cast_transform(ground_pos: Vector2, shape: Dictionary, light: Vector2 = TokenStyle.LIGHT_DIR) -> Transform3D:
	var along := Vector3(light.x, 0.0, light.y) * WorldSpace.units(2.0 * float(shape["semi_major"]))
	var across := Vector3(-light.y, 0.0, light.x) * WorldSpace.units(2.0 * float(shape["semi_minor"]))
	return Transform3D(Basis(along, Vector3.UP, across), WorldSpace.to_3d(ground_pos + light * float(shape["offset"])))


## The instance alpha: SHADOW_ALPHA for a shown view with a shadow, 0 otherwise.
static func instance_alpha(radius_px: float, shown: bool) -> float:
	return SHADOW_ALPHA if shown and radius_px > 0.0 else 0.0
