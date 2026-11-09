extends TestCase
## GroundStyle: the feather and edge strength of a ground zone. Defaults come from the nearest anchor colour (OKLab), a zone's own fields win and are clamped, the pair travels
## to the shaders as one integer code in UV.x of every vertex of the zone. The anchors' first 13 rows are pinned to shared/maps/ground_palette.json.

const PALETTE_PATH := "maps/ground_palette.json"
const PALETTE_COLOURS := 13
const SHADER_INC := "res://src/world/shaders/ground_paint.gdshaderinc"


func _wire(poly: PackedVector2Array) -> Array:
	return Array(poly).map(func(p): return {"x": p.x, "y": p.y})


## `color` moved by `delta` bytes in every channel (a colour near an anchor, not the anchor itself).
func _nudged(hex: String, delta: int) -> Color:
	var c := Color(hex)
	return Color8(clampi(c.r8 + delta, 0, 255), clampi(c.g8 + delta, 0, 255), clampi(c.b8 + delta, 0, 255))


# --- defaults ---------------------------------------------------------------------------------------------------

func test_every_anchor_colour_gets_its_own_numbers() -> void:
	for row in GroundStyle.ANCHORS:
		var style := GroundStyle.defaults(Color(String(row[0])))
		assert_eq(style["feather"], float(row[1]), "%s: feather" % row[0])
		assert_eq(style["edge"], float(row[2]), "%s: edge" % row[0])


func test_a_colour_near_an_anchor_gets_that_anchors_numbers() -> void:
	for i in GroundStyle.ANCHORS.size():
		var row: Array = GroundStyle.ANCHORS[i]
		for delta in [-3, 3]:
			var style := GroundStyle.defaults(_nudged(String(row[0]), delta))
			assert_eq([style["feather"], style["edge"]], [float(row[1]), float(row[2])], "%s moved by %d bytes" % [row[0], delta])


func test_the_nearest_anchor_wins_between_two_that_differ() -> void:
	# A blend of the crisp planks and the soft undergrowth is nearer to whichever it leans to.
	var planks := Color("#815b3e")
	var forest := Color("#263a1a")
	assert_eq(GroundStyle.defaults(planks.lerp(forest, 0.2))["feather"], 4.0)
	assert_eq(GroundStyle.defaults(planks.lerp(forest, 0.8))["feather"], 96.0)


func test_alpha_does_not_matter_and_the_style_has_both_numbers() -> void:
	var style := GroundStyle.defaults(Color(0.2, 0.5, 0.3, 0.1))
	assert_true(style.has("feather") and style.has("edge"))
	assert_eq(style, GroundStyle.defaults(Color(0.2, 0.5, 0.3, 1.0)))
	assert_eq(style.size(), 2)


# --- the zone's own fields --------------------------------------------------------------------------------------

func test_an_explicit_zone_field_wins_over_the_default() -> void:
	var colour := Color("#6f8a51")        # meadow: 96 px, 0.38
	assert_eq(GroundStyle.of_zone({"color": colour}), {"feather": 96.0, "edge": 0.38})
	assert_eq(GroundStyle.of_zone({"color": colour, "feather": 20.0}), {"feather": 20.0, "edge": 0.38}, "only the feather given")
	assert_eq(GroundStyle.of_zone({"color": colour, "edge": 0.9}), {"feather": 96.0, "edge": 0.9}, "only the edge given")
	assert_eq(GroundStyle.of_zone({"color": colour, "feather": 12, "edge": 1}), {"feather": 12.0, "edge": 1.0}, "ints are numbers too")
	assert_eq(GroundStyle.of_zone({"color": colour, "feather": 0.0, "edge": 0.0}), {"feather": 0.0, "edge": 0.0}, "0 is a value, not 'absent'")


func test_explicit_fields_are_clamped() -> void:
	var colour := Color("#6f8a51")
	var high := GroundStyle.of_zone({"color": colour, "feather": 300.0, "edge": 5.0})
	assert_eq(high["feather"], GroundStyle.FEATHER_MAX)
	assert_eq(high["edge"], GroundStyle.EDGE_MAX)
	var low := GroundStyle.of_zone({"color": colour, "feather": -5.0, "edge": -1.0})
	assert_eq(low["feather"], 0.0)
	assert_eq(low["edge"], 0.0)


# --- the code ---------------------------------------------------------------------------------------------------

func test_the_code_round_trips_for_every_feather_and_edge_step() -> void:
	var worst_code := 0.0
	var wrong := 0
	for feather in 256:
		for step in 121:
			var edge := float(step) / 100.0
			var c := GroundStyle.code(float(feather), edge)
			worst_code = maxf(worst_code, c)
			if c != floorf(c) or GroundStyle.feather_of_code(c) != float(feather) or absf(GroundStyle.edge_of_code(c) - edge) > 1e-6:
				wrong += 1
	assert_eq(wrong, 0, "feather 0..255 x edge 0..1.2 in steps of 0.01 survive the code")
	assert_true(worst_code < 65536.0, "the code stays below 2^16 (%s)" % worst_code)


func test_the_code_clamps_and_rounds() -> void:
	assert_eq(GroundStyle.code(300.0, 5.0), GroundStyle.code(255.0, 1.2))
	assert_eq(GroundStyle.code(-4.0, -1.0), 0.0)
	assert_eq(GroundStyle.code(55.6, 0.384), GroundStyle.code(56.0, 0.38), "whole px, hundredths")
	assert_eq(GroundStyle.code(1.0, 0.0), 256.0, "feather x 256")
	assert_eq(GroundStyle.code(0.0, 0.5), 50.0, "edge x 100")


func test_the_shader_decodes_the_code_the_way_the_style_encodes_it() -> void:
	var text := FileAccess.get_file_as_string(SHADER_INC)
	assert_true(text.contains("return floor(c / 256.0);"), "gs_feather: the code (below the wobble part) over 256")
	assert_true(text.contains("(c - floor(c / 256.0) * 256.0) / 100.0"), "gs_edge: the remainder over 100")
	assert_eq(GroundStyle.EDGE_STEPS, 100.0)


# --- the palette ------------------------------------------------------------------------------------------------

func _palette() -> Variant:
	if Config.shared_dir == "":
		return null
	var path := Config.shared_dir.path_join(PALETTE_PATH)
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func test_the_first_anchors_are_the_palette_colours_with_their_numbers() -> void:
	var palette: Variant = _palette()
	if not palette is Dictionary:
		MapFixtures.skip_note(self, "shared data (ground_palette.json)")
		return
	var colors: Array = palette.get("colors", [])
	assert_eq(colors.size(), PALETTE_COLOURS, "the palette has %d colours (the anchors' first rows)" % PALETTE_COLOURS)
	for i in mini(colors.size(), PALETTE_COLOURS):
		var entry: Dictionary = colors[i]
		var row: Array = GroundStyle.ANCHORS[i]
		var id := String(entry.get("id", ""))
		assert_eq(String(row[0]).to_lower(), String(entry.get("color", "")).to_lower(), "%s: anchor %d is the palette colour" % [id, i])
		assert_true(entry.get("feather") is float or entry.get("feather") is int, "%s has a numeric feather" % id)
		assert_true(entry.get("edge") is float or entry.get("edge") is int, "%s has a numeric edge" % id)
		assert_eq(float(row[1]), float(entry.get("feather", -1.0)), "%s: feather" % id)
		assert_eq(float(row[2]), float(entry.get("edge", -1.0)), "%s: edge" % id)
		assert_true(float(entry.get("feather", -1.0)) >= 0.0 and float(entry.get("feather", -1.0)) <= GroundStyle.FEATHER_MAX, "%s: feather in range" % id)
		assert_true(float(entry.get("edge", -1.0)) >= 0.0 and float(entry.get("edge", -1.0)) <= GroundStyle.EDGE_MAX, "%s: edge in range" % id)
		assert_true(entry.get("shade") is String and String(entry["shade"]) != "", "%s has a shade advice" % id)
	assert_true(palette.get("note") is String and String(palette["note"]) != "", "the palette explains the optional zone fields in its top-level note")


# --- per-zone fields travel ---------------------------------------------------------------------------------------

func test_the_map_keeps_the_optional_zone_fields() -> void:
	var square := _wire(MapFixtures.square(0, 0, 100))
	var map := MapModel.from_dict({"mapId": "t", "ground": [
		{"points": square, "color": "#6f8a51"},
		{"points": square, "color": "#6f8a51", "feather": 40, "edge": 0.3},
		{"points": square, "color": "#6f8a51", "feather": 0},
		{"points": square, "color": "#6f8a51", "feather": "wide", "edge": null},
	]})
	assert_eq(map.ground.size(), 4)
	assert_false(map.ground[0].has("feather") or map.ground[0].has("edge"), "absent stays absent: the colour's default decides")
	assert_eq(map.ground[1]["feather"], 40.0)
	assert_eq(map.ground[1]["edge"], 0.3)
	assert_eq(map.ground[2]["feather"], 0.0, "0 is kept (a crisp zone)")
	assert_false(map.ground[2].has("edge"))
	assert_false(map.ground[3].has("feather") or map.ground[3].has("edge"), "a non-number or null is ignored")
	assert_eq(map.ground_zones()[1]["feather"], 40.0, "ground_zones() passes them on")


func test_a_forest_zone_carries_the_style_of_a_forest() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 1000), Color("#6f8a51")]])
	map.forests.append({"points": MapFixtures.square(100, 100, 300), "color": Color("#2b4725")})
	var zone: Dictionary = map.ground_zones()[1]
	assert_eq([zone["color"], zone["feather"], zone["edge"]], [Color("#2b4725"), ObjectZones.FOREST["feather"], ObjectZones.FOREST["edge"]], "a forest wash: wide soft edge")


func test_an_obstacle_takes_its_look_numbers_from_the_map_data_over_the_defaults_of_its_kind() -> void:
	var map := MapModel.from_dict({"obstacles": [
		{"points": [{"x": 0, "y": 0}, {"x": 400, "y": 0}, {"x": 400, "y": 300}, {"x": 0, "y": 300}], "kind": "Building"},
		{"points": [{"x": 600, "y": 0}, {"x": 1000, "y": 0}, {"x": 1000, "y": 300}, {"x": 600, "y": 300}], "kind": "Building", "outline": 5, "wobble": 7, "vertexWobble": 0, "outlineVary": 0.5, "order": 3, "feather": "x"},
	]})
	var plain: Dictionary = ObjectZones.zones_of(map)[0]
	var set: Dictionary = ObjectZones.zones_of(map)[1]
	assert_eq([plain["outline"], plain["wobble"]], [ObjectZones.DEFAULTS[ObjectZones.BUILDING]["outline"], ObjectZones.DEFAULTS[ObjectZones.BUILDING]["wobble"]], "no keys = the defaults of the kind")
	assert_eq([set["outline"], set["wobble"], set["outlineVary"], set["order"]], [5.0, 7.0, 0.5, 3.0], "the numbers in the data win")
	assert_eq(set["feather"], 0.0, "a non-number is ignored")


func test_build_ground_writes_each_zones_own_code_into_uv_x() -> void:
	var map := MapFixtures.ground_map([
		[MapFixtures.square(-500, -500, 3000), Color("#6f8a51")],
		[MapFixtures.square(0, 0, 400), Color("#6f8a51"), {"feather": 40.0, "edge": 0.9}],
		[MapFixtures.square(800, 0, 400), Color("#c19667")],
	])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var uvs: PackedVector2Array = built["uvs"]
	var indices: PackedInt32Array = built["indices"]
	var expected := [GroundStyle.code(96.0, 0.38), GroundStyle.code(40.0, 0.9), GroundStyle.code(56.0, 1.0)]
	for i in 3:
		var zone: Dictionary = built["zones"][i]
		assert_eq(zone["style_code"], expected[i], "zone %d: its style code" % i)
		assert_eq(GroundStyle.feather_of_code(zone["style_code"]), [96.0, 40.0, 56.0][i])
		var wrong := 0
		var count := 0
		for k in range(zone["first_index"], zone["first_index"] + zone["index_count"]):
			count += 1
			if uvs[indices[k]].x != expected[i]:
				wrong += 1
		assert_true(count > 0)
		assert_eq(wrong, 0, "zone %d: fill vertices all carry the code" % i)
	assert_ne(built["zones"][0]["style_code"], built["zones"][1]["style_code"], "two zones of one colour with different fields differ in the code")


func test_two_zones_of_one_colour_with_different_feathers_get_their_own_feather() -> void:
	var colour := Color("#6f8a51")
	var map := MapFixtures.ground_map([
		[MapFixtures.square(-500, -500, 4000), colour],
		[MapFixtures.square(0, 0, 600), colour, {"feather": 20.0}],
		[MapFixtures.square(1000, 0, 600), colour, {"feather": 100.0}],
	])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var narrow: Dictionary = built["zones"][1]
	var wide: Dictionary = built["zones"][2]
	assert_eq(narrow["feather_px"], 20.0)
	assert_eq(wide["feather_px"], 100.0)
	assert_eq(narrow["index_count"], wide["index_count"], "the same square: the feather is no geometry")
	assert_ne(narrow["style_code"], wide["style_code"], "it travels in the style code")


func test_feather_zero_is_a_crisp_edge_and_still_fills() -> void:
	var colour := Color("#6f8a51")
	var map := MapFixtures.ground_map([
		[MapFixtures.square(-500, -500, 3000), colour],
		[MapFixtures.square(0, 0, 400), colour, {"feather": 0.0}],
	])
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var crisp: Dictionary = built["zones"][1]
	assert_eq(crisp["feather_px"], 0.0)
	assert_eq(crisp["index_count"], 6, "the square is still filled")
	assert_eq(GroundStyle.feather_of_code(crisp["style_code"]), 0.0, "and its code says crisp")
