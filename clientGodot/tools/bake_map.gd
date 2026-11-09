extends Node
## Bakes a map's parchment picture into a shipped TILE PYRAMID (MapBake): the whole static top-down map exactly as the LIVE parchment look draws it (ground, paper, territory fade, roofs, rocks,
## forests, shadows, every mark; no tokens, markers or plates, and no screen vignette, which the client applies as one multiply) rendered tile by tile through the very code of tools/map_overview
## (OverviewRender: the real GroundView under an orthographic camera in a SubViewport), SUPERSAMPLE times larger and filtered down, saved as WebP into
## `shared/maps/<id>/<id>.bake/lod<N>/t_<col>_<row>.webp` plus `<id>.bake.json`. The client (BakedMapView) fetches them lazily; they are NOT in the .pck. Needs a real window, like the overview.
##
##   godot --path clientGodot res://tools/bake_map.tscn -- --map=<id> [--out=<dir>] [--tile=1024] [--lods=3] [--ss=2] [--quality=0.88]
##   godot --path clientGodot res://tools/bake_map.tscn -- --map=<id> --check        exit 0 when the committed bake is fresh against the client.json, 1 when stale or missing
##   godot --path clientGodot res://tools/bake_map.tscn -- --map=<id> --seams         render one 2 x 2 block as ONE picture and as four tiles and print how they differ (no output written)
##   godot --path clientGodot res://tools/bake_map.tscn -- --client=<file> [--map=<id>] [--out=<dir>] [--check] ...    a client file from anywhere (a map-agent work copy)
##
## --client   the client JSON to bake, read from that file INSTEAD of shared/maps (give an absolute path, or one relative to clientGodot/). The map id is --map, else the file's `mapId`,
##            else its file name. --out then defaults to <the file's folder>/<id>.bake (a shipped map's default stays shared/maps/<id>/<id>.bake). `--check --client=` reads that folder's manifest.
## --look     accepted and ignored: there is one look (MapLook.PARCHMENT), whatever the file's `look` key says.
## Before it renders, the old manifest and the lod* folders of the out folder are deleted: an interrupted bake reads as MISSING, never as a fresh manifest over mixed tiles, and no tile of a
## bigger earlier grid stays behind. The last line printed on success is `bake_map: OK <hash>`, the input hash exactly as the manifest stores it.
##
## A map's bake is made by the map-agent (`bake <id>`, and `publish` bakes before it writes `shared/`). Re-run it (`--map <id>`) after a change of the parchment look (and bump MapBake.LOOK_BAKE_VERSION for it), or the client falls back to
## the live look. Deterministic: the same inputs give the same pictures.

## Frames to let a tile render before it is read back.
const WARMUP_FRAMES := 3

var map_id := "walled_town"
var map_id_given := false
var client_file := ""
var out_dir := ""
var tile_px := MapBake.TILE_PX
var lod_count := 3
var supersample := MapBake.SUPERSAMPLE
var quality := 0.88
var check_only := false
var seams_only := false


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var problem := _parse(OS.get_cmdline_user_args())
	if problem != "":
		_fail(problem + "\nusage: godot --path clientGodot res://tools/bake_map.tscn -- --map=<id> [--out=<dir>] [--tile=1024] [--lods=3] [--ss=2] [--quality=0.88] [--check] [--seams] [--client=<file>]")
		return
	var client_bytes := PackedByteArray()
	if client_file != "":
		client_file = _absolute(client_file)
		client_bytes = FileAccess.get_file_as_bytes(client_file)
		if client_bytes.is_empty():
			_fail("cannot read the client file %s" % client_file)
			return
	var map := await MapModel.load_map(map_id, client_bytes)
	if map == null:
		_fail("cannot load map \"%s\"" % (client_file if client_file != "" else map_id))
		return
	if client_file != "" and not map_id_given:
		map_id = map.map_id if map.map_id != "" else client_file.get_file().trim_suffix(".json").trim_suffix(".client")
	map.compute_source_hash()
	if check_only:
		var manifest := map.bake_manifest if client_file == "" else _read_manifest(_bake_dir())
		var fresh := MapBake.is_fresh(manifest, map.source_hash)
		print("bake_map: %s: %s (client.json hash %s, bake %s)" % [map_id, "FRESH" if fresh else "STALE or missing", map.source_hash.substr(0, 12),
				String(manifest.get("input_hash", "none")).substr(0, 12)])
		get_tree().quit(0 if fresh else 1)
		return
	if DisplayServer.get_name() == "headless":
		_fail("needs a real window (drop --headless)")
		return
	var look := MapLook.PARCHMENT
	var bounds := _extent(map)
	if not bounds.has_area():
		_fail("map \"%s\" has no extent" % map_id)
		return
	var side := tile_px * supersample
	var built := OverviewRender.make(self, map, look, Vector2i(side, side), Config.GROUND_PAINT, false, 0.0)
	var viewport: SubViewport = built["viewport"]
	var camera: Camera3D = built["camera"]
	if seams_only:
		await _seams(viewport, camera, bounds)
		return
	var dir := _bake_dir()
	DirAccess.make_dir_recursive_absolute(dir)
	_clear_bake(dir)
	var lods_out: Array = []
	var total_bytes := 0
	var started := Time.get_ticks_msec()
	var spec: Array = MapBake.DEFAULT_LODS
	var outer := Color(0.6, 0.5, 0.3)
	for lod in mini(lod_count, spec.size()):
		var px: float = spec[lod]["px_per_unit"]
		var grid := MapBake.grid(bounds, float(spec[lod]["margin"]), px, tile_px)
		var rect: Rect2 = grid["rect"]
		var tiles: Array = []
		var lod_dir := dir.path_join("lod%d" % lod)
		DirAccess.make_dir_recursive_absolute(lod_dir)
		var lod_bytes := 0
		for row in int(grid["rows"]):
			for col in int(grid["cols"]):
				var image := await _render_tile(viewport, camera, Rect2(rect.position + Vector2(col, row) * float(grid["tile_world"]), Vector2.ONE * float(grid["tile_world"])))
				var name := MapBake.tile_name(lod, col, row)
				var err := image.save_webp(dir.path_join(name), true, quality)
				if err != OK:
					_fail("cannot write %s (error %d)" % [name, err])
					return
				lod_bytes += FileAccess.get_file_as_bytes(dir.path_join(name)).size()
				tiles.append(name)
				if lod == mini(lod_count, spec.size()) - 1 and (col == 0 or col == int(grid["cols"]) - 1) and (row == 0 or row == int(grid["rows"]) - 1):
					outer = _corner_color(image, col == 0, row == 0, outer, col, row)
		total_bytes += lod_bytes
		print("bake_map: lod %d: %d x %d tiles at %.2f px/unit, %.2f MB" % [lod, grid["cols"], grid["rows"], px, lod_bytes / 1048576.0])
		lods_out.append({"px_per_unit": px, "rect": [rect.position.x, rect.position.y, rect.size.x, rect.size.y], "cols": grid["cols"], "rows": grid["rows"], "tiles": tiles})
	var manifest := {"version": MapBake.MANIFEST_VERSION, "map": map_id, "look_bake_version": MapBake.LOOK_BAKE_VERSION, "input_hash": map.source_hash,
			"baked_at": Time.get_datetime_string_from_system(true), "bounds": [bounds.position.x, bounds.position.y, bounds.size.x, bounds.size.y], "tile": tile_px,
			"outer_color": "#" + outer.to_html(false), "lods": lods_out, "bytes": total_bytes}
	var file := FileAccess.open(dir.path_join("%s.bake.json" % map_id), FileAccess.WRITE)
	file.store_string(JSON.stringify(manifest, "\t"))
	file.close()
	print("bake_map: %s baked into %s: %d LODs, %.2f MB, %.1f s" % [map_id, dir, lods_out.size(), total_bytes / 1048576.0, (Time.get_ticks_msec() - started) / 1000.0])
	print("bake_map: OK %s" % map.source_hash)
	get_tree().quit(0)


## The folder this run bakes into (or, for `--check --client=`, reads): --out, else beside the client file, else the shipped place under shared/maps.
func _bake_dir() -> String:
	if out_dir != "":
		return out_dir
	if client_file != "":
		return client_file.get_base_dir().path_join("%s.bake" % map_id)
	return Config.shared_dir.path_join("maps/%s/%s.bake" % [map_id, map_id])


## `path` as an absolute one: a relative path is read from clientGodot/, like the overview tool's file options.
static func _absolute(path: String) -> String:
	var clean := path.replace("\\", "/")
	return clean if clean.is_absolute_path() else ProjectSettings.globalize_path("res://").path_join(clean)


## The parsed manifest in `dir` ({} when absent or unusable).
func _read_manifest(dir: String) -> Dictionary:
	var file := dir.path_join("%s.bake.json" % map_id)
	if not FileAccess.file_exists(file):
		return {}
	return MapBake.parse(JSON.parse_string(FileAccess.get_file_as_string(file)))


## Deletes the manifest and every lod* folder of a bake folder (other files stay), so a half-written bake can never read as a fresh one.
func _clear_bake(dir: String) -> void:
	DirAccess.remove_absolute(dir.path_join("%s.bake.json" % map_id))
	for sub in DirAccess.get_directories_at(dir):
		if sub.begins_with("lod"):
			var path := dir.path_join(sub)
			for file in DirAccess.get_files_at(path):
				DirAccess.remove_absolute(path.path_join(file))
			DirAccess.remove_absolute(path)


## One tile: the camera over `world` (a square), a render of supersample x the tile's pixels, filtered down to tile_px (an exact box filter for 2x), as RGB8.
func _render_tile(viewport: SubViewport, camera: Camera3D, world: Rect2) -> Image:
	OverviewRender.frame_camera(camera, world)
	for i in WARMUP_FRAMES:
		await get_tree().process_frame
	var image := viewport.get_texture().get_image()
	image.convert(Image.FORMAT_RGB8)
	if image.get_width() != tile_px:
		image.resize(tile_px, tile_px, Image.INTERPOLATE_TRILINEAR)
	return image


## The extent the bake must cover: every zone of the ground (the objects are zones too).
static func _extent(map: MapModel) -> Rect2:
	var rings: Array = []
	for zone in map.ground_zones():
		rings.append(zone["points"])
	return PolygonFill.union_bounds(rings)


## The colour of the pixel block at the outer corner of a corner tile of the coarsest LOD (the paper beyond the pyramid), averaged with the ones already seen.
func _corner_color(image: Image, left: bool, top: bool, previous: Color, col: int, row: int) -> Color:
	var x0 := 0 if left else tile_px - 32
	var y0 := 0 if top else tile_px - 32
	var sum := Color(0, 0, 0)
	for y in 32:
		for x in 32:
			sum += image.get_pixel(x0 + x, y0 + y)
	sum = sum / 1024.0
	return sum if (col == 0 and row == 0) else previous.lerp(sum, 0.5)


## Renders the 2 x 2 tiles around the middle of the map as one picture and as four, and prints how far apart they are (the seam check).
func _seams(viewport: SubViewport, camera: Camera3D, bounds: Rect2) -> void:
	var tile_world := float(tile_px)
	var origin := Vector2(floorf(bounds.get_center().x / tile_world), floorf(bounds.get_center().y / tile_world)) * tile_world
	var one_viewport_side := tile_px * 2 * supersample
	viewport.size = Vector2i(one_viewport_side, one_viewport_side)
	OverviewRender.frame_camera(camera, Rect2(origin, Vector2.ONE * tile_world * 2.0))
	for i in WARMUP_FRAMES:
		await get_tree().process_frame
	var whole := viewport.get_texture().get_image()
	whole.convert(Image.FORMAT_RGB8)
	whole.resize(tile_px * 2, tile_px * 2, Image.INTERPOLATE_TRILINEAR)
	viewport.size = Vector2i(tile_px * supersample, tile_px * supersample)
	var stitched := Image.create(tile_px * 2, tile_px * 2, false, Image.FORMAT_RGB8)
	for row in 2:
		for col in 2:
			var tile := await _render_tile(viewport, camera, Rect2(origin + Vector2(col, row) * tile_world, Vector2.ONE * tile_world))
			stitched.blit_rect(tile, Rect2i(0, 0, tile_px, tile_px), Vector2i(col * tile_px, row * tile_px))
	var worst := 0.0
	var total := 0.0
	var seam_worst := 0.0
	for y in range(0, tile_px * 2, 1):
		for x in range(0, tile_px * 2, 1):
			var a := whole.get_pixel(x, y)
			var b := stitched.get_pixel(x, y)
			var d := maxf(absf(a.r - b.r), maxf(absf(a.g - b.g), absf(a.b - b.b))) * 255.0
			worst = maxf(worst, d)
			total += d
			if absi(x - tile_px) <= 1 or absi(y - tile_px) <= 1:
				seam_worst = maxf(seam_worst, d)
	print("bake_map: seam check %s at (%d, %d): one 2 x 2 picture vs four tiles: max difference %.1f / 255, mean %.4f, max within 1 px of a seam %.1f" % [map_id, origin.x, origin.y, worst, total / float(tile_px * tile_px * 4), seam_worst])
	get_tree().quit(0)


func _parse(args: PackedStringArray) -> String:
	for a in args:
		var key := a.get_slice("=", 0)
		var value := a.substr(key.length() + 1)
		match key:
			"--map":
				map_id = value
				map_id_given = true
			"--client":
				client_file = value
			"--out":
				out_dir = value
			"--tile":
				if not value.is_valid_int() or int(value) < 256 or int(value) > 2048:
					return "--tile must be 256..2048"
				tile_px = int(value)
			"--lods":
				if not value.is_valid_int() or int(value) < 1 or int(value) > MapBake.DEFAULT_LODS.size():
					return "--lods must be 1..%d" % MapBake.DEFAULT_LODS.size()
				lod_count = int(value)
			"--ss":
				if not value.is_valid_int() or int(value) < 1 or int(value) > 3:
					return "--ss must be 1..3"
				supersample = int(value)
			"--quality":
				quality = clampf(float(value), 0.1, 1.0)
			"--look":
				pass   # ignored: there is one look
			"--check":
				check_only = true
			"--seams":
				seams_only = true
			_:
				return "unknown option %s" % key
	return ""


func _fail(message: String) -> void:
	printerr("bake_map: " + message)
	get_tree().quit(1)
