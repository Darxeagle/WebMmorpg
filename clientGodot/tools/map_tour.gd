extends Node
## Offline, map-agnostic capture tour (the artist's audit camera): boots the REAL main scene like tools/gallery.gd, skips the
## network, loads one map through the real client path (MapModel.load_map), feeds only a player and parks it outside every view,
## then covers the map's WALKABLE area with overlapping shots at the game's own scale, once per quality tier, and
## writes index.json with every shot's place in the world. The grid is MapTourPlan's (src/logic/map_tour_plan.gd, unit tested).
##
##   godot --path clientGodot res://tools/map_tour.tscn -- <out_dir> --map=<id> [--tiers=0,1,2] [--overlap=0.25]
##                                                         [--region=x,y,w,h] [--max-shots=N] [--dry-run] [--view-h=900]
##   godot --path clientGodot res://tools/map_tour.tscn -- <out_dir> --map=<id> --at=x,y [--tier=N] [--view-h=450]   (one close-up)
##
## <out_dir>  absolute, or relative to clientGodot/ (default tools/out/tour). A `.gdignore` is put in it so Godot never imports the PNGs.
## --map      a map id of shared/maps (its <id>.client.json). Required.
## --tiers    ground quality tiers, numbers into Config.GROUND_TIER_NAMES (0 flat, 1 lite, 2 paint). Default: all.
## --overlap  share of a view that its neighbours also show, measured on the view's width and on its depth. Default 0.25.
## --region   world px rectangle: only the views that show walkable ground inside it. The lattice is the whole map's, so a region run is
##            a subset of the full run with the same file names.
## --max-shots  refuse to start a tour of more shots than this (default 400); --dry-run prints the plan and stops.
## --view-h   px of world the image shows top to bottom at its centre: 900 is the game's own scale (the tour's default), the close-up's
##            default is 450 (twice as close).
## --look    accepted and ignored (the map-agent preview passes --look=parchment): there is one look. The camera is orthographic, straight above
##            the focus at the look's zoom (MapLook.zoom), never rotated; the plan uses MapTourPlan.footprint_top_down (a rectangle of
##            view-h / zoom world px tall and 16:9 wide, so --view-h 900 at zoom 0.4 shows 4000 x 2250 px per shot).
## --at       one close-up centred on world point x,y at --tier (default 2, paint) and --view-h.
##
## What "walkable" means here: the map's ground zones (what the client draws as the world) minus its collision outlines (MapModel
## obstacles), less a margin of one mask cell (16 .. 44 px) so a sliver no unit could stand in does not pull in views of the void; the
## client knows no navmesh. A view that shows none of it is skipped.
##
## Output, per shot: <map>_t<tier>_<ix>_<iy>.png (ix grows screen right, iy screen down), and for
## a close-up <map>_at_x<X>_y<Y>_t<tier>.png, all 1600x900 with the HUD hidden. index.json:
##   {map, image: [1600, 900], shots: [{file, tier, center: [x, y], rect: [x, y, w, h], corners, view_h, ix?, iy?}]}
## `rect` is the AABB of the ground the image shows; `corners` are the ground points under the image's bottom-left, bottom-right,
## top-right and top-left corners (the image maps onto the ground by the homography of those four points, so any pixel of a finding
## can be put in world px). A later run into the same folder for the same map adds to index.json (a re-shot file replaces its entry).
##
## The scene is static (no network, no NPCs, nothing animated in the ground shaders, fixed seed), so two runs give the same
## pictures. Needs a real (non-headless) window and the repo's shared/ folder next to the project, like the gallery; a long tour runs
## for minutes: start it in the background. --dry-run needs neither: `godot --headless --path clientGodot res://tools/map_tour.tscn -- ...`.

const IMAGE := Vector2i(1600, 900)
const SEED := 20261021
const TOUR_VIEW_H := 900.0
const CLOSEUP_VIEW_H := 450.0
const DEFAULT_OVERLAP := 0.25
const DEFAULT_MAX_SHOTS := 400
## The parked player stands this far beyond the AABB of every planned view.
const PARK_MARGIN_PX := 2000.0
## Frames to let a camera move reach the window, and a tier switch (a rebuild of the ground) settle.
const SHOT_FRAMES := 2
const TIER_FRAMES := 10
## A footprint corner that projects farther than this from its image corner means the plan and the real camera disagree.
const FOOTPRINT_TOLERANCE_PX := 3.0
const DRY_RUN_FIRST := 4

var app: App
var out_dir := "tools/out/tour"
var map_id := ""
var tiers: Array = []
var overlap := DEFAULT_OVERLAP
var region := Rect2()
var max_shots := DEFAULT_MAX_SHOTS
var dry_run := false
var view_h := -1.0
var look: MapLook = MapLook.PARCHMENT
var closeup: Variant = null    # Vector2 for --at
var closeup_tier := Config.DESKTOP_GROUND_QUALITY

var _entries: Array = []       # index.json shots
var _by_file := {}             # file -> its position in _entries
var _worst_corner_px := 0.0


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var problem := _parse(OS.get_cmdline_user_args())
	if problem != "":
		_fail(problem + "\nusage: godot --path clientGodot res://tools/map_tour.tscn -- <out_dir> --map=<id> [--tiers=0,1,2] [--overlap=0.25] [--region=x,y,w,h] [--max-shots=N] [--dry-run]\n       godot --path clientGodot res://tools/map_tour.tscn -- <out_dir> --map=<id> --at=x,y [--tier=N] [--view-h=450]")
		return
	seed(SEED)
	out_dir = out_dir if out_dir.is_absolute_path() else ProjectSettings.globalize_path("res://").path_join(out_dir)

	var map := await MapModel.load_map(map_id)
	if map == null:
		_fail("cannot load map \"%s\" (no shared/maps/%s/%s.client.json?)" % [map_id, map_id, map_id])
		return
	print("map_tour: look %s (zoom %s)" % [look.id, _num(look.zoom)])
	# groups: [{tier, shots}] in shooting order.
	var groups: Array = []
	if closeup != null:
		var fp := _footprint()
		var corners := MapTourPlan.at(fp, closeup)
		groups.append({"tier": closeup_tier, "shots": [{"center": closeup, "corners": corners, "rect": MapTourPlan.rect_of(corners)}]})
		print("map_tour: %s, a close-up at %s, tier %d (%s), view %s px" % [map_id, _xy(closeup), closeup_tier, Config.GROUND_TIER_NAMES[closeup_tier], _num(view_h)])
	else:
		groups = _plan(map)
		if groups.is_empty():
			return
	if dry_run:
		print("dry run: nothing shot")
		get_tree().quit(0)
		return
	if DisplayServer.get_name() == "headless":
		_fail("needs a real window (drop --headless), or add --dry-run")
		return

	await _boot(map, groups)
	if app == null:
		return
	var total := 0
	for g in groups:
		total += (g["shots"] as Array).size()
	var done := 0
	var ground := app.world.get_node("%Ground") as GroundView
	var rig := app.world.rig
	var tier_set := -1
	for g in groups:
		var tier: int = g["tier"]
		if tier != tier_set:
			ground.set_quality(tier)
			tier_set = tier
			await _frames(TIER_FRAMES)
			if ground.quality() != tier:
				push_warning("map_tour: asked for tier %d, showing ground %d" % [tier, ground.quality()])
		for s in g["shots"]:
			rig.follow(s["center"])
			await _frames(SHOT_FRAMES)
			_check_footprint(s["corners"])
			var file := _file_name(tier, s)
			var img := get_tree().root.get_texture().get_image()
			if img.get_size() != IMAGE:
				_fail("the window renders %s, not %s (a screen too small for the window?)" % [img.get_size(), IMAGE])
				return
			img.save_png(out_dir.path_join(file))
			_add_entry(file, tier, s, ground.quality())
			done += 1
			if done % 25 == 0 or done == total:
				print("map_tour: %d / %d" % [done, total])
		_write_index()
	print("footprint check: the planned view corners land within %.2f px of the image corners" % _worst_corner_px)
	if _worst_corner_px > FOOTPRINT_TOLERANCE_PX:
		push_warning("map_tour: the plan does not match the real camera (%.1f px off): views may not overlap as planned" % _worst_corner_px)
	print("map_tour done: %d shots -> %s" % [done, out_dir])
	get_tree().quit(0)


# --- plan ---------------------------------------------------------------------------------------------------------

## The tour's groups, one per tier ({tier, shots}), printed; [] (and the tool quits) when there is nothing to shoot or
## more than --max-shots.
func _plan(map: MapModel) -> Array:
	var ground_rings: Array = []
	for z in map.ground:
		ground_rings.append(z["points"])
	var blocked: Array = []
	for o in map.obstacles:
		if not o["npc"]:
			blocked.append(o["points"])
	var mask := MapTourPlan.walkable_mask(ground_rings, blocked)
	print("map_tour: %s, walkable %.1f Mpx2 of %d ground zones minus %d obstacles (mask %dx%d, %d px cells), bounds %s" % [map_id,
			mask.area_px2() / 1e6, ground_rings.size(), blocked.size(), mask.size.x, mask.size.y, int(mask.cell), _rect(mask.bounds)])
	if region.has_area():
		print("  region %s" % _rect(region))
	var fp := _footprint()
	var s := MapTourPlan.shape(fp)
	print("  view %s px: ground %d px wide, %d deep; step %d x %d px (overlap %s)" % [_num(view_h),
			s["near_px"], s["depth_px"], s["near_px"] * (1.0 - overlap), s["depth_px"] * (1.0 - overlap), _num(overlap)])
	var shots := MapTourPlan.plan(fp, mask, overlap, region)
	var groups: Array = []
	var total := 0
	for tier in tiers:
		groups.append({"tier": tier, "shots": shots})
		total += shots.size()
		var first: PackedStringArray = []
		for i in mini(DRY_RUN_FIRST, shots.size()):
			first.append(_xy(shots[i]["center"]))
		print("  tier %d (%s): %d shots, first at %s" % [tier, Config.GROUND_TIER_NAMES[tier], shots.size(), " ".join(first)])
	print("map_tour: %d shots in all (max %d)%s" % [total, max_shots, ": a real run would refuse it" if total > max_shots and dry_run else ""])
	if total == 0:
		_fail("nothing to shoot: no view shows walkable ground%s" % (" inside the region" if region.has_area() else ""))
		return []
	if total > max_shots and not dry_run:
		_fail("%d shots is more than --max-shots=%d: narrow it (--tiers, --region) or raise the limit" % [total, max_shots])
		return []
	return groups


## The ground one shot shows, at the origin: the rectangle the orthographic camera sees at view height `view_h` and the look's zoom.
func _footprint() -> PackedVector2Array:
	return MapTourPlan.footprint_top_down(view_h, look.zoom, float(IMAGE.x) / float(IMAGE.y))


# --- the client ---------------------------------------------------------------------------------------------------

## Boots the real main scene, enters the map offline with the HUD hidden and the player parked beyond every view, and hands the
## camera to the tour. Leaves `app` null (and quits) when the window is not the planned one.
func _boot(map: MapModel, groups: Array) -> void:
	get_tree().root.size = IMAGE
	DirAccess.make_dir_recursive_absolute(out_dir)
	if not FileAccess.file_exists(out_dir.path_join(".gdignore")):
		FileAccess.open(out_dir.path_join(".gdignore"), FileAccess.WRITE).close()
	_load_index()

	var main: App = load("res://src/app/main.tscn").instantiate()
	get_tree().root.add_child(main)
	var waited := 0
	while not main.login_screen.visible and waited < 600:
		await get_tree().process_frame
		waited += 1
	# With a stored login the App connects on its own; end that attempt so it cannot drop the run back to the login screen.
	main.session.close_connection()
	await _frames(6)

	var session := main.session
	session.state.begin_session(1)
	session.state.is_guest = true
	session.state.current_map_id = map_id
	main.login_screen.hide()
	main.character_screen.hide()
	main.conn_banner.hide()
	main.world.set_active(true)
	main.hud.set_active(true)
	main.hud.visible = false
	session.state.world.set_map(map)

	var views := Rect2()
	for g in groups:
		for s in g["shots"]:
			views = s["rect"] if not views.has_area() else views.merge(s["rect"])
	var park := views.position - Vector2(PARK_MARGIN_PX, PARK_MARGIN_PX)
	main.session.router.dispatch(JSON.parse_string(JSON.stringify({"type": "PlayerSpawn",
			"payload": {"objectId": 1, "name": "Tour", "hp": 100, "maxHp": 100, "level": 1, "isMoving": false, "pos": Wire.point(park)}})))
	await _frames(4)
	# The world view makes the camera follow the player every frame: the tour drives it instead. Keys and mouse cannot turn it either.
	main.world.set_process(false)
	(main.world.get_node("%Input") as Node).process_mode = Node.PROCESS_MODE_DISABLED
	var rig := main.world.rig
	rig.view_height_px = view_h
	rig.apply_viewport_size()   # the orthographic size depends on the view height
	var size := WorldSpace.ortho_size_units(view_h, look.zoom, float(IMAGE.x) / float(IMAGE.y))
	if not is_equal_approx(rig.camera.size, size):
		_fail("the window's camera (size %.3f) is not the planned one (size %.3f): is the window %s?" % [rig.camera.size, size, IMAGE])
		return
	app = main


## Records how far the planned ground corners of the current view project from the image corners (the plan/camera agreement).
func _check_footprint(corners: PackedVector2Array) -> void:
	var image_corners := [Vector2(0, IMAGE.y), Vector2(IMAGE.x, IMAGE.y), Vector2(IMAGE.x, 0), Vector2.ZERO]
	for i in 4:
		var at: Variant = app.world.world_to_screen(corners[i])
		var off := INF if at == null else (at as Vector2).distance_to(image_corners[i])
		_worst_corner_px = maxf(_worst_corner_px, off)


# --- output -------------------------------------------------------------------------------------------------------

func _file_name(tier: int, s: Dictionary) -> String:
	if s.has("ix"):
		return "%s_t%d_%02d_%02d.png" % [map_id, tier, s["ix"], s["iy"]]
	var c: Vector2 = s["center"]
	return "%s_at_x%d_y%d_t%d.png" % [map_id, roundi(c.x), roundi(c.y), tier]


func _add_entry(file: String, tier: int, s: Dictionary, ground_tier: int) -> void:
	var c: Vector2 = s["center"]
	var r: Rect2 = s["rect"]
	var corners: Array = []
	for p in (s["corners"] as PackedVector2Array):
		corners.append([snappedf(p.x, 0.1), snappedf(p.y, 0.1)])
	var e := {"file": file, "tier": tier, "center": [c.x, c.y], "rect": [snappedf(r.position.x, 0.1), snappedf(r.position.y, 0.1),
			snappedf(r.size.x, 0.1), snappedf(r.size.y, 0.1)], "corners": corners, "view_h": view_h}
	if s.has("ix"):
		e["ix"] = s["ix"]
		e["iy"] = s["iy"]
	if ground_tier != tier:
		e["ground_tier"] = ground_tier
	if _by_file.has(file):
		_entries[_by_file[file]] = e
	else:
		_by_file[file] = _entries.size()
		_entries.append(e)


## Picks up the index.json an earlier run of the same map left in the folder (another map's is replaced).
func _load_index() -> void:
	var path := out_dir.path_join("index.json")
	if not FileAccess.file_exists(path):
		return
	var old: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if not old is Dictionary or String(old.get("map", "")) != map_id or not old.get("shots") is Array:
		push_warning("map_tour: %s belongs to another map or is unreadable: it is replaced" % path)
		return
	for e in old["shots"]:
		if e is Dictionary and e.has("file"):
			_by_file[String(e["file"])] = _entries.size()
			_entries.append(e)


func _write_index() -> void:
	var f := FileAccess.open(out_dir.path_join("index.json"), FileAccess.WRITE)
	f.store_string(JSON.stringify({"map": map_id, "image": [IMAGE.x, IMAGE.y],
			"corners": "ground points under the image's bottom-left, bottom-right, top-right, top-left corners", "shots": _entries}, "\t"))
	f.close()


# --- arguments ----------------------------------------------------------------------------------------------------

## Reads the user args into the fields above; the problem with them, or "".
func _parse(args: PackedStringArray) -> String:
	var tour_only := false
	var tiers_given := false
	for a in args:
		if not a.begins_with("--"):
			out_dir = a
			continue
		var key := a.get_slice("=", 0)
		var value := a.substr(key.length() + 1)
		match key:
			"--map":
				map_id = value
			"--tiers":
				tour_only = true
				tiers_given = true
				tiers = []
				for t in value.split(",", false):
					if not t.is_valid_int() or int(t) < 0 or int(t) >= Config.GROUND_TIER_NAMES.size():
						return "--tiers: \"%s\" is not a tier 0..%d" % [t, Config.GROUND_TIER_NAMES.size() - 1]
					tiers.append(int(t))
			"--overlap":
				tour_only = true
				if not value.is_valid_float() or float(value) < 0.0 or float(value) > MapTourPlan.MAX_OVERLAP:
					return "--overlap must be 0 .. %s" % MapTourPlan.MAX_OVERLAP
				overlap = float(value)
			"--region":
				tour_only = true
				var n := _numbers(value, 4)
				if n.is_empty() or n[2] <= 0.0 or n[3] <= 0.0:
					return "--region must be x,y,w,h with w and h above 0"
				region = Rect2(n[0], n[1], n[2], n[3])
			"--look":
				pass   # ignored: there is one look (the map-agent preview passes --look=parchment)
			"--max-shots":
				if not value.is_valid_int() or int(value) < 1:
					return "--max-shots must be a whole number above 0"
				max_shots = int(value)
			"--dry-run":
				dry_run = true
			"--view-h":
				if not value.is_valid_float() or float(value) < 50.0:
					return "--view-h must be a number of px, 50 or more"
				view_h = float(value)
			"--at":
				var n := _numbers(value, 2)
				if n.is_empty():
					return "--at must be x,y"
				closeup = Vector2(n[0], n[1])
			"--tier":
				if not value.is_valid_int() or int(value) < 0 or int(value) >= Config.GROUND_TIER_NAMES.size():
					return "--tier must be 0..%d" % (Config.GROUND_TIER_NAMES.size() - 1)
				closeup_tier = int(value)
			_:
				return "unknown option %s" % key
	if map_id == "":
		return "--map=<id> is required"
	if closeup != null and tour_only:
		return "--at takes --tier and --view-h, not the tour's --tiers / --overlap / --region"
	if tiers.is_empty():
		if tiers_given:
			return "--tiers is empty"
		for t in Config.GROUND_TIER_NAMES.size():
			tiers.append(t)
	if view_h < 0.0:
		view_h = CLOSEUP_VIEW_H if closeup != null else TOUR_VIEW_H
	return ""


## `count` comma-separated numbers, or [] when `text` is not exactly that.
func _numbers(text: String, count: int) -> Array:
	var parts := text.split(",", false)
	if parts.size() != count:
		return []
	var out: Array = []
	for p in parts:
		if not p.is_valid_float():
			return []
		out.append(float(p))
	return out


# --- helpers ------------------------------------------------------------------------------------------------------

func _num(v: float) -> String:
	return str(roundi(v)) if is_equal_approx(v, roundf(v)) else str(snappedf(v, 0.01))


func _xy(v: Vector2) -> String:
	return "(%s, %s)" % [_num(v.x), _num(v.y)]


func _rect(r: Rect2) -> String:
	return "x %s y %s w %s h %s" % [_num(r.position.x), _num(r.position.y), _num(r.size.x), _num(r.size.y)]


func _fail(message: String) -> void:
	printerr("map_tour: " + message)
	get_tree().quit(1)


func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame
