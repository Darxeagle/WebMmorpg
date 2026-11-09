extends TestCase
## The contract of the REAL Lakeside Monastery client file (shared/maps/lakeside_monastery/lakeside_monastery.client.json), compiled by the map-agent from the
## map's source (tools/map-agent), coordinates in world px. Invariants only, never counts: the map may be redrawn freely as long as these
## hold. `group` is ignored by the client since D23.

const MAP_ID := "lakeside_monastery"
const KNOWN_KINDS := ["Building", "Temple", "Wall", "Fence", "Room", "Courtyard", "Rock", "Cliff", "Hole"]
## The client's per-obstacle vertex budget (the map-agent warns past it: tools/map-agent/lib/kernel/limits.js VERTEX_LIMIT).
const MAX_VERTS := 250


func _raw() -> Variant:
	if Config.shared_dir == "":
		return null
	var path := Config.shared_dir.path_join("maps/%s/%s.client.json" % [MAP_ID, MAP_ID])
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func test_the_map_id_and_the_parchment_look_of_the_file() -> void:
	var raw: Variant = _raw()
	if raw == null:
		MapFixtures.skip_note(self, "lakeside_monastery map not found")
		return
	assert_eq(String(raw["mapId"]), MAP_ID)
	assert_eq(String(raw.get("look", "")), "parchment", "the map file states its look")
	var map := MapFixtures.real_map(MAP_ID)
	assert_eq(map.look, "parchment", "parsed, and nothing else reads it")


func test_every_obstacle_has_a_known_kind_whole_world_coordinates_and_a_valid_height_colour_and_depth_when_it_has_them() -> void:
	var raw: Variant = _raw()
	if raw == null:
		MapFixtures.skip_note(self, "lakeside_monastery map not found")
		return
	assert_true(raw["obstacles"].size() > 40, "the monastery has many authored obstacles")
	for o in raw["obstacles"]:
		var kind := String(o.get("kind", ""))
		assert_true(kind in KNOWN_KINDS, "every obstacle has a known kind (%s)" % kind)
		assert_true((o["points"] as Array).size() >= 3 and (o["points"] as Array).size() <= MAX_VERTS, "a polygon has 3..%d points" % MAX_VERTS)
		if o.get("height") != null:
			assert_true((o["height"] is float or o["height"] is int) and float(o["height"]) == floorf(float(o["height"])) and float(o["height"]) > 0.0, "a height is a whole number of centimetres above 0 (%s)" % str(o["height"]))
			assert_true(kind != "Hole", "a Hole has no height")
		if o.get("color") != null:
			assert_true(o["color"] is String and Color.html_is_valid(o["color"]), "a colour is a hex string (%s)" % str(o["color"]))
		if o.get("depth") != null:
			assert_true(kind == "Hole", "only a Hole has a depth")
			assert_true((o["depth"] is float or o["depth"] is int) and float(o["depth"]) == floorf(float(o["depth"])), "a depth is a whole number of centimetres (%s)" % str(o["depth"]))
		for p in o["points"]:
			assert_eq(float(p["x"]), floorf(float(p["x"])), "world coordinates are whole numbers")
			assert_eq(float(p["y"]), floorf(float(p["y"])), "world coordinates are whole numbers")


func test_holes_are_simple_ground_level_openings_each_lying_among_building_parts_or_a_wall() -> void:
	var map := MapFixtures.real_map(MAP_ID)
	if map == null:
		MapFixtures.skip_note(self, "lakeside_monastery map not found")
		return
	var masses: Array = []
	var holes: Array = []
	for o in map.obstacles:
		match ObjectZones.class_of(String(o["kind"])):
			ObjectZones.HOLE:
				holes.append(o)
			ObjectZones.BUILDING, ObjectZones.WALL:
				masses.append(PolygonFill.bounds(o["points"]))
	assert_true(holes.size() > 0, "the monastery has holes (rooms, doors, the arched passage)")
	for h in holes:
		var ring: PackedVector2Array = h["points"]
		assert_false(Geometry2D.triangulate_polygon(ring).is_empty(), "a hole outline is a simple polygon (it triangulates)")
		var near := false
		for b: Rect2 in masses:
			near = near or b.grow(8.0).intersects(PolygonFill.bounds(ring))
		assert_true(near, "a hole cuts or touches a building or a wall (else it is a free-floating patch)")


func test_every_ground_zone_is_a_polygon_and_a_colour() -> void:
	var map := MapFixtures.real_map(MAP_ID)
	if map == null:
		MapFixtures.skip_note(self, "lakeside_monastery map not found")
		return
	for z in map.ground:
		for key in z.keys():
			assert_true(key in ["points", "color", "feather", "edge"], "the loader keeps a polygon, a colour and the optional style fields, whatever the file carries besides: `%s`" % key)
		assert_true(GroundMeshBuilder.is_fillable(z["points"]))
	assert_true(map.ground.size() > 100, "the ground keeps its zones")
