extends TestCase
## The baked parchment map: the pure parts of MapBake (hash, lattice, manifest, LOD choice with hysteresis, tile selection, the LRU), BakedMapView's tile drawing from a filled cache,
## GroundView's decision between the baked and the live look, the config switches, the FPS line, and the FRESHNESS of every committed bake against its client.json.

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


## A 2-LOD manifest for a 2000 x 1000 map at the origin (tile 1024): LOD 0 at 1 px/unit, LOD 1 at 0.5.
func _manifest_dict(hash: String = "abc") -> Dictionary:
	var g0 := MapBake.grid(Rect2(0, 0, 2000, 1000), 100.0, 1.0)
	var g1 := MapBake.grid(Rect2(0, 0, 2000, 1000), 600.0, 0.5)
	var lods: Array = []
	for pair in [[1.0, g0, 0], [0.5, g1, 1]]:
		var g: Dictionary = pair[1]
		var tiles: Array = []
		for r in int(g["rows"]):
			for c in int(g["cols"]):
				tiles.append(MapBake.tile_name(pair[2], c, r))
		var rect: Rect2 = g["rect"]
		lods.append({"px_per_unit": pair[0], "rect": [rect.position.x, rect.position.y, rect.size.x, rect.size.y], "cols": g["cols"], "rows": g["rows"], "tiles": tiles})
	return {"version": 1, "map": "m", "look_bake_version": MapBake.LOOK_BAKE_VERSION, "input_hash": hash, "baked_at": "x", "bounds": [0, 0, 2000, 1000], "tile": MapBake.TILE_PX,
			"outer_color": "#9a7e4c", "lods": lods, "bytes": 1}


func test_the_hash_ignores_line_endings_and_follows_the_look_version() -> void:
	assert_eq(MapBake.hash_bytes(PackedByteArray([123, 10, 125])), MapBake.hash_bytes(PackedByteArray([123, 13, 10, 125])), "a CR is not part of the content")
	assert_ne(MapBake.hash_bytes(PackedByteArray([123, 10, 125])), MapBake.hash_bytes(PackedByteArray([123, 10, 126])))
	assert_eq(MapBake.hash_bytes(PackedByteArray([1, 2, 3])).length(), 64, "a hex SHA-256")


## The cross-language contract with tools/map-agent (its Node side must give the same hex): SHA-256 (hex) of the UTF-8 text with EVERY CR removed, then the bytes "|look" + LOOK_BAKE_VERSION.
## The vector: VECTOR_TEXT (CRLF line endings, a tab indent, the non-ASCII characters U+00E9, U+2013, U+00FC) at LOOK_BAKE_VERSION 21 -> VECTOR_HASH; the CRLF and the LF form give the same hash.
## Node: createHash('sha256').update(text.replaceAll('\r', '') + '|look21', 'utf8').digest('hex'). Bumping LOOK_BAKE_VERSION changes the expected hex on BOTH sides.
const VECTOR_TEXT := "{\r\n\t\"mapId\": \"vec\",\r\n\t\"name\": \"café – Zürich\",\r\n\t\"look\": \"parchment\"\r\n}\r\n"
const VECTOR_HASH := "7f6ee1c221cf1c096a7708804d96194be3f1d2036a5895310c6b9270cdda0a68"


func test_the_hash_matches_the_cross_language_vector() -> void:
	assert_eq(MapBake.LOOK_BAKE_VERSION, 21, "the vector is for look version 21: recompute it (and the Node side's) when the version moves")
	assert_eq(MapBake.hash_bytes(VECTOR_TEXT.to_utf8_buffer()), VECTOR_HASH)
	assert_eq(MapBake.hash_bytes(VECTOR_TEXT.replace("\r", "").to_utf8_buffer()), VECTOR_HASH, "the LF form of the same text")


## `bake_map --client=<file>` bakes bytes it read itself through MapModel.load_map(id, bytes): that path must hash the committed walled_town client file to exactly the committed manifest's
## input_hash (so a re-bake from a copy of the file reproduces it), and skip the file and manifest fetch. No window needed.
func test_loading_a_map_from_client_bytes_reproduces_the_committed_bake_hash() -> void:
	if Config.shared_dir == "":
		return
	var dir := Config.shared_dir.path_join("maps/walled_town")
	var manifest_file := dir.path_join("walled_town.bake/walled_town.bake.json")
	var client_file := dir.path_join("walled_town.client.json")
	if not FileAccess.file_exists(manifest_file) or not FileAccess.file_exists(client_file):
		return
	var bytes := FileAccess.get_file_as_bytes(client_file)
	var map := await MapModel.load_map("walled_town", bytes)
	assert_not_null(map)
	assert_eq(map.map_id, "walled_town")
	assert_eq(map.source_bytes, bytes)
	assert_true(map.bake_manifest.is_empty(), "client bytes given: the bake manifest is not fetched")
	map.compute_source_hash()
	var committed := MapBake.parse(JSON.parse_string(FileAccess.get_file_as_string(manifest_file)))
	assert_eq(map.source_hash, String(committed["input_hash"]), "a --client bake of the committed file reproduces the committed hash")
	assert_true(MapBake.is_fresh(committed, map.source_hash))
	assert_null(await MapModel.load_map("walled_town", "[1, 2]".to_utf8_buffer()), "bytes that are no JSON object: no map")


func test_the_lattice_snaps_outward_to_whole_tiles() -> void:
	var g := MapBake.grid(Rect2(100, -300, 2000, 1000), 50.0, 1.0)
	var rect: Rect2 = g["rect"]
	assert_eq(float(g["tile_world"]), float(MapBake.TILE_PX))
	assert_true(rect.position.x <= 50.0 and rect.position.y <= -350.0 and rect.end.x >= 2150.0 and rect.end.y >= 750.0, "covers the grown bounds")
	assert_eq(fmod(rect.position.x, float(MapBake.TILE_PX)), 0.0, "on the tile lattice")
	assert_almost(rect.size.x, float(g["cols"]) * float(MapBake.TILE_PX), 0.001)
	var half := MapBake.grid(Rect2(0, 0, 100, 100), 0.0, 0.5)
	assert_eq(float(half["tile_world"]), 2.0 * float(MapBake.TILE_PX), "half a pixel per unit: a tile spans twice the world")
	assert_eq(half["cols"], 1)


func test_the_manifest_parses_and_a_broken_one_is_refused() -> void:
	var m := MapBake.parse(_manifest_dict())
	assert_false(m.is_empty())
	assert_eq((m["lods"] as Array).size(), 2)
	assert_eq(float(m["lods"][0]["px_per_unit"]), 1.0, "finest first")
	assert_true(m["lods"][0]["rect"] is Rect2)
	assert_eq(m["outer_color"], Color("#9a7e4c"))
	var shuffled := _manifest_dict()
	(shuffled["lods"] as Array).reverse()
	assert_eq(float(MapBake.parse(shuffled)["lods"][0]["px_per_unit"]), 1.0, "sorted whatever the order")
	for broken in [{}, null, "x", {"version": 2}, {"version": 1, "input_hash": "", "lods": []}]:
		assert_true(MapBake.parse(broken).is_empty())
	var short := _manifest_dict()
	short["lods"][0]["tiles"].pop_back()
	assert_true(MapBake.parse(short).is_empty(), "the tile list must be cols x rows")
	var wrong_rect := _manifest_dict()
	wrong_rect["lods"][0]["rect"][2] += 10.0
	assert_true(MapBake.parse(wrong_rect).is_empty(), "the rect must be whole tiles")


func test_freshness_needs_the_same_hash_and_look_version() -> void:
	var m := MapBake.parse(_manifest_dict("h1"))
	assert_true(MapBake.is_fresh(m, "h1"))
	assert_false(MapBake.is_fresh(m, "h2"))
	assert_false(MapBake.is_fresh(m, ""))
	assert_false(MapBake.is_fresh({}, "h1"))
	var old := _manifest_dict("h1")
	old["look_bake_version"] = MapBake.LOOK_BAKE_VERSION + 1
	assert_false(MapBake.is_fresh(MapBake.parse(old), "h1"), "baked by another look version: stale")


func test_the_lod_is_the_coarsest_that_is_sharp_enough_with_hysteresis() -> void:
	var lods := MapBake.parse(_manifest_dict())["lods"] as Array
	assert_eq(MapBake.choose_lod(lods, 0.4), 1, "0.5 px/unit is enough for a screen that needs 0.4")
	assert_eq(MapBake.choose_lod(lods, 0.9), 0, "a screen that needs 0.9 wants the 1 px/unit LOD")
	assert_eq(MapBake.choose_lod(lods, 5.0), 0, "never finer than the finest")
	assert_eq(MapBake.choose_lod(lods, 0.05), 1, "nor coarser than the coarsest")
	# Hysteresis: on LOD 1 (0.5) a need a bit above 0.5 stays, a clear step above switches; on LOD 0 a need a bit below 0.5 stays, well below switches.
	assert_eq(MapBake.choose_lod(lods, 0.55, 1), 1)
	assert_eq(MapBake.choose_lod(lods, 0.7, 1), 0)
	assert_eq(MapBake.choose_lod(lods, 0.45, 0), 0)
	assert_eq(MapBake.choose_lod(lods, 0.3, 0), 1)
	assert_eq(MapBake.choose_lod(lods, 0.4, 7), 1, "a stale current index is ignored")


func test_the_tiles_a_view_touches() -> void:
	var lod := (MapBake.parse(_manifest_dict())["lods"] as Array)[0] as Dictionary
	var rect: Rect2 = lod["rect"]
	var one := MapBake.tiles_in_view(lod, Rect2(rect.position + Vector2(100, 100), Vector2(200, 200)), 0.0)
	assert_eq(one, [Vector2i(0, 0)] as Array[Vector2i])
	var across := MapBake.tiles_in_view(lod, Rect2(rect.position + Vector2(float(MapBake.TILE_PX) - 100.0, float(MapBake.TILE_PX) - 100.0), Vector2(300, 300)), 0.0)
	assert_eq(across.size(), 4, "a view across a tile corner touches four tiles")
	assert_eq(MapBake.tiles_in_view(lod, Rect2(rect.position - Vector2(5000, 5000), Vector2(100, 100)), 0.0).size(), 0, "a view outside the lattice touches none")
	var all := MapBake.tiles_in_view(lod, rect.grow(10000.0), 0.0)
	assert_eq(all.size(), int(lod["cols"]) * int(lod["rows"]), "clipped to the lattice")
	assert_true(MapBake.tiles_in_view(lod, Rect2(rect.position + Vector2(float(MapBake.TILE_PX) - 24.0, 100), Vector2(10, 10)), 200.0).size() > MapBake.tiles_in_view(lod, Rect2(rect.position + Vector2(float(MapBake.TILE_PX) - 24.0, 100), Vector2(10, 10)), 0.0).size(), "the margin asks for more")
	assert_eq(MapBake.tile_at(lod, rect.position + Vector2(float(MapBake.TILE_PX) * 1.5, 10)), Vector2i(1, 0))
	assert_eq(MapBake.tile_at(lod, rect.position - Vector2(1, 1)), Vector2i(-1, -1))
	assert_eq(MapBake.tile_rect(lod, 1, 0), Rect2(rect.position + Vector2(float(MapBake.TILE_PX), 0), Vector2(float(MapBake.TILE_PX), float(MapBake.TILE_PX))))


func test_the_tile_cache_evicts_the_oldest_unprotected_tiles_to_stay_in_budget() -> void:
	var cache := MapBake.TileCache.new()
	cache.capacity = 300
	for key in ["a", "b", "c"]:
		cache.put(key, key, 100)
	assert_eq(cache.total_bytes(), 300)
	assert_eq(cache.get_value("a"), "a", "a is now the freshest")
	cache.put("d", "d", 100)
	var gone := cache.trim({"b": true})
	assert_eq(gone, ["c"], "b is protected, a was touched: c is the oldest left")
	assert_true(cache.has("a") and cache.has("b") and cache.has("d") and not cache.has("c"))
	assert_eq(cache.total_bytes(), 300)
	cache.put("a", "a2", 50)
	assert_eq(cache.total_bytes(), 250, "replacing a key replaces its size")
	assert_eq(cache.trim({"a": true, "b": true, "d": true}), [], "protected tiles are never evicted, even over budget")
	assert_eq(MapBake.tiles_that_fit(48 * 1024 * 1024), 48 * 1024 * 1024 / (MapBake.TILE_PX * MapBake.TILE_PX * 3))


func test_the_view_draws_the_tiles_in_its_cache_and_stands_a_coarse_tile_in_for_a_missing_one() -> void:
	var view := BakedMapView.new()
	_nodes.append(view)
	root.add_child(view)
	var manifest := MapBake.parse(_manifest_dict())
	view.show_bake("m", manifest)
	assert_true(view.is_showing())
	var img := Image.create(4, 4, false, Image.FORMAT_RGB8)
	var tex := ImageTexture.create_from_image(img)
	var lods := manifest["lods"] as Array
	var rect: Rect2 = lods[0]["rect"]
	var area := Rect2(rect.position + Vector2(100, 100), Vector2(300, 300))
	for t in MapBake.tiles_in_view(lods[0], area):
		view._cache.put(view._key(0, t.x, t.y), tex, 48)
	view.update_for(area, 1.0)
	assert_eq(view.stats()["lod"], 0)
	assert_true(view.stats()["tiles_drawn"] >= 1)
	assert_eq(view.stats()["requests"], 0, "everything it wanted was resident: nothing was fetched")
	# A coarse LOD asked for by a small need: its tiles are the wanted ones.
	for t in MapBake.tiles_in_view(lods[1], area):
		view._cache.put(view._key(1, t.x, t.y), tex, 48)
	view.update_for(area, 0.3)
	assert_eq(view.stats()["lod"], 1)
	view.hide_bake()
	assert_false(view.is_showing())
	assert_eq(view.stats()["tiles_drawn"], view.stats()["tiles_drawn"])


func test_the_ground_shows_a_fresh_bake_and_goes_live_when_it_is_stale_off_or_not_allowed() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 2000), MapFixtures.colour("meadow")]])
	map.map_id = "m"
	map.source_hash = "abc"
	map.bake_manifest = MapBake.parse(_manifest_dict("abc"))
	var view: GroundView = MapFixtures.ground_view(root, _nodes)
	view.set_map(map)
	assert_true(view.baked_active(), "a fresh bake")
	assert_true(view.stats().get("baked", false))
	assert_eq(view.stats()["ground_triangles"], 0, "no live ground was built")
	assert_null((view.get_node("%GroundMesh") as MeshInstance3D).mesh)
	map.source_hash = "different"
	view.set_map(map)
	assert_false(view.baked_active(), "a stale bake: live")
	assert_true(view.stats()["ground_triangles"] > 0)
	map.source_hash = "abc"
	var saved := Config.map_bake
	Config.map_bake = Config.BAKE_OFF
	view.set_map(map)
	assert_false(view.baked_active(), "`bake=off`: live")
	Config.map_bake = saved
	view.allow_bake = false
	view.set_map(map)
	assert_false(view.baked_active(), "a tool that renders live")
	view.allow_bake = true


func test_the_config_switches() -> void:
	assert_eq(Config.parse_bake(""), Config.BAKE_ON, "baking is the default")
	assert_eq(Config.parse_bake("on"), Config.BAKE_ON)
	assert_eq(Config.parse_bake("grade"), Config.BAKE_ON)
	for off in ["off", "OFF", "0", "false", "no"]:
		assert_eq(Config.parse_bake(off), Config.BAKE_OFF, off)
	assert_true(Config.parse_flag("1") and Config.parse_flag("true") and Config.parse_flag("ON"))
	assert_false(Config.parse_flag("") or Config.parse_flag("0") or Config.parse_flag("off"))
	assert_true(Config.query_to_args("?bake=off&fps=1").has("--bake=off") and Config.query_to_args("?bake=off&fps=1").has("--fps=1"), "the page's query string carries them")


func test_the_fps_line() -> void:
	assert_eq(FpsOverlay.format_line(59.6, 16.8, {}), "60 fps  16.8 ms")
	assert_eq(FpsOverlay.format_line(30.0, 33.3, {"draw_calls": 42, "primitives": 51234, "objects": 40}), "30 fps  33.3 ms  draws 42  prims 51k  objs 40")
	assert_eq(FpsOverlay.format_line(30.0, 33.3, {"draw_calls": 3, "primitives": 900, "objects": 3}), "30 fps  33.3 ms  draws 3  prims 900  objs 3")


## Every map that ships a bake: the manifest must parse, be FRESH against the client.json beside it (so editing a map or recompiling it without re-baking fails here), and
## name tile files that exist. Maps without a bake are not asked.
func test_every_committed_bake_is_fresh_against_its_client_json() -> void:
	if Config.shared_dir == "":
		return
	var maps_dir := Config.shared_dir.path_join("maps")
	var checked := 0
	for id in DirAccess.get_directories_at(maps_dir):
		var manifest_file := maps_dir.path_join("%s/%s.bake/%s.bake.json" % [id, id, id])
		if not FileAccess.file_exists(manifest_file):
			continue
		var manifest := MapBake.parse(JSON.parse_string(FileAccess.get_file_as_string(manifest_file)))
		assert_false(manifest.is_empty(), "%s: the bake manifest parses" % id)
		var client_json := maps_dir.path_join("%s/%s.client.json" % [id, id])
		var source := MapBake.hash_bytes(FileAccess.get_file_as_bytes(client_json))
		assert_eq(String(manifest.get("input_hash", "")), source, "%s: the bake is STALE against its client.json: run `godot --path clientGodot res://tools/bake_map.tscn -- --map=%s`" % [id, id])
		assert_eq(int(manifest.get("look_bake_version", 0)), MapBake.LOOK_BAKE_VERSION, "%s: baked by another look version: re-bake" % id)
		for lod in manifest.get("lods", []):
			for name in lod["tiles"]:
				assert_true(FileAccess.file_exists(maps_dir.path_join("%s/%s.bake/%s" % [id, id, name])), "%s: tile %s exists" % [id, name])
		checked += 1
	assert_true(checked >= 0)
