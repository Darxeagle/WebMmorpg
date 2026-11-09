extends TestCase
## SpriteSetDef: the pure parser / validator / addressing of an animated sprite set (format 1,
## .claude/design/8way-sprites/20_set_format.md). The parser enforces EXACTLY the contract's rule list R1-R10 and every error
## message starts with its rule id; the rule tests below break each rule on purpose, then the shared negative cases (the same
## mutations the Python validator runs, art/scripts/sprite_pipeline/tests/fixtures/set_cases.json, applied to the pipeline's own
## fixture set) are run, then the addressing of cells, the direction table for 8 / 5 / 4 / 2 / 1 stored directions, the rects at
## two scales and the skill-to-clip lookup.

## Where the pipeline's fixtures are, from the project folder: the base set, its atlas and the shared cases. There is no second
## copy of them in this project.
const PIPELINE_FIXTURES := "../art/scripts/sprite_pipeline/tests/fixtures"

## A few cases in the same schema as the shared file ({name, rule, mutate: [{op: set|delete, path, value}], valid}), run against
## _good() so every rule is covered even while the shared file is absent.
const INLINE_CASES := [
	{"name": "id is not a valid name", "rule": "R1", "valid": false, "mutate": [{"op": "set", "path": ["id"], "value": "Warlord"}]},
	{"name": "scale is missing", "rule": "R2", "valid": false, "mutate": [{"op": "delete", "path": ["scale"]}]},
	{"name": "a cell side is not a multiple of 16", "rule": "R3", "valid": false, "mutate": [{"op": "set", "path": ["cell", 0], "value": 100}]},
	{"name": "pivot.x is off centre", "rule": "R4", "valid": false, "mutate": [{"op": "set", "path": ["pivot", 0], "value": 60}]},
	{"name": "pivot.y is not inside the cell", "rule": "R4", "valid": false, "mutate": [{"op": "set", "path": ["pivot", 1], "value": 112}]},
	{"name": "pick is missing", "rule": "R5", "valid": false, "mutate": [{"op": "delete", "path": ["pick"]}]},
	{"name": "pick is not on the feet", "rule": "R5", "valid": false, "mutate": [{"op": "set", "path": ["pick", 1], "value": 3}]},
	{"name": "a mirror target is not stored", "rule": "R6", "valid": false, "mutate": [{"op": "set", "path": ["face", "mirror", "W"], "value": "SW"}]},
	{"name": "the sheet is the wrong size", "rule": "R7", "valid": false, "mutate": [{"op": "set", "path": ["sheets", 0, "size", 0], "value": 800}]},
	{"name": "a sheet file is a path", "rule": "R7", "valid": false, "mutate": [{"op": "set", "path": ["sheets", 0, "file"], "value": "../x.png"}]},
	{"name": "a clip has no loop", "rule": "R8", "valid": false, "mutate": [{"op": "delete", "path": ["clips", "walk", "loop"]}]},
	{"name": "a clip uses a pose nobody defines", "rule": "R8", "valid": false, "mutate": [{"op": "set", "path": ["clips", "attack", "frames", 1], "value": "lunge"}]},
	{"name": "meta is not an object", "rule": "R9", "valid": false, "mutate": [{"op": "set", "path": ["meta"], "value": "by hand"}]},
	{"name": "the optional fields are all absent", "rule": "", "valid": true, "mutate": [{"op": "delete", "path": ["plate_height"]},
			{"op": "delete", "path": ["footprint"]}, {"op": "delete", "path": ["skills"]}, {"op": "delete", "path": ["motion"]},
			{"op": "delete", "path": ["meta"]}, {"op": "delete", "path": ["face", "mirror"]}]},
	{"name": "eight stored directions need no mirror", "rule": "", "valid": true, "mutate": [
			{"op": "set", "path": ["face"], "value": {"stored": ["S", "SE", "E", "NE", "N", "NW", "W", "SW"]}},
			{"op": "set", "path": ["sheets", 0, "size", 1], "value": 896}]},
]


## The example of the contract (the pilot set), as it arrives off the wire: every number a float.
func _good() -> Dictionary:
	return JSON.parse_string(JSON.stringify({
		"format": 1, "id": "warlord", "scale": 1.0, "cell": [128, 112], "pivot": [64, 104], "pick": [-20, 0, 40, 76],
		"plate_height": 76, "footprint": 18,
		"face": {"stored": ["S", "SE", "E", "NE", "N"], "mirror": {"SW": "SE", "W": "E", "NW": "NE"}},
		"sheets": [{"file": "warlord.1a2b3c4d.png", "size": [768, 560], "poses": ["idle", "step_a", "step_b", "windup", "strike", "hit"]}],
		"clips": {
			"idle": {"frames": ["idle"], "fps": 1, "loop": true},
			"walk": {"frames": ["step_a", "idle", "step_b", "idle"], "fps": 8, "loop": true, "ref_speed": 55},
			"attack": {"frames": ["windup", "strike"], "fps": 10, "loop": false, "strike": 1},
			"hit": {"frames": ["hit"], "fps": 6, "loop": false},
		},
		"skills": {"default": "attack", "class": {}, "skill": {}},
		"motion": {"idle_bob_px": 1.0, "idle_bob_hz": 0.7, "walk_bob_px": 3.0},
		"meta": {"pipeline": "sprite_pipeline 1", "generator": "gpt-image-2.5-flare", "quality": "low"},
	})) as Dictionary


func _def(d: Dictionary = {}) -> SpriteSetDef:
	var def := SpriteSetDef.from_dict(d if not d.is_empty() else _good(), "/sprites/warlord")
	assert_not_null(def, "the test set is valid: %s" % "; ".join(SpriteSetDef.validate(d if not d.is_empty() else _good())))
	return def


## The errors of the good set after `change` broke something; also checks that no set comes out of it.
func _errors_after(change: Callable) -> Array[String]:
	var d := _good()
	change.call(d)
	assert_null(SpriteSetDef.from_dict(d), "a broken set is refused")
	return SpriteSetDef.validate(d)


## Whether some message of `errors` mentions `needle`.
func _mentions(errors: Array[String], needle: String) -> bool:
	for e in errors:
		if e.contains(needle):
			return true
	return false


## Whether some message of `errors` starts with the id of `rule` ("R4" matches "R4: ...", never "R40: ...").
func _has_rule(errors: Array[String], rule: String) -> bool:
	for e in errors:
		if e.begins_with(rule + ": "):
			return true
	return false


## Breaks the good set with `change` and checks that rule `rule` is among the reasons it is refused.
func _breaks(rule: String, change: Callable, what: String) -> void:
	var errors := _errors_after(change)
	assert_true(_has_rule(errors, rule), "%s must break %s, got %s" % [what, rule, errors])


# --- parsing the good set ------------------------------------------------------------------------------------------------

func test_the_contract_example_parses_into_typed_fields() -> void:
	var def := _def()
	assert_eq(def.id, "warlord")
	assert_eq(def.scale, 1.0)
	assert_eq(def.cell, Vector2i(128, 112))
	assert_eq(def.pivot, Vector2(64, 104))
	assert_eq(def.pick, Rect2(-20, 0, 40, 76))
	assert_eq(def.plate_height, 76.0)
	assert_eq(def.footprint_px(), 18.0)
	assert_eq(def.stored, PackedStringArray(["S", "SE", "E", "NE", "N"]))
	assert_eq(def.sheet_count(), 1)
	assert_eq(def.sheet_url(0), "/sprites/warlord/warlord.1a2b3c4d.png", "the set's folder + the file name")
	assert_eq(def.sheet_size(0), Vector2i(768, 560))
	assert_eq(def.idle_bob_px, 1.0)
	assert_eq(def.idle_bob_hz, 0.7)
	assert_eq(def.walk_bob_px, 3.0)
	assert_eq(SpriteSetDef.validate(_good()), [] as Array[String], "no errors")


func test_clips_resolve_their_poses_to_sheet_cells() -> void:
	var def := _def()
	for known in [&"idle", &"walk", &"attack", &"hit"]:
		assert_not_null(def.clip(known), "the set has %s" % known)
	assert_null(def.clip(&"run"))
	var walk := def.clip(&"walk")
	assert_eq(walk.frame_count(), 4)
	assert_eq(walk.fps, 8.0)
	assert_true(walk.loop)
	assert_eq(walk.ref_speed, 55.0)
	assert_eq(walk.strike, 3, "no strike key: the last frame")
	assert_eq([walk.column_of(0), walk.column_of(1), walk.column_of(2), walk.column_of(3)], [1, 0, 2, 0], "step_a, idle, step_b, idle")
	assert_eq(walk.sheet_of(2), 0)
	assert_almost(walk.duration_ms(), 500.0)
	var attack := def.clip(&"attack")
	assert_eq(attack.strike, 1)
	assert_false(attack.loop)
	assert_eq(attack.ref_speed, 0.0, "none")
	assert_eq(def.pose_cell(&"strike"), Vector2i(0, 4))
	assert_eq(def.pose_cell(&"nope"), Vector2i(-1, -1))


func test_optional_fields_take_their_defaults() -> void:
	var d := _good()
	for key in ["plate_height", "footprint", "motion", "skills", "meta"]:
		d.erase(key)
	d["face"].erase("mirror")
	var def := _def(d)
	assert_eq(def.plate_height, SpriteSetDef.DEFAULT_PLATE_HEIGHT_PX, "72 unless the set says")
	assert_eq(def.pick, Rect2(-20, 0, 40, 76), "pick is never derived: it is what the set wrote")
	assert_eq(def.footprint_px(), TokenSizing.ring_radius(def.pick.size.x), "derived from the pick width")
	assert_eq([def.idle_bob_px, def.walk_bob_px, def.idle_bob_hz], [0.0, 0.0, SpriteSetDef.DEFAULT_IDLE_BOB_HZ])
	assert_eq(def.clip_for_skill("anything", "Any"), &"attack", "the default clip of a skill")
	assert_eq(def.dir_entry(6), Vector2i(0, 0), "no mirror table: W takes the nearest stored sector (S, ahead of N on a tie), unflipped")


func test_an_explicit_footprint_is_the_ring_radius() -> void:
	var d := _good()
	d["footprint"] = 25.0
	assert_eq(_def(d).footprint_px(), 25.0)


func test_an_error_names_its_rule_first_and_every_broken_rule_is_reported() -> void:
	var d := _good()
	d["cell"] = [100.0, 112.0]
	d["pivot"] = [60.0, 104.0]
	d["clips"].erase("idle")
	d["face"]["mirror"] = {"W": "SW"}
	var errors := SpriteSetDef.validate(d)
	for rule in ["R3", "R6", "R8"]:
		assert_true(_has_rule(errors, rule), "%s is reported: %s" % [rule, errors])
	for e in errors:
		var colon := e.find(": ")
		assert_true(colon >= 2 and e.begins_with("R") and e.substr(1, colon - 1).is_valid_int(), "starts with a rule id: %s" % e)


# --- every rule, broken on purpose --------------------------------------------------------------------------------------

func test_r1_the_format_is_the_integer_one_and_the_id_is_a_name() -> void:
	_breaks("R1", func(d): d.erase("format"), "no format")
	_breaks("R1", func(d): d["format"] = 2.0, "format 2")
	_breaks("R1", func(d): d["format"] = "1", "a string format")
	_breaks("R1", func(d): d["format"] = 1.5, "format 1.5")
	_breaks("R1", func(d): d["format"] = true, "a boolean format")
	_breaks("R1", func(d): d.erase("id"), "no id")
	_breaks("R1", func(d): d["id"] = "Warlord", "a capital")
	_breaks("R1", func(d): d["id"] = "wa", "two characters")
	_breaks("R1", func(d): d["id"] = "1warlord", "a leading digit")
	_breaks("R1", func(d): d["id"] = "war-lord", "a hyphen")
	_breaks("R1", func(d): d["id"] = "a".repeat(42), "42 characters")
	_breaks("R1", func(d): d["id"] = 7.0, "a number")
	var edge := _good()
	edge["id"] = "abc"
	assert_not_null(SpriteSetDef.from_dict(edge), "3 characters is the shortest id")
	edge["id"] = "a" + "b_9".repeat(13) + "z"
	assert_eq(String(edge["id"]).length(), 41)
	assert_not_null(SpriteSetDef.from_dict(edge), "41 characters is the longest id: %s" % [SpriteSetDef.validate(edge)])


func test_r2_the_scale_is_required_and_positive() -> void:
	_breaks("R2", func(d): d.erase("scale"), "no scale")
	_breaks("R2", func(d): d["scale"] = 0.0, "scale 0")
	_breaks("R2", func(d): d["scale"] = -1.0, "a negative scale")
	_breaks("R2", func(d): d["scale"] = "1", "a string scale")
	var d := _good()
	d["scale"] = 0.25
	assert_not_null(SpriteSetDef.from_dict(d), "a master's 1/k is fine")


func test_r3_the_cell_is_whole_texels_in_multiples_of_16() -> void:
	_breaks("R3", func(d): d["cell"] = [100.0, 112.0], "width 100")
	_breaks("R3", func(d): d["cell"] = [128.0, 100.0], "height 100")
	_breaks("R3", func(d): d["cell"] = [128.0], "one number")
	_breaks("R3", func(d): d["cell"] = [128.0, 112.0, 1.0], "three numbers")
	_breaks("R3", func(d): d["cell"] = [0.0, 0.0], "zero")
	_breaks("R3", func(d): d["cell"] = [128.5, 112.0], "a fraction")
	_breaks("R3", func(d): d["cell"] = ["128", 112.0], "a string")
	_breaks("R3", func(d): d.erase("cell"), "no cell")


func test_r4_the_pivot_is_whole_texels_with_the_feet_in_the_middle_column() -> void:
	var errors := _errors_after(func(d): d["pivot"] = [60.0, 104.0])
	assert_true(_has_rule(errors, "R4") and _mentions(errors, "pivot.x"), "off-centre feet would jump when a row is mirrored: %s" % [errors])
	_breaks("R4", func(d): d["pivot"] = [64.0, 112.0], "y == cell.y")
	_breaks("R4", func(d): d["pivot"] = [64.0, 113.0], "y below the cell")
	_breaks("R4", func(d): d["pivot"] = [64.0, -1.0], "a negative y")
	_breaks("R4", func(d): d["pivot"] = [64.5, 104.0], "a fractional x")
	_breaks("R4", func(d): d["pivot"] = [64.0, 104.5], "a fractional y")
	_breaks("R4", func(d): d["pivot"] = [64.0], "one number")
	_breaks("R4", func(d): d.erase("pivot"), "no pivot")
	var d := _good()
	d["pivot"] = [64.0, 0.0]
	assert_not_null(SpriteSetDef.from_dict(d), "0 <= y: the top row is allowed")
	d["pivot"] = [64.0, 111.0]
	assert_not_null(SpriteSetDef.from_dict(d), "y < cell.y: the last row is allowed")


func test_r5_pick_is_required_on_the_feet_and_symmetric() -> void:
	_breaks("R5", func(d): d.erase("pick"), "no pick (there is no derived default)")
	_breaks("R5", func(d): d["pick"] = [-20.0, 0.0, 40.0], "three numbers")
	_breaks("R5", func(d): d["pick"] = [-20.0, 0.0, 40.0, "76"], "a string")
	_breaks("R5", func(d): d["pick"] = [-10.0, 0.0, 40.0, 76.0], "x not -w / 2")
	_breaks("R5", func(d): d["pick"] = [-20.001, 0.0, 40.0, 76.0], "x a hair off -w / 2 (exact, like the Python validator)")
	_breaks("R5", func(d): d["pick"] = [-20.0, 2.0, 40.0, 76.0], "y not 0")
	_breaks("R5", func(d): d["pick"] = [0.0, 0.0, 0.0, 76.0], "w 0")
	_breaks("R5", func(d): d["pick"] = [-20.0, 0.0, 40.0, 0.0], "h 0")
	_breaks("R5", func(d): d["pick"] = [20.0, 0.0, -40.0, 76.0], "a negative w")
	var d := _good()
	d["pick"] = [-7.2, 0.0, 14.4, 64.8]
	assert_not_null(SpriteSetDef.from_dict(d), "fractions are fine: %s" % [SpriteSetDef.validate(d)])


func test_r6_the_faces_are_distinct_compass_names_and_mirrors_of_stored_ones() -> void:
	_breaks("R6", func(d): d.erase("face"), "no face")
	_breaks("R6", func(d): d["face"].erase("stored"), "no stored")
	_breaks("R6", func(d): d["face"]["stored"] = [], "no stored directions")
	_breaks("R6", func(d): d["face"]["stored"] = ["S", "SE", "E", "NE", "NNE"], "NNE")
	_breaks("R6", func(d): d["face"]["stored"] = ["S", "se"], "lower case")
	_breaks("R6", func(d): d["face"]["stored"] = ["S", "S", "E", "NE", "N"], "a direction twice")
	_breaks("R6", func(d): d["face"]["mirror"] = {"WNW": "E"}, "an unknown mirrored name")
	_breaks("R6", func(d): d["face"]["mirror"] = [], "a mirror that is not an object")
	var errors := _errors_after(func(d): d["face"]["mirror"] = {"W": "SW"})
	assert_true(_has_rule(errors, "R6") and _mentions(errors, "not in face.stored"), "SW is not stored: %s" % [errors])
	_breaks("R6", func(d): d["face"]["mirror"] = {"W": "NW"}, "a mirror of a mirror")
	_breaks("R6", func(d): d["face"]["mirror"] = {"E": "S"}, "a stored sector that is also mirrored")


func test_r7_sheets_are_files_next_to_the_json_sized_by_poses_and_rows() -> void:
	_breaks("R7", func(d): d["sheets"] = [], "no sheets")
	_breaks("R7", func(d): d.erase("sheets"), "no sheets key")
	_breaks("R7", func(d): d["sheets"][0].erase("file"), "no file")
	_breaks("R7", func(d): d["sheets"][0]["file"] = "../other/warlord.png", "a file with ../")
	_breaks("R7", func(d): d["sheets"][0]["file"] = "sub/warlord.png", "a file in a folder")
	_breaks("R7", func(d): d["sheets"][0]["file"] = "sub\\warlord.png", "a file with a backslash")
	_breaks("R7", func(d): d["sheets"][0]["file"] = "..", "the parent folder")
	_breaks("R7", func(d): d["sheets"][0]["size"] = [800.0, 560.0], "6 poses x 128 = 768")
	_breaks("R7", func(d): d["sheets"][0]["size"] = [768.0, 448.0], "5 rows x 112 = 560")
	_breaks("R7", func(d): d["sheets"][0].erase("size"), "no size")
	_breaks("R7", func(d): d["sheets"][0]["poses"] = ["idle", "step_a"], "fewer poses, same size")
	_breaks("R7", func(d): d["face"] = {"stored": ["S", "E"]}, "fewer rows, same size")
	_breaks("R7", func(d): d["sheets"][0]["poses"] = [], "no poses")
	_breaks("R7", func(d): d["sheets"][0]["poses"] = ["idle", 3.0, "step_b", "windup", "strike", "hit"], "a pose that is not a name")
	var errors := _errors_after(func(d): d["sheets"][0]["poses"] = ["idle", "idle", "step_b", "windup", "strike", "hit"])
	assert_true(_has_rule(errors, "R7") and _mentions(errors, "already defined"), "a pose name is unique within the set: %s" % [errors])
	var other := _errors_after(func(d): d["sheets"] = [
			{"file": "a.png", "size": [384.0, 560.0], "poses": ["idle", "step_a", "step_b"]},
			{"file": "b.png", "size": [384.0, 560.0], "poses": ["windup", "strike", "idle"]}])
	assert_true(_has_rule(other, "R7"), "unique across the WHOLE set, not per sheet: %s" % [other])


func test_r7_a_sheet_side_is_at_most_2048() -> void:
	var wide := _good()
	var poses: Array = []
	for i in 16:
		poses.append("pose_%d" % i)
	wide["sheets"][0]["poses"] = poses.duplicate()
	wide["sheets"][0]["size"] = [2048.0, 560.0]
	wide["clips"] = {"idle": {"frames": ["pose_0"], "fps": 1, "loop": true}}
	assert_not_null(SpriteSetDef.from_dict(wide), "16 x 128 = 2048 is allowed: %s" % [SpriteSetDef.validate(wide)])
	wide["sheets"][0]["poses"].append("pose_16")
	wide["sheets"][0]["size"] = [2176.0, 560.0]
	var errors := SpriteSetDef.validate(wide)
	assert_true(_has_rule(errors, "R7") and _mentions(errors, "2048"), "17 x 128 = 2176 is too wide: %s" % [errors])
	var tall := _good()
	tall["cell"] = [128.0, 512.0]
	tall["pivot"] = [64.0, 480.0]
	tall["sheets"][0]["size"] = [768.0, 2560.0]
	errors = SpriteSetDef.validate(tall)
	assert_true(_has_rule(errors, "R7") and _mentions(errors, "2048"), "5 x 512 = 2560 is too tall: %s" % [errors])


func test_r8_clips_have_idle_known_poses_a_rate_and_a_loop_flag() -> void:
	_breaks("R8", func(d): d["clips"].erase("idle"), "no idle clip")
	_breaks("R8", func(d): d.erase("clips"), "no clips")
	_breaks("R8", func(d): d["clips"]["walk"] = "walk", "a clip that is not an object")
	_breaks("R8", func(d): d["clips"]["idle"]["frames"] = [], "no frames")
	var errors := _errors_after(func(d): d["clips"]["attack"]["frames"] = ["windup", "lunge"])
	assert_true(_has_rule(errors, "R8") and _mentions(errors, "lunge") and _mentions(errors, "clips.attack.frames"), "naming the pose and the path: %s" % [errors])
	_breaks("R8", func(d): d["clips"]["walk"]["fps"] = 0.0, "fps 0")
	_breaks("R8", func(d): d["clips"]["walk"].erase("fps"), "no fps")
	_breaks("R8", func(d): d["clips"]["walk"].erase("loop"), "no loop (it is required)")
	_breaks("R8", func(d): d["clips"]["walk"]["loop"] = "yes", "a string loop")
	_breaks("R8", func(d): d["clips"]["walk"]["loop"] = 1.0, "a numeric loop")
	_breaks("R8", func(d): d["clips"]["attack"]["strike"] = 2.0, "strike past the last frame (frames 0..1)")
	_breaks("R8", func(d): d["clips"]["attack"]["strike"] = -1.0, "a negative strike")
	_breaks("R8", func(d): d["clips"]["attack"]["strike"] = 0.5, "a fractional strike")
	_breaks("R8", func(d): d["clips"]["walk"]["ref_speed"] = -1.0, "a negative ref_speed")
	_breaks("R8", func(d): d["clips"]["walk"]["ref_speed"] = 0.0, "ref_speed 0")


func test_r9_the_optional_fields_are_checked_when_present() -> void:
	_breaks("R9", func(d): d["plate_height"] = -3.0, "a negative plate_height")
	_breaks("R9", func(d): d["plate_height"] = 0.0, "plate_height 0")
	_breaks("R9", func(d): d["footprint"] = 0.0, "footprint 0")
	_breaks("R9", func(d): d["footprint"] = "wide", "a string footprint")
	_breaks("R9", func(d): d["skills"] = [], "skills that is not an object")
	_breaks("R9", func(d): d["skills"]["default"] = 5.0, "a default that is not a string")
	_breaks("R9", func(d): d["skills"]["class"] = [], "a class table that is not an object")
	_breaks("R9", func(d): d["skills"]["class"] = {"Magic": 3.0}, "a class entry that is not a clip name")
	_breaks("R9", func(d): d["skills"]["skill"] = {"fireball": ["cast"]}, "a skill entry that is not a clip name")
	_breaks("R9", func(d): d["motion"] = [], "motion that is not an object")
	_breaks("R9", func(d): d["motion"]["walk_bob_px"] = -1.0, "a negative motion number")
	_breaks("R9", func(d): d["motion"]["idle_bob_px"] = "1", "a string motion number")
	_breaks("R9", func(d): d["meta"] = "by hand", "meta that is not an object")
	_breaks("R9", func(d): d["meta"] = [], "meta that is an array")
	var errors := _errors_after(func(d): d["motion"]["walk_bob_px"] = -1.0)
	assert_true(_mentions(errors, "motion.walk_bob_px"), "naming the field: %s" % [errors])


func test_r10_nulls_never_reach_the_parser_because_the_loader_strips_them() -> void:
	# Python reports a producer's null as R10. The client strips nulls (Wire.strip_nulls in Assets) before it validates, so an
	# optional field that is null is simply absent, and a required one that is null reads as missing.
	var d := _good()
	d["footprint"] = null
	d["meta"]["generator"] = null
	d["skills"]["class"]["Magic"] = null
	assert_eq(SpriteSetDef.validate(Wire.strip_nulls(d)), [] as Array[String], "optional nulls vanish")
	var e := _good()
	e["pick"] = null
	var errors := SpriteSetDef.validate(Wire.strip_nulls(e))
	assert_true(_has_rule(errors, "R5"), "a null required field is a missing one: %s" % [errors])
	for message in errors:
		assert_false(message.begins_with("R10"), "the client never reports R10")


# --- the shared negative cases (the Python pipeline runs the same list) -------------------------------------------------

## The absolute path of a pipeline fixture file, from the project folder (res://) up to the repo and down into art/.
func _pipeline_path(relative: String) -> String:
	return ProjectSettings.globalize_path("res://").path_join(PIPELINE_FIXTURES).path_join(relative).simplify_path()


## Applies one mutation ({op: "set"|"delete", path: [keys or indices], value}) to `doc` in place; false (with a failed
## assertion) when the path does not lead anywhere.
func _mutate(doc: Variant, mutation: Dictionary, label: String) -> bool:
	var path: Array = mutation.get("path", [])
	var op := String(mutation.get("op", ""))
	if path.is_empty() or not (op in ["set", "delete"]) or (op == "set" and not mutation.has("value")):
		assert_true(false, "%s: not a mutation this runner knows: %s" % [label, mutation])
		return false
	var parent: Variant = doc
	for i in path.size() - 1:
		parent = _child(parent, path[i])
		if parent == null:
			assert_true(false, "%s: the path %s leads nowhere at %s" % [label, path, var_to_str(path[i])])
			return false
	var last: Variant = path[path.size() - 1]
	if parent is Array:
		if not (last is float or last is int) or int(last) < 0 or int(last) >= (parent as Array).size():
			assert_true(false, "%s: index %s is outside the array of %s" % [label, var_to_str(last), (parent as Array).size()])
			return false
		if op == "set":
			parent[int(last)] = _copy_of(mutation["value"])
		else:
			(parent as Array).remove_at(int(last))
	elif parent is Dictionary:
		if op == "set":
			parent[last] = _copy_of(mutation["value"])
		else:
			(parent as Dictionary).erase(last)
	else:
		assert_true(false, "%s: the parent of %s is neither an object nor an array" % [label, var_to_str(last)])
		return false
	return true


# The value to write: a deep copy of a collection (the cases may be constants, which are read-only).
func _copy_of(value: Variant) -> Variant:
	return value.duplicate(true) if value is Dictionary or value is Array else value


func _child(node: Variant, key: Variant) -> Variant:
	if node is Array and (key is float or key is int) and int(key) >= 0 and int(key) < (node as Array).size():
		return node[int(key)]
	if node is Dictionary and (node as Dictionary).has(key):
		return node[key]
	return null


## Runs every case against a copy of `base` the way the loader would read it (nulls stripped first) and checks accept / reject
## and, for a rejected case, that an error starts with the case's rule id. A producer's null (R10, "python_only") is judged by
## what is left once the loader has stripped it: see _run_python_only_case.
func _run_cases(base: Dictionary, cases: Array, source: String) -> void:
	assert_true(cases.size() > 0, "%s has cases" % source)
	for case in cases:
		var label := "%s: %s" % [source, case.get("name", "?")]
		var rule := String(case.get("rule", ""))
		var doc: Dictionary = base.duplicate(true)
		var applied := true
		for mutation in case.get("mutate", []):
			applied = _mutate(doc, mutation, label) and applied
		if not applied:
			continue
		Wire.strip_nulls(doc)
		var errors := SpriteSetDef.validate(doc)
		var def := SpriteSetDef.from_dict(doc)
		if case.get("python_only", false) or rule == "R10":
			_run_python_only_case(doc, errors, def, label)
		elif case.get("valid", false):
			assert_eq(errors, [] as Array[String], "%s should be accepted" % label)
			assert_not_null(def, "%s should give a set" % label)
		else:
			assert_null(def, "%s should be refused" % label)
			assert_true(_has_rule(errors, rule), "%s should break %s, got %s" % [label, rule, errors])


# A case only the producer's validator can judge as written (Python reports a null as R10 and refuses to write the set). The
# client has stripped the nulls before it validates, so it never reports R10: it sees a valid set, unless a null is left inside
# a list (Wire.strip_nulls keeps the slots of a list so its indices hold), where whichever rule that slot breaks refuses it.
func _run_python_only_case(stripped: Dictionary, errors: Array[String], def: SpriteSetDef, label: String) -> void:
	assert_false(_has_rule(errors, "R10"), "%s: the client never reports R10" % label)
	if _has_null(stripped):
		assert_null(def, "%s: a null left in a list is refused (%s)" % [label, errors])
	else:
		assert_eq(errors, [] as Array[String], "%s: without its nulls the set is valid" % label)
		assert_not_null(def, "%s: and gives a set" % label)


func _has_null(value: Variant) -> bool:
	if value == null:
		return true
	if value is Dictionary:
		for key in value:
			if _has_null(value[key]):
				return true
	elif value is Array:
		for item in value:
			if _has_null(item):
				return true
	return false


func test_the_inline_cases_run_in_the_shared_cases_schema() -> void:
	_run_cases(_good(), INLINE_CASES, "inline")
	# And read back from JSON text, as set_cases.json is: indices and values arrive as floats.
	_run_cases(_good(), JSON.parse_string(JSON.stringify(INLINE_CASES)), "inline through JSON")


func test_the_pipelines_shared_cases_give_the_same_verdicts() -> void:
	var base_path := _pipeline_path("sprite_set_fixture/set.json")
	var cases_path := _pipeline_path("set_cases.json")
	if not FileAccess.file_exists(cases_path) or not FileAccess.file_exists(base_path):
		print("        (SKIPPED: %s or %s does not exist yet; stream A writes them)" % [cases_path, base_path])
		assert_true(true, "shared cases absent: nothing to run")
		return
	var base: Variant = JSON.parse_string(FileAccess.get_file_as_string(base_path))
	var cases: Variant = JSON.parse_string(FileAccess.get_file_as_string(cases_path))
	if cases is Dictionary and (cases as Dictionary).has("cases"):
		cases = cases["cases"]
	assert_true(base is Dictionary, "the base fixture is a JSON object")
	assert_true(cases is Array, "set_cases.json is a list of cases")
	if not (base is Dictionary and cases is Array):
		return
	assert_eq(SpriteSetDef.validate(base), [] as Array[String], "the base fixture is itself a valid set")
	_run_cases(base, cases, "set_cases.json")


## The contract test shared with the Python pipeline: the client's parser accepts the pipeline's own fixture set, and the
## files it names exist next to it with the sizes it declares. The fixture lives only in art/ (no copy in this project).
func test_the_pipelines_fixture_set_is_accepted() -> void:
	var dir := _pipeline_path("sprite_set_fixture")
	var path := dir.path_join("set.json")
	if not FileAccess.file_exists(path):
		print("        (SKIPPED: %s does not exist; the repo's art/ folder is not next to the project)" % path)
		assert_true(true, "fixture absent: nothing to check")
		return
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	assert_true(data is Dictionary, "set.json is a JSON object")
	var errors: Array[String] = []
	var def := SpriteSetDef.parse(Wire.strip_nulls(data), dir, errors)
	assert_not_null(def, "the client accepts the pipeline's set: %s" % "; ".join(errors))
	if def == null:
		return
	assert_not_null(def.clip(SpriteSetDef.REQUIRED_CLIP))
	for i in def.sheet_count():
		var png := def.sheet_url(i)
		assert_true(FileAccess.file_exists(png), "sheet %s sits next to set.json" % png)
		var img := Image.load_from_file(png)
		assert_not_null(img, "%s decodes" % png)
		if img != null:
			assert_eq(Vector2i(img.get_size()), def.sheet_size(i), "%s is as big as set.json says" % png)


# --- addressing ---------------------------------------------------------------------------------------------------------

func test_cells_are_addressed_in_the_sheet_by_column_and_row() -> void:
	var def := _def()
	var sheet := Vector2(def.sheet_size(0))
	assert_eq(def.cell_uv(0, 0, 0), Rect2(0.0, 0.0, 128.0 / 768.0, 112.0 / 560.0), "top-left")
	var last := def.cell_uv(0, 5, 4)
	assert_almost(last.position.x, 640.0 / 768.0, 1e-6)
	assert_almost(last.position.y, 448.0 / 560.0, 1e-6)
	assert_almost(last.end.x, 1.0, 1e-6, "the bottom-right cell ends exactly at the sheet's corner")
	assert_almost(last.end.y, 1.0, 1e-6)
	# In texels it is col * cell, row * cell, whatever the sheet.
	for cell in [Vector2i(0, 0), Vector2i(5, 0), Vector2i(0, 4), Vector2i(3, 2)]:
		var uv := def.cell_uv(0, cell.x, cell.y)
		assert_vec_almost(uv.position * sheet, Vector2(cell.x * 128, cell.y * 112), 1e-3, "cell %s" % cell)
		assert_vec_almost(uv.size * sheet, Vector2(128, 112), 1e-3)


func test_cells_of_a_second_sheet_use_that_sheets_own_size() -> void:
	var d := _good()
	d["sheets"] = [
		{"file": "a.png", "size": [384.0, 560.0], "poses": ["idle", "step_a", "step_b"]},
		{"file": "b.png", "size": [384.0, 560.0], "poses": ["windup", "strike", "hit"]}]
	var def := _def(d)
	assert_eq(def.sheet_count(), 2)
	assert_eq(def.pose_cell(&"hit"), Vector2i(1, 2), "sheet 1, column 2")
	assert_eq(def.clip(&"attack").sheet_of(1), 1)
	assert_eq(def.cell_uv(1, 2, 4), Rect2(256.0 / 384.0, 448.0 / 560.0, 128.0 / 384.0, 112.0 / 560.0))


# --- directions ---------------------------------------------------------------------------------------------------------

func _entries(def: SpriteSetDef) -> Array:
	var out: Array = []
	for sector in 8:
		var e := def.dir_entry(sector)
		out.append([e.x, e.y])
	return out


func _with_faces(stored: Array, mirror: Dictionary) -> SpriteSetDef:
	var d := _good()
	d["face"] = {"stored": stored, "mirror": mirror}
	d["sheets"][0]["size"] = [768.0, 112.0 * stored.size()]
	return _def(d)


func test_five_stored_directions_mirror_the_other_three() -> void:
	var def := _def()
	#                      S      SE     E      NE     N      NW     W      SW
	assert_eq(_entries(def), [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [3, 1], [2, 1], [1, 1]],
			"NW from NE, W from E, SW from SE, flipped")


func test_eight_stored_directions_need_no_mirror() -> void:
	var def := _with_faces(["S", "SE", "E", "NE", "N", "NW", "W", "SW"], {})
	assert_eq(_entries(def), [[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0]])


func test_the_row_order_is_the_order_listed_not_the_compass_order() -> void:
	var def := _with_faces(["N", "E", "S"], {"W": "E"})
	assert_eq(def.dir_entry(0), Vector2i(2, 0), "S is the third row")
	assert_eq(def.dir_entry(4), Vector2i(0, 0), "N is the first")
	assert_eq(def.dir_entry(6), Vector2i(1, 1), "W is E flipped")


func test_a_four_direction_set_resolves_the_diagonals_to_the_nearest_stored_one() -> void:
	var def := _with_faces(["S", "E", "N", "W"], {})
	# S E N W are rows 0..3; each diagonal sits between two stored sectors and takes the next one counter-clockwise.
	assert_eq(_entries(def), [[0, 0], [1, 0], [1, 0], [2, 0], [2, 0], [3, 0], [3, 0], [0, 0]])


func test_two_stored_directions_cover_the_circle() -> void:
	var def := _with_faces(["S", "N"], {})
	# SE is next to S; E is equally far from S and N (the next one counter-clockwise, N, wins); W likewise goes to S.
	assert_eq(_entries(def), [[0, 0], [0, 0], [1, 0], [1, 0], [1, 0], [1, 0], [0, 0], [0, 0]])


func test_one_stored_direction_is_every_direction() -> void:
	var def := _with_faces(["S"], {})
	for sector in 8:
		assert_eq(def.dir_entry(sector), Vector2i(0, 0), "sector %d" % sector)


func test_a_nearest_sector_that_is_mirrored_stays_mirrored() -> void:
	var def := _with_faces(["E"], {"W": "E"})
	assert_eq(def.dir_entry(0), Vector2i(0, 0), "S: E (2 away, ahead) beats W (2 away, behind)")
	assert_eq(def.dir_entry(4), Vector2i(0, 1), "N: W (2 away, ahead) is E flipped")
	assert_eq(def.dir_entry(5), Vector2i(0, 1), "NW is next to W")
	assert_eq(def.dir_entry(3), Vector2i(0, 0), "NE is next to E")


func test_dir_entry_wraps_any_sector_number() -> void:
	var def := _def()
	assert_eq(def.dir_entry(8), def.dir_entry(0))
	assert_eq(def.dir_entry(-1), def.dir_entry(7))
	assert_eq(def.dir_entry(11), def.dir_entry(3))


# --- rects --------------------------------------------------------------------------------------------------------------

func test_the_quad_is_the_whole_cell_with_the_feet_at_the_pivot() -> void:
	var def := _def()
	assert_eq(def.quad_rect_px(), Rect2(-64, -8, 128, 112), "foot-relative, y up: the whole cell, 8 texels (112 - 104) under the foot line")
	assert_eq(def.quad_rect_px().end.y, 104.0, "the head room above the feet is the pivot's y")
	assert_eq(def.pick, Rect2(-20, 0, 40, 76), "world px, as declared")


func test_a_quarter_scale_set_shrinks_the_quad_not_the_declared_pick() -> void:
	var d := _good()
	d["scale"] = 0.25
	var def := _def(d)
	assert_eq(def.quad_rect_px(), Rect2(-16, -2, 32, 28), "texels x scale")
	assert_eq(def.pick, Rect2(-20, 0, 40, 76), "pick is already in world px")
	d.erase("footprint")
	assert_eq(_def(d).footprint_px(), TokenSizing.ring_radius(40.0), "the default ring follows the declared pick width")


# --- skills -------------------------------------------------------------------------------------------------------------

func test_a_cast_picks_its_clip_by_skill_then_class_then_default() -> void:
	var d := _good()
	d["skills"] = {"default": "attack", "class": {"Magic": "cast", "Combat": "attack"}, "skill": {"fireball": "cast_big"}}
	var def := _def(d)
	assert_eq(def.clip_for_skill("fireball", "Magic"), &"cast_big", "the skill id wins")
	assert_eq(def.clip_for_skill("bolt", "Magic"), &"cast", "then its class")
	assert_eq(def.clip_for_skill("bolt", "Warrior"), &"attack", "then the default")
	assert_eq(def.clip_for_skill("", ""), &"attack", "an unknown skill is the default too")
	d["skills"]["default"] = "cast"
	assert_eq(_def(d).clip_for_skill("", ""), &"cast")
	assert_eq(_def(d).clip_for_skill("auto_attack_melee", "Combat"), &"attack")


func test_the_walk_sway_is_read_in_degrees() -> void:
	var d := _good()
	d["motion"]["walk_sway_deg"] = 5.0
	var def := SpriteSetDef.from_dict(d)
	assert_not_null(def)
	assert_almost(def.walk_sway_rad, deg_to_rad(5.0), 1e-6)
	assert_eq(_def().walk_sway_rad, 0.0, "no walk_sway_deg: no rock")
