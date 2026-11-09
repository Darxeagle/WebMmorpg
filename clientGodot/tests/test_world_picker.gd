extends TestCase
## Screen point -> what the player clicked: the nearest billboard under the cursor and the ground point under it.
## Uses a real CameraRig in a SubViewport and stand-in views that only carry the picking contract
## (ground_position() + pick_rect_px()).

const FOCUS := Vector2(1000, 1000)

var viewport: SubViewport
var rig: CameraRig
var views: Dictionary
var picker: WorldPicker


class FakeView:
	extends Node3D
	var pos := Vector2.ZERO
	var rect := Rect2(-15, 0, 30, 72)   # foot-relative, y up: a 30x72 sprite

	func ground_position() -> Vector2:
		return pos

	func pick_rect_px() -> Rect2:
		return rect


func before_each() -> void:
	viewport = SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	rig = load("res://src/world/camera_rig.tscn").instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	rig.follow(FOCUS)
	views = {}
	picker = WorldPicker.new(rig.camera, views)


func after_each() -> void:
	viewport.queue_free()
	await root.get_tree().process_frame


func _add(kind: StringName, id: int, pos: Vector2, rect: Rect2 = Rect2(-15, 0, 30, 72)) -> FakeView:
	var v := FakeView.new()
	v.pos = pos
	v.rect = rect
	viewport.add_child(v)
	(views.get_or_add(kind, {}) as Dictionary)[id] = v
	return v


## Screen point of a point `height_px` up a billboard standing at `pos`, along the view-up axis (where its pixels are).
func _body_point(pos: Vector2, height_px: float) -> Vector2:
	var frame := WorldSpace.billboard_frame(rig.camera.global_basis)
	return rig.camera.unproject_position(WorldSpace.billboard_point(pos, frame, height_px))


func test_clicking_a_body_picks_that_entity_and_still_reports_the_ground() -> void:
	_add(WorldModel.KIND_NPC, -3, FOCUS)
	var pick := picker.pick(_body_point(FOCUS, 50.0))
	assert_eq(pick.kind, WorldModel.KIND_NPC)
	assert_eq(pick.id, -3)
	assert_not_null(pick.ground, "the ground behind the body is still known")
	assert_eq(pick.hit(), {"kind": WorldModel.KIND_NPC, "id": -3})


func test_clicking_empty_ground_picks_nothing() -> void:
	_add(WorldModel.KIND_NPC, -3, FOCUS)
	var pick := picker.pick(rig.camera.unproject_position(WorldSpace.to_3d(FOCUS + Vector2(400, 0))))
	assert_false(pick.has_hit())
	assert_eq(pick.hit(), {})
	assert_vec_almost(pick.ground, FOCUS + Vector2(400, 0), 1.0)


func test_the_head_is_clickable_but_far_above_it_is_not() -> void:
	_add(WorldModel.KIND_NPC, -3, FOCUS)
	assert_true(picker.pick(_body_point(FOCUS, 70.0)).has_hit(), "the very top of the sprite")
	assert_true(picker.pick(_body_point(FOCUS, 72.0 + 20.0)).has_hit(), "inside the click padding (10 screen px = 25 world px at zoom 0.4)")
	assert_false(picker.pick(_body_point(FOCUS, 72.0 + 60.0)).has_hit(), "well above the head")


func test_equal_feet_fall_back_to_the_legacy_kind_order() -> void:
	_add(WorldModel.KIND_NODE, 5, FOCUS)
	_add(WorldModel.KIND_ITEM, 9, FOCUS)
	_add(WorldModel.KIND_PLAYER, 42, FOCUS)
	_add(WorldModel.KIND_NPC, -1, FOCUS)
	assert_eq(picker.pick(_body_point(FOCUS, 30.0)).kind, WorldModel.KIND_NPC)
	views[WorldModel.KIND_NPC].clear()
	assert_eq(picker.pick(_body_point(FOCUS, 30.0)).kind, WorldModel.KIND_PLAYER)
	views[WorldModel.KIND_PLAYER].clear()
	assert_eq(picker.pick(_body_point(FOCUS, 30.0)).kind, WorldModel.KIND_ITEM)
	views[WorldModel.KIND_ITEM].clear()
	assert_eq(picker.pick(_body_point(FOCUS, 30.0)).kind, WorldModel.KIND_NODE)


func test_tiny_things_get_a_minimum_click_size() -> void:
	_add(WorldModel.KIND_ITEM, 9, FOCUS, Rect2(-6, 0, 12, 12))
	assert_true(picker.pick(_body_point(FOCUS + Vector2(0, 0), 6.0 + 14.0)).has_hit(), "a little above a 12 px crate")
	var frame := WorldSpace.billboard_frame(rig.camera.global_basis)
	assert_true(picker.pick(rig.camera.unproject_position(WorldSpace.billboard_point(FOCUS, frame, 6.0, 14.0))).has_hit(), "a little to the side")
	assert_false(picker.pick(_body_point(FOCUS + Vector2(0, 0), 6.0 + 60.0)).has_hit())


func test_hidden_and_dying_views_cannot_be_picked() -> void:
	var v := _add(WorldModel.KIND_NPC, -1, FOCUS)
	var point := _body_point(FOCUS, 30.0)
	v.visible = false
	assert_false(picker.pick(point).has_hit(), "hidden")
	v.visible = true
	assert_true(picker.pick(point).has_hit())
	v.queue_free()
	assert_false(picker.pick(point).has_hit(), "queued for deletion")


func test_a_view_without_the_picking_contract_is_skipped() -> void:
	var plain := Node3D.new()
	viewport.add_child(plain)
	(views.get_or_add(WorldModel.KIND_NPC, {}) as Dictionary)[-1] = plain
	assert_false(picker.pick(Vector2(800, 450)).has_hit())


func test_the_stick_direction_is_where_the_thumb_visibly_points() -> void:
	# Walk a step along the direction the stick yields and project it back to the screen: it lands along the thumb.
	var origin := rig.camera.unproject_position(WorldSpace.to_3d(FOCUS))
	for push in [Vector2(1, 0), Vector2(0, -1), Vector2(0, 1), Vector2(1, -1).normalized(), Vector2(-1, 0.5).normalized()]:
		var d := WorldSpace.ground_dir_from_screen(rig.camera.global_basis, push)
		var seen := (rig.camera.unproject_position(WorldSpace.to_3d(FOCUS + d * 100.0)) - origin).normalized()
		assert_true(rad_to_deg(absf(seen.angle_to(push))) < 0.1, "push %s: seen at %s" % [push, seen])


# --- 2D draw order, pads in screen px -----------------------------------------------------------

## Screen point of the world point `p` (the ground under it, straight down).
func _at(p: Vector2) -> Vector2:
	return rig.camera.unproject_position(WorldSpace.to_3d(p))


func test_the_sprite_standing_lower_on_the_screen_wins_whatever_the_kind_or_the_spawn_order() -> void:
	# An NPC and a player overlap; the player's feet are 20 px lower, so the player is drawn over the NPC and is the one clicked
	# (the kind order alone would give the NPC). The point is in both rects: the NPC's runs 72 px up from y 1000, the player's from y 1020.
	_add(WorldModel.KIND_NPC, -1, FOCUS)
	_add(WorldModel.KIND_PLAYER, 42, FOCUS + Vector2(0, 20))
	var over_both := FOCUS + Vector2(0, -10)
	assert_eq(picker.pick(_at(over_both)).hit(), {"kind": WorldModel.KIND_PLAYER, "id": 42})
	views.clear()
	_add(WorldModel.KIND_PLAYER, 42, FOCUS + Vector2(0, 20))
	_add(WorldModel.KIND_NPC, -1, FOCUS)
	assert_eq(picker.pick(_at(over_both)).hit(), {"kind": WorldModel.KIND_PLAYER, "id": 42}, "reversed registry order")


func test_the_upper_sprite_is_still_clicked_where_the_lower_one_does_not_reach() -> void:
	_add(WorldModel.KIND_NPC, -1, FOCUS)
	_add(WorldModel.KIND_NPC, -2, FOCUS + Vector2(0, 40))
	# Sprite -1 spans y 928..1000 (padded 10 screen px = 25 world px more), sprite -2 y 968..1040: the head of -1 is only -1's.
	assert_eq(picker.pick(_at(FOCUS + Vector2(0, -60))).id, -1, "the head of the upper sprite")
	assert_eq(picker.pick(_at(FOCUS + Vector2(0, -10))).id, -2, "where they overlap, the lower one is on top")
	assert_eq(picker.pick(_at(FOCUS + Vector2(0, 30))).id, -2, "the body of the lower sprite")


func test_the_click_pad_stays_about_ten_screen_px_whatever_the_zoom() -> void:
	var zoom := MapLook.PARCHMENT.zoom
	assert_almost(WorldSpace.px_per_screen_px(rig.camera), 1.0 / zoom, 1e-3)
	# A 12x12 crate: the padded click target is at least 32 screen px wide, i.e. it reaches 16 screen px (40 world px at zoom 0.4) to each side.
	_add(WorldModel.KIND_ITEM, 9, FOCUS, Rect2(-6, 0, 12, 12))
	var feet := _at(FOCUS)
	var up := Vector2(0, -6.0 * zoom)   # half the crate's height: level with its middle
	assert_true(picker.pick(feet + up + Vector2(11.0, 0)).has_hit(), "11 screen px to the side: inside the pad")
	assert_false(picker.pick(feet + up + Vector2(18.0, 0)).has_hit(), "18 screen px to the side: outside")
	assert_true(picker.pick(feet + up - Vector2(11.0, 0)).has_hit(), "11 screen px to the other side")
	# Unscaled the pad would be 10 WORLD px = 4 screen px and 11 px to the side would miss: the scaling is what holds this.
	assert_false(WorldPicker._padded(Rect2(-6, 0, 12, 12)).has_point(Vector2(11.0 / zoom, 6.0)), "(and the unscaled pad is smaller than that)")


func test_the_click_pad_follows_the_wheel_zoom() -> void:
	for zoom in [WorldSpace.ZOOM_MIN, 0.4, 1.0]:
		rig.set_user_zoom(zoom / MapLook.PARCHMENT.zoom, true)
		assert_almost(WorldSpace.px_per_screen_px(rig.camera), 1.0 / zoom, 1e-3, "zoom %s" % zoom)
		var crate := _add(WorldModel.KIND_ITEM, 9, FOCUS, Rect2(-6, 0, 12, 12))
		var feet := _at(FOCUS)
		var up := Vector2(0, -6.0 * zoom)
		assert_true(picker.pick(feet + up + Vector2(11.0, 0)).has_hit(), "11 screen px to the side is inside the pad at zoom %s" % zoom)
		assert_false(picker.pick(feet + up + Vector2(18.0, 0)).has_hit(), "18 screen px is outside at zoom %s" % zoom)
		crate.free()
		views[WorldModel.KIND_ITEM].clear()


func test_ground_points_round_trip_and_miss_nothing_far_from_the_focus() -> void:
	for p in [FOCUS, FOCUS + Vector2(1800, -900), FOCUS + Vector2(-1900, 1000)]:
		assert_vec_almost(picker.ground_at(_at(p)), p, 1.0, "straight down every ray lands where it was projected from")
		assert_vec_almost(picker.pick(_at(p)).ground, p, 1.0)


func test_the_pad_without_a_scale_is_ten_px_and_the_minimum_32() -> void:
	assert_eq(WorldPicker._padded(Rect2(-6, 0, 12, 12)), Rect2(-16, -10, 32, 32))
	assert_eq(WorldPicker._padded(Rect2(-15, 0, 30, 72)), Rect2(-25, -10, 50, 92))
	assert_eq(WorldPicker._padded(Rect2(-6, 0, 12, 12), 2.5), Rect2(-40, -34, 80, 80), "a screen px of 2.5 world px: the pad and the minimum grow with it")

