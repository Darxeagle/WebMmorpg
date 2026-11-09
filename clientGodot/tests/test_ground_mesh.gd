extends TestCase
## GroundMeshBuilder (pure): the ground colour zones as ONE painter's-order triangle list on y = 0; plus GroundView, the node that
## turns it into its ground mesh.

const RED := Color("#aa2222")
const GREEN := Color("#22aa22")
const BLUE := Color("#2222aa")

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


# --- helpers ----------------------------------------------------------------------------------------------------

func _vertex(built: Dictionary, k: int) -> Vector3:
	return (built["vertices"] as PackedVector3Array)[(built["indices"] as PackedInt32Array)[k]]


## The engine's face normal of the triangle starting at index `t` (Godot: the front face is clockwise as seen).
func _normal(built: Dictionary, t: int) -> Vector3:
	return Plane(_vertex(built, t), _vertex(built, t + 1), _vertex(built, t + 2)).normal


## The triangle starting at index `t`, projected on the ground, in server px.
func _tri_px(built: Dictionary, t: int) -> PackedVector2Array:
	return PackedVector2Array([WorldSpace.to_world(_vertex(built, t)), WorldSpace.to_world(_vertex(built, t + 1)),
			WorldSpace.to_world(_vertex(built, t + 2))])


func _area_px(built: Dictionary, t: int) -> float:
	var tri := _tri_px(built, t)
	return absf((tri[1] - tri[0]).cross(tri[2] - tri[0])) / 2.0


## Ground-projected area (px^2) of the triangles in [first, first + count) (count -1 = to the end).
func _area(built: Dictionary, first: int = 0, count: int = -1) -> float:
	var end := (built["indices"] as PackedInt32Array).size() if count < 0 else first + count
	var total := 0.0
	for t in range(first, end, 3):
		total += _area_px(built, t)
	return total


## Start indices of the triangles facing up (or not).
func _triangles(built: Dictionary, facing_up: bool) -> Array[int]:
	var out: Array[int] = []
	for t in range(0, (built["indices"] as PackedInt32Array).size(), 3):
		if (_normal(built, t).dot(Vector3.UP) > 0.999) == facing_up:
			out.append(t)
	return out


# --- ground -----------------------------------------------------------------------------------------------------

func test_a_square_zone_is_two_triangles_covering_its_area() -> void:
	var built := GroundMeshBuilder.build_ground(MapFixtures.ground_map([[MapFixtures.square(0, 0, 100), RED]]))
	assert_eq((built["vertices"] as PackedVector3Array).size(), 4)
	assert_eq((built["indices"] as PackedInt32Array).size(), 6)
	assert_eq(built["triangle_count"], 2)
	assert_almost(_area(built), 10000.0, 0.5)
	assert_eq(built["skipped"], 0)


func test_zones_are_drawn_in_painters_order_each_in_its_own_colour() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 300), RED], [MapFixtures.square(50, 50, 100), GREEN], [MapFixtures.square(100, 100, 100), BLUE]])
	var built := GroundMeshBuilder.build_ground(map)
	var zones: Array = built["zones"]
	var colors: PackedColorArray = built["colors"]
	var indices: PackedInt32Array = built["indices"]
	assert_eq(zones.size(), 3)
	var next_first := 0
	for i in zones.size():
		var zone: Dictionary = zones[i]
		assert_eq(zone["zone"], i)
		assert_eq(zone["first_index"], next_first, "zone %d comes right after the previous one in the index buffer" % i)
		assert_eq(zone["color"], map.ground[i]["color"])
		var wrong_colour := 0
		for k in range(zone["first_index"], zone["first_index"] + zone["index_count"]):
			if colors[indices[k]] != map.ground[i]["color"]:
				wrong_colour += 1
		assert_eq(wrong_colour, 0, "every vertex of zone %d carries its colour" % i)
		assert_almost(_area(built, zone["first_index"], zone["index_count"]), PolygonFill.area(map.ground[i]["points"]), 0.5)
		next_first += int(zone["index_count"])
	assert_eq(next_first, indices.size(), "the ground list holds the zones and nothing else")


func test_a_reversed_zone_covers_the_same_area_and_still_faces_up() -> void:
	var l_shape := PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 50), Vector2(50, 50), Vector2(50, 100), Vector2(0, 100)])
	for points in [MapFixtures.square(0, 0, 100), l_shape]:
		var forward := GroundMeshBuilder.build_ground(MapFixtures.ground_map([[points, RED]]))
		var backward := GroundMeshBuilder.build_ground(MapFixtures.ground_map([[MapFixtures.reversed(points), RED]]))
		assert_almost(_area(backward), PolygonFill.area(points), 0.5)
		assert_almost(_area(forward), PolygonFill.area(points), 0.5)
		for built in [forward, backward]:
			assert_eq(_triangles(built, true).size(), int((built["indices"] as PackedInt32Array).size() / 3.0), "every ground triangle faces up")


func test_degenerate_zones_are_skipped_and_counted() -> void:
	var map := MapFixtures.ground_map([
		[PackedVector2Array([Vector2(0, 0), Vector2(50, 0), Vector2(100, 0)]), RED],   # collinear
		[PackedVector2Array([Vector2(0, 0), Vector2(50, 50)]), RED],                   # two points
		[PackedVector2Array(), RED],                                                   # empty
		[MapFixtures.square(0, 0, 10), GREEN],
	])
	var built := GroundMeshBuilder.build_ground(map)
	assert_eq(built["skipped"], 3)
	assert_eq((built["zones"] as Array).size(), 1)
	assert_eq(built["zones"][0]["zone"], 3)
	assert_almost(_area(built), 100.0, 0.01)


func test_ground_vertices_lie_on_the_ground_under_their_points() -> void:
	var points := MapFixtures.square(-250, 400, 120)
	var built := GroundMeshBuilder.build_ground(MapFixtures.ground_map([[points, RED]]))
	var vertices: PackedVector3Array = built["vertices"]
	for i in points.size():
		assert_vec_almost(vertices[i], WorldSpace.to_3d(points[i], 0.0), 1e-6)
		assert_eq(vertices[i].y, 0.0)
	var box: AABB = built["aabb"]
	assert_vec_almost(box.position, WorldSpace.to_3d(Vector2(-250, 400)), 1e-5)
	assert_vec_almost(box.size, WorldSpace.to_3d(Vector2(120, 120)), 1e-5)


func test_ground_colours_are_forced_opaque() -> void:
	var built := GroundMeshBuilder.build_ground(MapFixtures.ground_map([[MapFixtures.square(0, 0, 10), Color(1, 0, 0, 0.3)]]))
	for c in (built["colors"] as PackedColorArray):
		assert_eq(c, Color(1, 0, 0, 1))


func test_the_real_hearthfield_map_builds_a_sane_ground() -> void:
	var map := MapFixtures.real_map()
	if map == null:
		MapFixtures.skip_note(self, "map data")
		return
	var started := Time.get_ticks_usec()
	var ground := GroundMeshBuilder.build_ground(map)
	var elapsed_ms := (Time.get_ticks_usec() - started) / 1000.0
	print("        real map: %d ground triangles built in %.1f ms" % [ground["triangle_count"], elapsed_ms])

	var bounds := Rect2((map.ground[0]["points"] as PackedVector2Array)[0], Vector2.ZERO)
	for zone in map.ground:
		for p in zone["points"]:
			bounds = bounds.expand(p)
	bounds = bounds.grow(0.5)

	assert_eq(ground["skipped"], 0)
	assert_true((ground["zones"] as Array).size() <= map.ground_zones().size(), "every zone (ground, objects) is drawn, the identical ones as one group")
	assert_true(ground["triangle_count"] >= map.ground.size() and ground["triangle_count"] < 40000, "plausible ground triangle count")

	var vertices: PackedVector3Array = ground["vertices"]
	var indices: PackedInt32Array = ground["indices"]
	assert_eq(indices.size() % 3, 0)
	assert_eq((ground["colors"] as PackedColorArray).size(), vertices.size())
	var bad_index := 0
	for i in indices:
		if i < 0 or i >= vertices.size():
			bad_index += 1
	var bad_vertex := 0
	for v in vertices:
		if not v.is_finite() or not bounds.has_point(WorldSpace.to_world(v)) or v.y != 0.0:
			bad_vertex += 1
	assert_eq(bad_index, 0, "every index points at a vertex")
	assert_eq(bad_vertex, 0, "no NaN, every vertex inside the map, the ground is flat")


# --- GroundView -------------------------------------------------------------------------------------------------

func test_ground_view_builds_one_mesh_for_the_ground_and_clears_it() -> void:
	var view := MapFixtures.ground_view(root, _nodes)
	view.set_quality(Config.GROUND_FLAT)   # today's flat colour ground; the painted tiers are in test_ground_paint.gd
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 1000), RED], [MapFixtures.square(100, 100, 100), GREEN]])
	view.set_map(map)
	var ground := view.get_node("%GroundMesh") as MeshInstance3D
	assert_true(ground.mesh is ArrayMesh)
	assert_eq(ground.mesh.get_surface_count(), 1, "the whole ground is one surface")
	assert_eq(view.stats(), {"ground_triangles": 4, "skirt_triangles": 0, "skipped": 0})

	var ground_material := ground.material_override as ShaderMaterial
	assert_eq(ground_material.render_priority, RenderBands.GROUND, "the ground draws before every other blended tier")
	assert_true(ground_material.shader.resource_path.ends_with("ground_flat.gdshader"))
	var whole_map := AABB(Vector3.ZERO, WorldSpace.to_3d(Vector2(1000, 1000)))
	assert_true(ground.custom_aabb.encloses(whole_map), "the ground's culling box covers the map")

	view.set_map(null)
	assert_null(ground.mesh)
	assert_eq(view.stats()["ground_triangles"], 0)


func test_ground_view_leaves_out_a_degenerate_polygon_and_builds_the_rest() -> void:
	var view := MapFixtures.ground_view(root, _nodes)
	view.set_map(MapFixtures.ground_map([[PackedVector2Array([Vector2(0, 0), Vector2(5, 0), Vector2(10, 0)]), RED], [MapFixtures.square(0, 0, 10), GREEN]]))
	assert_eq(view.stats()["skipped"], 1)
	assert_eq(view.stats()["ground_triangles"], 2)
