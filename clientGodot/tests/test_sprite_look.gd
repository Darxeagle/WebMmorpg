extends TestCase
## The per-NPC look of an animated sprite set (SpriteLook: scale, brightness, contrast, hue) and how it reaches the NPC: the NpcSpawn `sprite`
## object -> NpcModel, and the set the server names -> Assets.sprite_set_by_id (/sprites/<id>/set.json, no index). Drawing it: test_animated_tokens.gd.

const SET_PATH := "/sprites/wolf/set.json"

var fetched: Array = []
var answers: Dictionary = {}


func before_each() -> void:
	Assets.clear_sprite_sets()
	fetched.clear()
	answers.clear()
	Assets.set_sprite_json_fetcher(_fetch)


func after_each() -> void:
	Assets.clear_sprite_sets()


func _fetch(path: String) -> Variant:
	fetched.append(path)
	return answers.get(path)


func _spawn(extra: Dictionary) -> NpcModel:
	var base := {"objectId": -5, "name": "Wolf", "hp": 40, "maxHp": 40, "kind": "Monster", "pos": {"x": 1, "y": 2}}
	base.merge(extra)
	return NpcModel.from_spawn(base)


# --- SpriteLook ---------------------------------------------------------------------------------------------------------

func test_a_set_alone_is_neutral() -> void:
	var look := SpriteLook.from_wire({"set": "wolf"})
	assert_true(look.is_neutral())
	assert_eq([look.scale, look.brightness, look.contrast, look.hue_deg], [1.0, 1.0, 1.0, 0.0])


func test_the_four_numbers_are_read_from_the_wire() -> void:
	var look := SpriteLook.from_wire({"set": "wolf", "scale": 0.7, "brightness": 1.15, "contrast": 0.9, "hue": 150})
	assert_eq([look.scale, look.brightness, look.contrast, look.hue_deg], [0.7, 1.15, 0.9, 150.0])
	assert_false(look.is_neutral())
	assert_false(look.has_neutral_grade())
	assert_true(SpriteLook.from_wire({"scale": 1.3}).has_neutral_grade(), "a size alone leaves the colours")


func test_hue_wraps_and_bad_numbers_cannot_break_a_token() -> void:
	assert_almost(SpriteLook.from_wire({"hue": -90}).hue_deg, 270.0)
	assert_almost(SpriteLook.from_wire({"hue": 450}).hue_deg, 90.0)
	var wild := SpriteLook.from_wire({"scale": 0, "brightness": 99, "contrast": -3})
	assert_almost(wild.scale, SpriteLook.MIN_SCALE, 1e-6, "never zero: the token would vanish")
	assert_almost(wild.brightness, SpriteLook.MAX_GRADE, 1e-6)
	assert_almost(wild.contrast, 0.0, 1e-6)
	assert_almost(SpriteLook.from_wire({"scale": 50}).scale, SpriteLook.MAX_SCALE, 1e-6)
	assert_true(SpriteLook.from_wire({"scale": "big", "hue": null}).is_neutral(), "text and null are not numbers: neutral")


func test_only_an_object_is_a_look() -> void:
	for bad in [null, "wolf", 5, []]:
		assert_null(SpriteLook.from_wire(bad))


func test_equal_looks_are_equal() -> void:
	assert_true(SpriteLook.from_wire({"scale": 0.7}).equals(SpriteLook.from_wire({"scale": 0.7, "set": "x"})))
	assert_false(SpriteLook.from_wire({"scale": 0.7}).equals(SpriteLook.from_wire({"scale": 0.8})))
	assert_false(SpriteLook.from_wire({}).equals(null))


# --- the spawn packet ---------------------------------------------------------------------------------------------------

func test_a_spawn_with_a_sprite_names_the_set_and_the_look() -> void:
	var npc := _spawn({"sprite": {"set": "wolf", "scale": 0.7, "brightness": 1.15, "contrast": 0.9, "hue": 0}})
	assert_eq(npc.sprite_set_id, "wolf")
	assert_almost(npc.sprite_look.scale, 0.7)
	assert_almost(npc.sprite_look.brightness, 1.15)


func test_a_spawn_without_a_usable_sprite_has_none() -> void:
	for extra in [{}, {"sprite": null}, {"sprite": {"set": ""}}, {"sprite": {"set": "../evil"}}, {"sprite": {"set": 5}}, {"sprite": "wolf"}]:
		var npc := _spawn(extra)
		assert_eq(npc.sprite_set_id, "", "no set from %s" % [extra])
		assert_null(npc.sprite_look)


# --- the set the server names -------------------------------------------------------------------------------------------

func test_the_set_is_fetched_by_its_id_without_the_index() -> void:
	answers[SET_PATH] = ProcSpriteSet.build({"id": "wolf"})["json"]
	assert_null(Assets.sprite_set_by_id("wolf"), "the first look only starts the download")
	var def: SpriteSetDef = null
	for i in 5:
		await root.get_tree().process_frame
		def = Assets.sprite_set_by_id("wolf")
	assert_not_null(def)
	assert_eq(fetched, [SET_PATH], "set.json only: /sprites/index.json was never asked for")
	assert_true(Assets.sprite_set_by_id("wolf") == def, "the same parsed object every time")


func test_an_id_that_is_not_a_set_id_asks_nobody() -> void:
	for bad in ["", "..", "../x", "a/b", "Wolf", "w"]:
		assert_null(Assets.sprite_set_by_id(bad))
	assert_eq(fetched, [])


func test_a_set_put_in_by_id_is_found_without_any_network() -> void:
	var built := ProcSpriteSet.build({"id": "wolf"})
	Assets.put_sprite_set_by_id("wolf", built["def"], built["sheets"])
	assert_eq(Assets.sprite_set_by_id("wolf"), built["def"])
	assert_eq(fetched, [])
