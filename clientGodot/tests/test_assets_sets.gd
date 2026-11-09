extends TestCase
## Assets and animated sprite sets: the /sprites/index.json -> set.json -> sheets chain, with the HTTP fetch replaced by a
## counting stub (set_sprite_json_fetcher), so the "an absent index is not asked for in a storm" rule can be counted.

const ART := "/art-cache/15_demo.png"
const SET_PATH := "/sprites/demo/set.json"

## Lets the slow stub's pending downloads finish.
signal release

var fetched: Array = []        # every path the stub was asked for
var answers: Dictionary = {}   # path -> what the stub answers (a missing path answers null: not found)
var _saved_player_set := ""


func before_each() -> void:
	_saved_player_set = Config.player_set
	Config.set_player_set(Config.DEFAULT_PLAYER_SET)   # whatever the machine's --player-set / cfg says
	Assets.clear_sprite_sets()
	fetched.clear()
	answers.clear()
	Assets.set_sprite_json_fetcher(_fetch)


func after_each() -> void:
	Config.set_player_set(_saved_player_set)
	Assets.clear_sprite_sets()


func _fetch(path: String) -> Variant:
	fetched.append(path)
	return answers.get(path)


## A download that takes as long as the test wants (until `release`).
func _slow_fetch(path: String) -> Variant:
	fetched.append(path)
	await release
	return answers.get(path)


func _index_with(art: String, set_path: String) -> Dictionary:
	return {"format": 1.0, "sets": {art: set_path}}


## Polls like a view does, once per frame (the fetches are coroutines and finish between frames), and returns the last answer.
func _poll(art: String, frames: int = 4) -> SpriteSetDef:
	var def: SpriteSetDef = null
	for i in frames:
		def = Assets.sprite_set_for(art)
		await root.get_tree().process_frame
	return def


# --- the index document ---------------------------------------------------------------------------------------------------

func test_a_format_one_index_maps_art_urls_to_set_files() -> void:
	var parsed: Variant = Assets.parse_sprite_index(_index_with(ART, SET_PATH))
	assert_eq(parsed, {ART: SET_PATH})
	assert_eq(Assets.parse_sprite_index({"format": 1, "sets": {}}), {}, "an empty index is a valid index: no sets")


func test_anything_else_is_not_an_index() -> void:
	for bad in [null, "text", [], {}, {"sets": {}}, {"format": 2, "sets": {}}, {"format": 1}, {"format": 1, "sets": []}, {"format": "1", "sets": {}}]:
		assert_null(Assets.parse_sprite_index(bad), "not an index: %s" % [bad])


func test_index_entries_that_are_not_url_pairs_are_dropped() -> void:
	var parsed: Variant = Assets.parse_sprite_index({"format": 1, "sets": {ART: SET_PATH, "": "/sprites/x/set.json", "/art-cache/b.png": "", "/art-cache/c.png": 5}})
	assert_eq(parsed, {ART: SET_PATH})


# --- looking a set up ---------------------------------------------------------------------------------------------------

func test_no_art_url_is_no_set_and_asks_nobody() -> void:
	assert_null(Assets.sprite_set_for(""))
	assert_eq(fetched, [], "nothing to look up")


func test_a_set_put_in_by_tests_is_found_without_any_network() -> void:
	var built := ProcSpriteSet.register(ART)
	assert_eq(Assets.sprite_set_for(ART), built["def"])
	assert_eq(fetched, [], "the index was not even asked for")
	assert_null(Assets.sprite_set_for("/art-cache/other.png"), "any other art has no set (and asks the index)")


func test_a_registered_sets_sheets_come_out_as_the_textures_it_was_given() -> void:
	var built := ProcSpriteSet.register(ART)
	var def: SpriteSetDef = built["def"]
	assert_eq(Assets.sprite_sheet(def, 0), built["sheets"][0])
	assert_eq(Assets.sprite_sheet(def, 0).get_size(), Vector2(def.sheet_size(0)), "as big as set.json declares")


func test_a_sheet_that_is_not_the_declared_size_is_never_used() -> void:
	var built := ProcSpriteSet.build()
	var def: SpriteSetDef = built["def"]
	var wrong: Array[Texture2D] = [ImageTexture.create_from_image(Image.create_empty(64, 64, false, Image.FORMAT_RGBA8))]
	Assets.put_sprite_set(ART, def, wrong)
	assert_null(Assets.sprite_sheet(def, 0), "the cells would be misaddressed: refused (one warning)")
	assert_null(Assets.sprite_sheet(def, 0), "and it stays refused")


func test_the_index_is_fetched_once_then_the_set_then_nothing() -> void:
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	answers[SET_PATH] = ProcSpriteSet.build()["json"]
	assert_null(Assets.sprite_set_for(ART), "the first look only starts the index")
	var def := await _poll(ART, 6)
	assert_not_null(def, "then the set.json arrives and parses")
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH, SET_PATH])
	assert_eq(def.sheet_url(0), "/sprites/demo/proc_set.0.png", "sheets sit in the set.json's folder")
	await _poll(ART, 30)
	await _poll("/art-cache/unknown.png", 30)
	assert_eq(fetched.size(), 2, "30 more frames of polling cost nothing; art with no set is only a dictionary miss")
	assert_true(Assets.sprite_set_for(ART) == def, "the same parsed object every time")


func test_there_is_no_set_while_its_files_are_downloading_and_each_is_asked_for_once() -> void:
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	answers[SET_PATH] = ProcSpriteSet.build()["json"]
	Assets.set_sprite_json_fetcher(_slow_fetch)
	await _poll(ART, 30)
	assert_null(Assets.sprite_set_for(ART), "the index is still on its way")
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH], "one request however long it takes")
	release.emit()
	await _poll(ART, 5)
	assert_null(Assets.sprite_set_for(ART), "the index arrived, set.json is downloading: still no set (the static art stays)")
	await _poll(ART, 30)
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH, SET_PATH], "and it too is one request")
	release.emit()
	assert_not_null(await _poll(ART, 5), "set.json arrived and parsed")
	assert_eq(fetched.size(), 2)


func test_art_the_index_does_not_list_has_no_set() -> void:
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	await _poll("/art-cache/unknown.png")
	assert_null(Assets.sprite_set_for("/art-cache/unknown.png"))
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH], "set.json is only fetched for art that has one")


func test_an_absent_index_is_not_asked_for_every_frame() -> void:
	# The stub answers null for the index: a 404, the normal state until the first set is published.
	for frame in 120:
		assert_null(Assets.sprite_set_for(ART))
		assert_null(Assets.sprite_set_for("/art-cache/other.png"))
	await _poll(ART, 3)
	for frame in 120:
		Assets.sprite_set_for(ART)
		if frame % 40 == 0:
			await root.get_tree().process_frame
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH], "one request for hundreds of polls: no 404 storm")
	# A minute later it may ask again, once.
	Assets._failed_at[Assets.SPRITE_INDEX_PATH] = Clock.now_ms() - Assets.INDEX_RETRY_MS - 1.0
	for frame in 20:
		Assets.sprite_set_for(ART)
	await _poll(ART, 3)
	assert_eq(fetched.size(), 2, "retried after INDEX_RETRY_MS, and once")
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	Assets._failed_at[Assets.SPRITE_INDEX_PATH] = Clock.now_ms() - Assets.INDEX_RETRY_MS - 1.0
	await _poll(ART, 5)
	assert_eq(fetched.size(), 4, "the index appeared: loaded, and the set.json asked for")
	await _poll(ART, 5)
	assert_eq(fetched.size(), 4, "a loaded index is never fetched again this session")


func test_a_set_json_that_failed_to_download_is_retried_after_the_usual_delay_only() -> void:
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	await _poll(ART, 40)
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH, SET_PATH], "asked for once, answered with nothing")
	Assets._failed_at[SET_PATH] = Clock.now_ms() - Assets.RETRY_DELAY_MS - 1.0
	answers[SET_PATH] = ProcSpriteSet.build()["json"]
	var def := await _poll(ART)
	assert_not_null(def, "the retry got it")
	assert_eq(fetched.size(), 3)


func test_an_invalid_set_json_is_refused_once_and_the_static_art_stays() -> void:
	answers[Assets.SPRITE_INDEX_PATH] = _index_with(ART, SET_PATH)
	var broken: Dictionary = ProcSpriteSet.build()["json"].duplicate(true)
	broken["cell"] = [100, 100]
	answers[SET_PATH] = broken
	assert_null(await _poll(ART, 40), "no set")
	assert_eq(fetched, [Assets.SPRITE_INDEX_PATH, SET_PATH], "and not asked for again")
	answers[SET_PATH] = ProcSpriteSet.build()["json"]
	assert_null(await _poll(ART, 10), "a rejected set stays rejected for the session")


# --- the bundled player set and bundled textures --------------------------------------------------------------------------

func test_the_player_has_no_set_while_the_bundled_files_are_absent() -> void:
	if FileAccess.file_exists(Assets.player_set_path()):
		# The real set arrived: it must be usable (parsed, sheets imported); otherwise the player would silently fall back.
		assert_not_null(Assets.player_sprite_set(), "%s exists, so it must pass validation (see the warning above)" % Assets.player_set_path())
		return
	assert_null(Assets.player_sprite_set(), "no set: players keep the static sprite")
	assert_null(Assets.player_sprite_set(), "and the answer is remembered")


func test_the_bundled_warlord_set_is_a_valid_contract_set_with_its_atlas_imported() -> void:
	var path := Assets.player_set_path()
	assert_eq(path, "res://assets/player/warlord/set.json", "the default player set is the Warlord")
	assert_true(FileAccess.file_exists(path), "the pilot set is bundled with the client")
	var errors: Array[String] = []
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	assert_true(data is Dictionary)
	var parsed := SpriteSetDef.parse(data, path, errors)
	assert_eq(errors, [] as Array[String], "the shipped set.json breaks no R1-R10 rule")
	assert_not_null(parsed)
	var def := Assets.player_sprite_set()
	assert_not_null(def, "imported atlas + valid json: players wear the set")
	assert_eq(def.id, "warlord")
	assert_eq(def.stored, PackedStringArray(["E"]), "the bundled player set is ONE row of frames, drawn facing right")
	assert_true(def.is_one_row(), "so the client flips it by the heading (WorldSpace.facing_left), not by the sector table")
	assert_eq(def.dir_entry(6), Vector2i(0, 1), "W is the E row drawn flipped")
	assert_eq(def.sheet_size(0), Vector2i(512, 112), "4 poses x 1 row of 128 x 112 cells")
	for clip_name in [&"idle", &"walk", &"attack"]:
		assert_not_null(def.clip(clip_name), "clip %s" % clip_name)
	assert_null(def.clip(&"hit"), "four poses: there is no hit frame (a hit plays nothing)")
	# The walk is ONE drawn frame (the original sheet's step pose): the legs do not animate, the body
	# hops and rocks (motion.walk_bob_px / walk_sway_deg). A 4-frame cycle (contact/passing) was tried and looked poor.
	var walk := def.clip(&"walk")
	assert_eq(walk.frames, PackedStringArray(["walk"]))
	assert_true(def.walk_sway_rad > 0.0 and def.walk_bob_px > 0.0, "and it hops and rocks")
	assert_true(walk.loop)
	assert_eq(def.clip(&"attack").frames, PackedStringArray(["windup", "strike"]))
	assert_eq(def.cell, Vector2i(128, 112))
	assert_eq(def.pivot, Vector2(64, 104))
	assert_eq(def.pose_cell(&"idle"), Vector2i(0, 0))
	for i in walk.frame_count():
		assert_eq(def.pose_cell(StringName(walk.frames[i])), Vector2i(0, walk.column_of(i)), "frame %d is a cell of the one sheet" % i)
	assert_ne(def.pose_cell(&"walk"), def.pose_cell(&"idle"))
	assert_ne(def.pose_cell(&"windup"), def.pose_cell(&"strike"))
	var sheet := Assets.sprite_sheet(def, 0)
	assert_not_null(sheet, "the atlas is imported (see assets/player/warlord/*.import)")
	assert_eq(Vector2i(sheet.get_size()), def.sheet_size(0), "the atlas is the size set.json declares")


func test_the_player_set_path_is_built_from_a_valid_id_only() -> void:
	assert_eq(Assets.player_set_path(), "res://assets/player/warlord/set.json", "the default")
	assert_eq(Assets.player_set_path("knight"), "res://assets/player/knight/set.json", "an explicit id")
	Config.set_player_set("knight")
	assert_eq(Assets.player_set_path(), "res://assets/player/knight/set.json", "the configured id")
	assert_eq(Assets.player_set_path("warlord"), "res://assets/player/warlord/set.json", "an explicit id wins over the setting")
	for bad in ["../warlord", "war/lord", "War", "ab", "warlord\n", "a b", "warlord/../x", "..\\x"]:
		assert_eq(Assets.player_set_path(bad), "res://assets/player/warlord/set.json", "%s is not an id: the default set" % var_to_str(bad))


func test_the_player_set_can_be_put_in_for_tests() -> void:
	var built := ProcSpriteSet.build()
	Assets.put_player_sprite_set(built["def"], built["sheets"])
	assert_eq(Assets.player_sprite_set(), built["def"])
	Assets.clear_sprite_sets()
	if not FileAccess.file_exists(Assets.player_set_path()):
		assert_null(Assets.player_sprite_set(), "cleared")
	else:
		assert_true(true)


func test_a_bundled_texture_loads_from_res_with_its_import_settings() -> void:
	var tex := Assets.get_texture("res://assets/player/player_sprite.png")
	assert_not_null(tex)
	assert_eq(tex.get_size(), Vector2(29, 72))
	assert_true(Assets.get_texture("res://assets/player/player_sprite.png") == tex, "cached")
	assert_null(Assets.get_texture("res://assets/player/missing_atlas.png"), "a file that is not there is a miss, not an error")


# --- the repo's own index (shared/sprites/index.json): which NPC art wears which set ---------------------------------------------

## The fetch the web would do, answered from shared/ instead (the dev shortcut Assets._read_local already is).
func _repo_fetch(path: String) -> Variant:
	fetched.append(path)
	var bytes := Assets._read_local(path)
	return null if bytes.is_empty() else JSON.parse_string(bytes.get_string_from_utf8())


func _repo_index() -> Variant:
	if Config.shared_dir == "" or not FileAccess.file_exists(Config.shared_dir.path_join("sprites/index.json")):
		return null
	return Assets.parse_sprite_index(JSON.parse_string(FileAccess.get_file_as_string(Config.shared_dir.path_join("sprites/index.json"))))


func test_every_set_the_repos_index_publishes_is_valid_and_its_atlas_exists() -> void:
	if Config.shared_dir == "" or not FileAccess.file_exists(Config.shared_dir.path_join("sprites/index.json")):
		assert_true(true, "no shared/sprites next to the project: nothing to read")
		return
	var index: Variant = _repo_index()
	assert_not_null(index, "shared/sprites/index.json is a format-1 index")
	for art in index:
		var set_path: String = index[art]
		var bytes := Assets._read_local(set_path)
		assert_false(bytes.is_empty(), "%s (mapped from %s) exists under shared/" % [set_path, art])
		var data: Variant = JSON.parse_string(bytes.get_string_from_utf8())
		assert_true(data is Dictionary, "%s is a JSON object" % set_path)
		var errors: Array[String] = []
		var def := SpriteSetDef.parse(Wire.strip_nulls(data), set_path.get_base_dir(), errors)
		assert_eq(errors, [] as Array[String], "%s breaks no R1-R10 rule" % set_path)
		assert_not_null(def, set_path)
		if def == null:
			continue
		assert_not_null(def.clip(&"idle"), "%s has an idle clip" % set_path)
		for i in def.sheet_count():
			var png := Assets._read_local(def.sheet_url(i))
			assert_false(png.is_empty(), "the atlas %s exists" % def.sheet_url(i))
			var img := Image.new()
			assert_eq(img.load_png_from_buffer(png), OK, "%s decodes" % def.sheet_url(i))
			assert_eq(Vector2i(img.get_size()), def.sheet_size(i), "%s is the size %s declares" % [def.sheet_url(i), set_path])


# --- where /sprites/ is read from -----------------------------------------------------------------------------------------

func test_set_and_index_json_are_never_served_from_the_disk_cache_but_atlases_are() -> void:
	assert_true(Assets._is_volatile("/sprites/index.json"))
	assert_true(Assets._is_volatile("/sprites/warlord/set.json"))
	assert_true(Assets._is_volatile("/maps/hearthfield/hearthfield.client.json"))
	assert_false(Assets._is_volatile("/sprites/warlord/warlord.1a2b3c4d.png"), "content-hashed: immutable, cached forever")
	assert_false(Assets._is_volatile("/art-cache/15_demo.png"))


func test_sprites_are_read_straight_from_the_repo_in_dev() -> void:
	if Config.shared_dir == "" or not FileAccess.file_exists(Config.shared_dir.path_join("sprites/index.json")):
		assert_true(true, "no shared/sprites next to the project: nothing to read")
		return
	assert_false(Assets._read_local("/sprites/index.json").is_empty(), "/sprites/ is read from shared/ like /maps/ and /art-cache/")
	assert_true(Assets._read_local("/sprites/../../secret.txt").is_empty(), "and stays inside shared/")
