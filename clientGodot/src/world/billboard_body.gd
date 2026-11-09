class_name BillboardBody
extends MeshInstance3D
## The body of a world token: ONE camera-facing quad that draws the baked halo blob (tinted) UNDER the sprite in a single
## blended draw, or a procedural fallback disc while the art is missing (shaders/billboard_token.gdshader). One quad per
## entity is the web budget: no per-layer Sprite3D stack, so nothing inside a token needs ordering.
##
## Geometry. The node origin is the entity's feet (TokenView puts it at WorldSpace.to_3d(ground_position())). The vertex
## shader builds the quad parallel to the view plane through the feet, sized in server px (WorldSpace.SCALE units per px),
## so one texel is one screen px at the camera's follow depth. That is why the quad needs no rotation from the node and why it has a
## generous custom_aabb (POSITION is written by the shader, the mesh's own extents mean nothing). Picking (WorldPicker) tests the same
## view-parallel rect through the feet, so what you click is what you see.
##
## The camera is orthographic and looks straight down, so "view-parallel through the feet" IS a horizontal quad extending toward
## screen-up and every point of every body has the depth of the ground. The draw order, which depth can no longer give, is the body's
## `sorting_offset`: WorldSpace.sort_offset of its feet z, so the body whose feet are lower on the screen (larger server y) draws on top.
## The rects, the picking frame and the lift / bob / sway live in the view plane.
##
## Rects (pick_rect_px / quad_rect_px) are foot-relative, in px, x right and y UP: a 30x72 sprite is Rect2(-15, 0, 30, 72).
## A lifted body (set_lift) keeps its origin on the ground and only raises the picture, so its rects rise with it.
##
## Cell mode (show_cell / set_cell): one cell of an animated sprite set's atlas (SpriteSetDef) instead of a whole texture.
## The quad IS the cell, constant for the whole set (its size and the feet at the set's pivot never change while the frames
## switch, only body_cell does), the picture is flipped around the quad centre (= the pivot column, so a mirrored row keeps
## its feet), there is no halo, and the pick rect is the set's own constant `pick`, never the current frame's silhouette.
## set_bob raises the picture a few px (the procedural walk / idle bob) WITHOUT moving the rects: what is clickable, the
## ring and the shadow stay on the ground. set_sway tilts the picture about the feet (the walking rock), also picture-only.
##
## Look (set_look, SpriteLook): how an NPC differs from the animated set it is drawn from. The scale sizes the cell's quad and the set's pick rect around the
## feet (so what is clickable follows what is seen); brightness, contrast and hue are the shader's look_grade / look_on (skipped while neutral).
##
## Shader uniforms (one ShaderMaterial per body, written only by this script; no instance uniforms, broken on 4.7.2 web):
##   body_tex        sprite texture (straight alpha, mipmapped by Assets)
##   halo_tex        baked halo blob (a white silhouette), drawn under the sprite and tinted by halo_color
##   halo_color      the hostility colour / player hue of the halo
##   halo_on         1 = draw halo_tex, 0 = no halo (not downloaded yet, or the stump)
##   flip_h          1 = mirror the picture horizontally (sprite and halo together)
##   body_uv_rect    where the sprite sits inside the quad, in the quad's UV space: (u0, v0, du, dv), (0,0) = top-left
##   body_cell       which cell of body_tex to draw, in the texture's UV space: (u0, v0, du, dv); identity = the whole texture
##   quad_px         quad size in px (w, h): the halo's draw size, or the sprite + padding (TokenSizing)
##   below_px        how far the quad reaches below the feet, px (half the halo's extra height, or the disc's pad)
##   lift_px         how far the whole picture is raised up the screen axis, px (0 = standing on the feet; a shot flies):
##                   the sum of set_lift (moves the rects too) and set_bob (the picture only)
##   sway_rad        the picture's tilt about the feet in the view plane, radians (set_sway; 0 = upright)
##   px_to_unit      scene units per px (WorldSpace.SCALE)
##   look_grade      (brightness, contrast, cos hue, sin hue) of the NPC's own look; look_on = 1 when any of it is not neutral
##   disc_mode       1 = draw the fallback disc instead of the picture
##   disc_radius_px  disc radius, px; its centre stands that far above the feet
##   disc_fill / disc_stroke / disc_stroke_px   the disc's fill colour, edge colour and edge width (px)
## Token style (TokenStyle; one static for the whole client, written by WorldView through set_style; DEFAULT = today, the
## shader then skips all of it): halo_uv_rect (where the halo sits when the quad is padded for the ink), tok_grade (desat, fade, halo mute,
## grain), tok_ink / tok_ink_px / tok_ink_halo (the outline), tok_lod_bias,
## tok_scale, tok_shadow / tok_shadow_color (the sprite's own ground shadow, TokenStyle.Shadow.SPRITE: the quad is padded to hold it and the fragment shader
## samples the sprite's alpha at the squashed, sheared position). Same numbers in every body's own material: no instance uniforms, no extra shader variant, no extra draw.

## Edge width of the fallback disc.
const DISC_STROKE_PX := 1.5
## Half size of the culling box around the feet (scene units): a token is drawn whenever any of it could be on screen.
const CULL_HALF_UNITS := 1.5
## Room kept beyond the quad when a very large cell outgrows the culling box (for the bob and the lift).
const CULL_MARGIN_PX := 8.0

const IDENTITY_CELL := Rect2(0.0, 0.0, 1.0, 1.0)

enum Mode { HIDDEN, TEXTURE, DISC, CELL }

## The group every body joins, for set_style.
const GROUP := &"billboard_bodies"

static var _shared_quad: ArrayMesh = null
## The token style every body is drawn with (TokenStyle.DEFAULT = today's tokens) and the world zoom it was set for (the ink's quad padding is in world px).
static var style: TokenStyle = TokenStyle.DEFAULT
static var style_zoom := 1.0

## Bumped every time what the body shows changes (any material write or hide); tests use it to check that an unchanged
## token pushes nothing.
var revision := 0
## How far (px) the picture is raised above the feet along the screen-up axis (set_lift); 0 = standing on them.
var lift_px := 0.0
## How far (px) the picture bobs above that (set_bob); it moves nothing but the picture.
var bob_px := 0.0
## The picture's tilt about the feet, radians (set_sway); it moves nothing but the picture.
var sway_rad := 0.0

## The NPC's own look (set_look), or null = the set as made. Only a cell (an animated set) takes it.
var look: SpriteLook = null

var _material: ShaderMaterial = null
var _mode := Mode.HIDDEN
var _pick_rect := Rect2()
var _quad_rect := Rect2()
# Cell mode: what the material holds right now.
var _cell_sheet: Texture2D = null
var _cell := IDENTITY_CELL
var _cell_flip := false
# What the last show_texture got, so a style change can redo it (the quad's padding and the halo depend on the style).
var _texture_args: Array = []
# Cell mode: the set the last show_cell got (the same reason).
var _cell_def: SpriteSetDef = null
## A player's body (TokenView._is_player_token): it takes TokenStyle.player_halo_color for its halo ring. Set once by the view.
var player_token := false


func _ready() -> void:
	_mat()
	visible = _mode != Mode.HIDDEN
	add_to_group(GROUP)


# The draw order follows the feet.
func _process(_delta: float) -> void:
	sorting_offset = WorldSpace.sort_offset(global_position.z)


## Switches the token style for every body under `tree` and for the ones made later; `zoom` is the world zoom (MapLook.zoom) the ink's padding is
## computed for. A body showing a picture re-shows it (the padding and the halo follow the style). Cheap to repeat: nothing happens when
## neither changed.
static func set_style(new_style: TokenStyle, zoom: float, tree: SceneTree) -> void:
	new_style = new_style if new_style != null else TokenStyle.DEFAULT
	if new_style == style and is_equal_approx(zoom, style_zoom):
		return
	style = new_style
	style_zoom = zoom
	if tree == null:
		return
	for body in tree.get_nodes_in_group(GROUP):
		(body as BillboardBody)._apply_style()


## Shows `body` standing on the feet with `halo` (null = none) centred behind it, tinted `halo_color`; `flip` mirrors both. A token style
## without halos (TokenStyle.halo) draws none; one with an ink outline pads the quad so the line fits (TokenStyle.ink_pad_px).
func show_texture(body: Texture2D, halo_in: Texture2D, flip: bool, halo_color: Color) -> void:
	_leave_cell()
	_texture_args = [body, halo_in, flip, halo_color]
	var halo := halo_in if style.halo else null
	var sprite := body.get_size()
	var halo_size := halo.get_size() if halo != null else Vector2.ZERO
	var plain := TokenSizing.quad_size(sprite, halo_size)
	var pad := style.ink_pad_px(style_zoom)
	var quad := plain + Vector2.ONE * (2.0 * pad)
	var uv := TokenSizing.sprite_uv_rect(sprite, quad)
	var halo_uv := TokenSizing.sprite_uv_rect(plain, quad)
	var quad_rect := TokenSizing.quad_rect(sprite, quad)
	if style.sprite_shadow():
		# The shadow lies below and right of the feet: the quad grows there (not above), and the sprite and the halo are placed inside it.
		quad_rect = TokenSizing.grow_for_shadow(quad_rect, TokenSizing.sprite_rect(sprite), style.ground_per_height(), TokenStyle.SPRITE_SHADOW_SOFT_PX)
		uv = TokenSizing.uv_of(TokenSizing.sprite_rect(sprite), quad_rect)
		halo_uv = TokenSizing.uv_of(TokenSizing.quad_rect(sprite, plain), quad_rect)
	var m := _mat()
	m.set_shader_parameter("disc_mode", 0.0)
	m.set_shader_parameter("body_tex", body)
	m.set_shader_parameter("halo_tex", halo)
	m.set_shader_parameter("halo_on", 1.0 if halo != null else 0.0)
	m.set_shader_parameter("halo_color", halo_color)
	m.set_shader_parameter("flip_h", 1.0 if flip else 0.0)
	m.set_shader_parameter("body_uv_rect", Vector4(uv.position.x, uv.position.y, uv.size.x, uv.size.y))
	m.set_shader_parameter("halo_uv_rect", Vector4(halo_uv.position.x, halo_uv.position.y, halo_uv.size.x, halo_uv.size.y))
	_show(Mode.TEXTURE, quad_rect, TokenSizing.sprite_rect(sprite))


## Shows a filled circle of `radius_px` standing on the feet (centre `radius_px` above them) with a `stroke` edge: the
## look of a token whose art is missing or still downloading.
func show_disc(radius_px: float, fill: Color, stroke: Color) -> void:
	_leave_cell()
	_texture_args = []
	var m := _mat()
	m.set_shader_parameter("disc_mode", 1.0)
	m.set_shader_parameter("disc_radius_px", radius_px)
	m.set_shader_parameter("disc_fill", fill)
	m.set_shader_parameter("disc_stroke", stroke)
	m.set_shader_parameter("disc_stroke_px", DISC_STROKE_PX)
	# Drop the picture's textures so a disc does not keep them alive.
	m.set_shader_parameter("body_tex", null)
	m.set_shader_parameter("halo_tex", null)
	# A disc is a sprite of its diameter standing on its feet: the same rects as a picture.
	var diameter := Vector2.ONE * (2.0 * radius_px)
	var quad := TokenSizing.quad_size(diameter, Vector2.ZERO, TokenSizing.DISC_PAD_PX)
	_show(Mode.DISC, TokenSizing.quad_rect(diameter, quad), TokenSizing.sprite_rect(diameter))


## Shows cell `cell_uv` (u0, v0, du, dv of the sheet, SpriteSetDef.cell_uv) of `sheet` standing on the feet: the quad is the
## set's whole cell, the pick rect the set's `pick`. No halo. `flip` mirrors the cell around the feet's column.
func show_cell(sheet: Texture2D, def: SpriteSetDef, cell_uv: Rect2, flip: bool) -> void:
	_texture_args = []
	_cell_def = def
	var m := _mat()
	var look_scale := look.scale if look != null else 1.0
	var quad_rect := _scaled(def.quad_rect_px(), look_scale)
	var body_uv := Rect2(0.0, 0.0, 1.0, 1.0)
	var cell_rect := quad_rect
	# The cell is a clear-bordered picture; the ink line and a player's virtual halo ring need a little more room round it, the shadow room below and right.
	var ring_pad := style.ink_pad_px(style_zoom) + (TokenStyle.HALO_WORLD_PX if player_token and style.has_player_halo() else 0.0)
	if ring_pad > 0.0:
		quad_rect = quad_rect.grow(ring_pad)
	if style.sprite_shadow():
		quad_rect = TokenSizing.grow_for_shadow(quad_rect, cell_rect, style.ground_per_height(), TokenStyle.SPRITE_SHADOW_SOFT_PX)
	if quad_rect != cell_rect:
		body_uv = TokenSizing.uv_of(cell_rect, quad_rect)
	m.set_shader_parameter("disc_mode", 0.0)
	m.set_shader_parameter("body_tex", sheet)
	m.set_shader_parameter("halo_tex", null)
	m.set_shader_parameter("halo_on", 0.0)
	m.set_shader_parameter("body_uv_rect", Vector4(body_uv.position.x, body_uv.position.y, body_uv.size.x, body_uv.size.y))
	_cell_sheet = sheet
	_write_cell(cell_uv, flip)
	_show(Mode.CELL, quad_rect, _scaled(def.pick, look_scale))


## Gives the body its NPC's own look (null = the set as made): scale, brightness, contrast, hue. The colour numbers are written at once; a body already
## showing a cell is shown again at the new scale. Cheap to repeat: nothing happens for an equal look.
func set_look(new_look: SpriteLook) -> void:
	if new_look != null and new_look.is_neutral():
		new_look = null
	if new_look == look or (new_look != null and new_look.equals(look)):
		return
	look = new_look
	_write_look(_mat())
	if _mode == Mode.CELL and _cell_def != null:
		show_cell(_cell_sheet, _cell_def, _cell, _cell_flip)


## The per-frame call of an animated token: moves a body already in cell mode to another cell / sheet / flip. Compares with
## what the material holds and writes (and bumps `revision`) only what changed; does nothing outside cell mode.
func set_cell(sheet: Texture2D, cell_uv: Rect2, flip: bool) -> void:
	if _mode != Mode.CELL:
		return
	var changed := false
	if sheet != _cell_sheet:
		_cell_sheet = sheet
		_material.set_shader_parameter("body_tex", sheet)
		changed = true
	if cell_uv != _cell or flip != _cell_flip:
		_write_cell(cell_uv, flip)
		changed = true
	if changed:
		revision += 1


## Raises the picture `px` above where set_lift put it (the procedural walk / idle bob) while the rects, the ring and the
## shadow stay where they are. 0 = no bob. Writes only on a change.
func set_bob(px: float) -> void:
	if px == bob_px:
		return
	bob_px = px
	_write_lift()
	revision += 1


## Tilts the picture `rad` about the feet (the walking rock); the rects, the ring and the shadow stay put. Writes only on a change.
func set_sway(rad: float) -> void:
	if rad == sway_rad:
		return
	sway_rad = rad
	_mat().set_shader_parameter("sway_rad", rad)
	revision += 1


func hide_body() -> void:
	_leave_cell()
	_texture_args = []
	_mode = Mode.HIDDEN
	_pick_rect = Rect2()
	_quad_rect = Rect2()
	visible = false
	revision += 1


## Raises the whole picture `px` up the screen axis while the node origin (its depth-sort point and shadow) stays on the
## ground: a shot flying at chest height over its ground position. 0 = standing on the feet.
func set_lift(px: float) -> void:
	if px == lift_px:
		return
	lift_px = px
	_write_lift()
	revision += 1


## The visible art (foot-relative px, y up): the sprite rect, or the disc's bounding square, raised by the lift. Empty
## while hidden.
func pick_rect_px() -> Rect2:
	return _lifted(_pick_rect)


## The whole quad (foot-relative px, y up), halo, padding and lift included. Empty while hidden.
func quad_rect_px() -> Rect2:
	return _lifted(_quad_rect)


## What is shown, read back from the material (for tests and tools): {} while hidden, else
## {mode: &"texture", body, halo, flip, halo_color}, {mode: &"cell", body, halo (null), flip, cell (the UV rect)} or
## {mode: &"disc", radius, fill, stroke}.
func shown() -> Dictionary:
	match _mode:
		Mode.TEXTURE:
			return {
				"mode": &"texture",
				"body": _material.get_shader_parameter("body_tex"),
				"halo": _material.get_shader_parameter("halo_tex"),
				"flip": float(_material.get_shader_parameter("flip_h")) > 0.5,
				"halo_color": _material.get_shader_parameter("halo_color"),
			}
		Mode.CELL:
			return {
				"mode": &"cell",
				"body": _material.get_shader_parameter("body_tex"),
				"halo": null,
				"flip": float(_material.get_shader_parameter("flip_h")) > 0.5,
				"cell": _cell,
			}
		Mode.DISC:
			return {
				"mode": &"disc",
				"radius": _material.get_shader_parameter("disc_radius_px"),
				"fill": _material.get_shader_parameter("disc_fill"),
				"stroke": _material.get_shader_parameter("disc_stroke"),
			}
	return {}


## The one quad mesh every body shares: 4 vertices with explicit UVs, (0,0) = the picture's top-left. Its positions are
## only a nominal unit quad standing on y = 0 (the vertex shader places the real corners from the UVs).
static func quad_mesh() -> ArrayMesh:
	if _shared_quad == null:
		var arrays := []
		arrays.resize(Mesh.ARRAY_MAX)
		arrays[Mesh.ARRAY_VERTEX] = PackedVector3Array([
			Vector3(-0.5, 1.0, 0.0), Vector3(0.5, 1.0, 0.0), Vector3(0.5, 0.0, 0.0), Vector3(-0.5, 0.0, 0.0)])
		arrays[Mesh.ARRAY_NORMAL] = PackedVector3Array([Vector3.BACK, Vector3.BACK, Vector3.BACK, Vector3.BACK])
		arrays[Mesh.ARRAY_TEX_UV] = PackedVector2Array([Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)])
		arrays[Mesh.ARRAY_INDEX] = PackedInt32Array([0, 1, 2, 0, 2, 3])
		var m := ArrayMesh.new()
		m.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
		_shared_quad = m
	return _shared_quad


func _lifted(rect: Rect2) -> Rect2:
	if _mode == Mode.HIDDEN:
		return Rect2()
	return Rect2(rect.position + Vector2(0.0, lift_px), rect.size)


func _show(mode: Mode, quad: Rect2, pick: Rect2) -> void:
	_mode = mode
	_quad_rect = quad
	_pick_rect = pick
	_material.set_shader_parameter("quad_px", quad.size)
	_material.set_shader_parameter("below_px", -quad.position.y)
	_fit_cull_box(quad)
	visible = true
	revision += 1


# The culling box keeps the default 1.5 units around the feet and only grows for a quad bigger than that (a large cell).
func _fit_cull_box(quad: Rect2) -> void:
	var reach_px := maxf(maxf(absf(quad.position.x), absf(quad.end.x)), maxf(absf(quad.position.y), absf(quad.end.y)))
	var half := maxf(CULL_HALF_UNITS, WorldSpace.units(reach_px + CULL_MARGIN_PX))
	custom_aabb = AABB(Vector3.ONE * -half, Vector3.ONE * (2.0 * half))


func _write_cell(cell_uv: Rect2, flip: bool) -> void:
	_cell = cell_uv
	_cell_flip = flip
	_material.set_shader_parameter("body_cell", Vector4(cell_uv.position.x, cell_uv.position.y, cell_uv.size.x, cell_uv.size.y))
	_material.set_shader_parameter("flip_h", 1.0 if flip else 0.0)


# Writes the style's numbers into this body's material; a picture is shown again (padding, halo).
func _apply_style() -> void:
	_write_style(_mat())
	if _mode == Mode.TEXTURE and _texture_args.size() == 4:
		show_texture(_texture_args[0], _texture_args[1], _texture_args[2], _texture_args[3])
	elif _mode == Mode.CELL and _cell_def != null:
		show_cell(_cell_sheet, _cell_def, _cell, _cell_flip)


## Marks this body as a player's (its halo ring may be another colour, TokenStyle.player_halo_color); the view calls it once.
func set_player_token(on: bool) -> void:
	if on == player_token:
		return
	player_token = on
	if _material != null and not style.is_default():
		_write_style(_material)


## True while the style's shadow is drawn in this body's own quad (TokenStyle.Shadow.SPRITE and a sprite or cell is shown): the shadow batch then
## draws nothing for this token.
func has_sprite_shadow() -> bool:
	return style.sprite_shadow() and (_mode == Mode.TEXTURE or _mode == Mode.CELL)


func _write_style(m: ShaderMaterial) -> void:
	var s := style
	m.set_shader_parameter("tok_grade", Vector4(s.desat, s.fade, s.halo_mute, s.grain))
	m.set_shader_parameter("tok_ink", s.ink_color)
	# A player's ring in the style's own colour: a halo-less sprite (a cell) gets it from the shader as a virtual halo as wide as a baked one, and a
	# ring that is already light grey is not graded again.
	var player_ring := player_token and s.has_player_halo()
	m.set_shader_parameter("tok_vhalo", Vector4(s.player_halo_color.r, s.player_halo_color.g, s.player_halo_color.b, TokenStyle.HALO_WORLD_PX * style_zoom if player_ring else 0.0))
	m.set_shader_parameter("tok_halo_keep", 1.0 if player_ring else 0.0)
	var ground := s.ground_per_height()
	m.set_shader_parameter("tok_shadow", Vector4(ground.x, ground.y, s.shadow_alpha if s.sprite_shadow() else 0.0, TokenStyle.SPRITE_SHADOW_TAP_PX))
	m.set_shader_parameter("tok_shadow_color", s.shadow_color)
	m.set_shader_parameter("tok_ink_px", s.ink_px)
	m.set_shader_parameter("tok_ink_halo", 1.0 if s.ink_outside_halo else 0.0)
	m.set_shader_parameter("tok_lod_bias", s.lod_bias)
	m.set_shader_parameter("tok_scale", s.scale)
	if s.ink_px <= 0.0:
		m.set_shader_parameter("halo_uv_rect", Vector4(0.0, 0.0, 1.0, 1.0))


func _write_look(m: ShaderMaterial) -> void:
	var graded := look != null and not look.has_neutral_grade()
	var hue := deg_to_rad(look.hue_deg) if graded else 0.0
	m.set_shader_parameter("look_grade", Vector4(look.brightness, look.contrast, cos(hue), sin(hue)) if graded else Vector4(1.0, 1.0, 1.0, 0.0))
	m.set_shader_parameter("look_on", 1.0 if graded else 0.0)


static func _scaled(rect: Rect2, factor: float) -> Rect2:
	return Rect2(rect.position * factor, rect.size * factor)


func _write_lift() -> void:
	_mat().set_shader_parameter("lift_px", lift_px + bob_px)


# Back to a plain sprite: the whole texture, no bob.
func _leave_cell() -> void:
	if _mode != Mode.CELL:
		return
	_cell_sheet = null
	_cell_def = null
	_cell = IDENTITY_CELL
	_cell_flip = false
	_material.set_shader_parameter("body_cell", Vector4(0.0, 0.0, 1.0, 1.0))
	if bob_px != 0.0:
		bob_px = 0.0
		_write_lift()
	if sway_rad != 0.0:
		sway_rad = 0.0
		_material.set_shader_parameter("sway_rad", 0.0)


# Own material per body (each token carries its own numbers while sharing the shader), the shared mesh and the culling
# box; lazy so a body can be fed before it enters the tree.
func _mat() -> ShaderMaterial:
	if _material == null:
		mesh = quad_mesh()
		custom_aabb = AABB(Vector3.ONE * -CULL_HALF_UNITS, Vector3.ONE * (2.0 * CULL_HALF_UNITS))
		sorting_use_aabb_center = false
		_material = RenderBands.own_material(self, RenderBands.BODY)
		_material.set_shader_parameter("px_to_unit", WorldSpace.SCALE)
		if not style.is_default():
			_write_style(_material)
	return _material
