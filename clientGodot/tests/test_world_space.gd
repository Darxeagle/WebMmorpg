extends TestCase
## WorldSpace: the pure 2D-world <-> 3D-scene mapping, ground rays, billboard pick frames and the top-down camera pose math.

## The camera basis of the strict top-down view (focus at the origin).
func _down_basis() -> Basis:
	return WorldSpace.top_down_pose(Vector2.ZERO, 3000.0).basis


## That basis turned by `degrees` about the vertical axis (an arbitrary camera orientation: the pure functions below take any basis).
func _turned_basis(degrees: float) -> Basis:
	return Basis(Vector3.UP, deg_to_rad(degrees)) * _down_basis()


## The camera's ground-right vector of a camera turned by `degrees` (screen right swings toward server -y for a positive turn).
func _turned_right(degrees: float) -> Vector2:
	return WorldSpace.right_on_ground(_turned_basis(degrees))


func test_world_point_round_trips_through_the_scene() -> void:
	for p in [Vector2.ZERO, Vector2(321, 654), Vector2(-4049, 7300), Vector2(9502.5, -4729)]:
		assert_vec_almost(WorldSpace.to_world(WorldSpace.to_3d(p)), p, 0.01)


func test_server_axes_map_to_scene_axes() -> void:
	var v := WorldSpace.to_3d(Vector2(100, 200), 50.0)
	assert_vec_almost(v, Vector3(1.0, 0.5, 2.0), 1e-5, "x -> x, y -> z, height -> y, 100 px per unit")
	assert_almost(WorldSpace.units(72.0), 0.72, 1e-6)


func test_billboard_point_goes_up_the_screen_axis_not_the_world_axis() -> void:
	var frame := WorldSpace.billboard_frame(_down_basis())
	var p := WorldSpace.billboard_point(Vector2(100, 0), frame, 72.0, 10.0)
	assert_almost((p - WorldSpace.to_3d(Vector2(100, 0))).length(), WorldSpace.units(Vector2(72, 10).length()), 1e-5)
	assert_vec_almost(p, WorldSpace.to_3d(Vector2(110, -72)), 1e-5, "straight down, up on screen is server -y and stays on the ground plane")
	assert_vec_almost(WorldSpace.billboard_point(Vector2(100, 0), frame, 0.0), WorldSpace.to_3d(Vector2(100, 0)), 1e-6)


func test_ground_hit_finds_the_plane_point() -> void:
	var hit: Variant = WorldSpace.ground_hit(Vector3(0, 10, 0), Vector3(0, -1, -1).normalized())
	assert_not_null(hit)
	assert_vec_almost(hit, Vector2(0, -1000), 0.01, "10 units up at 45 degrees lands 10 units ahead (-z = server -y)")


func test_ground_hit_rejects_sky_flat_backward_and_far_rays() -> void:
	assert_null(WorldSpace.ground_hit(Vector3(0, 10, 0), Vector3(0, 1, 0)), "pointing up")
	assert_null(WorldSpace.ground_hit(Vector3(0, 10, 0), Vector3(0, 0, -1)), "horizontal")
	assert_null(WorldSpace.ground_hit(Vector3(0, 10, 0), Vector3(1, 0.00001, 0).normalized()), "grazing = horizon")
	assert_null(WorldSpace.ground_hit(Vector3(0, -1, 0), Vector3(0, -1, 0)), "origin below the ground")
	assert_null(WorldSpace.ground_hit(Vector3(0, 10, 0), Vector3(0, -0.01, -1).normalized()), "beyond MAX_GROUND_PX")


func test_ray_quad_hits_the_billboard_rect_only() -> void:
	var frame := Basis.IDENTITY   # a camera looking down -z: the quad faces +z
	var foot := Vector3(0, 0, 0)
	var rect := Rect2(-15, 0, 30, 72)
	var origin := Vector3(0, 0.3, 5)
	var t := WorldSpace.ray_quad_t(origin, Vector3(0, 0, -1), foot, frame, rect)
	assert_almost(t, 5.0, 1e-5, "straight at the body, 30 px above the feet")
	assert_true(WorldSpace.ray_quad_t(Vector3(0, 0.9, 5), Vector3(0, 0, -1), foot, frame, rect) < 0.0, "above the head")
	assert_true(WorldSpace.ray_quad_t(Vector3(0.2, 0.3, 5), Vector3(0, 0, -1), foot, frame, rect) < 0.0, "20 px to the side")
	assert_true(WorldSpace.ray_quad_t(Vector3(0, -0.01, 5), Vector3(0, 0, -1), foot, frame, rect) < 0.0, "below the feet")
	assert_true(WorldSpace.ray_quad_t(Vector3(0, 0.3, -5), Vector3(0, 0, -1), foot, frame, rect) < 0.0, "quad behind the ray")
	assert_true(WorldSpace.ray_quad_t(origin, Vector3(1, 0, 0), foot, frame, rect) < 0.0, "ray parallel to the quad")


func test_ray_quad_hits_a_body_seen_from_straight_above() -> void:
	var pose := WorldSpace.top_down_pose(Vector2.ZERO, 3000.0)
	var frame := WorldSpace.billboard_frame(pose.basis)
	var foot := Vector3.ZERO
	# A ray through the point 36 px up the screen from the foot (the middle of a 72 px sprite) hits the rect.
	var aim := foot + frame.y * WorldSpace.units(36.0)
	var t := WorldSpace.ray_quad_t(pose.origin + (aim - foot), Vector3.DOWN, foot, frame, Rect2(-15, 0, 30, 72))
	assert_true(t > 0.0, "a body click lands on the billboard")
	assert_true(WorldSpace.ray_quad_t(pose.origin + (aim - foot) + Vector3(0.0, 0.0, -0.5), Vector3.DOWN, foot, frame, Rect2(-15, 0, 30, 72)) < 0.0, "past the top of the sprite")


func test_facing_flips_by_the_camera_relative_heading() -> void:
	var right := Vector2.RIGHT
	assert_false(WorldSpace.facing_left(Vector2(1, 0), right, true), "heading screen-right faces right")
	assert_true(WorldSpace.facing_left(Vector2(-1, 0), right, false), "heading screen-left faces left")
	assert_true(WorldSpace.facing_left(Vector2(0, 1), right, true), "along the view axis keeps the previous facing")
	assert_false(WorldSpace.facing_left(Vector2(0, -1), right, false))
	assert_true(WorldSpace.facing_left(Vector2.ZERO, right, true), "no heading keeps the previous facing")
	# A camera turned a quarter: the same world heading reads the other way round.
	var turned := Vector2(0, -1)
	assert_true(WorldSpace.facing_left(Vector2(0, 1), turned, false), "server +y is screen-left when screen right = -y")


func test_facing_keeps_the_previous_side_within_one_degree_of_the_vertical_axis() -> void:
	var right := Vector2.RIGHT
	# The owner's 1-degree rule: the angle between the heading and the vertical axis (server y) below 1 degree keeps the facing.
	for up in [false, true]:
		var sy := -1.0 if up else 1.0
		for deg in [0.0, 0.5, 0.99]:
			var a := deg_to_rad(deg)
			assert_true(WorldSpace.facing_left(Vector2(sin(a), sy * cos(a)), right, true), "%s deg right of vertical keeps left" % deg)
			assert_false(WorldSpace.facing_left(Vector2(-sin(a), sy * cos(a)), right, false), "%s deg left of vertical keeps right" % deg)
		var b := deg_to_rad(1.5)
		assert_false(WorldSpace.facing_left(Vector2(sin(b), sy * cos(b)), right, true), "1.5 deg right of vertical switches to right")
		assert_true(WorldSpace.facing_left(Vector2(-sin(b), sy * cos(b)), right, false), "1.5 deg left of vertical switches to left")
	# 2 degrees was inside the old 0.05 threshold and now switches.
	assert_false(WorldSpace.facing_left(Vector2(sin(deg_to_rad(2.0)), cos(deg_to_rad(2.0))), right, true))


# --- facing_sector: which of the 8 screen sectors a heading faces under the camera -----------------------------------------

## The server heading that reads as screen angle `deg` for the real camera (0 = toward the viewer, 90 = screen right, 180 = away).
func _heading(deg: float) -> Vector2:
	return Vector2(sin(deg_to_rad(deg)), cos(deg_to_rad(deg)))


func test_the_eight_sectors_of_the_real_camera() -> void:
	var right := _turned_right(0.0)
	# Server +y is toward the viewer, +x is screen right. Counter-clockwise on screen from the viewer.
	var table := [
		[Vector2(0, 1), 0, "S: toward the viewer"],
		[Vector2(1, 1), 1, "SE: screen down-right"],
		[Vector2(1, 0), 2, "E: screen right"],
		[Vector2(1, -1), 3, "NE: screen up-right"],
		[Vector2(0, -1), 4, "N: away"],
		[Vector2(-1, -1), 5, "NW"],
		[Vector2(-1, 0), 6, "W: screen left"],
		[Vector2(-1, 1), 7, "SW"],
	]
	for row in table:
		assert_eq(WorldSpace.facing_sector(row[0], right), row[1], row[2])
	assert_eq(WorldSpace.facing_sector(Vector2(0, 100), right), 0, "the length of the heading does not matter")


func test_the_sector_sweeps_with_a_turned_camera() -> void:
	# The pure function takes any ground-right vector. Heading server +x: its screen angle is 90 - turn, so the sector steps down by one
	# every 45 degrees of turn (E at 0, SE at 45, S at 90, SW at 135, W at 180, ...). Away from the sector boundaries (22.5 + 45 k).
	for step in 72:
		var turn := step * 5.0
		if absf(fposmod(turn + 22.5, 45.0)) < 1.0:
			continue
		var expected := posmod(roundi((90.0 - turn) / 45.0), 8)
		assert_eq(WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(turn)), expected, "turn %s" % turn)
	assert_eq(WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(45.0)), 1, "turn 45: east is screen-down-right, SE")
	assert_eq(WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(90.0)), 0, "turn 90: east points at the viewer")
	assert_eq(WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(180.0)), 6, "turn 180: east is screen-left")


func test_the_sector_follows_the_real_camera_rig_not_just_the_pose_maths() -> void:
	var viewport := SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	var rig: CameraRig = (load("res://src/world/camera_rig.tscn") as PackedScene).instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	rig.follow(Vector2(700, 300))
	var right := WorldSpace.right_on_ground(rig.camera.global_basis)
	assert_vec_almost(right, Vector2.RIGHT, 1e-5, "server +x is screen right")
	for deg in [0.0, 45.0, 90.0, 135.0, 180.0, -135.0, -90.0, -45.0]:
		assert_eq(WorldSpace.facing_sector(_heading(deg), right), posmod(roundi(deg / 45.0), 8), "screen angle %s" % deg)
	viewport.queue_free()


func test_a_slow_camera_sweep_changes_the_sector_exactly_eight_times_per_turn() -> void:
	var sector := WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(0.0))
	var seen: Array = [sector]
	var changes := 0
	for step in 721:
		var next := WorldSpace.facing_sector(Vector2.RIGHT, _turned_right(step * 0.5), sector)
		if next != sector:
			changes += 1
			assert_eq(next, posmod(sector - 1, 8), "the turn only ever steps the sector one way round, never back (step %d)" % step)
			sector = next
			seen.append(sector)
	assert_eq(changes, 8, "a full turn visits the 8 sectors once each: %s" % [seen])


func test_hysteresis_holds_the_sector_around_a_boundary() -> void:
	var right := Vector2.RIGHT
	# Boundary S/SE at 22.5 degrees; the hold is 6 degrees on either side.
	var sector := WorldSpace.facing_sector(_heading(10.0), right)
	assert_eq(sector, 0)
	for deg in [21.0, 24.0, 22.0, 27.0, 28.4]:
		assert_eq(WorldSpace.facing_sector(_heading(deg), right, 0), 0, "still S at %s (past the boundary, inside the hold)" % deg)
	assert_eq(WorldSpace.facing_sector(_heading(28.6), right, 0), 1, "past the hold: SE")
	# Once changed, +-3 degrees of jitter around where it changed produces no flicker either way.
	var now := WorldSpace.facing_sector(_heading(29.0), right, 0)
	assert_eq(now, 1)
	var flips := 0
	var current := now
	for deg in [26.0, 32.0, 27.0, 31.0, 29.0, 23.0, 35.0, 24.0]:
		var next := WorldSpace.facing_sector(_heading(deg), right, current)
		flips += 1 if next != current else 0
		current = next
	assert_eq(flips, 0, "jitter after a change stays on the new sector")
	assert_eq(current, 1)
	# Without a previous sector the nearest one is taken, no hold.
	assert_eq(WorldSpace.facing_sector(_heading(24.0), right), 1)


func test_a_zero_heading_keeps_the_previous_sector_or_faces_the_viewer() -> void:
	var right := Vector2.RIGHT
	assert_eq(WorldSpace.facing_sector(Vector2.ZERO, right), 0, "never moved: face the viewer")
	assert_eq(WorldSpace.facing_sector(Vector2.ZERO, right, -1), 0)
	assert_eq(WorldSpace.facing_sector(Vector2.ZERO, right, 5), 5)
	assert_eq(WorldSpace.facing_sector(Vector2(0.0001, 0.0), right, 3), 3, "a heading of nothing is no heading")


func test_an_out_of_range_previous_sector_is_ignored() -> void:
	assert_eq(WorldSpace.facing_sector(Vector2(1, 0), Vector2.RIGHT, 9), 2)
	assert_eq(WorldSpace.facing_sector(Vector2(1, 0), Vector2.RIGHT, -5), 2)


func test_the_number_of_sectors_can_be_changed() -> void:
	# Four sectors of 90 degrees: S, E, N, W.
	assert_eq(WorldSpace.facing_sector(Vector2(1, 0), Vector2.RIGHT, -1, 4), 1)
	assert_eq(WorldSpace.facing_sector(Vector2(0, -1), Vector2.RIGHT, -1, 4), 2)
	assert_eq(WorldSpace.facing_sector(Vector2(-1, 0), Vector2.RIGHT, -1, 4), 3)
	assert_eq(WorldSpace.facing_sector(Vector2(0, 1), Vector2.RIGHT, -1, 4), 0)


# --- ground_dir_from_screen: the stick's thumb direction on the ground ----------------------------------------------------

func test_ground_dir_screen_right_is_compass_zero() -> void:
	var basis := _down_basis()
	assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(1, 0)), Vector2(1, 0), 1e-4)
	assert_eq(StickMath.server_degrees(WorldSpace.ground_dir_from_screen(basis, Vector2(1, 0))), 0, "0 = +x, the server's east")
	assert_eq(StickMath.server_degrees(WorldSpace.ground_dir_from_screen(basis, Vector2(0, 1))), 90, "screen-down = +y = 90")
	assert_eq(StickMath.server_degrees(WorldSpace.ground_dir_from_screen(basis, Vector2(-1, 0))), 180)
	assert_eq(StickMath.server_degrees(WorldSpace.ground_dir_from_screen(basis, Vector2(0, -1))), 270)


func test_ground_dir_cardinals_follow_the_camera_basis() -> void:
	# The stick is handed the camera basis every frame: for any orientation of it the thumb points where the screen does.
	for turn in [0.0, 30.0, 90.0, -135.0, 180.0]:
		var basis := _turned_basis(turn)
		var right := WorldSpace.right_on_ground(basis)
		var forward := Vector2(basis.y.x, basis.y.z).normalized()
		assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(1, 0)), right, 1e-4, "right at turn %s" % turn)
		assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(-1, 0)), -right, 1e-4, "left at turn %s" % turn)
		assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(0, -1)), forward, 1e-4, "up on the screen at turn %s" % turn)
		assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(0, 1)), -forward, 1e-4, "down at turn %s" % turn)
	assert_vec_almost(WorldSpace.ground_dir_from_screen(_down_basis(), Vector2(0, -1)), Vector2(0, -1), 1e-5, "up on the stick walks north")
	assert_eq(StickMath.server_degrees(WorldSpace.ground_dir_from_screen(_turned_basis(90.0), Vector2(1, 0))), 270, "a quarter turn: screen-right is server -y")


func test_ground_dir_does_not_stretch_the_vertical_of_the_straight_down_view() -> void:
	# A thumb pushed up-right at 45 degrees walks at 45 degrees: nothing is foreshortened straight down.
	var d := WorldSpace.ground_dir_from_screen(_down_basis(), Vector2(1, -1))
	assert_vec_almost(d, Vector2(1, -1).normalized(), 1e-5)


func test_ground_dir_is_a_unit_vector_independent_of_the_push_strength() -> void:
	var basis := _turned_basis(40.0)
	var a := WorldSpace.ground_dir_from_screen(basis, Vector2(0.3, -0.2))
	var b := WorldSpace.ground_dir_from_screen(basis, Vector2(3.0, -2.0))
	assert_almost(a.length(), 1.0, 1e-5)
	assert_vec_almost(a, b, 1e-5)


func test_ground_dir_of_no_input_is_zero() -> void:
	assert_eq(WorldSpace.ground_dir_from_screen(_down_basis(), Vector2.ZERO), Vector2.ZERO)
	assert_eq(WorldSpace.ground_dir_from_screen(_down_basis(), Vector2(1e-6, -1e-6)), Vector2.ZERO)


# --- the strict top-down pose and the orthographic helpers ------------------------------------------------------------

func test_the_top_down_pose_hangs_straight_above_with_north_up() -> void:
	var pose := WorldSpace.top_down_pose(Vector2(500, 300), 3000.0)
	assert_vec_almost(pose.origin, Vector3(5.0, 30.0, 3.0), 1e-5, "straight above the focus")
	assert_vec_almost(pose.basis.x, Vector3(1, 0, 0), 1e-5, "server +x is screen right")
	assert_vec_almost(pose.basis.y, Vector3(0, 0, -1), 1e-5, "screen up is server -y")
	assert_vec_almost(pose.basis.z, Vector3(0, 1, 0), 1e-5, "looking straight down")
	assert_vec_almost(WorldSpace.right_on_ground(pose.basis), Vector2.RIGHT, 1e-5)


func test_the_facing_sectors_read_the_same_straight_down() -> void:
	var right := WorldSpace.right_on_ground(_down_basis())
	assert_eq(WorldSpace.facing_sector(Vector2(0, 1), right), 0, "toward screen-down faces the viewer")
	assert_eq(WorldSpace.facing_sector(Vector2(1, 0), right), 2, "east")
	assert_eq(WorldSpace.facing_sector(Vector2(0, -1), right), 4, "away")
	assert_true(WorldSpace.facing_left(Vector2(-1, 0), right, false))


func test_the_ortho_size_shows_the_reference_height_over_the_zoom() -> void:
	assert_almost(WorldSpace.ortho_size_units(900.0, 1.0, 16.0 / 9.0), 9.0, 1e-5, "900 px = 9 units at zoom 1")
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 16.0 / 9.0), 22.5, 1e-5, "2.5 times as much world at 0.4")
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.5, 16.0 / 9.0), 18.0, 1e-5)


func test_the_ortho_size_grows_for_a_narrow_window_and_not_for_a_wide_one() -> void:
	var base := WorldSpace.ortho_size_units(900.0, 0.4, 16.0 / 9.0)
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 4.0 / 3.0), base * (16.0 / 9.0) / (4.0 / 3.0), 1e-5, "4:3 is taller so the reference width fits")
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 21.0 / 9.0), base, 1e-5, "21:9 keeps the height and shows more width")
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 1.0), base * 16.0 / 9.0, 1e-5, "square")
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 0.0), base, 1e-5, "a degenerate aspect changes nothing")


func test_the_sort_offset_grows_with_the_feet_z() -> void:
	assert_almost(WorldSpace.sort_offset(0.0), 0.0, 0.0, "an origin at z 0 has no offset")
	var previous := WorldSpace.sort_offset(-30.0)
	for z in [-5.0, 0.12, 0.24, 1.0, 26.0]:
		var offset := WorldSpace.sort_offset(z)
		assert_true(offset > previous, "z %s sorts above the one before" % z)
		previous = offset
	assert_almost(WorldSpace.sort_offset(0.24) - WorldSpace.sort_offset(0.12), 12.0, 1e-4, "12 server px apart = 12 offset units")


# --- the player's zoom ---------------------------------------------------------------------------------

func test_user_zoom_limits_keep_the_resulting_zoom_inside_the_absolute_range() -> void:
	var limits := WorldSpace.user_zoom_limits(0.4)
	assert_almost(0.4 * limits.x, WorldSpace.ZOOM_MIN, 1e-6, "the far end")
	assert_almost(0.4 * limits.y, WorldSpace.ZOOM_MAX, 1e-6, "the near end")
	assert_true(limits.x < 1.0 and limits.y > 1.0, "the look's own zoom lies between")
	var odd := WorldSpace.user_zoom_limits(2.0)   # a look outside the range still allows its own zoom
	assert_almost(odd.y, 1.0, 1e-9)
	assert_true(odd.x <= 1.0)


func test_zoom_steps_multiply_clamp_and_undo_each_other() -> void:
	assert_almost(WorldSpace.zoom_after_steps(1.0, 1.0, 0.4), WorldSpace.ZOOM_STEP, 1e-6, "one notch in")
	assert_almost(WorldSpace.zoom_after_steps(1.0, -1.0, 0.4), 1.0 / WorldSpace.ZOOM_STEP, 1e-6, "one notch out")
	assert_almost(WorldSpace.zoom_after_steps(WorldSpace.zoom_after_steps(1.0, 3.0, 0.4), -3.0, 0.4), 1.0, 1e-6, "in and out cancel")
	assert_almost(WorldSpace.zoom_after_steps(1.0, 0.5, 0.4), sqrt(WorldSpace.ZOOM_STEP), 1e-6, "a half notch of a smooth wheel")
	assert_almost(WorldSpace.zoom_after_steps(1.0, 100.0, 0.4), WorldSpace.ZOOM_MAX / 0.4, 1e-6, "closest is ZOOM_MAX (2.0: sprites magnified twice)")
	assert_almost(WorldSpace.zoom_after_steps(1.0, -100.0, 0.4), 0.18 / 0.4, 1e-6, "farthest is zoom 0.18")


func test_the_zoom_glide_converges_monotonically_and_lands_exactly() -> void:
	var z := 1.0
	var previous := z
	for i in 120:
		z = WorldSpace.smooth_zoom(z, 2.0, 1.0 / 60.0)
		assert_true(z >= previous and z <= 2.0, "never overshoots")
		previous = z
	assert_eq(z, 2.0, "snapped onto the target within two seconds")
	assert_true(WorldSpace.smooth_zoom(1.0, 2.0, 1.0 / 60.0) < 1.5, "one frame is not a jump")
	assert_almost(WorldSpace.smooth_zoom(1.0, 0.5, 1.0 / 60.0), 1.0 / WorldSpace.smooth_zoom(1.0, 2.0, 1.0 / 60.0), 1e-9, "out mirrors in")


func test_the_phone_layout_shows_the_viewport_height_at_the_desktop_scale() -> void:
	# Desktop: a narrow window grows the visible height so the reference width fits. Phone: the real viewport height is the view, no growth.
	var narrow := 560.0 / 1200.0
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, narrow, true), WorldSpace.units(900.0 / 0.4) * (16.0 / 9.0) / narrow, 1e-4, "fit: as before")
	assert_almost(WorldSpace.ortho_size_units(1200.0, 0.4, narrow, false), WorldSpace.units(1200.0 / 0.4), 1e-4, "phone: 1200 viewport px at zoom 0.4 = 3000 world px of height")
	# A world px is `zoom` viewport px whatever the shape: 1200 viewport px over (1200 / zoom) world px.
	assert_almost(1200.0 / (WorldSpace.ortho_size_units(1200.0, 0.4, narrow, false) / WorldSpace.SCALE), 0.4, 1e-6)
	assert_almost(WorldSpace.ortho_size_units(900.0, 0.4, 16.0 / 9.0, false), WorldSpace.ortho_size_units(900.0, 0.4, 16.0 / 9.0, true), 1e-9, "at 16:9 the two agree")


func test_the_nearest_zoom_is_higher_on_a_phone() -> void:
	assert_almost(WorldSpace.user_zoom_limits(0.4).y * 0.4, WorldSpace.ZOOM_MAX, 1e-6)
	assert_almost(WorldSpace.user_zoom_limits(0.4, WorldSpace.ZOOM_MAX_PHONE).y * 0.4, WorldSpace.ZOOM_MAX_PHONE, 1e-6)
	assert_almost(WorldSpace.zoom_after_steps(1.0, 100.0, 0.4, WorldSpace.ZOOM_MAX_PHONE), WorldSpace.ZOOM_MAX_PHONE / 0.4, 1e-6)
	assert_almost(WorldSpace.zoom_after_steps(1.0, -100.0, 0.4, WorldSpace.ZOOM_MAX_PHONE), WorldSpace.ZOOM_MIN / 0.4, 1e-6, "the far end is the same")


func test_the_zoom_glide_does_not_depend_on_the_frame_rate() -> void:
	var one := WorldSpace.smooth_zoom(1.0, 2.0, 0.1)
	var two := WorldSpace.smooth_zoom(WorldSpace.smooth_zoom(1.0, 2.0, 0.05), 2.0, 0.05)
	assert_almost(one, two, 1e-6)
	assert_eq(WorldSpace.smooth_zoom(1.0, 2.0, 10.0), 2.0, "a long frame arrives")
	assert_almost(WorldSpace.smooth_zoom(1.0, 2.0, 0.0), 1.0, 1e-9, "no time, no move")
