extends TestCase
## The world camera rig: the orthographic straight-down camera, its zoom (the look's own and the player's), window-shape fitting and the phone layout.
## Runs in a SubViewport of the base size so it does not depend on the headless root window.

const FOCUS := Vector2(500, 300)

var viewport: SubViewport
var rig: CameraRig


func before_each() -> void:
	viewport = SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	rig = load("res://src/world/camera_rig.tscn").instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	rig.follow(FOCUS)


func after_each() -> void:
	viewport.queue_free()
	await root.get_tree().process_frame


func _screen(world: Vector2, height_px: float = 0.0) -> Vector2:
	return rig.camera.unproject_position(WorldSpace.to_3d(world, height_px))


func test_the_focus_is_the_middle_of_the_screen() -> void:
	assert_vec_almost(_screen(FOCUS), Vector2(800, 450), 0.5)


func test_one_texel_is_one_screen_px_at_zoom_one() -> void:
	MapFixtures.unit_zoom(rig)
	assert_almost(rig.effective_zoom(), 1.0, 1e-6)
	assert_almost((_screen(FOCUS + Vector2(100, 0)) - _screen(FOCUS)).x, 100.0, 0.05)
	# A 72 px tall billboard (parallel to the view plane) standing on the focus is 72 px tall on screen.
	var frame := WorldSpace.billboard_frame(rig.camera.global_basis)
	var top := WorldSpace.billboard_point(FOCUS, frame, 72.0)
	assert_almost(_screen(FOCUS).y - rig.camera.unproject_position(top).y, 72.0, 0.05)


func test_server_axes_read_as_screen_right_and_down() -> void:
	assert_true(_screen(FOCUS + Vector2(100, 0)).x > 800.0, "+x is to the right")
	assert_true(_screen(FOCUS + Vector2(0, 100)).y > 450.0, "+y is toward the bottom")


func test_following_centres_the_new_point_and_the_camera_never_turns() -> void:
	rig.follow(Vector2(1000, 1000))
	assert_vec_almost(rig.focus, Vector2(1000, 1000))
	assert_vec_almost(_screen(Vector2(1000, 1000)), Vector2(800, 450), 0.5)
	assert_vec_almost(WorldSpace.right_on_ground(rig.camera.global_basis), Vector2.RIGHT, 1e-5, "screen right is server +x")


func test_only_an_active_world_owns_the_current_camera() -> void:
	assert_true(rig.camera.current)
	rig.set_current(false)
	assert_false(rig.camera.current)


# --- map looks ---------------------------------------------------------------------------------------------------

func test_the_look_decides_the_cameras_own_background() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var env := rig.camera.environment
	assert_not_null(env)
	assert_eq(env.background_mode, Environment.BG_COLOR)
	assert_eq(env.background_color, MapLook.PARCHMENT.background)
	rig.set_look(MapLook.make(&"plain", MapLook.NO_BACKGROUND, 0.5))
	assert_null(rig.camera.environment, "a look without a background gives the world's own back")
	assert_almost(rig.effective_zoom(), 0.5, 1e-6, "and its own zoom")
	assert_vec_almost(_screen(FOCUS), Vector2(800, 450), 0.5, "still looking at the focus")


func test_a_null_look_is_the_parchment_look() -> void:
	rig.set_look(null)
	assert_true(rig.look == MapLook.PARCHMENT)
	assert_not_null(rig.camera.environment)
	assert_eq(rig.camera.projection, Camera3D.PROJECTION_ORTHOGONAL)


func test_a_bare_rig_is_in_the_parchment_look() -> void:
	var bare: CameraRig = load("res://src/world/camera_rig.tscn").instantiate()
	viewport.add_child(bare)
	assert_true(bare.look == MapLook.PARCHMENT)
	assert_eq(bare.camera.projection, Camera3D.PROJECTION_ORTHOGONAL)
	bare.queue_free()


# --- the camera: orthographic, straight down, zoomed, never rotated ---------------------------------------------------

func test_the_camera_is_orthographic_straight_down_and_zoomed() -> void:
	rig.set_look(MapLook.PARCHMENT)
	assert_eq(rig.camera.projection, Camera3D.PROJECTION_ORTHOGONAL)
	assert_eq(rig.camera.keep_aspect, Camera3D.KEEP_HEIGHT)
	assert_almost(rig.camera.size, WorldSpace.units(900.0 / MapLook.PARCHMENT.zoom), 1e-4, "900 px of reference height over the zoom")
	var height := WorldSpace.units(CameraRig.TOP_DOWN_HEIGHT_PX)
	assert_vec_almost(rig.camera.global_position, WorldSpace.to_3d(FOCUS) + Vector3(0, height, 0), 1e-4)
	assert_true(rig.camera.near < height and rig.camera.far > height, "the ground is inside the clip planes")
	assert_vec_almost(_screen(FOCUS), Vector2(800, 450), 0.5, "the follow point is the middle of the screen")


func test_one_world_px_is_zoom_screen_px_and_the_axes_are_unmirrored() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var zoom := MapLook.PARCHMENT.zoom
	assert_vec_almost(_screen(FOCUS + Vector2(100, 0)) - _screen(FOCUS), Vector2(100.0 * zoom, 0.0), 0.05, "+x is screen right")
	assert_vec_almost(_screen(FOCUS + Vector2(0, 100)) - _screen(FOCUS), Vector2(0.0, 100.0 * zoom), 0.05, "+y is screen down")
	assert_almost(WorldSpace.px_per_screen_px(rig.camera), 1.0 / zoom, 1e-3, "and 1 / zoom world px per screen px")
	# A figure 72 px tall standing on the focus is 72 * zoom screen px tall, its feet on the point.
	var frame := WorldSpace.billboard_frame(rig.camera.global_basis)
	var head := rig.camera.unproject_position(WorldSpace.billboard_point(FOCUS, frame, 72.0))
	assert_almost(_screen(FOCUS).y - head.y, 72.0 * zoom, 0.05)


func test_a_window_of_another_shape_keeps_the_reference_width() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var size16x9 := rig.camera.size
	rig.apply_viewport_size(Vector2(1200, 900))   # 4:3
	assert_almost(rig.camera.size, size16x9 * (16.0 / 9.0) / (4.0 / 3.0), 1e-4, "taller, so the width is the reference one")
	rig.apply_viewport_size(Vector2(2520, 1080))   # 21:9
	assert_almost(rig.camera.size, size16x9, 1e-4, "wider windows just show more")


# --- the player's zoom (mouse wheel) ---------------------------------------------------------------------

func _glide(seconds: float = 3.0) -> void:
	for i in int(seconds * 60.0):
		rig.advance_zoom(1.0 / 60.0)


func test_a_look_starts_at_its_own_zoom() -> void:
	rig.set_look(MapLook.PARCHMENT)
	assert_almost(rig.user_zoom, 1.0)
	assert_almost(rig.effective_zoom(), MapLook.PARCHMENT.zoom)
	assert_almost(rig.target_zoom(), MapLook.PARCHMENT.zoom)
	assert_true(rig.is_zoom_settled())


func test_zooming_in_makes_the_camera_show_less_world_after_a_glide() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var size_before := rig.camera.size
	rig.zoom_by_steps(1.0)
	assert_almost(rig.user_zoom, WorldSpace.ZOOM_STEP, 1e-6, "the asked zoom moves at once")
	assert_almost(rig.camera.size, size_before, 1e-6, "the camera has not moved yet")
	assert_false(rig.is_zoom_settled())
	rig.advance_zoom(1.0 / 60.0)
	assert_true(rig.camera.size < size_before and rig.camera.size > size_before / WorldSpace.ZOOM_STEP, "one frame is part of the way")
	_glide()
	assert_true(rig.is_zoom_settled())
	assert_almost(rig.camera.size, size_before / WorldSpace.ZOOM_STEP, 1e-5, "then exactly one notch closer")
	assert_almost(rig.effective_zoom(), 0.4 * WorldSpace.ZOOM_STEP, 1e-6)


func test_zooming_out_shows_more_and_notches_in_a_row_add_up() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var size_before := rig.camera.size
	rig.zoom_by_steps(-1.0)
	rig.zoom_by_steps(-1.0)   # before the glide moved at all
	_glide()
	assert_almost(rig.camera.size, size_before * WorldSpace.ZOOM_STEP * WorldSpace.ZOOM_STEP, 1e-4)


func test_the_wheel_zoom_is_clamped_to_the_absolute_range() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.zoom_by_steps(-100.0)
	_glide(10.0)
	assert_almost(rig.effective_zoom(), WorldSpace.ZOOM_MIN, 1e-6)
	assert_almost(rig.camera.size, WorldSpace.ortho_size_units(900.0, WorldSpace.ZOOM_MIN, 16.0 / 9.0), 1e-4, "the whole town: 900 / 0.18 world px of height")
	rig.zoom_by_steps(100.0)
	_glide(10.0)
	assert_almost(rig.effective_zoom(), WorldSpace.ZOOM_MAX, 1e-6)
	assert_almost(rig.camera.size, WorldSpace.units(900.0 / WorldSpace.ZOOM_MAX), 1e-4, "the nearest zoom: ZOOM_MAX")
	rig.set_user_zoom(50.0)
	assert_almost(rig.target_zoom(), WorldSpace.ZOOM_MAX, 1e-6, "set_user_zoom clamps too")
	rig.set_user_zoom(0.0001)
	assert_almost(rig.target_zoom(), WorldSpace.ZOOM_MIN, 1e-6)


func test_the_effective_ortho_size_at_several_zooms_and_aspects() -> void:
	rig.set_look(MapLook.PARCHMENT)
	for zoom in [0.18, 0.3, 0.4, 0.7, 1.0]:
		rig.set_user_zoom(zoom / MapLook.PARCHMENT.zoom, true)
		for shape in [Vector2(1600, 900), Vector2(1200, 900), Vector2(2520, 1080)]:
			rig.apply_viewport_size(shape)
			var narrow := maxf(1.0, (16.0 / 9.0) / (shape.x / shape.y))
			assert_almost(rig.camera.size, WorldSpace.units(900.0 / zoom) * narrow, 1e-4, "zoom %s in %s" % [zoom, shape])


func test_an_instant_zoom_jumps_and_a_resize_keeps_the_zoom() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.set_user_zoom(2.0, true)
	assert_true(rig.is_zoom_settled())
	assert_almost(rig.camera.size, WorldSpace.units(900.0 / 0.8), 1e-4)
	rig.apply_viewport_size(Vector2(1200, 900))
	assert_almost(rig.effective_zoom(), 0.8, 1e-6, "the window shape does not touch the zoom")


func test_the_zoom_is_about_the_focus_and_the_axes_scale_with_it() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.set_user_zoom(2.0, true)
	assert_vec_almost(_screen(FOCUS), Vector2(800, 450), 0.5, "the followed point stays in the middle")
	assert_vec_almost(_screen(FOCUS + Vector2(100, 0)) - _screen(FOCUS), Vector2(80.0, 0.0), 0.05, "a world px is now 0.8 screen px")
	assert_almost(WorldSpace.px_per_screen_px(rig.camera), 1.25, 1e-3, "and a screen px is 1.25 world px")


func test_a_reset_and_a_new_look_go_back_to_the_looks_zoom() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.zoom_by_steps(3.0)
	_glide()
	rig.reset_zoom()
	assert_almost(rig.user_zoom, 1.0)
	_glide()
	assert_almost(rig.effective_zoom(), 0.4, 1e-6)
	rig.zoom_by_steps(-2.0)
	_glide()
	rig.set_look(MapLook.PARCHMENT)   # entering a map again
	assert_almost(rig.user_zoom, 1.0)
	assert_almost(rig.effective_zoom(), 0.4, 1e-6)
	assert_almost(rig.camera.size, WorldSpace.units(900.0 / 0.4), 1e-4)


# --- the phone layout: the real viewport height, a higher nearest zoom, a closer start -------------------------------------------

func test_a_desktop_rig_fits_the_reference_width_and_keeps_the_old_range() -> void:
	assert_true(rig.fit_reference_width)
	assert_almost(rig.max_zoom, WorldSpace.ZOOM_MAX)
	assert_almost(rig.start_zoom, 0.0, 0.0)
	rig.set_look(MapLook.PARCHMENT)
	rig.apply_viewport_size(Vector2(560, 1200))
	assert_almost(rig.camera.size, WorldSpace.ortho_size_units(900.0, 0.4, 560.0 / 1200.0), 1e-4, "a narrow desktop window shows more world, as before")


func test_the_phone_rig_follows_the_viewport_height() -> void:
	rig.fit_reference_width = false
	rig.set_look(MapLook.PARCHMENT)
	rig.apply_viewport_size(Vector2(560, 1200))
	assert_almost(rig.camera.size, WorldSpace.units(1200.0 / 0.4), 1e-4, "1200 viewport px at zoom 0.4: a world px is 0.4 viewport px, as on the desktop")
	rig.apply_viewport_size(Vector2(1600, 900))
	assert_almost(rig.camera.size, WorldSpace.units(900.0 / 0.4), 1e-4, "at 16:9 it is the desktop view")
	rig.apply_viewport_size(Vector2(781, 361))
	assert_almost(rig.camera.size, WorldSpace.units(361.0 / 0.4), 1e-4, "a short landscape screen shows a short strip, not a zoomed-out view")


func test_the_phone_rig_zooms_closer_and_starts_closer() -> void:
	rig.max_zoom = WorldSpace.ZOOM_MAX_PHONE
	rig.start_zoom = WorldSpace.PHONE_START_ZOOM
	rig.set_look(MapLook.PARCHMENT)
	assert_almost(rig.effective_zoom(), WorldSpace.PHONE_START_ZOOM, 1e-6, "a map starts at the phone's zoom")
	assert_almost(rig.user_zoom, WorldSpace.PHONE_START_ZOOM / 0.4, 1e-6)
	rig.zoom_by_steps(100.0)
	assert_almost(rig.target_zoom(), WorldSpace.ZOOM_MAX_PHONE, 1e-6, "up to zoom 3")
	rig.zoom_by_steps(-100.0)
	assert_almost(rig.target_zoom(), WorldSpace.ZOOM_MIN, 1e-6, "and the far end is the same")
	rig.reset_zoom()
	assert_almost(rig.target_zoom(), WorldSpace.PHONE_START_ZOOM, 1e-6, "reset goes back to the start zoom")


func test_the_zoom_changed_signal_reports_the_drawn_zoom() -> void:
	rig.set_look(MapLook.PARCHMENT)
	var seen: Array[float] = []
	rig.zoom_changed.connect(func(z: float) -> void: seen.append(z))
	rig.zoom_by_steps(1.0)
	assert_eq(seen.size(), 0, "asking is not drawing")
	_glide()
	assert_true(seen.size() > 2, "it fires every frame of the glide")
	assert_almost(seen[seen.size() - 1], 0.4 * WorldSpace.ZOOM_STEP, 1e-6, "and ends on the target")
	var count := seen.size()
	rig.advance_zoom(1.0 / 60.0)
	assert_eq(seen.size(), count, "a settled rig is silent")
