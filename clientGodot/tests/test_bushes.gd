extends TestCase
## BUSHES, the second vegetation kind of the compiled client map (D23): passable, shoot-through thickets of small bushes. They share every
## code path with the forests (MapModel._read_areas / vegetation() / ground_zones()): parsing of the `bushes` key and the floor zones of both kinds.

# --- fixtures ----------------------------------------------------------------------------------------------------

## A ring as the compiled file writes it: [{x, y}].
func _wire(poly: PackedVector2Array) -> Array:
	return Array(poly).map(func(p): return {"x": p.x, "y": p.y})


## A regular n-gon of radius `r` round `c` (a "blob").
func _blob(c: Vector2, r: float, n: int = 24) -> PackedVector2Array:
	var out := PackedVector2Array()
	for i in n:
		var a := TAU * float(i) / float(n)
		out.append(c + Vector2(cos(a), sin(a)) * r)
	return out


func _map_of(data: Dictionary) -> MapModel:
	var d := {"mapId": "t", "center": {"x": 0, "y": 0}}
	d.merge(data, true)
	return MapModel.from_dict(d)


func _zone(poly: PackedVector2Array, color: String) -> Dictionary:
	return {"points": _wire(poly), "color": color}


# --- parsing -----------------------------------------------------------------------------------------------------

func test_a_map_without_bushes_has_none_and_the_forests_are_unchanged() -> void:
	var map := _map_of({"forests": [{"points": _wire(MapFixtures.square(0, 0, 100)), "color": "#2b4725"}]})
	assert_eq(map.bushes, [])
	assert_eq(map.forests.size(), 1)
	assert_eq(_map_of({}).bushes, [])
	assert_eq(_map_of({"bushes": []}).bushes, [])


func test_a_bushes_area_reads_its_ring_and_colour_with_fractions_kept() -> void:
	var map := _map_of({"bushes": [{"points": [{"x": 10.5, "y": -3.25}, {"x": 400, "y": 0}, {"x": 220.75, "y": 310}], "color": "#5a9a3c"}]})
	assert_eq(map.bushes.size(), 1)
	assert_eq(map.forests.size(), 0, "a bushes entry is not a forest")
	var b: Dictionary = map.bushes[0]
	assert_eq(b["points"], PackedVector2Array([Vector2(10.5, -3.25), Vector2(400, 0), Vector2(220.75, 310)]))
	assert_eq(b["color"], Color("#5a9a3c"))


func test_a_bushes_area_without_a_readable_colour_gets_a_meadow_green_not_the_forest_one() -> void:
	var ring := _wire(MapFixtures.square(0, 0, 100))
	var map := _map_of({"bushes": [{"points": ring}, {"points": ring, "color": "nope"}, {"points": ring, "color": ""}]})
	assert_eq(map.bushes.size(), 3)
	for b in map.bushes:
		assert_eq(b["color"], MapModel.BUSHES_DEFAULT_COLOR)
	assert_ne(MapModel.BUSHES_DEFAULT_COLOR, MapModel.FOREST_DEFAULT_COLOR)


func test_thin_and_junk_bushes_entries_are_skipped_and_the_rest_keep_their_order() -> void:
	var a := _wire(MapFixtures.square(0, 0, 100))
	var b := _wire(MapFixtures.square(500, 0, 100))
	var map := _map_of({"bushes": [{"points": a, "color": "#111111"}, {"points": [{"x": 0, "y": 0}, {"x": 5, "y": 5}]}, {"points": []}, {"color": "#222222"}, "junk", 7,
			null, {"points": b, "color": "#333333"}]})
	assert_eq(map.bushes.size(), 2)
	assert_eq(map.bushes[0]["color"], Color("#111111"))
	assert_eq((map.bushes[1]["points"] as PackedVector2Array)[0], Vector2(500, 0))
	assert_eq(_map_of({"bushes": "junk"}).bushes, [], "a key that is not a list is no bushes, not a crash")
	assert_eq(_map_of({"bushes": {"points": a}}).bushes, [])


func test_the_existing_map_fields_are_unchanged_by_bushes() -> void:
	var map := _map_of({"center": {"x": 3, "y": 4}, "ground": [_zone(MapFixtures.square(0, 0, 100), "#112233")],
			"bushes": [{"points": _wire(MapFixtures.square(0, 0, 100))}]})
	assert_eq(map.center, Vector2(3, 4))
	assert_eq([map.ground.size(), map.bushes.size(), map.forests.size()], [1, 1, 0])


# --- the bushes are drawn as zones ------------------------------------------------------------------------------------

func test_the_forests_then_the_bushes_become_raised_zones_in_their_colours_after_the_colour_zones() -> void:
	var ring := MapFixtures.square(0, 0, 100)
	var map := _map_of({"ground": [_zone(MapFixtures.square(-500, -500, 2000), "#112233")], "bushes": [{"points": _wire(ring), "color": "#aa0000"}],
			"forests": [{"points": _wire(ring), "color": "#00aa00"}]})
	var zones := map.ground_zones()
	assert_eq(zones.size(), 3)
	assert_eq(zones.map(func(z): return z.get("kind", "ground")), ["ground", "forest", "bushes"], "forests first whatever the file's key order")
	assert_eq(zones[1]["color"], Color("#00aa00"))
	assert_eq(zones[2]["color"], Color("#aa0000"))
	assert_true(float(zones[1]["height"]) > float(zones[2]["height"]) and float(zones[2]["height"]) > 0.0, "a forest is taller than a bushes area, both are raised")
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	assert_eq((built["zones"] as Array).map(func(l): return l["height"]), [0.0, zones[2]["height"], zones[1]["height"]], "painted by height: the ground, the bushes, the forest")
