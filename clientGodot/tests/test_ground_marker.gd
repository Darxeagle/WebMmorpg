extends TestCase
## GroundMarker: the one flat-circle-on-the-ground prefab (AoE, aim reticle, move marker, flashes, selection rings).

var holder: Node3D
var marker: GroundMarker


func before_each() -> void:
	holder = Node3D.new()
	root.add_child(holder)
	marker = load("res://src/world/ground_marker.tscn").instantiate()
	holder.add_child(marker)


func after_each() -> void:
	holder.queue_free()
	await root.get_tree().process_frame


func test_a_new_marker_is_hidden() -> void:
	assert_false(marker.visible)
	assert_eq(marker.shown(), {})


func test_show_circle_places_the_marker_on_the_ground_under_the_server_point() -> void:
	marker.show_circle(Vector2(500, 300), 80.0, Color(1, 0, 0, 0.2), Color.RED)
	assert_true(marker.visible)
	assert_vec_almost(marker.position, WorldSpace.to_3d(Vector2(500, 300)), 1e-5)
	assert_almost(marker.position.y, 0.0, 1e-6, "lies on the ground plane")
	var shown := marker.shown()
	assert_vec_almost(shown["center"], Vector2(500, 300), 0.01)
	assert_almost(shown["radius"], 80.0)
	assert_eq(shown["dashes"], 0)


func test_the_quad_is_big_enough_for_the_ring_and_its_antialiasing() -> void:
	marker.show_circle(Vector2.ZERO, 50.0, Color.TRANSPARENT, Color.WHITE, 2.0)
	var width_px := marker.scale.x / WorldSpace.SCALE
	assert_true(width_px >= 2.0 * (50.0 + 2.0), "covers the stroke")
	assert_almost(marker.scale.x, marker.scale.z, 1e-6, "square on the ground")


func test_dashes_are_passed_to_the_shader() -> void:
	marker.show_circle(Vector2.ZERO, 80.0, Color.TRANSPARENT, Color.CYAN, 2.0, 55)
	assert_eq(marker.shown()["dashes"], 55)


func test_hide_marker_hides_it() -> void:
	marker.show_circle(Vector2.ZERO, 10.0, Color.WHITE, Color.WHITE)
	marker.hide_marker()
	assert_false(marker.visible)
	assert_eq(marker.shown(), {})


func test_each_marker_has_its_own_material_and_the_requested_draw_tier() -> void:
	var other: GroundMarker = load("res://src/world/ground_marker.tscn").instantiate()
	other.render_band = RenderBands.FLASH
	holder.add_child(other)
	assert_ne(marker.material_override, other.material_override)
	assert_eq((marker.material_override as ShaderMaterial).render_priority, RenderBands.GROUND_MARKER)
	assert_eq((other.material_override as ShaderMaterial).render_priority, RenderBands.FLASH)
	marker.show_circle(Vector2.ZERO, 10.0, Color.WHITE, Color.WHITE)
	other.show_circle(Vector2.ZERO, 99.0, Color.WHITE, Color.WHITE)
	assert_almost(marker.shown()["radius"], 10.0, 1e-3, "no shared per-marker state")
