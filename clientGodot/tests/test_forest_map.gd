extends TestCase
## The `forests` array of the compiled client map (MapModel): parsing, defaults, the guards, and the forest floors (MapModel.ground_zones():
## one plain ground zone per forest, in the forest's colour, drawn above every colour zone) through the mesh and the view.

## The eleven greens the Hearthfield forests are drawn in (shared/maps/hearthfield/hearthfield.json, kind Thicket).
const HEARTHFIELD_GREENS := ["#2b4725", "#3b6134", "#2b5024", "#33582c", "#23481c", "#2f5a27", "#254d1e", "#355e2e", "#3d6736", "#3d6933", "#35602b"]

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


## A ring as the compiled file writes it: [{x, y}].
func _wire(poly: PackedVector2Array) -> Array:
	return Array(poly).map(func(p): return {"x": p.x, "y": p.y})


func _map(forests: Variant, ground: Array = []) -> MapModel:
	var data := {"mapId": "t", "center": {"x": 0, "y": 0}, "ground": ground}
	if forests != null:
		data["forests"] = forests
	return MapModel.from_dict(data)


func _zone(poly: PackedVector2Array, color: String) -> Dictionary:
	return {"points": _wire(poly), "color": color}


func _forest(poly: PackedVector2Array, color: Variant = "#2b4725") -> Dictionary:
	var f := {"points": _wire(poly)}
	if color != null:
		f["color"] = color
	return f


func test_a_map_without_forests_has_none_and_costs_nothing() -> void:
	var map := _map(null, [_zone(MapFixtures.square(0, 0, 100), "#29a337")])
	assert_eq(map.forests, [])
	assert_eq(map.ground_zones().size(), 1)
	assert_true(map.ground_zones() == map.ground, "the painted ground is the file's ground")
	assert_eq(_map([]).forests, [])


func test_a_forest_reads_its_ring_and_colour_with_fractions_kept() -> void:
	var map := _map([{"points": [{"x": 10.5, "y": -3.25}, {"x": 400, "y": 0}, {"x": 220.75, "y": 310}], "color": "#3d6736"}])
	assert_eq(map.forests.size(), 1)
	var f: Dictionary = map.forests[0]
	assert_eq(f["points"], PackedVector2Array([Vector2(10.5, -3.25), Vector2(400, 0), Vector2(220.75, 310)]))
	assert_eq(f["color"], Color("#3d6736"))
	assert_true(f["points"] is PackedVector2Array)


func test_a_forest_without_a_readable_colour_gets_the_default_green() -> void:
	var ring := MapFixtures.square(0, 0, 100)
	var map := _map([_forest(ring, null), _forest(ring, "not a colour"), _forest(ring, "")])
	assert_eq(map.forests.size(), 3)
	for f in map.forests:
		assert_eq(f["color"], MapModel.FOREST_DEFAULT_COLOR)


func test_an_entry_with_fewer_than_three_points_is_skipped_and_the_rest_keep_their_order() -> void:
	var a := MapFixtures.square(0, 0, 100)
	var b := MapFixtures.square(500, 0, 100)
	var map := _map([_forest(a, "#111111"), {"points": [{"x": 0, "y": 0}, {"x": 5, "y": 5}], "color": "#222222"}, {"points": [], "color": "#222222"},
			{"color": "#222222"}, "junk", 7, null, _forest(b, "#333333")])
	assert_eq(map.forests.size(), 2, "only the two real rings survive")
	assert_eq(map.forests[0]["color"], Color("#111111"))
	assert_eq(map.forests[1]["color"], Color("#333333"))
	assert_eq((map.forests[1]["points"] as PackedVector2Array)[0], Vector2(500, 0))


func test_the_existing_map_fields_are_unchanged_by_forests() -> void:
	var map := MapModel.from_dict({"mapId": "t", "center": {"x": 3, "y": 4}, "ground": [_zone(MapFixtures.square(0, 0, 100), "#112233")],
			"forests": [_forest(MapFixtures.square(0, 0, 100))]})
	assert_eq(map.map_id, "t")
	assert_eq(map.center, Vector2(3, 4))
	assert_eq(map.ground.size(), 1)
	assert_eq(map.forests.size(), 1)


# --- the forests are drawn as zones ------------------------------------------------------------------------------------

func test_a_forest_is_drawn_as_a_raised_wash_in_its_colour_after_the_colour_zones() -> void:
	var map := _map([_forest(MapFixtures.square(100, 100, 200), "#2b4725"), _forest(MapFixtures.square(1200, 100, 300), "#3d6736")],
			[_zone(MapFixtures.square(0, 0, 1000), "#29a337"), _zone(MapFixtures.square(1000, 0, 1000), "#6bcf4f")])
	var zones := map.ground_zones()
	assert_eq(zones.size(), 4, "the file's colour zones, then one zone per forest")
	assert_eq(zones[2]["kind"], "forest")
	assert_eq(zones[2]["color"], Color("#2b4725"))
	assert_eq(zones[3]["color"], Color("#3d6736"))
	assert_true(float(zones[2]["height"]) > 0.0, "raised: it casts a shadow and gets a haze like any object")
	assert_true(float(zones[2]["feather"]) > 0.0, "with the watercolour edge of a wash")
	var painted := GroundMeshBuilder.build_ground(map, {"painted": true})
	assert_eq((painted["zones"] as Array).size(), 4)
	assert_eq((painted["zones"] as Array).map(func(l): return l["zone"]), [0, 1, 2, 3], "in the file's order (equal heights)")
	assert_eq(painted["skipped"], 0)


func test_the_ground_view_builds_the_forests_too() -> void:
	var bare := _map(null, [_zone(MapFixtures.square(0, 0, 1000), "#29a337")])
	var forested := _map([_forest(MapFixtures.square(100, 100, 200))], [_zone(MapFixtures.square(0, 0, 1000), "#29a337")])
	var view := MapFixtures.ground_view(root, _nodes)
	view.set_map(bare)
	var bare_triangles: int = view.stats()["ground_triangles"]
	view.set_map(forested)
	assert_true(view.stats()["ground_triangles"] > bare_triangles, "the forest is one more piece of ground")
	assert_true(view.stats().get("relief", 0) >= 1, "and a raised one: it has a shadow of its own")
