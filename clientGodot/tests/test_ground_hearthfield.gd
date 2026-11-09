extends TestCase
## The real Hearthfield map (shared/maps/hearthfield) through the ground: a content / wiring smoke test of THIS map's data, not of the engine (that is in
## the other test_ground_* files). A ground zone is a polygon and a colour (plus the optional `feather` / `edge` of its style), so this pins the zone counts of the published map, that every zone triangulates, that the
## painted ground gives every zone the one watercolour edge (thin zones with thin skirts), and that the world edge is cut.
## The data may still carry `material` keys while the maps are being migrated; nothing here reads or asserts them.

## The published hearthfield with the 30-POI dressing: 309 colour zones (293 before it: 8 more dirt_road trail pieces, the 5 olive greens, a lighter meadow patch, a pebble
## patch and the sage disc).
const EXPECTED_ZONES := 309
## The compiled vegetation: the 48 Forest polygons merge into 45 pieces (client file key `forests`), the 52 Bushes polygons stay 52 (`bushes`).
const EXPECTED_FOREST_PIECES := 45
const EXPECTED_BUSHES_PIECES := 52


func test_the_map_has_its_zones_and_every_one_is_a_polygon_with_a_colour() -> void:
	var map := MapFixtures.real_map("hearthfield")
	if map == null:
		MapFixtures.skip_note(self, "map data")
		return
	assert_eq(map.ground.size(), EXPECTED_ZONES)
	assert_eq(map.forests.size(), EXPECTED_FOREST_PIECES, "the 48 forest polygons merge into 45 pieces (the 6 edge belts overlap pairwise)")
	assert_eq(map.bushes.size(), EXPECTED_BUSHES_PIECES, "one piece per Bushes polygon")
	var zones := map.ground_zones()
	var objects := zones.size() - EXPECTED_ZONES
	assert_true(objects >= map.obstacles.size() + EXPECTED_FOREST_PIECES + EXPECTED_BUSHES_PIECES, "the file's colour zones, then every drawn object: the obstacles, the forests, the bushes (holes may cut some into pieces)")
	for i in zones.size():
		var zone: Dictionary = zones[i]
		for key in zone.keys():
			assert_true(key in ["points", "color", "feather", "edge", "outline", "wobble", "vertexWobble", "outlineVary", "height", "kind", "holes"], "zone %d: `%s` is not a ground zone field" % [i, key])
		assert_true(GroundMeshBuilder.is_fillable(zone["points"]), "zone %d is a real polygon" % i)
		assert_eq((zone["color"] as Color).a, 1.0, "zone %d is opaque" % i)


func test_the_ground_builds_as_fills_with_a_feather_per_zone() -> void:
	var map := MapFixtures.real_map("hearthfield")
	if map == null:
		MapFixtures.skip_note(self, "map data")
		return
	# What the client paints: the file's colour zones, then one floor zone per forest piece (45) and per bushes piece (52), the very list the mesh is built from.
	var zones := map.ground_zones()
	var started := Time.get_ticks_usec()
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var elapsed_ms := (Time.get_ticks_usec() - started) / 1000.0
	print("        hearthfield ground: %d triangles, built in %.0f ms" % [built["triangle_count"], elapsed_ms])
	assert_eq(built["skipped"], 0, "all %d zones triangulate" % zones.size())
	assert_true((built["zones"] as Array).size() <= zones.size() and (built["zones"] as Array).size() > 20, "every zone is drawn, identical ones in one group (GroundZones)")
	assert_true(built["triangle_count"] < 20000, "only the fills: %d triangles" % built["triangle_count"])
	var feathered := 0
	for entry in built["zones"]:
		var nominal: float = GroundStyle.of_zone(zones[entry["zone"]])["feather"]
		assert_eq(entry["feather_px"], nominal, "a zone keeps its own feather: it is how deep the wash fades in, whatever the zone's width")
		if nominal > 8.0:
			feathered += 1
	assert_true(feathered >= 50, "most zones have a watercolour edge: %d" % feathered)


func test_every_painted_vertex_carries_its_zones_colour() -> void:
	var map := MapFixtures.real_map("hearthfield")
	if map == null:
		MapFixtures.skip_note(self, "map data")
		return
	var zones := map.ground_zones()
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var colors: PackedColorArray = built["colors"]
	var indices: PackedInt32Array = built["indices"]
	var wrong := 0
	for entry in built["zones"]:
		var expected: Color = zones[entry["zone"]]["color"]
		for k in range(entry["first_index"], entry["first_index"] + entry["index_count"]):
			if colors[indices[k]] != Color(expected.r, expected.g, expected.b, 1.0):
				wrong += 1
	assert_eq(wrong, 0, "the fill of every zone is drawn in the zone's own colour")
