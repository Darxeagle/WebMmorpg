class_name TokenView
extends Node3D
## Base for every sprite-token thing in the world (NPCs, players, resource nodes, loot): a camera-facing billboard standing
## on the entity's feet. The node origin IS the feet: position = WorldSpace.to_3d(ground_position()), every frame.
##
## Parts (token_view.tscn; scenes inheriting it keep them):
##   %Body  BillboardBody  ONE composite quad: the baked halo blob tinted by _outline_color() under the sprite; a disc in
##                         that colour while the art is missing / still downloading; the stump of a depleted node.
##   %Ring  GroundMarker   the flat selection ring on the ground around the feet, shown while _is_selected().
##   shadow                not a child: one ShadowBatch (WorldView's %Shadows) draws every token's blob shadow in one draw;
##                         WorldView has it track the view (ShadowBatch.track) right after adding it to the tree.
##   plate                 not a child: a TokenDraw on the 2D WorldOverlay (WorldView's %Overlay) that draws draw_over().
##                         WorldView sets `overlay` BEFORE adding the view to the tree; the view takes its plate on
##                         entering the tree and frees it on leaving (null = no plate, e.g. a bare scene).
##
## The plate. Its origin is the screen point of the body centre: the point _plate_height_px() / 2 up the billboard (the
## screen-up axis, WorldSpace.billboard_point) from the feet, projected by the current camera and rounded to whole px so
## text stays crisp. Every actor uses the same 72 px reference height, so plates sit on one row whatever the art. The
## over-head offsets (ActorView.hp_bar_offset() & co.) grow from plate_half_px(): that same half height measured on
## screen (72 / 2 = 36 at the camera's follow depth, so they equal the old 2D numbers there); bars, arcs and text keep
## their px size. Plates of nearer entities draw on top (z_index = screen y). set_occluded() fades it (PlateFade).
##
## Interfaces for the rest of the world code:
##   ground_position() -> Vector2   server px of the feet (WorldPicker, ShadowBatch, plates)
##   pick_rect_px() -> Rect2        foot-relative px rect (y up) of the visible art: sprite, disc or stump (WorldPicker)
##   shadow_radius_px() -> float    the ShadowBatch's pull (0 = no shadow: unbound, depleted, nothing shown)
##   draw_over(canvas: CanvasItem)  the over-head furniture in px around the body centre (+y down), drawn by the plate
##   update_plate(camera, delta)    WorldOverlay's per-frame pull: re-project, fade and redraw the plate
##   set_occluded(bool)             the unit is hidden behind an obstacle: fade its plate (the detection lives elsewhere)
##
## Animated art. A token whose _sprite_set() answers a SpriteSetDef (NPCs through Assets.sprite_set_for, players through the
## bundled player set) and whose sheets are all loaded draws ONE CELL of that set's atlas instead of its static sprite: the
## same %Body quad in cell mode, no halo. Each frame an ActorAnimator (fed by _fill_anim_input) picks the cell from the model
## (clip, frame, facing sector, mirroring, bob) and the body is written only when that changes. The pick rect, the ring and
## the shadow come from the set (constant while the frames switch), the plate height from its `plate_height`. A token without
## a set, or while its set or sheets are missing / invalid, runs the static path below unchanged.
##
## Subclasses override the small virtuals below. Material uniforms are pushed only when one of their inputs changed.

const SELECTION_COLOR := QuestIndicatorGlyphs.SELECTION_COLOR

## A plate whose anchor is farther than this outside the screen (virtual px) is not shown.
const PLATE_CULL_MARGIN_PX := 160.0
## The reference height the plate is anchored to (the tallest art is authored at 72 px).
const PLATE_HEIGHT_PX := 72.0
## The projected half height never goes below this (or below the nominal half of a smaller plate, such as loot's).
const MIN_PLATE_HALF_PX := 8.0

var state: GameState = null
## The world's plate overlay; set by WorldView before add_child.
var overlay: WorldOverlay = null

var _shown_key: Array = []
var _shadow_radius := 0.0
var _plate: TokenDraw = null
## The plate's half height on screen, px; < 0 until first projected (then plate_half_px() gives the nominal half).
var _plate_half_px := -1.0
var _plate_alpha := PlateFade.VISIBLE_ALPHA
var _occluded := false

# Animated art: the set drawn right now (null = the static path), its loaded sheets, the animator and its reusable input.
var _cell_def: SpriteSetDef = null
var _look_scale := 1.0           # SpriteLook.scale of the set being drawn (1 = as made)
var _cell_sheets: Array[Texture2D] = []
var _animator: ActorAnimator = null
var _anim_input: ActorAnimator.AnimInput = null
var _delta := 0.0
var _body_marked := false
# What the selection ring shows right now: [selected, radius, colour] (like _shown_key, so both paths share _apply_ring).
var _ring_key: Array = []

@onready var _body: BillboardBody = %Body
@onready var _ring: GroundMarker = %Ring


func _enter_tree() -> void:
	if _plate == null and is_instance_valid(overlay):
		_plate = overlay.add_plate(self)


func _exit_tree() -> void:
	if _plate == null:
		return
	if is_instance_valid(_plate):
		_plate.view = null
		_plate.visible = false
		_plate.queue_free()
	_plate = null


## False until a model has been bound; an unbound token (a bare scene in the editor) draws nothing.
func is_bound() -> bool:
	return state != null


## Server position (px) of the feet: the model's (interpolated) position, or wherever the node stands while unbound.
func ground_position() -> Vector2:
	return _server_position() if is_bound() else WorldSpace.to_world(position)


## Foot-relative rect (px, x right, y UP) of what is drawn: the sprite, the fallback disc or the stump. Empty while
## nothing is shown (the picker then still gives it its minimum click size around the feet).
func pick_rect_px() -> Rect2:
	return _body.pick_rect_px()


## Radius (px) of this token's blob shadow; 0 = none.
func shadow_radius_px() -> float:
	return _shadow_radius if is_bound() else 0.0


## Height (px) of the figure that throws the cast shadow (TokenStyle.Shadow.CAST): what is drawn, 0 while nothing is.
func shadow_height_px() -> float:
	return _body.pick_rect_px().size.y if is_bound() else 0.0


## True while this token's shadow is drawn inside its own quad (TokenStyle.Shadow.SPRITE): the shadow batch then skips it.
func shadow_in_quad() -> bool:
	return _body.has_sprite_shadow()


## A player's token takes the style's player halo colour (TokenStyle.player_halo_color); the player views answer true.
func _is_player_token() -> bool:
	return false


## The token's own colour, the base disc's fill (TokenStyle.Shadow.BASE): the hostility / hue colour of its halo, muted by the style.
func shadow_color() -> Color:
	if not is_bound():
		return Color.BLACK
	return TokenStyle.mute_color(_outline_color(), BillboardBody.style.halo_mute)


## This token's plate on the overlay; null without an overlay or outside the tree.
func plate() -> TokenDraw:
	return _plate


## Half the plate's height on screen, px: the distance from the plate's origin (the body centre) down to the feet.
func plate_half_px() -> float:
	return _plate_half_px if _plate_half_px >= 0.0 else _plate_height_px() * 0.5


## The unit is (not) hidden behind an obstacle; its plate fades toward PlateFade.OCCLUDED_ALPHA (and back) from the next
## frame on.
func set_occluded(occluded: bool) -> void:
	_occluded = occluded


func is_occluded() -> bool:
	return _occluded


## The plate's current alpha (PlateFade).
func plate_alpha() -> float:
	return _plate_alpha


# --- virtuals ---------------------------------------------------------------------------------------------------

## Server position of the feet, for a bound view.
func _server_position() -> Vector2:
	return Vector2.ZERO

## Art: null = not available (yet).
func _sprite_texture() -> Texture2D:
	return null

## The baked halo blob drawn under the sprite (a white silhouette tinted by _outline_color()); null = none (yet).
func _blob_texture() -> Texture2D:
	return null

## What stands there while _layers_visible() is false (a depleted resource node's stump); null = nothing.
func _stump_texture() -> Texture2D:
	return null

func _outline_color() -> Color:
	return Color.WHITE

func _ring_color() -> Color:
	return SELECTION_COLOR

func _is_selected() -> bool:
	return false

## Mirror the art (it faces right by default).
func _flipped() -> bool:
	return false

## The animated sprite set that replaces the static art, or null (the static path). Polled every frame, so it must be cheap.
func _sprite_set() -> SpriteSetDef:
	return null

## How this token differs from the animated set it is drawn from (SpriteLook), or null: the set as made. Read when the set is entered.
func _sprite_look() -> SpriteLook:
	return null

## Fills this frame's animator input from the model (an ActorView does; only tokens with a _sprite_set() are ever animated).
func _fill_anim_input(_input: ActorAnimator.AnimInput) -> void:
	pass

## False hides the art and its halo (a depleted resource node shows only its stump).
func _layers_visible() -> bool:
	return true

## Fallback disc while the art is missing: radius, and the colour of its edge (its fill is _outline_color()).
func _fallback_radius() -> float:
	return 10.0

func _fallback_stroke() -> Color:
	return _outline_color().darkened(0.35)

## Height (px) of the body the plate is anchored to: its origin is half of it up from the feet. Every actor shares the
## 72 px reference so their plates line up (an animated set may declare its own head height); loot uses its crate.
func _plate_height_px() -> float:
	return _cell_def.plate_height * _look_scale if _cell_def != null else PLATE_HEIGHT_PX

## Called every frame before the body refreshes: puts the node origin on the feet.
func _update_position() -> void:
	position = WorldSpace.to_3d(ground_position())

## Over-head drawing (bars, arcs, labels) around the body centre, in px (+y down); subclasses call super() first.
func draw_over(_canvas: CanvasItem) -> void:
	pass


# --- frame loop -------------------------------------------------------------------------------------------------

func _process(delta: float) -> void:
	if not is_bound():
		return
	_delta = delta
	if not _body_marked:
		_body_marked = true
		_body.set_player_token(_is_player_token())
	_update_position()
	_refresh()


## Re-projects the plate with `camera` (null = none: hidden), steps its fade by `delta` seconds and redraws it while it is
## shown. WorldOverlay calls this every frame, after every view moved and the camera turned.
func update_plate(camera: Camera3D, delta: float) -> void:
	if _plate == null:
		return
	_plate_alpha = PlateFade.step(_plate_alpha, _occluded, delta)
	var shown := is_bound() and is_visible_in_tree() and camera != null and _plate_alpha > 0.0
	if shown:
		var feet := ground_position()
		var nominal_half := _plate_height_px() * 0.5
		var origin: Variant = WorldSpace.to_screen(camera, feet, nominal_half)
		var foot: Variant = WorldSpace.to_screen(camera, feet)
		shown = origin != null and foot != null
		if shown:
			_plate_half_px = maxf(foot.y - origin.y, minf(MIN_PLATE_HALF_PX, nominal_half))
			_plate.position = origin.round()
			_plate.z_index = clampi(int(_plate.position.y), RenderingServer.CANVAS_ITEM_Z_MIN, RenderingServer.CANVAS_ITEM_Z_MAX)
			# Entities in the server's interest area can be well off screen: their plates are not drawn (a plate is a canvas
			# item redrawn every frame).
			shown = camera.get_viewport().get_visible_rect().grow(PLATE_CULL_MARGIN_PX).has_point(origin)
	_plate.visible = shown
	_plate.modulate.a = _plate_alpha
	if shown:
		_plate.queue_redraw()


func _refresh() -> void:
	if _refresh_cell():
		return
	var layers := _layers_visible()
	var sprite: Texture2D = _sprite_texture() if layers else _stump_texture()
	var halo: Texture2D = _blob_texture() if layers and sprite != null else null
	var flip := _flipped() if layers and sprite != null else false
	var selected := _is_selected()
	var outline := _outline_color()
	var key := [sprite, halo, flip, outline, selected, layers, _ring_color(), _fallback_radius(), _fallback_stroke()]
	if key == _shown_key:
		return
	_shown_key = key

	var ring_radius := TokenSizing.ring_radius(0.0)
	if sprite != null:
		_body.show_texture(sprite, halo, flip, outline)
		ring_radius = TokenSizing.ring_radius(sprite.get_width())
	elif layers:
		_body.show_disc(_fallback_radius(), outline, _fallback_stroke())
		ring_radius = TokenSizing.disc_ring_radius(_fallback_radius())
	else:
		_body.hide_body()
	# The shadow follows the width of whatever is shown (a sprite's width, a disc's diameter); a depleted node casts none.
	_shadow_radius = TokenSizing.shadow_radius(_body.pick_rect_px().size.x) if layers and _body.visible else 0.0

	_apply_ring(selected, ring_radius)


# The selection ring: a stroked circle of `radius` px around the feet while `selected`, else hidden. Both the static and the
# animated path end here; the marker is written only when its inputs changed.
func _apply_ring(selected: bool, radius: float) -> void:
	var color := _ring_color()
	# Compared in place, not through a fresh key array: an animated token gets here every frame and allocates nothing.
	if _ring_key.size() == 3 and _ring_key[0] == selected and _ring_key[1] == radius and _ring_key[2] == color:
		return
	_ring_key = [selected, radius, color]
	if selected:
		_ring.show_circle(Vector2.ZERO, radius, Color(0, 0, 0, 0), color, GroundMarker.STROKE_PX)
	else:
		_ring.hide_marker()


# --- animated art ---------------------------------------------------------------------------------------------------

# The animated branch of _refresh(): true while a sprite set draws this token (the static path is skipped then). A set whose
# sheets are not all loaded yet is not entered: the static art (or the disc) stays until they are.
func _refresh_cell() -> bool:
	var def: SpriteSetDef = _sprite_set() if _layers_visible() else null
	if def == null:
		if _cell_def != null:
			_leave_cell_mode()
		return false
	if def != _cell_def:
		if _cell_def != null:
			_leave_cell_mode()
		if not _enter_cell(def):
			return false
	_fill_anim_input(_anim_input)
	_animator.update(def, _anim_input, _delta)
	_body.set_cell(_cell_sheets[_animator.sheet], def.cell_uv(_animator.sheet, _animator.column, _animator.row), _animator.mirrored)
	_body.set_bob(_animator.bob_px)
	_body.set_sway(_animator.sway_rad)
	_apply_ring(_is_selected(), def.footprint_px() * _look_scale)
	return true


# Starts drawing `def` (false while one of its sheets is still loading). The ring and the shadow follow the set's footprint,
# which is constant while the frames switch.
func _enter_cell(def: SpriteSetDef) -> bool:
	var sheets: Array[Texture2D] = []
	for i in def.sheet_count():
		var sheet := Assets.sprite_sheet(def, i)
		if sheet == null:
			return false
		sheets.append(sheet)
	if _animator == null:
		_animator = ActorAnimator.new()
		_anim_input = ActorAnimator.AnimInput.new()
	_animator.reset()
	_cell_def = def
	_cell_sheets = sheets
	# The body no longer shows what the static path last pushed: make it push again whenever it takes over.
	_shown_key = []
	var look := _sprite_look()
	_look_scale = look.scale if look != null else 1.0
	_body.set_look(look)
	_body.show_cell(sheets[0], def, def.cell_uv(0, 0, 0), false)
	_shadow_radius = TokenSizing.footprint_shadow_radius(def.footprint_px() * _look_scale)
	return true


func _leave_cell_mode() -> void:
	_cell_def = null
	_look_scale = 1.0
	_body.set_look(null)
	_cell_sheets = []
	_shown_key = []
