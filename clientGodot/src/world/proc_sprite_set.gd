class_name ProcSpriteSet
extends RefCounted
## A synthetic animated sprite set built in code instead of shipped art, the way ProcTextures builds the crate and the stump:
## every cell is a flat figure whose HUE encodes the facing sector, with a bold white wedge pointing the way that sector faces
## on the screen (S down, E right, N up, ...) and a row of pips counting the pose (idle 1, step_a 2, ...); windup pulls the
## wedge back, strike throws it out, hit washes the figure out. Used by the tests, the UI sheet and the gallery to exercise
## the whole animated path (SpriteSetDef -> Assets -> BillboardBody cell mode -> ActorAnimator) with no AI art, and to check by
## eye that a stored row is drawn in the right direction and that the flipped rows point the other way.
##
## build() returns the set exactly as Assets would after loading it: the parsed SpriteSetDef, its finished sheet textures and
## the images / set.json they were made from. register() also puts it in Assets under an art url, so any NPC whose imageLink
## is that url draws it. The builders are pure (Image ops, no per-pixel loops over a whole cell).

const DEFAULT_CELL := Vector2i(32, 32)
const DEFAULT_POSES: Array = ["idle", "step_a", "step_b", "windup", "strike", "hit"]
const DEFAULT_STORED: Array = ["S", "SE", "E", "NE", "N"]
## The usual mirror pairs; build() keeps the ones whose source is stored and whose own sector is not.
const MIRROR_PAIRS := {"SW": "SE", "W": "E", "NW": "NE"}
## Fully transparent border inside every cell (the format wants at least 4).
const BORDER_PX := 4
## The `gather` clip of a set that has one (the gallery and the UI sheet show a gatherer): the two step poses, looping.
const GATHER_CLIP := {"frames": ["step_a", "step_b"], "fps": 3, "loop": true}

static var _serial := 0


## Options (all optional): id, cell (Vector2i, multiples of 16), stored (compass names, row order), mirror (sector ->
## stored name; default MIRROR_PAIRS filtered), poses, sheets (Array of pose-name Arrays, default one sheet with every pose),
## scale, motion, skills, clips (replaces the default clips), gather (true = the default clips plus GATHER_CLIP). Every set
## comes out complete (all the fields the format's rules R1-R10 require); a sheet may not be longer than SpriteSetDef.SHEET_MAX_PX.
## Returns {def, sheets, images, json}.
static func build(options: Dictionary = {}) -> Dictionary:
	var cell: Vector2i = options.get("cell", DEFAULT_CELL)
	var stored: Array = options.get("stored", DEFAULT_STORED)
	var poses: Array = options.get("poses", DEFAULT_POSES)
	var set_id := String(options.get("id", "proc_set"))
	var scale: float = options.get("scale", 1.0)
	var groups: Array = options.get("sheets", [poses])
	_serial += 1

	var figure := _figure_size(cell)
	var sheets_json: Array = []
	var images: Array = []
	var textures: Array[Texture2D] = []
	for g in groups.size():
		var group: Array = groups[g]
		var img := Image.create_empty(cell.x * group.size(), cell.y * stored.size(), false, Image.FORMAT_RGBA8)
		for row in stored.size():
			var sector := SpriteSetDef.COMPASS.find(String(stored[row]))
			for col in group.size():
				_paint_cell(img, Vector2i(col * cell.x, row * cell.y), cell, figure, sector, String(group[col]), poses.find(group[col]))
		images.append(img)
		sheets_json.append({"file": "%s.%d.png" % [set_id, g], "size": [img.get_width(), img.get_height()], "poses": group.duplicate()})
		textures.append(Assets.texture_from_image(img.duplicate()))

	var mirror: Dictionary = options.get("mirror", _default_mirror(stored))
	var json := {
		"format": 1,
		"id": set_id,
		"scale": scale,
		"cell": [cell.x, cell.y],
		"pivot": [cell.x >> 1, cell.y - BORDER_PX],
		"pick": [-figure.x * scale / 2.0, 0.0, figure.x * scale, figure.y * scale],
		"plate_height": figure.y * scale,
		"face": {"stored": stored.duplicate(), "mirror": mirror},
		"sheets": sheets_json,
		"clips": options.get("clips", default_clips(poses, bool(options.get("gather", false)))),
		"skills": options.get("skills", {"default": "attack", "class": {}, "skill": {}}),
		"motion": options.get("motion", {"idle_bob_px": 1.0, "idle_bob_hz": 0.7, "walk_bob_px": 3.0}),
		"meta": {"generator": "ProcSpriteSet"},
	}
	var errors: Array[String] = []
	var def := SpriteSetDef.parse(json, "proc://%s/%d" % [set_id, _serial], errors)
	assert(def != null, "ProcSpriteSet built an invalid set: %s" % "; ".join(errors))
	return {"def": def, "sheets": textures, "images": images, "json": json}


## build() and register the result in Assets for `art_url` (any NPC whose imageLink is that url then animates).
static func register(art_url: String, options: Dictionary = {}) -> Dictionary:
	var built := build(options)
	Assets.put_sprite_set(art_url, built["def"], built["sheets"])
	return built


## The colour of a figure facing `sector` (0 S .. 7 SW): the hue is the sector's share of the compass.
static func sector_color(sector: int) -> Color:
	return Color.from_hsv(float(posmod(sector, SpriteSetDef.SECTORS)) / float(SpriteSetDef.SECTORS), 0.75, 0.92)


## The unit screen direction (x right, y down) the wedge of `sector` points: 0 S = down, 2 E = right, 4 N = up.
static func wedge_direction(sector: int) -> Vector2:
	var a := deg_to_rad(45.0 * float(posmod(sector, SpriteSetDef.SECTORS)))
	return Vector2(sin(a), cos(a))


## The figure's size in texels: the body that stands on the pivot inside the clear border.
static func _figure_size(cell: Vector2i) -> Vector2:
	return Vector2(float(cell.x - 2 * BORDER_PX) * 0.6, float(cell.y - 2 * BORDER_PX) * 0.9)


static func _default_mirror(stored: Array) -> Dictionary:
	var mirror := {}
	for sector in MIRROR_PAIRS:
		if not stored.has(sector) and stored.has(MIRROR_PAIRS[sector]):
			mirror[sector] = MIRROR_PAIRS[sector]
	return mirror


## The default clips of format 1 (idle, walk, attack, hit), minus any whose poses the set lacks (idle is always there), plus
## GATHER_CLIP when `with_gather`; a starting point for the `clips` option.
static func default_clips(poses: Array, with_gather: bool = false) -> Dictionary:
	var clips := {
		"idle": {"frames": ["idle"], "fps": 1, "loop": true},
		"walk": {"frames": ["step_a", "idle", "step_b", "idle"], "fps": 8, "loop": true, "ref_speed": 55},
		"attack": {"frames": ["windup", "strike"], "fps": 10, "loop": false, "strike": 1},
		"hit": {"frames": ["hit"], "fps": 6, "loop": false},
	}
	if with_gather:
		clips["gather"] = GATHER_CLIP.duplicate(true)
	for clip_name in clips.keys():
		for pose in clips[clip_name]["frames"]:
			if not poses.has(pose):
				clips.erase(clip_name)
				break
	return clips


# One cell: the body (hue = sector), the wedge, the pips. Everything stays inside the BORDER_PX clear border.
static func _paint_cell(img: Image, origin: Vector2i, cell: Vector2i, figure: Vector2, sector: int, pose: String, pose_index: int) -> void:
	var body := sector_color(sector)
	if pose == "hit":
		body = body.lerp(Color.WHITE, 0.6)
	var cx := float(origin.x) + float(cell.x) / 2.0
	var feet := float(origin.y + cell.y - BORDER_PX)
	var top := feet - figure.y
	# The body: an ellipse, one scanline at a time.
	for y in int(figure.y):
		var t := (float(y) + 0.5) / figure.y
		var half := figure.x / 2.0 * sqrt(maxf(0.0, 1.0 - (2.0 * t - 1.0) * (2.0 * t - 1.0)))
		var width := int(roundf(half * 2.0))
		if width > 0:
			img.fill_rect(Rect2i(int(roundf(cx - float(width) / 2.0)), int(top) + y, width, 1), body)
	# The wedge, from the body centre toward the facing; windup pulls it back, strike throws it out.
	var centre := Vector2(cx, top + figure.y / 2.0)
	var dir := wedge_direction(sector)
	var length := figure.x * 0.5
	if pose == "windup":
		length *= 0.55
	elif pose == "strike":
		length *= 1.35
	var reach := Vector2(figure.x, figure.y) / 2.0 - Vector2.ONE
	length = minf(length, minf(reach.x / maxf(absf(dir.x), 0.001), reach.y / maxf(absf(dir.y), 0.001)))
	_fill_wedge(img, centre, dir, length, maxf(figure.x * 0.28, 3.0), Color.WHITE)
	# Pips: pose index + 1 small dark squares along the top of the body.
	var pips := maxi(pose_index, 0) + 1
	var pip := 2
	var pips_x := int(roundf(cx)) - ((pips * (pip + 1)) >> 1)
	for i in pips:
		img.fill_rect(Rect2i(pips_x + i * (pip + 1), int(top) + 2, pip, pip), Color(0.1, 0.1, 0.12))


# A filled triangle from `centre` (its base is across it, `width` wide) to the tip `length` along `dir`.
static func _fill_wedge(img: Image, centre: Vector2, dir: Vector2, length: float, width: float, color: Color) -> void:
	var side := Vector2(-dir.y, dir.x) * (width / 2.0)
	var tip := centre + dir * length
	var triangle := PackedVector2Array([centre + side, centre - side, tip])
	var low := Vector2(minf(minf(tip.x, centre.x + side.x), centre.x - side.x), minf(minf(tip.y, centre.y + side.y), centre.y - side.y))
	var high := Vector2(maxf(maxf(tip.x, centre.x + side.x), centre.x - side.x), maxf(maxf(tip.y, centre.y + side.y), centre.y - side.y))
	for y in range(int(floorf(low.y)), int(ceilf(high.y)) + 1):
		for x in range(int(floorf(low.x)), int(ceilf(high.x)) + 1):
			var on_image := x >= 0 and y >= 0 and x < img.get_width() and y < img.get_height()
			if on_image and Geometry2D.is_point_in_polygon(Vector2(x, y) + Vector2(0.5, 0.5), triangle):
				img.set_pixel(x, y, color)
