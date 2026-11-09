extends TestCase
## GroundZones (pure): the paint order of the ground colour zones (height, order, list position) and the merging of zones with an identical
## (colour, feather, edge, height, order) tuple into one polygon with holes; plus what GroundMeshBuilder does with the groups.

const MEADOW := Color("#6f8a51")
const ROCK := Color("#7a766e")

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


func _zone(ring: PackedVector2Array, color: Color, extra: Dictionary = {}) -> Dictionary:
	var zone := {"points": ring, "color": color}
	zone.merge(extra)
	return zone


func _area_of(group: Dictionary) -> float:
	var total := 0.0
	for part: Dictionary in group["parts"]:
		total += PolygonFill.area(part["outer"])
		for hole: PackedVector2Array in part["holes"]:
			total -= PolygonFill.area(hole)
	return total


# --- order --------------------------------------------------------------------------------------------------------

func test_zones_sort_by_height_then_order_then_position() -> void:
	var zones := [
		_zone(MapFixtures.square(0, 0, 50), Color("#111111"), {"height": 300.0}),
		_zone(MapFixtures.square(100, 0, 50), Color("#222222")),
		_zone(MapFixtures.square(200, 0, 50), Color("#333333"), {"height": -100.0}),
		_zone(MapFixtures.square(300, 0, 50), Color("#444444"), {"order": 2.0}),
		_zone(MapFixtures.square(400, 0, 50), Color("#555555"), {"order": 1.0}),
		_zone(MapFixtures.square(500, 0, 50), Color("#666666")),
	]
	var order: Array = []
	for group: Dictionary in GroundZones.arrange(zones)["groups"]:
		order.append(group["first"])
	assert_eq(order, [2, 1, 5, 4, 3, 0], "sunk first, then the height-0 zones by order (0, 0, 1, 2) and position, then the raised one")


func test_no_height_and_no_order_keeps_the_list_order() -> void:
	var zones := []
	for i in 6:
		zones.append(_zone(MapFixtures.square(i * 100, 0, 50), Color.from_hsv(i / 6.0, 0.5, 0.5)))
	var order: Array = []
	for group: Dictionary in GroundZones.arrange(zones)["groups"]:
		order.append(group["first"])
	assert_eq(order, [0, 1, 2, 3, 4, 5])


func test_height_and_order_are_clamped_and_default_to_zero() -> void:
	assert_eq(GroundZones.height_of({}), 0.0)
	assert_eq(GroundZones.height_of({"height": 99999.0}), GroundZones.HEIGHT_MAX)
	assert_eq(GroundZones.order_of({"order": -99999.0}), -GroundZones.ORDER_MAX)
	assert_eq(GroundZones.order_of({"order": 2.0}), 2)
	assert_false(GroundZones.has_relief([_zone(MapFixtures.square(0, 0, 10), MEADOW, {"order": 3.0})]), "order alone is no relief")
	assert_true(GroundZones.has_relief([_zone(MapFixtures.square(0, 0, 10), MEADOW, {"height": -1.0})]))


# --- merging ------------------------------------------------------------------------------------------------------

func test_identical_overlapping_zones_become_one_polygon_at_the_first_position() -> void:
	var zones := [
		_zone(MapFixtures.square(0, 0, 100), MEADOW),
		_zone(MapFixtures.square(500, 0, 50), ROCK),
		_zone(MapFixtures.square(60, 60, 100), MEADOW),
	]
	var arranged := GroundZones.arrange(zones)
	var groups: Array = arranged["groups"]
	assert_eq(groups.size(), 2)
	assert_eq(arranged["merged"], 1)
	assert_eq(groups[0]["zones"], [0, 2], "the meadow zones are one group, drawn where the first one was")
	assert_eq((groups[0]["parts"] as Array).size(), 1)
	assert_almost(_area_of(groups[0]), 10000.0 + 10000.0 - 40.0 * 40.0, 1.0, "the union's area")
	assert_eq(groups[1]["zones"], [1])


func test_a_different_feather_edge_height_or_order_does_not_merge() -> void:
	var base := MapFixtures.square(0, 0, 100)
	var other := MapFixtures.square(50, 0, 100)
	var style := {"feather": 96.0, "edge": 0.38}
	for diff: Dictionary in [{"feather": 10.0}, {"edge": 0.9}, {"height": 100.0}, {"order": 1.0}]:
		var second := style.duplicate()
		second.merge(diff, true)
		var groups: Array = GroundZones.arrange([_zone(base, MEADOW, style), _zone(other, MEADOW, second)])["groups"]
		assert_eq(groups.size(), 2, "differs in %s" % str(diff))
	assert_eq((GroundZones.arrange([_zone(base, MEADOW), _zone(other, Color("#6f8a52"))])["groups"] as Array).size(), 2, "one colour byte apart is another colour")


func test_the_resolved_style_decides_not_the_spelling() -> void:
	# The default of the meadow colour is feather 96 / edge 0.38: a zone that says so explicitly is the same style.
	var groups: Array = GroundZones.arrange([_zone(MapFixtures.square(0, 0, 100), MEADOW), _zone(MapFixtures.square(80, 0, 100), MEADOW, {"feather": 96.0, "edge": 0.38})])["groups"]
	assert_eq(groups.size(), 1)


func test_touching_zones_join_and_separate_ones_do_not() -> void:
	var groups: Array = GroundZones.arrange([
		_zone(MapFixtures.square(0, 0, 100), MEADOW), _zone(MapFixtures.square(100, 0, 100), MEADOW), _zone(MapFixtures.square(1000, 0, 100), MEADOW)])["groups"]
	assert_eq(groups.size(), 1)
	var parts: Array = groups[0]["parts"]
	assert_eq(parts.size(), 2, "the two touching squares are one piece, the far one another")
	var areas: Array = []
	for part: Dictionary in parts:
		areas.append(snappedf(PolygonFill.area(part["outer"]), 1.0))
	areas.sort()
	assert_eq(areas, [10000.0, 20000.0])


func test_a_ring_of_zones_keeps_the_hole_in_the_middle() -> void:
	# A frame of four overlapping bars round a 100 x 100 empty square.
	var bars := [_zone(PackedVector2Array([Vector2(0, 0), Vector2(300, 0), Vector2(300, 100), Vector2(0, 100)]), ROCK),
			_zone(PackedVector2Array([Vector2(200, 0), Vector2(300, 0), Vector2(300, 300), Vector2(200, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 200), Vector2(300, 200), Vector2(300, 300), Vector2(0, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 300), Vector2(0, 300)]), ROCK)]
	var arranged := GroundZones.arrange(bars)
	var group: Dictionary = (arranged["groups"] as Array)[0]
	assert_eq((arranged["groups"] as Array).size(), 1)
	assert_eq((group["parts"] as Array).size(), 1)
	assert_eq(((group["parts"] as Array)[0]["holes"] as Array).size(), 1, "one hole")
	assert_almost(_area_of(group), 300.0 * 300.0 - 100.0 * 100.0, 1.0)
	assert_eq(arranged["fallbacks"], 0)


func test_a_zone_inside_the_hole_stays_its_own_piece() -> void:
	var frame := [_zone(PackedVector2Array([Vector2(0, 0), Vector2(300, 0), Vector2(300, 100), Vector2(0, 100)]), ROCK),
			_zone(PackedVector2Array([Vector2(200, 0), Vector2(300, 0), Vector2(300, 300), Vector2(200, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 200), Vector2(300, 200), Vector2(300, 300), Vector2(0, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 300), Vector2(0, 300)]), ROCK),
			_zone(MapFixtures.square(130, 130, 40), ROCK)]
	var group: Dictionary = (GroundZones.arrange(frame)["groups"] as Array)[0]
	assert_eq((group["parts"] as Array).size(), 2, "the frame and the island in its hole")
	assert_almost(_area_of(group), 300.0 * 300.0 - 100.0 * 100.0 + 40.0 * 40.0, 1.0)


func test_a_bridge_closing_a_ring_late_still_unions_everything() -> void:
	# Three sides of a frame, then a zone that closes the fourth side: the hole appears with the last member.
	var zones := [_zone(PackedVector2Array([Vector2(0, 0), Vector2(300, 0), Vector2(300, 100), Vector2(0, 100)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 200), Vector2(300, 200), Vector2(300, 300), Vector2(0, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 300), Vector2(0, 300)]), ROCK),
			_zone(PackedVector2Array([Vector2(200, 0), Vector2(300, 0), Vector2(300, 300), Vector2(200, 300)]), ROCK)]
	var group: Dictionary = (GroundZones.arrange(zones)["groups"] as Array)[0]
	assert_eq(((group["parts"] as Array)[0]["holes"] as Array).size(), 1)
	assert_almost(_area_of(group), 300.0 * 300.0 - 100.0 * 100.0, 1.0)


func test_merge_false_only_sorts() -> void:
	var groups: Array = GroundZones.arrange([_zone(MapFixtures.square(0, 0, 100), MEADOW), _zone(MapFixtures.square(50, 0, 100), MEADOW)], false)["groups"]
	assert_eq(groups.size(), 2)


# --- the mesh -----------------------------------------------------------------------------------------------------

func test_the_mesh_draws_a_merged_zone_once_and_keeps_the_zone_order() -> void:
	var map := MapFixtures.ground_map([
		[MapFixtures.square(0, 0, 200), MEADOW],
		[MapFixtures.square(100, 0, 200), MEADOW],
		[MapFixtures.square(1000, 0, 100), ROCK, {"height": 400.0}],
		[MapFixtures.square(2000, 0, 100), Color("#3f849e"), {"height": -200.0}],
	])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var zones: Array = built["zones"]
	assert_eq(zones.size(), 3, "two meadow squares are one drawn zone")
	assert_eq(zones[0]["height"], -200.0, "the sunk zone is painted first")
	assert_eq(zones[1]["zones"], [0, 1])
	assert_eq(zones[2]["height"], 400.0)
	assert_eq(built["merged_zones"], 1)
	assert_true(built["relief"])
	assert_eq((zones[0]["rects"] as Array).size(), 1, "a record with a height carries the box of each piece for its shadow")
	assert_eq((zones[1]["rects"] as Array).size(), 0, "none without a height")


func test_a_map_without_height_has_no_relief() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 100), MEADOW], [MapFixtures.square(50, 0, 100), ROCK, {"order": 1.0}]])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	assert_false(built["relief"])


func test_a_ring_shaped_union_is_one_quad_and_its_hole_edges_are_in_the_list() -> void:
	var map := MapFixtures.ground_map([
		[PackedVector2Array([Vector2(0, 0), Vector2(300, 0), Vector2(300, 100), Vector2(0, 100)]), ROCK],
		[PackedVector2Array([Vector2(200, 0), Vector2(300, 0), Vector2(300, 300), Vector2(200, 300)]), ROCK],
		[PackedVector2Array([Vector2(0, 200), Vector2(300, 200), Vector2(300, 300), Vector2(0, 300)]), ROCK],
		[PackedVector2Array([Vector2(0, 0), Vector2(100, 0), Vector2(100, 300), Vector2(0, 300)]), ROCK],
	])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var zone: Dictionary = (built["zones"] as Array)[0]
	var indices: PackedInt32Array = built["indices"]
	var vertices: PackedVector3Array = built["vertices"]
	assert_eq(int(zone["index_count"]), 6, "one quad for the whole piece: the polygon, its hole and its cuts are never triangulated")
	# The hole ring is in the edge list, so the wash fades in from the hole's edge too.
	var edges: PackedFloat32Array = built["edges"]
	var span: Vector2 = (built["uv2s"] as PackedVector2Array)[0]
	var hole_edges := 0
	for e in range(int(span.x), int(span.x + span.y)):
		var mid := Vector2((edges[e * 4] + edges[e * 4 + 2]) / 2.0, (edges[e * 4 + 1] + edges[e * 4 + 3]) / 2.0)
		if mid.x >= 99.0 and mid.x <= 201.0 and mid.y >= 99.0 and mid.y <= 201.0:
			hole_edges += 1
	assert_true(hole_edges >= 4, "the four edges of the hole are in the list: %d" % hole_edges)


# --- the relief pieces of GroundView ----------------------------------------------------------------------------------

func _relief_map() -> MapModel:
	return MapFixtures.ground_map([
		[MapFixtures.square(0, 0, 3000), MEADOW],
		[MapFixtures.square(500, 500, 400), ROCK, {"height": 400.0}],
		[MapFixtures.square(1500, 500, 400), Color("#3f849e"), {"height": -200.0}],
	])


func _children_of(view: GroundView, type_name: String) -> Array:
	return view.get_children().filter(func(c: Node) -> bool: return c.get_class() == type_name)


func test_a_map_with_height_is_drawn_in_layers_and_shaded_once_per_chunk_and_a_plain_map_is_one_mesh() -> void:
	var view := MapFixtures.ground_view(root, _nodes)
	view.set_map(_relief_map())
	assert_eq(view.stats().get("relief", 0), 2, "a raised and a sunk piece")
	var ground := view.get_node("%GroundMesh") as MeshInstance3D
	assert_null(ground.mesh, "the ground is not one mesh any more")
	var meshes := _children_of(view, "MeshInstance3D").filter(func(m: MeshInstance3D) -> bool: return m != ground and m != view.get_node("%PaperMesh"))
	# the sunk water first (it is the lowest), the meadow, the rock, and AFTER them every shade quad (one per chunk of the map that has relief: the rock's and the water's)
	assert_eq(meshes.size(), 5)
	var offsets: Array = meshes.map(func(m: MeshInstance3D) -> float: return m.sorting_offset)
	assert_eq(offsets, [0.0, 1.0, 2.0, 3.0, 3.0], "painter's order, the shading last")
	var shaders: Array = meshes.map(func(m: MeshInstance3D) -> String: return ((m.material_override as ShaderMaterial).shader.resource_path as String).get_file())
	assert_eq(shaders, ["ground_parchment.gdshader", "ground_parchment.gdshader", "ground_parchment.gdshader", "ground_relief_shade.gdshader", "ground_relief_shade.gdshader"])
	var shade := meshes[3].material_override as ShaderMaterial
	assert_almost(float(shade.get_shader_parameter("reach_max")), 400.0 * ObjectZones.SHADOW_PX_PER_CM, 0.001, "the longest shadow of the map")
	assert_eq(shade.get_shader_parameter("height_range"), Vector2(-200.0, 600.0), "the encoded heights: from the lowest to the highest piece")
	assert_eq(_children_of(view, "SubViewport").size(), 6, "a soft, a hard and a ramp height texture per chunk")
	view.set_map(MapFixtures.ground_map([[MapFixtures.square(0, 0, 3000), MEADOW], [MapFixtures.square(500, 500, 400), ROCK, {"order": 2.0}]]))
	assert_false(view.stats().has("relief"), "order alone needs no shadow")
	assert_not_null(ground.mesh, "back to one mesh")
	assert_eq(_children_of(view, "SubViewport").size(), 0, "and the height textures are gone")


func _piece(height: float, rect: Rect2, feather: float = 0.0) -> Dictionary:
	return {"mesh": null, "height": height, "rects": [rect], "feather_px": feather, "wobble": 0.0, "outline": 0.0}


func test_the_shading_plan_covers_the_longest_shadow_and_the_haze() -> void:
	var plan := GroundShading.plan([_piece(1000.0, Rect2(1000, 1000, 800, 800)), _piece(-300.0, Rect2(9000, 9000, 100, 100))])
	assert_eq(plan["h_min"], -300.0)
	assert_eq(plan["h_range"], 1300.0)
	assert_almost(float(plan["reach_max"]), 1000.0 * ObjectZones.SHADOW_PX_PER_CM, 1e-6)
	assert_almost(float(plan["margin"]), ceilf(1000.0 * ObjectZones.SHADOW_PX_PER_CM + GroundShading.HAZE_REACH_PX + GroundShading.MARGIN_EXTRA_PX), 1e-6)
	var chunks: Array = plan["chunks"]
	assert_true(chunks.has(Vector2i(0, 0)) and chunks.has(Vector2i(1, 1)), "the shadow of the tall piece reaches over the chunk lines")
	assert_true(chunks.has(Vector2i(8, 8)), "the sunk piece's own chunk")
	for chunk: Vector2i in chunks:
		var area := GroundShading.texture_area(chunk, float(plan["margin"]))
		assert_true(area.encloses(GroundShading.chunk_rect(chunk).grow(float(plan["margin"]))), "a texture covers its chunk and the margin")
		assert_eq(fposmod(area.position.x, GroundShading.TEXEL_PX), 0.0, "on the texel grid")
		assert_eq(fposmod(area.size.x, GroundShading.TEXEL_PX), 0.0)
	assert_true(GroundShading.plan([])["empty"])
	assert_almost(GroundShading.encode(0.0, plan), 300.0 / 1300.0, 1e-6, "the ground level in the textures")
	assert_almost(GroundShading.encode(1000.0, plan), 1.0, 1e-6)


func test_the_flat_tier_draws_no_relief() -> void:
	var view := MapFixtures.ground_view(root, _nodes)
	view.set_quality(Config.GROUND_FLAT)
	view.set_map(_relief_map())
	assert_false(view.stats().has("relief"))
	assert_not_null((view.get_node("%GroundMesh") as MeshInstance3D).mesh)


func test_the_shadow_shader_mirrors_the_builders() -> void:
	var text := FileAccess.get_file_as_string("res://src/world/shaders/ground_relief_shade.gdshader")
	var light := RegEx.create_from_string("LIGHT_TO_SHADOW = vec2\\((-?[0-9.]+), (-?[0-9.]+)\\)").search(text)
	assert_vec_almost(Vector2(float(light.get_string(1)), float(light.get_string(2))), ObjectZones.SHADOW_DIR, 1e-4, "the one light of the look")
	var shadow := RegEx.create_from_string("uniform vec4 shadow = vec4\\(([0-9.]+), ([0-9.]+), ([0-9.]+), ([0-9.]+)\\)").search(text)
	var wall: Color = ObjectZones.SHADOW_COLOR
	assert_vec_almost(Vector4(float(shadow.get_string(1)), float(shadow.get_string(2)), float(shadow.get_string(3)), float(shadow.get_string(4))), Vector4(wall.r, wall.g, wall.b, wall.a), 1e-4, "the wall's shadow colour")


func test_the_ranges_match_the_tools() -> void:
	var text := FileAccess.get_file_as_string(Config.shared_dir.path_join("../tools/map-editor/src/model/MapModel.js")) if Config.shared_dir != "" else ""
	if text == "":
		return
	assert_true(text.contains("GROUND_HEIGHT_MAX = %d" % int(GroundZones.HEIGHT_MAX)), "tools and client agree on the height range")
	assert_true(text.contains("GROUND_ORDER_MAX = %d" % GroundZones.ORDER_MAX), "tools and client agree on the order range")


func test_neighbours_that_miss_each_other_by_a_pixel_still_merge() -> void:
	# The compile cuts a polygon with a hole into pieces along a line and rounds the cut: the two halves overlap or leave a gap of about a px.
	var gap := [_zone(MapFixtures.square(0, 0, 100), ROCK), _zone(PackedVector2Array([Vector2(101, 0), Vector2(201, 0), Vector2(201, 100), Vector2(101, 100)]), ROCK)]
	var overlap := [_zone(MapFixtures.square(0, 0, 100), ROCK), _zone(PackedVector2Array([Vector2(99, 0), Vector2(199, 0), Vector2(199, 100), Vector2(99, 100)]), ROCK)]
	for zones: Array in [gap, overlap]:
		var group: Dictionary = (GroundZones.arrange(zones)["groups"] as Array)[0]
		assert_eq((group["parts"] as Array).size(), 1, "one piece")
	var far: Dictionary = (GroundZones.arrange([_zone(MapFixtures.square(0, 0, 100), ROCK), _zone(MapFixtures.square(110, 0, 100), ROCK)])["groups"] as Array)[0]
	assert_eq((far["parts"] as Array).size(), 2, "a 10 px gap is a real gap")
	var merged: Dictionary = (GroundZones.arrange(gap)["groups"] as Array)[0]
	assert_almost(_area_of(merged), 201.0 * 100.0, 120.0, "the closing keeps the area")


func _dense_rect(x0: float, y0: float, x1: float, y1: float, wobble: float) -> PackedVector2Array:
	# A rectangle with 30 points a side; the points on the SHARED side x = 200 are exact, the others zigzag by `wobble` px (the teeth of a rim band).
	var ring := PackedVector2Array()
	for i in 30:
		ring.append(Vector2(lerpf(x0, x1, i / 30.0), y0 + (wobble if i % 2 == 1 and absf(x0 - 200.0) > 0.1 and absf(x1 - 200.0) > 0.1 else 0.0)))
	for i in 30:
		ring.append(Vector2(x1, lerpf(y0, y1, i / 30.0)))
	for i in 30:
		ring.append(Vector2(lerpf(x1, x0, i / 30.0), y1))
	for i in 30:
		ring.append(Vector2(x0, lerpf(y1, y0, i / 30.0)))
	return ring


func test_the_rim_relaxation_runs_after_the_union_so_cut_halves_stay_one_piece() -> void:
	# Two halves of one wash cut along x = 200, both with 100+ points: relaxed one by one their cut edge would no longer match.
	var zones := [_zone(_dense_rect(0, 0, 200, 300, 6.0), MEADOW), _zone(_dense_rect(200, 0, 400, 300, 6.0), MEADOW)]
	var flat := {"min_points": 100, "passes": 3, "limit": 2}
	var arranged := GroundZones.arrange(zones, true, flat)
	assert_eq(((arranged["groups"] as Array)[0]["parts"] as Array).size(), 1, "one piece")
	var plain := GroundZones.arrange(zones, true, {})
	var relaxed_area := _area_of((arranged["groups"] as Array)[0])
	var plain_area := _area_of((plain["groups"] as Array)[0])
	assert_true(relaxed_area <= plain_area and relaxed_area > plain_area * 0.9, "a union that is no longer dense is left alone: %s vs %s" % [relaxed_area, plain_area])
	assert_eq(((GroundZones.arrange(zones, true, {"min_points": 100, "passes": 3, "limit": 0})["groups"] as Array)[0]["parts"] as Array).size(), 1, "floors (index >= limit) are not relaxed")


func test_a_zone_with_relax_zero_is_not_relaxed_and_never_merges_with_a_relaxed_one() -> void:
	var relaxed_zone := _zone(_dense_rect(0, 0, 200, 300, 6.0), MEADOW)
	var plain_zone := _zone(_dense_rect(0, 0, 200, 300, 6.0), MEADOW, {"relax": 0.0})
	var flat := {"min_points": 100, "passes": 8, "limit": 2}
	assert_true(GroundZones.relax_off(plain_zone))
	assert_false(GroundZones.relax_off(relaxed_zone))
	var kept := GroundZones.arrange([plain_zone], true, flat)
	assert_eq(_area_of((kept["groups"] as Array)[0]), PolygonFill.area(plain_zone["points"]), "relax 0: the outline is exactly as authored")
	assert_eq((GroundZones.arrange([relaxed_zone, plain_zone], true, flat)["groups"] as Array).size(), 2, "relax 0 is its own group")


# --- wobble (the hand-drawn look of an outline, all optional parameters of a zone) ----------------------------------

func test_vertex_wobble_nudges_every_corner_deterministically_within_its_cap() -> void:
	var ring := MapFixtures.square(0, 0, 500)
	var moved := GroundZones.jittered(ring, 10.0)
	assert_eq(moved, GroundZones.jittered(ring, 10.0), "a hash of the position: the same every time")
	assert_ne(moved, ring)
	for i in ring.size():
		assert_true(moved[i].distance_to(ring[i]) <= 10.0 + 0.001, "never more than the amplitude")
	assert_eq(GroundZones.jittered(ring, 0.0), ring, "0 = none")
	var thin := MapFixtures.square(0, 0, 100)
	var wall := PackedVector2Array([Vector2(0, 0), Vector2(600, 0), Vector2(600, 30), Vector2(0, 30)])
	for i in wall.size():
		assert_true(GroundZones.jittered(wall, 30.0)[i].distance_to(wall[i]) <= GroundZones.VERTEX_WOBBLE_THICKNESS_SHARE * 30.0 + 0.001, "a 30 px wall moves by at most 17 % of its thickness")
	assert_true(thin.size() == 4)


func test_corners_that_coincide_move_together_so_neighbours_stay_joined() -> void:
	var a := MapFixtures.square(0, 0, 400)
	var b := MapFixtures.square(400, 0, 400)
	var ma := GroundZones.jittered(a, 12.0)
	var mb := GroundZones.jittered(b, 12.0)
	assert_eq(ma[1], mb[0], "the shared corner (400, 0) moves the same in both")
	assert_eq(ma[2], mb[3], "and (400, 400)")


func _circle(radius: float, count: int) -> PackedVector2Array:
	var ring := PackedVector2Array()
	for i in count:
		ring.append(Vector2(cos(TAU * i / count), sin(TAU * i / count)) * radius)
	return ring


func _max_neighbour_gap(ring: PackedVector2Array, moved: PackedVector2Array) -> float:
	var gap := 0.0
	for i in ring.size():
		var j := (i + 1) % ring.size()
		gap = maxf(gap, ((moved[i] - ring[i]) - (moved[j] - ring[j])).length())
	return gap


func test_crowded_corners_get_bigger_noise_blobs_so_a_curve_keeps_its_shape() -> void:
	var amp := 6.0
	var dense := _circle(100.0, 120)       # corners 5 px apart: every one has ~12 near ones, blobs of ~150 px
	var moved := GroundZones.jittered(dense, amp)
	assert_ne(moved, dense, "it still moves")
	var biggest := 0.0
	for i in dense.size():
		biggest = maxf(biggest, moved[i].distance_to(dense[i]))
	assert_true(biggest <= amp + 0.001, "never more than the amplitude")
	assert_true(_max_neighbour_gap(dense, moved) < 0.2 * amp, "neighbouring corners of a curve move almost alike: %s" % _max_neighbour_gap(dense, moved))
	var sparse := MapFixtures.square(0, 0, 500)       # corners far apart: each wanders on its own
	var sm := GroundZones.jittered(sparse, 10.0)
	var spread := 0.0
	for i in sparse.size():
		spread = maxf(spread, ((sm[i] - sparse[i]) - (sm[0] - sparse[0])).length())
	assert_true(spread > 1.0, "far apart corners are not nudged alike: %s" % spread)


func test_a_shared_corner_moves_the_same_when_the_corners_are_counted_in_one_index() -> void:
	var a := MapFixtures.square(0, 0, 400)
	var b := PackedVector2Array([Vector2(400, 0), Vector2(800, 0), Vector2(800, 400), Vector2(400, 400), Vector2(400, 15)])      # crowded round the shared corner (400, 0)
	var index := GroundZones.vertex_index([a, b])
	var ma := GroundZones.jittered(a, 12.0, index)
	var mb := GroundZones.jittered(b, 12.0, index)
	assert_eq(ma[1], mb[0], "the shared corner (400, 0) moves the same in both")
	assert_eq(ma[2], mb[3], "and (400, 400)")


func test_circle_primitives_become_tiles_and_never_merge_with_polygon_zones() -> void:
	var circles := PackedFloat32Array([100, 100, 30, 150, 110, 30, 900, 900, 20])
	var with_circles := {"points": MapFixtures.square(0, 0, 300), "color": MEADOW, "circles": circles}
	var polygon := {"points": MapFixtures.square(0, 0, 300), "color": MEADOW}       # the same tuple, no circles
	var more := {"points": MapFixtures.square(0, 0, 300), "color": MEADOW, "circles": PackedFloat32Array([400, 400, 25])}
	var groups: Array = GroundZones.arrange([with_circles, polygon, more])["groups"]
	assert_eq(groups.size(), 2, "the circle zones of one tuple make ONE group, the polygon zone another")
	var circle_group: Dictionary = groups[0] if groups[0].has("circles") else groups[1]
	assert_eq((circle_group["circles"] as PackedFloat32Array).size(), 12, "their circles are concatenated: 4 circles")
	var found := 0
	for tile: Dictionary in circle_group["parts"]:
		found += int((tile["circles"] as PackedFloat32Array).size() / 3.0)
	assert_true(found >= 4, "every circle is in at least one tile")
	assert_true((circle_group["parts"] as Array).size() >= 2, "far apart circles land in different tiles")


func test_the_wobble_fields_are_read_clamped_and_part_of_the_merge_key() -> void:
	assert_eq(GroundZones.wobble_of({}), 0.0)
	assert_eq(GroundZones.wobble_of({"wobble": 99.0}), GroundZones.WOBBLE_MAX)
	assert_eq(GroundZones.vertex_wobble_of({"vertexWobble": 99.0}), GroundZones.VERTEX_WOBBLE_MAX)
	assert_eq(GroundZones.outline_vary_of({}), GroundZones.OUTLINE_VARY_DEFAULT)
	assert_eq(GroundZones.outline_vary_of({"outlineVary": 3.0}), 1.0)
	var a := _zone(MapFixtures.square(0, 0, 100), ROCK, {"wobble": 2.0})
	var b := _zone(MapFixtures.square(50, 0, 100), ROCK, {"wobble": 4.0})
	assert_eq((GroundZones.arrange([a, b])["groups"] as Array).size(), 2, "different wobble: not one region")
	var c := _zone(MapFixtures.square(50, 0, 100), ROCK, {"wobble": 2.0})
	assert_eq((GroundZones.arrange([a, c])["groups"] as Array).size(), 1)


func test_the_mesh_packs_outline_wobble_and_variation() -> void:
	var packed := GroundMeshBuilder.pack_outline(3.5, 0.5)
	assert_eq(floori(packed) % 257, 56, "3.5 px outline in 1/16 px")
	assert_eq(floori(packed) / 257, 4, "variation 0.5 in eighths")
	assert_eq(packed, floorf(packed), "nothing else rides in the fraction")
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 400), ROCK, {"wobble": 3.0, "height": 200.0}]])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	assert_eq(floorf((built["uvs"] as PackedVector2Array)[0].x / 65536.0), 12.0, "3 px of wobble = 12 quarter px above the style code")
