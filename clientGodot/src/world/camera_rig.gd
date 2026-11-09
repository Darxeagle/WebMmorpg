class_name CameraRig
extends Node3D
## The world camera: an ORTHOGRAPHIC Camera3D straight above the followed point looking down (the strict top-down view), screen-up toward server -y.
## The visible height is view_height_px / zoom world px, where the zoom starts at the look's (MapLook.zoom) and the player changes it with the mouse
## wheel / pinch (user_zoom, below). There is no rotation: the camera never turns.
##
## Framing: a window narrower than 16:9 grows the view taller (WorldSpace.ortho_size_units) so the reference 1600x900 width always stays visible, like the
## project's "expand" stretch does for the 2D UI. All the pose maths lives in WorldSpace; this node only holds the state (focus, zoom) and pushes it to
## the Camera3D.

## Virtual px of world the reference view shows top to bottom at zoom 1 (the project's base height).
@export var view_height_px := 900.0
## Camera clip planes in scene units: near keeps billboards off the lens, far reaches the ground in tall narrow windows.
@export var near_units := 2.0
@export var far_units := 150.0

## The look last applied (set_look): its zoom is the camera's own and its background decides the camera's own Environment.
var look: MapLook = MapLook.PARCHMENT

## Server px the camera looks at.
var focus := Vector2.ZERO
## The player's zoom as a multiplier on MapLook.zoom (1 = the look's own): what was ASKED for (set_user_zoom / zoom_by_steps), kept
## inside WorldSpace.user_zoom_limits. The camera approaches it over a few frames (_shown_user_zoom); a new look resets both to 1. Not persisted.
var user_zoom := 1.0
var _shown_user_zoom := 1.0

## The zoom the camera is drawing at changed (effective_zoom), every frame while it glides.
signal zoom_changed(effective_zoom: float)

## true: a window narrower than 16:9 shows MORE world (taller view) so the reference 1600x900 width stays visible, as the project's "expand" stretch
## does for the UI (a desktop window). false (the phone layout, Config.phone_layout): the view follows the real viewport height at the desktop's scale, so a narrow
## screen shows a narrower strip of world, not a zoomed-out one.
var fit_reference_width := true
## The nearest absolute zoom the player can reach (WorldSpace.ZOOM_MAX, ZOOM_MAX_PHONE in the phone layout).
var max_zoom := WorldSpace.ZOOM_MAX
## The absolute zoom a map starts at and reset_zoom returns to; 0 = the look's own (MapLook.zoom). The phone layout starts closer.
var start_zoom := 0.0

## Camera distance of the orthographic view, px: an ortho camera has no perspective, so only the clip planes care (near / far, scene units,
## frame it: 30 units is inside both whatever the zoom).
const TOP_DOWN_HEIGHT_PX := 3000.0

@onready var camera: Camera3D = %Camera


func _ready() -> void:
	fit_reference_width = not Config.phone_layout
	max_zoom = ViewScale.max_zoom(Config.phone_layout)
	start_zoom = ViewScale.start_zoom(Config.phone_layout)
	camera.near = near_units
	camera.far = far_units
	set_process(false)   # only while the zoom glides (advance_zoom)
	_apply_background()
	get_viewport().size_changed.connect(apply_viewport_size)
	apply_viewport_size()


## Applies a map look (MapLook): its zoom (a new look restarts the player's zoom at home_user_zoom) and, only when the look has a background colour,
## an Environment on THIS camera painting it (the global clear colour of the lobby screens is never touched).
func set_look(new_look: MapLook) -> void:
	look = new_look if new_look != null else MapLook.PARCHMENT
	user_zoom = home_user_zoom()   # entering a map starts at the look's own zoom (or the phone layout's start zoom)
	_shown_user_zoom = user_zoom
	if camera == null:   # before _ready: _ready applies it
		return
	_apply_background()
	apply_viewport_size()
	set_process(false)
	zoom_changed.emit(effective_zoom())


## Moves the camera to look at `world_pos` (server px).
func follow(world_pos: Vector2) -> void:
	focus = world_pos
	_apply_pose()


## Asks for `z` times the look's own zoom (clamped to WorldSpace.user_zoom_limits); the camera glides there (advance_zoom), or jumps with `instant`.
func set_user_zoom(z: float, instant: bool = false) -> void:
	var limits := WorldSpace.user_zoom_limits(look.zoom, max_zoom)
	user_zoom = clampf(z, limits.x, limits.y)
	if instant:
		_shown_user_zoom = user_zoom
		apply_viewport_size()
		zoom_changed.emit(effective_zoom())
	elif is_inside_tree():
		set_process(not is_zoom_settled())


## Zooms by `steps` wheel notches (positive = closer, WorldSpace.ZOOM_STEP each), from the asked zoom, so notches in a row add up while the camera glides.
func zoom_by_steps(steps: float) -> void:
	set_user_zoom(WorldSpace.zoom_after_steps(user_zoom, steps, look.zoom, max_zoom))


## Back to where a map starts (gliding): the look's own zoom, or start_zoom when set.
func reset_zoom() -> void:
	set_user_zoom(home_user_zoom())


## The user-zoom multiplier a map starts at: 1 (the look's own zoom), or start_zoom / look zoom inside the allowed range.
func home_user_zoom() -> float:
	if start_zoom <= 0.0:
		return 1.0
	var limits := WorldSpace.user_zoom_limits(look.zoom, max_zoom)
	return clampf(start_zoom / maxf(look.zoom, 1e-3), limits.x, limits.y)


## True when the zoom being drawn is the asked one.
func is_zoom_settled() -> bool:
	return is_equal_approx(_shown_user_zoom, user_zoom)


## The world zoom being drawn right now: the look's own times the player's. A world px is this many screen px (of the reference view).
func effective_zoom() -> float:
	return look.zoom * _shown_user_zoom


## The zoom the camera is heading for (what effective_zoom reaches once settled).
func target_zoom() -> float:
	return look.zoom * user_zoom


## One frame of the glide toward the asked zoom (the _process of a rig whose zoom is on its way; tests call it directly).
func advance_zoom(delta: float) -> void:
	if is_zoom_settled():
		set_process(false)
		return
	_shown_user_zoom = WorldSpace.smooth_zoom(_shown_user_zoom, user_zoom, delta)
	apply_viewport_size()
	zoom_changed.emit(effective_zoom())
	if is_zoom_settled():
		set_process(false)


func _process(delta: float) -> void:
	advance_zoom(delta)


## The camera only renders (and ray-casts) while its world is shown.
func set_current(active: bool) -> void:
	camera.current = active


## Sets the visible height (WorldSpace.ortho_size_units) for the window's shape and zoom.
func apply_viewport_size(size: Vector2 = Vector2.ZERO) -> void:
	if size == Vector2.ZERO:
		size = get_viewport().get_visible_rect().size
	var aspect := size.x / maxf(size.y, 1.0)
	camera.projection = Camera3D.PROJECTION_ORTHOGONAL
	camera.keep_aspect = Camera3D.KEEP_HEIGHT
	var view_h := view_height_px if fit_reference_width else size.y
	camera.size = WorldSpace.ortho_size_units(view_h, effective_zoom(), aspect, fit_reference_width)
	_apply_pose()


func _apply_pose() -> void:
	camera.transform = WorldSpace.top_down_pose(focus, TOP_DOWN_HEIGHT_PX)


## The camera's own Environment: a plain colour background when the look has one, none otherwise.
func _apply_background() -> void:
	camera.environment = look.make_environment()
