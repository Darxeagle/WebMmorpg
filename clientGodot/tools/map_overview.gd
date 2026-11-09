extends Node
## Offline picture of a WHOLE map (or a part of it) strictly from above: the REAL GroundView drawn with the REAL map look (MapLook.PARCHMENT) under an
## orthographic top-down camera in a SubViewport, so it runs the very code the game does (ground tier shaders, the parchment grade, the roof
## footprints). Ground and buildings only: no entities, no tree sprites, no HUD. This is the picture to compare with a reference map.
##
##   godot --path clientGodot res://tools/map_overview.tscn [-- --map=<id> --region=x,y,w,h --size=WxH --tier=N --obstacles-file=<json> --out=<dir>]
##
## --map      a map id of shared/maps (its <id>.client.json, read through MapModel.load_map like the game). Default walled_town.
## --client-file  a client JSON file (absolute, or relative to clientGodot/) read INSTEAD of the shared maps folder's one (a map in a scratch folder; MapModel.load_map
##            with the file's bytes: no bake manifest, so --baked finds nothing). 
## --look     accepted and ignored (the map-agent preview passes --look=parchment): there is one look.
## --region   world px rectangle to show (x,y,w,h); default: the bounds of the map's ground zones and obstacles. The picture keeps the
##            region's aspect: the region is centred and widened or heightened to the --size aspect.
## --size     picture size in px, WxH. Default: the long side 1600 px and the other side the region's aspect (at least 400 px).
## --tier     ground quality tier (Config.GROUND_TIER_NAMES: 0 flat, 1 lite, 2 paint). Default 2 (paint).
## --obstacles-file  a JSON file (a list of {"kind": "Building", "points": [{"x":..,"y":..}, ...]}, the compiled client file's `obstacles` shape; or an
##            object with that list under "obstacles") that REPLACES the map's obstacles: a synthetic layout (tools/footprint_demo.obstacles.json:
##            layered buildings, rooms, courtyards, inner walls) drawn with the real ground and look. Relative paths are read from clientGodot/.
## --baked   1: draw the map from its baked tile pyramid (BakedMapView) when a fresh bake exists; default 0 = live.
## --out      folder (absolute, or relative to clientGodot/; default tools/out, git-ignored). The file is overview_<look id>.png.
##
## Screen right is server +x, screen down is server +y (the 2D layout, unmirrored). The background is the look's own paper colour (a look
## without one: the project's clear colour). The grade's vignette is computed from SCREEN_UV, i.e. it frames the whole picture. Needs a real
## (non-headless) window, like the gallery: the dummy renderer draws nothing. Quits when the file is written.

const DEFAULT_MAP := "walled_town"
const DEFAULT_OUT := "tools/out"
const DEFAULT_LONG_SIDE := 1600
const MIN_SIDE := 400
const MAX_SIDE := 4096
const DEFAULT_TIER := Config.GROUND_PAINT
## Frames to let the viewport render before reading it back.
const WARMUP_FRAMES := 8

var map_id := DEFAULT_MAP
var region := Rect2()
var size := Vector2i.ZERO
var tier := DEFAULT_TIER
var out_dir := DEFAULT_OUT
var obstacles_file := ""
## --client-file: a client JSON read instead of the shared maps folder's ("" = the shared one).
var client_file := ""
## --baked: show the map's baked tile pyramid (when a fresh one exists) instead of rendering the look live (the default: this is the picture to compare the bake against).
var use_baked := false


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var problem := _parse(OS.get_cmdline_user_args())
	if problem != "":
		_fail(problem + "\nusage: godot --path clientGodot res://tools/map_overview.tscn -- [--map=<id>] [--client-file=<json>] [--region=x,y,w,h] [--size=WxH] [--tier=0..2] [--obstacles-file=<json>] [--baked=1] [--out=<dir>]")
		return
	if DisplayServer.get_name() == "headless":
		_fail("needs a real window (drop --headless)")
		return
	var client_bytes := PackedByteArray()
	if client_file != "":
		var full := client_file if client_file.is_absolute_path() else ProjectSettings.globalize_path("res://").path_join(client_file)
		client_bytes = FileAccess.get_file_as_bytes(full)
		if client_bytes.is_empty():
			_fail("cannot read the client file %s" % full)
			return
	var map := await MapModel.load_map(map_id, client_bytes)
	if map == null:
		_fail("cannot load map \"%s\" (%s)" % [map_id, "unreadable client file %s" % client_file if client_file != "" else "no shared/maps/%s/%s.client.json?" % [map_id, map_id]])
		return
	if obstacles_file != "":
		var replaced := load_obstacles(obstacles_file)
		if replaced.is_empty():
			_fail("cannot read any obstacle from %s" % obstacles_file)
			return
		map.obstacles = replaced
	var look := MapLook.PARCHMENT
	var view_region := region if region.has_area() else map_bounds(map)
	if not view_region.has_area():
		_fail("map \"%s\" has no extent to show" % map_id)
		return
	var image_size := size if size != Vector2i.ZERO else default_size(view_region)
	var frame := fit(view_region, image_size)

	var build_started := Time.get_ticks_usec()
	var built := OverviewRender.make(self, map, look, image_size, tier, use_baked)
	var build_ms := float(Time.get_ticks_usec() - build_started) / 1000.0
	var viewport: SubViewport = built["viewport"]
	var ground: GroundView = built["ground"]
	OverviewRender.frame_camera(built["camera"], frame)

	for i in WARMUP_FRAMES:
		await get_tree().process_frame
	var waited := 0
	while use_baked and not ground.baked_idle() and waited < 1200:      # the baked tiles arrive asynchronously
		await get_tree().process_frame
		waited += 1
	for i in 3 if use_baked else 0:
		await get_tree().process_frame
	var image := viewport.get_texture().get_image()
	var dir := out_dir if out_dir.is_absolute_path() else ProjectSettings.globalize_path("res://").path_join(out_dir)
	DirAccess.make_dir_recursive_absolute(dir)
	var path := dir.path_join("overview_%s.png" % look.id)
	var err := image.save_png(path)
	if err != OK:
		_fail("cannot write %s (error %d)" % [path, err])
		return
	print("map_overview: map load to first frame work (GroundView.set_map): %.0f ms" % build_ms)
	print("map_overview: %s, look %s, ground tier %d (showing %d), stats %s%s" % [map.map_id, look.id, tier, ground.quality(), ground.stats(), (", baked view " + str(ground.baked_view().stats())) if ground.baked_active() else ""])
	print("map_overview: wrote %s (%s), world rect %s" % [path, image.get_size(), frame])
	get_tree().quit(0)


## The obstacles of the JSON file `path` (see --obstacles-file) as MapModel.obstacles; [] when it cannot be read.
static func load_obstacles(path: String) -> Array:
	var full := path if path.is_absolute_path() else ProjectSettings.globalize_path("res://").path_join(path)
	if not FileAccess.file_exists(full):
		return []
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(full))
	var list: Variant = (parsed as Dictionary).get("obstacles", []) if parsed is Dictionary else parsed
	if not list is Array:
		return []
	return MapModel.from_dict({"obstacles": list}).obstacles


## The bounds (world px) of the map's ground zones and obstacles: everything the ground view draws.
static func map_bounds(map: MapModel) -> Rect2:
	var rings: Array = []
	for z in map.ground_zones():
		rings.append(z["points"])
	return PolygonFill.union_bounds(rings)


## The default picture size for `world`: the long side DEFAULT_LONG_SIDE px, the other one in the region's aspect (at least MIN_SIDE).
static func default_size(world: Rect2) -> Vector2i:
	var long := float(DEFAULT_LONG_SIDE)
	if world.size.x >= world.size.y:
		return Vector2i(DEFAULT_LONG_SIDE, maxi(MIN_SIDE, roundi(long * world.size.y / world.size.x)))
	return Vector2i(maxi(MIN_SIDE, roundi(long * world.size.x / world.size.y)), DEFAULT_LONG_SIDE)


## `world` centred and grown (never cropped) to the aspect of a picture of `image_size`.
static func fit(world: Rect2, image_size: Vector2i) -> Rect2:
	var aspect := float(image_size.x) / float(image_size.y)
	var w := maxf(world.size.x, world.size.y * aspect)
	var h := w / aspect
	return Rect2(world.get_center() - Vector2(w, h) * 0.5, Vector2(w, h))


## Reads the user args into the fields above; the problem with them, or "".
func _parse(args: PackedStringArray) -> String:
	for a in args:
		var key := a.get_slice("=", 0)
		var value := a.substr(key.length() + 1)
		match key:
			"--map":
				map_id = value
			"--client-file":
				client_file = value
			"--look":
				pass   # ignored: there is one look (the map-agent preview passes --look=parchment)
			"--region":
				var n := _numbers(value, 4, ",")
				if n.is_empty() or n[2] <= 0.0 or n[3] <= 0.0:
					return "--region must be x,y,w,h with w and h above 0"
				region = Rect2(n[0], n[1], n[2], n[3])
			"--size":
				var n := _numbers(value, 2, "x")
				if n.is_empty() or n[0] < MIN_SIDE or n[1] < MIN_SIDE or n[0] > MAX_SIDE or n[1] > MAX_SIDE:
					return "--size must be WxH, each %d..%d" % [MIN_SIDE, MAX_SIDE]
				size = Vector2i(int(n[0]), int(n[1]))
			"--tier":
				if not value.is_valid_int() or int(value) < 0 or int(value) >= Config.GROUND_TIER_NAMES.size():
					return "--tier must be 0..%d" % (Config.GROUND_TIER_NAMES.size() - 1)
				tier = int(value)
			"--obstacles-file":
				obstacles_file = value
			"--baked":
				use_baked = value != "0"
			"--out":
				out_dir = value
			_:
				return "unknown option %s" % key
	return ""


## `count` numbers separated by `sep`, or [] when `text` is not exactly that.
func _numbers(text: String, count: int, sep: String) -> Array:
	var parts := text.split(sep, false)
	if parts.size() != count:
		return []
	var out: Array = []
	for p in parts:
		if not p.is_valid_float():
			return []
		out.append(float(p))
	return out


func _fail(message: String) -> void:
	printerr("map_overview: " + message)
	get_tree().quit(1)
