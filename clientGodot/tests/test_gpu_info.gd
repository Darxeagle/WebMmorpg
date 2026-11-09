extends TestCase
## The web diagnostics and safety nets: GpuInfo (parse, weak limits, the `?safe=` decision, the overlay line), the bake watchdog (BakedMapView.should_give_up), the painted-tier
## fallback (GroundView.needs_flat_fallback) and the overlay's ground line.

const WEAK := {"renderer": "Mali-T720", "frag_uniforms": 224, "vert_uniforms": 256, "varyings": 15, "tex_units": 16, "tex_size": 4096}
const STRONG := {"renderer": "ANGLE (Adreno 740)", "frag_uniforms": 1024, "vert_uniforms": 1024, "varyings": 31, "tex_units": 16, "tex_size": 8192}

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())



func test_parse_reads_the_page_json_and_survives_garbage() -> void:
	var info := GpuInfo.parse('{"renderer":"X","frag_uniforms":1024.0,"tex_units":16,"error":null}')
	assert_eq(info["renderer"], "X")
	assert_eq(info["frag_uniforms"], 1024)
	assert_true(info["frag_uniforms"] is int, "limits are whole numbers")
	assert_eq(GpuInfo.parse(""), {})
	assert_eq(GpuInfo.parse("not json"), {})
	assert_eq(GpuInfo.parse("[1, 2]"), {})


func test_weak_means_a_limit_below_the_threshold_and_unknown_is_never_weak() -> void:
	assert_false(GpuInfo.is_weak({}), "a desktop reports no limits")
	assert_false(GpuInfo.is_weak({"renderer": "x"}))
	assert_false(GpuInfo.is_weak(STRONG))
	assert_true(GpuInfo.is_weak(WEAK), "224 fragment uniforms is the WebGL2 floor")
	assert_true(GpuInfo.weak_reason(WEAK).contains("fragment uniforms 224"))
	assert_true(GpuInfo.is_weak({"tex_units": 8}))
	assert_true(GpuInfo.is_weak({"tex_size": 2048}))
	assert_eq(GpuInfo.weak_reason(STRONG), "")


func test_the_safe_switch_forces_either_way_or_follows_the_gpu() -> void:
	assert_true(GpuInfo.decide_safe("1", STRONG))
	assert_true(GpuInfo.decide_safe(" ON ", {}))
	assert_false(GpuInfo.decide_safe("0", WEAK), "off beats a weak GPU")
	assert_false(GpuInfo.decide_safe("off", WEAK))
	assert_true(GpuInfo.decide_safe("", WEAK), "automatic: a weak GPU")
	assert_false(GpuInfo.decide_safe("", STRONG))
	assert_false(GpuInfo.decide_safe("auto", {}))


func test_the_gpu_line_shows_limits_and_safe_before_the_renderer() -> void:
	assert_eq(GpuInfo.format_line(STRONG, false), "gpu fu 1024 tu 16 var 31 tex 8192 safe off  ANGLE (Adreno 740)")
	assert_true(GpuInfo.format_line(WEAK, true).begins_with("gpu fu 224 tu 16 var 15 tex 4096 safe ON (weak: fragment uniforms 224)"))
	assert_eq(GpuInfo.format_line({"renderer": "Dummy"}, false), "gpu safe off  Dummy")
	assert_true(GpuInfo.format_line({"renderer": "r", "error": "no webgl2 context"}, false).contains("limits unreadable: no webgl2 context"))


func test_a_bake_that_draws_nothing_is_given_up_after_the_wait() -> void:
	var limit := BakedMapView.GIVE_UP_SECONDS
	assert_false(BakedMapView.should_give_up(limit - 0.1, 50, 0, 0), "still waiting")
	assert_true(BakedMapView.should_give_up(limit, 50, 0, 0), "no tile drawn or decoded for the whole wait")
	assert_false(BakedMapView.should_give_up(limit * 3.0, 50, 2, 2), "tiles are on screen: it works")
	assert_false(BakedMapView.should_give_up(limit * 3.0, 50, 0, 1), "a tile is decoded: it is on its way")
	assert_false(BakedMapView.should_give_up(limit * 3.0, 0, 0, 0), "never updated (no camera yet): not its fault")


func test_a_painted_tier_with_no_triangles_for_a_map_with_ground_falls_back_to_flat() -> void:
	assert_true(GroundView.needs_flat_fallback(Config.GROUND_PAINT, 0, 3))
	assert_true(GroundView.needs_flat_fallback(Config.GROUND_LITE, 0, 1))
	assert_false(GroundView.needs_flat_fallback(Config.GROUND_FLAT, 0, 3), "nothing simpler to fall to")
	assert_false(GroundView.needs_flat_fallback(Config.GROUND_PAINT, 120, 3), "it drew")
	assert_false(GroundView.needs_flat_fallback(Config.GROUND_PAINT, 0, 0), "a map without ground zones is empty by design")


func test_the_ground_line_tells_baked_live_and_fallback_apart() -> void:
	assert_eq(FpsOverlay.format_ground_line({}), "ground none (no map)")
	assert_eq(FpsOverlay.format_ground_line({"tier": "baked", "baked": {"lod": 1, "tiles_drawn": 6, "requests": 8, "decodes": 8, "failures": 0}}), "ground baked  lod 1  tiles 6  req 8 ok 8 fail 0")
	var live := {"tier": "live", "quality": "lite", "ground_built": true, "ground_triangles": 51234, "footprint_triangles": 900, "paper": Rect2(-10, 20, 4096, 2048)}
	assert_eq(FpsOverlay.format_ground_line(live), "ground live lite  built yes  tris 51k  foot 900  paper -10,20 4096x2048")
	live["ground_built"] = false
	live["paper"] = Rect2()
	live["fallback"] = "bake drew no tile (requests 3, failures 3)"
	var text := FpsOverlay.format_ground_line(live)
	assert_true(text.contains("built NO") and text.contains("paper -") and text.ends_with("FALLBACK: bake drew no tile (requests 3, failures 3)"), text)


func test_a_ground_whose_bake_never_draws_goes_live_after_the_wait() -> void:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 2000), MapFixtures.colour("meadow")]])
	map.map_id = "m"
	map.source_hash = "abc"
	var g := MapBake.grid(Rect2(0, 0, 2000, 1000), 100.0, 1.0)
	var tiles: Array = []
	for r in int(g["rows"]):
		for c in int(g["cols"]):
			tiles.append(MapBake.tile_name(0, c, r))
	var rect: Rect2 = g["rect"]
	var manifest := {"version": 1, "map": "m", "look_bake_version": MapBake.LOOK_BAKE_VERSION, "input_hash": "abc", "baked_at": "x", "bounds": [0, 0, 2000, 1000], "tile": MapBake.TILE_PX,
			"outer_color": "#9a7e4c", "lods": [{"px_per_unit": 1.0, "rect": [rect.position.x, rect.position.y, rect.size.x, rect.size.y], "cols": g["cols"], "rows": g["rows"], "tiles": tiles}], "bytes": 1}
	map.bake_manifest = MapBake.parse(manifest)
	var view: GroundView = MapFixtures.ground_view(root, _nodes)
	view.set_map(map)
	assert_true(view.baked_active())
	assert_eq(view.diagnostics()["tier"], "baked")
	view._process(1.0)
	assert_true(view.baked_active(), "not updated yet (no camera frame): no verdict")
	view.baked_view().update_for(Rect2(0, 0, 1000, 500), 1.0)   # one frame with the tiles still in flight
	view._process(BakedMapView.GIVE_UP_SECONDS)
	assert_false(view.baked_active(), "no tile in the whole wait: live")
	var d := view.diagnostics()
	assert_eq(d["tier"], "live")
	assert_true(String(d["fallback"]).begins_with("bake drew no tile"), String(d["fallback"]))
	assert_true(d["ground_built"] and int(d["ground_triangles"]) > 0)
	view.set_map(map)
	assert_false(view.baked_active(), "this map stays live for the session")
	assert_true(String(view.diagnostics()["fallback"]).begins_with("bake drew no tile"))


func test_a_safe_run_draws_flat_and_unbaked() -> void:
	assert_true(Config.safe_mode == false or Config.ground_quality == Config.GROUND_FLAT, "safe mode implies the flat ground")
	assert_true(Config.safe_mode == false or Config.map_bake == Config.BAKE_OFF, "safe mode implies no bake")


## The black-world bug: hashing a client.json byte by byte in GDScript blocked every web map load for seconds (a phone: tens of seconds). Native now; the result is unchanged.
func test_hashing_a_big_client_json_is_fast_and_ignores_carriage_returns() -> void:
	var unix := PackedByteArray()
	var dos := PackedByteArray()
	var line := "{\"x\": 1, \"name\": \"café\"},".to_utf8_buffer()
	for i in 20000:
		unix.append_array(line)
		unix.append(10)
		dos.append_array(line)
		dos.append(13)
		dos.append(10)
	var start := Time.get_ticks_msec()
	var a := MapBake.hash_bytes(unix)
	var b := MapBake.hash_bytes(dos)
	assert_eq(a, b, "CRLF and LF hash alike (non-ASCII text included)")
	assert_true(Time.get_ticks_msec() - start < 1500, "two 700 KB hashes took %d ms" % (Time.get_ticks_msec() - start))


## The black-world bug on the public site: a compressed response made a web HTTPRequest decode gzip a second time (result 8, http 200).
func test_a_web_request_never_decodes_gzip_itself() -> void:
	assert_false(NetHttp.decodes_gzip(true), "the browser already decoded it")
	assert_true(NetHttp.decodes_gzip(false), "desktop keeps Godot's default")
	var web := NetHttp.new_request(true)
	var desktop := NetHttp.new_request(false)
	assert_false(web.accept_gzip)
	assert_true(desktop.accept_gzip)
	web.free()
	desktop.free()
	assert_eq(NetHttp.failure_text("https://h/maps/x.json", 8, 200), "https://h/maps/x.json result=8 http=200")


func test_the_overlay_names_a_failed_map_file_and_ignores_a_missing_bake() -> void:
	assert_eq(FpsOverlay.map_failure({}), "")
	assert_eq(FpsOverlay.map_failure({"https://h/maps/m.bake/m.bake.json": "x 404", "https://h/maps/m.bake/lod0/t_0_0.webp": "y 404"}), "", "no bake is not a failed map")
	var failed := {"https://h/maps/a/a.client.json": "A result=8 http=200", "https://h/maps/m/m.client.json": "B result=8 http=200"}
	assert_eq(FpsOverlay.map_failure(failed), "A result=8 http=200", "the first by URL")
	assert_eq(FpsOverlay.map_failure({"https://h/maps/ground_palette.json": "P result=8 http=200"}), "", "the palette is documentation: the client never fetches it, so it is no map file")
