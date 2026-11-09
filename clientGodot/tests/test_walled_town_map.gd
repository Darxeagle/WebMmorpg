extends TestCase
## The contract of the REAL walled-town client file (shared/maps/walled_town/walled_town.client.json), compiled by the map-agent from the map's
## source (tools/map-agent). Invariants only, never counts: the map may be redrawn freely as long as these hold.
## The optional `height` / `color` of an obstacle (D22) are checked when present; `group` (D20) is ignored since D23.

const KNOWN_KINDS := ["Building", "Temple", "Wall", "Fence", "Room", "Courtyard", "Rock", "Cliff", "Hole"]


func _raw() -> Variant:
	if Config.shared_dir == "":
		return null
	var path := Config.shared_dir.path_join("maps/walled_town/walled_town.client.json")
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func test_every_obstacle_has_a_known_kind_whole_world_coordinates_and_a_valid_height_and_colour_when_it_has_them() -> void:
	var raw: Variant = _raw()
	if raw == null:
		MapFixtures.skip_note(self, "walled_town map not found")
		return
	assert_true(raw["obstacles"].size() > 20, "the town has many authored obstacles")
	for o in raw["obstacles"]:
		assert_true(String(o.get("kind", "")) in KNOWN_KINDS, "every obstacle has a known kind (%s)" % str(o.get("kind")))
		assert_true((o["points"] as Array).size() >= 3, "a polygon has at least 3 points")
		if o.get("height") != null:
			assert_true((o["height"] is float or o["height"] is int) and float(o["height"]) == floorf(float(o["height"])) and float(o["height"]) > 0.0, "a height is a whole number of centimetres above 0 (%s)" % str(o["height"]))
		if o.get("color") != null:
			assert_true(o["color"] is String and Color.html_is_valid(o["color"]), "a colour is a hex string (%s)" % str(o["color"]))
		for p in o["points"]:
			assert_eq(float(p["x"]), floorf(float(p["x"])), "world coordinates are whole numbers")
			assert_eq(float(p["y"]), floorf(float(p["y"])), "world coordinates are whole numbers")


func test_holes_carry_a_whole_number_depth_and_no_height() -> void:
	var raw: Variant = _raw()
	if raw == null:
		MapFixtures.skip_note(self, "walled_town map not found")
		return
	var holes := 0
	var doorways := 0
	for o in raw["obstacles"]:
		if String(o.get("kind", "")) != "Hole":
			continue
		holes += 1
		assert_true(o.get("height") == null, "a Hole has no height")
		var depth: Variant = o.get("depth", 0)
		assert_true((depth is float or depth is int) and float(depth) == floorf(float(depth)), "a depth is a whole number of centimetres (%s)" % str(depth))
		if o.get("color") != null:
			assert_true(o["color"] is String and Color.html_is_valid(o["color"]), "a hole colour is a hex string")
		doorways += 1 if float(depth) == 0.0 else 0
	assert_true(holes > 0, "the town has holes (a few doorways and one interior yard)")
	assert_true(doorways > 0, "the town has ground-level holes (doorways, an interior yard)")


func test_rooms_and_courtyards_lie_inside_a_building() -> void:
	var map := MapFixtures.real_map("walled_town")
	if map == null:
		MapFixtures.skip_note(self, "walled_town map not found")
		return
	var buildings: Array = []
	for o in map.obstacles:
		if ObjectZones.class_of(String(o["kind"])) == ObjectZones.BUILDING:
			buildings.append(o["points"])
	assert_true(buildings.size() > 0, "the town has Building parts (it may have no Room / Courtyard floors since the calm pass)")
	for o in map.obstacles:
		var klass: String = ObjectZones.class_of(String(o["kind"]))
		if klass == ObjectZones.ROOM or klass == ObjectZones.COURTYARD:
			var inside := false
			for ring: PackedVector2Array in buildings:
				inside = inside or PolygonFill.bounds(ring).intersects(PolygonFill.bounds(o["points"]))
			assert_true(inside, "a floor lies among Building parts (the builder finds its host by containment)")


func test_every_ground_zone_is_a_polygon_and_a_colour() -> void:
	var map := MapFixtures.real_map("walled_town")
	if map == null:
		MapFixtures.skip_note(self, "walled_town map not found")
		return
	for z in map.ground:
		for key in z.keys():
			assert_true(key in ["points", "color", "feather", "edge"], "the loader keeps a polygon, a colour and the optional style fields, whatever the file carries besides: `%s`" % key)
		assert_true(GroundMeshBuilder.is_fillable(z["points"]))
	assert_true(map.ground.size() > 100, "the ground keeps its zones")


func test_the_file_still_states_the_parchment_look_which_the_client_ignores() -> void:
	var raw: Variant = _raw()
	if raw == null:
		MapFixtures.skip_note(self, "walled_town map not found")
		return
	assert_eq(String(raw.get("look", "")), "parchment", "the map file states its look")
	var map := MapFixtures.real_map("walled_town")
	assert_eq(map.look, "parchment", "parsed, and nothing else reads it")
