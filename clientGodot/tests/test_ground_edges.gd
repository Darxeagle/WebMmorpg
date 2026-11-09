extends TestCase
## GroundMeshBuilder's painted-ground half (pure): the ground is only the FILL of every group in painter's order, plus the EDGE LIST the painted shaders measure the wash from
## (the signed distance field of the feather: the wash lies INSIDE the outline, alpha 0 on it, solid a feather in); and the ink factor of the watercolour look.
## The flat colour ground (not painted) is in test_ground_mesh.gd.

const RED := Color("#aa2222")
const BLUE := Color("#2222aa")
const GOLD := Color("#ccaa33")
const RED2 := Color("#a52222")
const RED3 := Color("#aa2825")
const RED4 := Color("#a02a22")
## An explicit style, so the numbers below do not depend on the default of a colour (GroundStyle.defaults): feather 64 px, edge strength 0.5.
const STYLE := {"feather": 64.0, "edge": 0.5}


## The vertex colour of the first vertex of drawn zone `entry`.
func _fill_color(built: Dictionary, entry: Dictionary) -> Color:
	return (built["colors"] as PackedColorArray)[(built["indices"] as PackedInt32Array)[entry["first_index"]]]


## The CPU twin of the shader's ground_depth: the distance from `p` to the nearest edge of the span (first, count) of `edges`.
func _depth(edges: PackedFloat32Array, span: Vector2, p: Vector2) -> float:
	var best := INF
	for e in range(int(span.x), int(span.x + span.y)):
		var a := Vector2(edges[e * 4], edges[e * 4 + 1])
		var b := Vector2(edges[e * 4 + 2], edges[e * 4 + 3])
		best = minf(best, p.distance_to(Geometry2D.get_closest_point_to_segment(p, a, b)))
	return best


# --- build_ground, painted ----------------------------------------------------------------------------------------

func test_the_painted_ground_is_one_quad_a_piece_and_an_edge_list() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 400), RED, STYLE], [MapFixtures.square(1000, 0, 100), BLUE, STYLE]])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var vertices: PackedVector3Array = built["vertices"]
	assert_eq(built["triangle_count"], 4, "two squares, two triangles each: no skirt")
	for v in vertices:
		var p := WorldSpace.to_world(v)
		assert_true(Rect2(0, 0, 400, 400).grow(40.0).has_point(p) or Rect2(1000, 0, 100, 100).grow(40.0).has_point(p), "only the quads: the boxes grown by half the feather and the margin")
	assert_eq((built["edges"] as PackedFloat32Array).size(), 8 * 4, "four edges a square")
	assert_eq((built["uv2s"] as PackedVector2Array).size(), vertices.size(), "one span a vertex")
	var zones: Array = built["zones"]
	assert_eq(zones.size(), 2)
	var code := GroundStyle.code(64.0, 0.5)
	for zone in zones:
		assert_eq(zone["style_code"], code)
		assert_eq(zone["feather_px"], 64.0, "the feather is the zone's own: no cap by its width")
		assert_eq(zone["index_count"], 6)


func test_a_flat_ground_has_no_edge_list() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 400), RED, STYLE]])
	var built := GroundMeshBuilder.build_ground(map, {})
	assert_true((built["edges"] as PackedFloat32Array).is_empty())
	assert_true((built["uv2s"] as PackedVector2Array).is_empty())


func test_every_vertex_of_a_piece_carries_its_span_and_the_depth_is_the_distance_to_its_own_outline() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 400), RED, STYLE], [MapFixtures.square(1000, 0, 100), BLUE, STYLE]])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var edges: PackedFloat32Array = built["edges"]
	var uv2s: PackedVector2Array = built["uv2s"]
	var vertices: PackedVector3Array = built["vertices"]
	var zones: Array = built["zones"]
	for k in vertices.size():
		var p := WorldSpace.to_world(vertices[k])
		assert_eq(uv2s[k].y, 4.0, "four edges")
		assert_true(_depth(edges, uv2s[k], p) <= 60.0, "a corner of the quad lies within half a feather and the margin of its box")

	# A point 50 px inside the big square is 50 px from its outline, and the small square's span knows nothing of it.
	var big_span := uv2s[(built["indices"] as PackedInt32Array)[zones[0]["first_index"]]]
	assert_almost(_depth(edges, big_span, Vector2(50, 200)), 50.0, 0.01)
	assert_almost(_depth(edges, big_span, Vector2(200, 200)), 200.0, 0.01)
	var small_span := uv2s[(built["indices"] as PackedInt32Array)[zones[1]["first_index"]]]
	assert_almost(_depth(edges, small_span, Vector2(1050, 50)), 50.0, 0.01)


func test_a_ring_with_a_hole_measures_the_distance_to_both_outlines() -> void:
	var bars := []
	for r in [Rect2(0, 0, 300, 100), Rect2(200, 0, 100, 300), Rect2(0, 200, 300, 100), Rect2(0, 0, 100, 300)]:
		bars.append([PackedVector2Array([r.position, Vector2(r.end.x, r.position.y), r.end, Vector2(r.position.x, r.end.y)]), RED, STYLE])
	var built := GroundMeshBuilder.build_ground(MapFixtures.ground_map(bars), {"painted": true})
	assert_eq((built["zones"] as Array).size(), 1, "the four bars are one zone")
	var edges: PackedFloat32Array = built["edges"]
	var span: Vector2 = (built["uv2s"] as PackedVector2Array)[0]
	assert_true(span.y >= 8.0, "the outer outline and the hole's")
	assert_almost(_depth(edges, span, Vector2(50, 150)), 50.0, 0.5, "the middle of the left bar is 50 px from both of its sides")
	assert_almost(_depth(edges, span, Vector2(110, 150)), 10.0, 0.5, "10 px from the hole")


func test_a_flat_tier_zone_that_cannot_be_filled_is_skipped_and_counted() -> void:
	var map := MapFixtures.ground_map([[PackedVector2Array([Vector2(0, 0), Vector2(100, 0)]), RED, STYLE], [MapFixtures.square(500, 0, 100), BLUE, STYLE]])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	assert_eq(built["skipped"], 1)
	assert_eq((built["zones"] as Array).size(), 1)


func test_the_ring_side_helper_agrees_for_either_winding() -> void:
	var ring := MapFixtures.square(0, 0, 100)
	var side := GroundMeshBuilder.ring_out_side(ring)
	assert_eq(GroundMeshBuilder.ring_out_side(MapFixtures.reversed(ring)), -side)
	for r in [ring, MapFixtures.reversed(ring)]:
		var s := GroundMeshBuilder.ring_out_side(r)
		for i in r.size():
			var p: Vector2 = r[i]
			var q: Vector2 = r[(i + 1) % r.size()]
			var outside := (p + q) / 2.0 + GroundMeshBuilder.edge_out_normal(p, q, s) * 5.0
			assert_false(Rect2(0, 0, 100, 100).has_point(outside), "the normal of edge %d points out of the square" % i)


const REAL_MAP_FLAT_TRIANGLES_MAX := 20000

func test_the_real_hearthfield_builds_a_sane_painted_ground() -> void:
	var map := MapFixtures.real_map()
	if map == null:
		MapFixtures.skip_note(self, "map data")
		return
	var started := Time.get_ticks_usec()
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var elapsed_ms := (Time.get_ticks_usec() - started) / 1000.0
	print("        real map ground: %d triangles, %d edges, built in %.1f ms" % [built["triangle_count"], (built["edges"] as PackedFloat32Array).size() / 4, elapsed_ms])
	assert_eq(built["skipped"], 0)
	assert_true((built["zones"] as Array).size() <= map.ground_zones().size())
	assert_true(built["triangle_count"] < REAL_MAP_FLAT_TRIANGLES_MAX, "only fills: %d triangles" % built["triangle_count"])
	var vertices: PackedVector3Array = built["vertices"]
	var uv2s: PackedVector2Array = built["uv2s"]
	var edge_count: int = (built["edges"] as PackedFloat32Array).size() / 4
	assert_eq(uv2s.size(), vertices.size())
	var bad := 0
	for k in vertices.size():
		var span := uv2s[k]
		if not vertices[k].is_finite() or vertices[k].y != 0.0 or span.y < 3.0 or span.x < 0.0 or span.x + span.y > edge_count:
			bad += 1
	assert_eq(bad, 0, "every vertex is flat and carries a span inside the edge list")
	var wrong_code := 0
	var uvs: PackedVector2Array = built["uvs"]
	var indices: PackedInt32Array = built["indices"]
	for zone in built["zones"]:
		for k in range(zone["first_index"], zone["first_index"] + zone["index_count"]):
			if fmod(uvs[indices[k]].x, 65536.0) != zone["style_code"]:
				wrong_code += 1
	assert_eq(wrong_code, 0, "every vertex of a zone carries the zone's own style code")


# --- the ink factor of the watercolour look ---------------------------------------------------------------------

## Red zones of one style: a big one, one wholly inside it, one half over its edge, one far away; then a zone of another style (blue) inside everything.
const INK_STYLE_A := {"feather": 64.0, "edge": 0.5}
const INK_STYLE_B := {"feather": 56.0, "edge": 1.0}


func _ink_map() -> MapModel:
	# (reds a few bytes apart: identical zones would merge into one, GroundZones)
	return MapFixtures.ground_map([[MapFixtures.square(0, 0, 1000), RED, INK_STYLE_A], [MapFixtures.square(100, 100, 200), RED2, INK_STYLE_A],
			[MapFixtures.square(900, 100, 200), RED3, INK_STYLE_A], [MapFixtures.square(3000, 0, 200), RED4, INK_STYLE_A], [MapFixtures.square(150, 150, 50), BLUE, INK_STYLE_B]])


func test_a_zone_inside_an_earlier_zone_of_the_same_style_pools_less() -> void:
	var map := _ink_map()
	var ink := GroundMeshBuilder.ink_of_zones(map.ground_zones())
	assert_eq(ink.size(), 5)
	assert_eq(ink[0], 1.0, "the first zone of a style is its own wash")
	assert_eq(ink[1], GroundMeshBuilder.NESTED_INK, "wholly inside the first one: the stacked wash of a road")
	assert_true(ink[2] > GroundMeshBuilder.NESTED_INK and ink[2] < 1.0, "half over the edge: in between (%s)" % ink[2])
	assert_eq(ink[3], 1.0, "a separate zone of the same style is its own wash")
	assert_eq(ink[4], 1.0, "a zone of another style inside is its own wash: a visible border")


func test_the_style_decides_the_nesting_not_the_colour() -> void:
	var base := Color("#29a337")
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 1000), base, INK_STYLE_A], [MapFixtures.square(100, 100, 200), Color("#e5a824"), INK_STYLE_A],
			[MapFixtures.square(500, 500, 200), base, INK_STYLE_B]])
	var ink := GroundMeshBuilder.ink_of_zones(map.ground_zones())
	assert_eq(ink[1], GroundMeshBuilder.NESTED_INK, "another colour of the same style inside: nested")
	assert_eq(ink[2], 1.0, "the same colour with another style inside: its own wash (a road over a field)")


func test_the_ink_goes_into_the_vertex_alpha_only_when_asked() -> void:
	var map := _ink_map()
	var plain := GroundMeshBuilder.build_ground(map, {"painted": true})
	for c in (plain["colors"] as PackedColorArray):
		assert_eq(c.a, 1.0, "alpha stays 1 without options.ink")
	var inked := GroundMeshBuilder.build_ground(map, {"painted": true, "ink": true})
	var colors: PackedColorArray = inked["colors"]
	assert_eq(_fill_color(inked, inked["zones"][0]).a, 1.0)
	assert_true(absf(_fill_color(inked, inked["zones"][1]).a - GroundMeshBuilder.NESTED_INK) < 0.01, "the nested zone's fill carries its ink")
	assert_eq(_fill_color(inked, inked["zones"][4]).a, 1.0, "a zone of another colour stays opaque")
	assert_eq(plain["vertices"], inked["vertices"], "the ink changes no geometry")
	for i in colors.size():
		assert_eq(colors[i].r, (plain["colors"] as PackedColorArray)[i].r, "the ink touches the alpha only, never the colour")


func test_the_edge_texture_width_of_the_view_equals_the_shaders() -> void:
	var text := FileAccess.get_file_as_string("res://src/world/shaders/ground_paint.gdshaderinc")
	var found := RegEx.create_from_string("const int EDGE_TEX_WIDTH = ([0-9]+)").search(text)
	assert_not_null(found)
	assert_eq(int(found.get_string(1)), GroundView.EDGE_TEX_WIDTH, "GroundView packs the edges this many a row")
