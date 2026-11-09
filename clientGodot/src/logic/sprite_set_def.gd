class_name SpriteSetDef
extends RefCounted
## One animated 8-way sprite set (sprite set format 1), parsed and validated from its set.json. Pure data and addressing: no
## textures, no nodes, no network (Assets loads the files, BillboardBody draws a cell, ActorAnimator picks the cell).
## The contract with the offline pipeline is .claude/design/8way-sprites/20_set_format.md; this class enforces EXACTLY its rule
## list R1-R10 (the Python validator art/scripts/sprite_pipeline/setformat.py enforces the same list with the same constants),
## and every error message starts with its rule id: "R4: pivot.x must be cell.x / 2 = 64, got 60". R10 (no null anywhere) is
## the producer's rule: the client strips nulls from every document BEFORE parsing it (Wire.strip_nulls in Assets), so it
## never sees one and never reports R10. Both validators run the shared negative cases (tests/test_sprite_set.gd here).
##
## The atlas. One RGBA8 PNG per entry of `sheets`; columns = that sheet's `poses` in order, rows = `face.stored` in order;
## cell (col, row) is the texel rect (col * cell.x, row * cell.y, cell.x, cell.y). The feet are at `pivot` in EVERY cell
## (pivot.x == cell.x / 2, so a mirrored row keeps its feet), the quad of a drawn token is the whole cell and never changes
## size while the frames switch. `scale` is world px per texel.
##
## Directions. The 8 sectors are the screen compass counted counter-clockwise from the viewer: 0 S (faces the viewer),
## 1 SE, 2 E (screen right), 3 NE, 4 N (faces away), 5 NW, 6 W, 7 SW (WorldSpace.facing_sector). `face.stored` are the rows
## that exist, `face.mirror` maps a sector to the stored one it is drawn from FLIPPED (the shader's flip_h). A sector that is
## neither resolves to the nearest stored / mirrored sector by circular distance (a tie goes to the next sector counter-
## clockwise), so a 4-direction set simply works. dir_entry(sector) answers (stored row, mirrored).
##
## Rects here are foot-relative world px with y UP (the TokenSizing convention). Everything is a plain field or a
## dictionary lookup, so per-frame use allocates nothing.

const FORMAT := 1
## The screen compass in sector order.
const COMPASS: PackedStringArray = ["S", "SE", "E", "NE", "N", "NW", "W", "SW"]
const SECTORS := 8
const HALF_TURN := 4
## R1: what a set's `id` looks like.
const ID_PATTERN := "^[a-z][a-z0-9_]{2,40}$"
## R3: cell sides are multiples of this (mip-safe atlas: a mip texel never straddles two cells).
const CELL_MULTIPLE := 16
## R7: no sheet is longer than this on either side (texels).
const SHEET_MAX_PX := 2048
## Used when the set does not say.
const DEFAULT_PLATE_HEIGHT_PX := 72.0
const DEFAULT_SKILL_CLIP := &"attack"
## R8: the clip every set must have.
const REQUIRED_CLIP := &"idle"
## Idle bob rate when `motion` omits it.
const DEFAULT_IDLE_BOB_HZ := 0.7

static var _id_regex: RegEx = null


## One named animation: an ordered list of poses.
class Clip:
	extends RefCounted
	var name: StringName = &""
	## Pose names in play order (a pose may repeat).
	var frames := PackedStringArray()
	## Two ints per frame: the sheet index and the column of its pose.
	var cells := PackedInt32Array()
	var fps := 1.0
	var loop := false
	## Index of the frame on which the hit / launch happens (default: the last frame).
	var strike := 0
	## px/s at which the cycle looks right; 0 = none (the cycle never speeds up or slows down).
	var ref_speed := 0.0

	func frame_count() -> int:
		return frames.size()

	func sheet_of(frame: int) -> int:
		return cells[frame * 2]

	func column_of(frame: int) -> int:
		return cells[frame * 2 + 1]

	func duration_ms() -> float:
		return float(frames.size()) / fps * 1000.0


var id := ""
var scale := 1.0
## Texels.
var cell := Vector2i.ZERO
## The feet inside a cell, texels from the cell's top-left.
var pivot := Vector2.ZERO
## Foot-relative world px, y up, x symmetric: what is clickable (constant for the set, never follows the frame).
var pick := Rect2()
var plate_height := DEFAULT_PLATE_HEIGHT_PX
## World px radius of the selection ring; <= 0 = derive it from the pick width.
var footprint := 0.0
## `face.stored` in row order.
var stored := PackedStringArray()
var idle_bob_px := 0.0
var idle_bob_hz := DEFAULT_IDLE_BOB_HZ
var walk_bob_px := 0.0
## The walking rock: the tilt amplitude about the feet, radians (motion.walk_sway_deg, degrees in the file).
var walk_sway_rad := 0.0

var _base_url := ""
var _sheet_urls := PackedStringArray()
var _sheet_sizes: Array[Vector2i] = []
var _pose_cells: Dictionary = {}        # pose name -> Vector2i(sheet index, column)
var _clips: Dictionary = {}             # StringName -> Clip
var _dir_row := PackedInt32Array()      # per sector: the stored row it is drawn from
var _dir_mirrored := PackedInt32Array() # per sector: 1 = drawn flipped
var _skill_default: StringName = DEFAULT_SKILL_CLIP
var _skill_by_class: Dictionary = {}    # class name -> clip name
var _skill_by_id: Dictionary = {}       # skill id -> clip name


## The set for `d` (a set.json parsed by JSON.parse_string, nulls already stripped), or null when it breaks a rule. `base_url`
## is the folder the sheet files sit in (sheet_url joins it with each file name). Every broken rule is appended to `errors`
## as "R<n>: what is wrong".
static func parse(d: Dictionary, base_url: String, errors: Array[String]) -> SpriteSetDef:
	var def := SpriteSetDef.new()
	def._base_url = base_url
	var before := errors.size()
	def._read(d, errors)
	return def if errors.size() == before else null


## parse() without the messages.
static func from_dict(d: Dictionary, base_url: String = "") -> SpriteSetDef:
	var errors: Array[String] = []
	return parse(d, base_url, errors)


## Every rule `d` breaks (empty = valid).
static func validate(d: Dictionary) -> Array[String]:
	var errors: Array[String] = []
	parse(d, "", errors)
	return errors


# --- accessors ---------------------------------------------------------------------------------------------------

## The whole quad (the cell) as a foot-relative rect: the feet are `pivot`, so it starts (cell.y - pivot.y) texels under the
## foot line.
func quad_rect_px() -> Rect2:
	return Rect2(-pivot.x * scale, -(float(cell.y) - pivot.y) * scale, float(cell.x) * scale, float(cell.y) * scale)


## Radius of the selection ring: the set's `footprint`, else what the pick width gives a static sprite of that width.
func footprint_px() -> float:
	return footprint if footprint > 0.0 else TokenSizing.ring_radius(pick.size.x)


## The clip, or null when the set has none by that name.
func clip(clip_name: StringName) -> Clip:
	return _clips.get(clip_name)


## The (sheet index, column) of a pose; Vector2i(-1, -1) for an unknown pose.
func pose_cell(pose: StringName) -> Vector2i:
	return _pose_cells.get(String(pose), Vector2i(-1, -1))


## Which clip a cast plays: lookup order skill id, then skill class, then the set's default (`attack` unless it says
## otherwise). The clip may not exist in the set; the animator then skips the state.
func clip_for_skill(skill_id: String, skill_class: String) -> StringName:
	if skill_id != "" and _skill_by_id.has(skill_id):
		return _skill_by_id[skill_id]
	if skill_class != "" and _skill_by_class.has(skill_class):
		return _skill_by_class[skill_class]
	return _skill_default


## A set with ONE stored row (the owner's frames + mirror decision, 2026-10-25): the art faces right and is never turned by the
## sector table; ActorAnimator flips it by WorldSpace.facing_left instead.
func is_one_row() -> bool:
	return stored.size() == 1


## Where a sector is drawn from: x = the stored row, y = 1 when that row is drawn flipped (the shader's flip_h).
func dir_entry(sector: int) -> Vector2i:
	var s := posmod(sector, SECTORS)
	return Vector2i(_dir_row[s], _dir_mirrored[s])


func sheet_count() -> int:
	return _sheet_urls.size()


## Where sheet `index` is (the set's folder + the file name from set.json).
func sheet_url(index: int) -> String:
	return _sheet_urls[index]


## The declared texel size of sheet `index` (checked against the poses and rows when the set was parsed).
func sheet_size(index: int) -> Vector2i:
	return _sheet_sizes[index]


## The texture rect (u0, v0, du, dv; 0..1 of the sheet) of the cell at (`col`, `row`) of sheet `sheet`.
func cell_uv(sheet: int, col: int, row: int) -> Rect2:
	var size := _sheet_sizes[sheet]
	var du := float(cell.x) / float(size.x)
	var dv := float(cell.y) / float(size.y)
	return Rect2(float(col) * du, float(row) * dv, du, dv)


# --- parsing: one reader per rule of the contract (20_set_format.md, R1-R10) ---------------------------------------------

func _read(d: Dictionary, errors: Array[String]) -> void:
	_read_format_and_id(d, errors)              # R1
	_read_scale(d, errors)                      # R2
	var cell_ok := _read_cell(d, errors)        # R3
	_read_pivot(d, errors, cell_ok)             # R4
	_read_pick(d, errors)                       # R5
	var rows_ok := _read_face(d, errors)        # R6
	_read_sheets(d, errors, cell_ok and rows_ok)  # R7
	_read_clips(d, errors)                      # R8
	_read_optional_numbers(d, errors)           # R9
	_read_skills(d, errors)
	_read_motion(d, errors)
	_read_meta(d, errors)
	# R10 (no null anywhere) is checked by the producer; Assets strips nulls before parsing.


static func _fail(errors: Array[String], rule: int, text: String) -> void:
	errors.append("R%d: %s" % [rule, text])


func _read_format_and_id(d: Dictionary, errors: Array[String]) -> void:
	var format: Variant = d.get("format")
	if not (_is_whole(format) and int(format) == FORMAT):
		_fail(errors, 1, "format must be the integer %d, got %s" % [FORMAT, var_to_str(format)])
	var raw_id: Variant = d.get("id")
	if _is_valid_id(raw_id):
		id = raw_id
	else:
		_fail(errors, 1, "id must match %s, got %s" % [ID_PATTERN, var_to_str(raw_id)])


func _read_scale(d: Dictionary, errors: Array[String]) -> void:
	var raw: Variant = d.get("scale")
	if _is_num(raw) and float(raw) > 0.0:
		scale = float(raw)
	else:
		_fail(errors, 2, "scale must be a number > 0, got %s" % var_to_str(raw))


# Returns false when the cell is unusable (everything measured in cells is then not checked).
func _read_cell(d: Dictionary, errors: Array[String]) -> bool:
	var raw: Variant = d.get("cell")
	if not (raw is Array and raw.size() == 2 and _is_whole(raw[0]) and _is_whole(raw[1]) and int(raw[0]) > 0 and int(raw[1]) > 0):
		_fail(errors, 3, "cell must be [w, h], whole texels > 0, got %s" % var_to_str(raw))
		return false
	cell = Vector2i(int(raw[0]), int(raw[1]))
	if cell.x % CELL_MULTIPLE != 0 or cell.y % CELL_MULTIPLE != 0:
		_fail(errors, 3, "cell sides must both be multiples of %d, got %s" % [CELL_MULTIPLE, var_to_str(raw)])
		return false
	return true


func _read_pivot(d: Dictionary, errors: Array[String], cell_ok: bool) -> void:
	var raw: Variant = d.get("pivot")
	if not (raw is Array and raw.size() == 2 and _is_whole(raw[0]) and _is_whole(raw[1])):
		_fail(errors, 4, "pivot must be [x, y], whole texels, got %s" % var_to_str(raw))
		return
	pivot = Vector2(float(raw[0]), float(raw[1]))
	if not cell_ok:
		return
	if int(raw[0]) * 2 != cell.x:
		_fail(errors, 4, "pivot.x must be cell.x / 2 = %s (a mirrored row keeps its feet), got %s" % [float(cell.x) / 2.0, var_to_str(raw[0])])
	if int(raw[1]) < 0 or int(raw[1]) >= cell.y:
		_fail(errors, 4, "pivot.y must satisfy 0 <= y < cell.y = %d, got %s" % [cell.y, var_to_str(raw[1])])


# The clickable rect, written by the producer (the client has no derived default).
func _read_pick(d: Dictionary, errors: Array[String]) -> void:
	var raw: Variant = d.get("pick")
	if not (raw is Array and raw.size() == 4 and _all_num(raw)):
		_fail(errors, 5, "pick must be [x, y, w, h], numbers, got %s" % var_to_str(raw))
		return
	var x := float(raw[0])
	var y := float(raw[1])
	var w := float(raw[2])
	var h := float(raw[3])
	if w <= 0.0 or h <= 0.0:
		_fail(errors, 5, "pick w and h must be > 0, got %s" % var_to_str(raw))
	if y != 0.0:
		_fail(errors, 5, "pick.y must be 0 (the feet), got %s" % var_to_str(raw[1]))
	if x != -w / 2.0:
		_fail(errors, 5, "pick.x must be -w / 2 (symmetric, so a mirrored row needs no flipped rect), got %s" % var_to_str(raw))
	pick = Rect2(x, y, w, h)


# face.stored / face.mirror -> the per-sector table. Returns false when the rows are unusable (sheet sizes can't be checked then).
func _read_face(d: Dictionary, errors: Array[String]) -> bool:
	var face: Variant = d.get("face")
	if not face is Dictionary:
		_fail(errors, 6, "face must be an object {stored, mirror}, got %s" % var_to_str(face))
		return false
	var raw: Variant = face.get("stored")
	if not (raw is Array and raw.size() > 0):
		_fail(errors, 6, "face.stored must list at least one compass name, got %s" % var_to_str(raw))
		return false
	var ok := true
	var row_of := {}   # compass name -> row
	for i in raw.size():
		var n: Variant = raw[i]
		if not (n is String and COMPASS.has(n)):
			_fail(errors, 6, "face.stored[%d]: unknown compass name %s (use %s)" % [i, var_to_str(n), ", ".join(COMPASS)])
			ok = false
		elif row_of.has(n):
			_fail(errors, 6, "face.stored[%d]: %s is listed twice" % [i, n])
			ok = false
		else:
			row_of[n] = i
			stored.append(n)
	if not ok:
		return false

	var mirror_of := {}   # compass name -> stored compass name
	var mirror: Variant = face.get("mirror", {})
	if not mirror is Dictionary:
		_fail(errors, 6, "face.mirror must be an object {sector: stored sector}, got %s" % var_to_str(mirror))
		return false
	for key in mirror:
		var target: Variant = mirror[key]
		if not (key is String and COMPASS.has(key)):
			_fail(errors, 6, "face.mirror: unknown compass name %s" % var_to_str(key))
			ok = false
		elif row_of.has(key):
			_fail(errors, 6, "face.mirror.%s: that sector is stored, it cannot also be mirrored" % key)
			ok = false
		elif not (target is String and row_of.has(target)):
			_fail(errors, 6, "face.mirror.%s: target %s is not in face.stored" % [key, var_to_str(target)])
			ok = false
		else:
			mirror_of[key] = target
	if not ok:
		return false

	# Per sector: stored -> its row, mirrored -> the target's row flipped, else the nearest of those by circular distance.
	_dir_row.resize(SECTORS)
	_dir_mirrored.resize(SECTORS)
	var exact := PackedInt32Array()
	exact.resize(SECTORS)
	for s in SECTORS:
		var compass := COMPASS[s]
		exact[s] = 1
		if row_of.has(compass):
			_dir_row[s] = row_of[compass]
			_dir_mirrored[s] = 0
		elif mirror_of.has(compass):
			_dir_row[s] = row_of[mirror_of[compass]]
			_dir_mirrored[s] = 1
		else:
			exact[s] = 0
	for s in SECTORS:
		if exact[s] == 0:
			var source := _nearest_exact(exact, s)
			_dir_row[s] = _dir_row[source]
			_dir_mirrored[s] = _dir_mirrored[source]
	return true


# The closest sector with an exact entry; at equal distance the next one counter-clockwise (+1) wins.
func _nearest_exact(exact: PackedInt32Array, sector: int) -> int:
	for distance in range(1, HALF_TURN + 1):
		var ahead := posmod(sector + distance, SECTORS)
		if exact[ahead] == 1:
			return ahead
		var behind := posmod(sector - distance, SECTORS)
		if exact[behind] == 1:
			return behind
	return 0


# `can_size`: the cell and the rows are usable, so a sheet's size can be checked against its poses.
func _read_sheets(d: Dictionary, errors: Array[String], can_size: bool) -> void:
	var raw: Variant = d.get("sheets")
	if not (raw is Array and raw.size() > 0):
		_fail(errors, 7, "sheets must list at least one sheet, got %s" % var_to_str(raw))
		return
	for i in raw.size():
		var sheet: Variant = raw[i]
		var where := "sheets[%d]" % i
		if not sheet is Dictionary:
			_fail(errors, 7, "%s must be an object" % where)
			continue
		var file: Variant = sheet.get("file")
		if not _is_plain_file_name(file):
			_fail(errors, 7, "%s.file must be a plain file name next to set.json (no / \\ ..), got %s" % [where, var_to_str(file)])
		var poses: Variant = sheet.get("poses")
		var pose_count := 0
		if not (poses is Array and poses.size() > 0):
			_fail(errors, 7, "%s.poses must list at least one pose name, got %s" % [where, var_to_str(poses)])
		else:
			pose_count = poses.size()
			var column := 0
			for pose in poses:
				if not (pose is String and pose != ""):
					_fail(errors, 7, "%s.poses: pose names are non-empty strings, got %s" % [where, var_to_str(pose)])
				elif _pose_cells.has(pose):
					_fail(errors, 7, "%s.poses: pose %s is already defined (a pose name is unique within the set)" % [where, pose])
				else:
					_pose_cells[pose] = Vector2i(i, column)
				column += 1
		var want := Vector2i(pose_count * cell.x, stored.size() * cell.y)
		var size: Variant = sheet.get("size")
		if not (size is Array and size.size() == 2 and _is_whole(size[0]) and _is_whole(size[1])):
			_fail(errors, 7, "%s.size must be [w, h], whole texels, got %s" % [where, var_to_str(size)])
		else:
			var declared := Vector2i(int(size[0]), int(size[1]))
			if maxi(declared.x, declared.y) > SHEET_MAX_PX:
				_fail(errors, 7, "%s.size %s: both sides must be <= %d" % [where, var_to_str(size), SHEET_MAX_PX])
			if can_size and pose_count > 0 and declared != want:
				_fail(errors, 7, "%s.size %s does not match %d poses x %d stored directions of %dx%d cells = [%d, %d]" % [
						where, var_to_str(size), pose_count, stored.size(), cell.x, cell.y, want.x, want.y])
		_sheet_sizes.append(want)
		var file_name := String(file) if file is String else ""
		_sheet_urls.append(_base_url.path_join(file_name) if _base_url != "" else file_name)


func _read_clips(d: Dictionary, errors: Array[String]) -> void:
	var raw: Variant = d.get("clips")
	if not raw is Dictionary:
		_fail(errors, 8, "clips must be an object with at least an %s clip, got %s" % [REQUIRED_CLIP, var_to_str(raw)])
		return
	if not raw.has(String(REQUIRED_CLIP)):
		_fail(errors, 8, "clips.%s is missing (every set needs it)" % REQUIRED_CLIP)
	for key in raw:
		var where := "clips.%s" % key
		var src: Variant = raw[key]
		if not (key is String and key != "" and src is Dictionary):
			_fail(errors, 8, "%s must be an object" % where)
			continue
		var c := Clip.new()
		c.name = StringName(key)
		var clean := true
		var frames: Variant = src.get("frames")
		var frame_count := 0
		if not (frames is Array and frames.size() > 0):
			_fail(errors, 8, "%s.frames must list at least one pose, got %s" % [where, var_to_str(frames)])
			clean = false
		else:
			frame_count = frames.size()
			for pose in frames:
				if pose is String and _pose_cells.has(pose):
					var at: Vector2i = _pose_cells[pose]
					c.frames.append(pose)
					c.cells.append(at.x)
					c.cells.append(at.y)
				else:
					_fail(errors, 8, "%s.frames: pose %s is not in any sheet" % [where, var_to_str(pose)])
					clean = false
		if _is_num(src.get("fps")) and float(src["fps"]) > 0.0:
			c.fps = float(src["fps"])
		else:
			_fail(errors, 8, "%s.fps must be a number > 0, got %s" % [where, var_to_str(src.get("fps"))])
			clean = false
		if src.get("loop") is bool:
			c.loop = src["loop"]
		else:
			_fail(errors, 8, "%s.loop must be true or false, got %s" % [where, var_to_str(src.get("loop"))])
			clean = false
		c.strike = maxi(frame_count - 1, 0)
		if src.has("strike"):
			if _is_whole(src["strike"]) and int(src["strike"]) >= 0 and int(src["strike"]) < frame_count:
				c.strike = int(src["strike"])
			else:
				_fail(errors, 8, "%s.strike must be a frame index 0..%d, got %s" % [where, frame_count - 1, var_to_str(src["strike"])])
				clean = false
		if src.has("ref_speed"):
			if _is_num(src["ref_speed"]) and float(src["ref_speed"]) > 0.0:
				c.ref_speed = float(src["ref_speed"])
			else:
				_fail(errors, 8, "%s.ref_speed must be a number > 0, got %s" % [where, var_to_str(src["ref_speed"])])
				clean = false
		if clean:
			_clips[c.name] = c


func _read_optional_numbers(d: Dictionary, errors: Array[String]) -> void:
	if d.has("plate_height"):
		if _is_num(d["plate_height"]) and float(d["plate_height"]) > 0.0:
			plate_height = float(d["plate_height"])
		else:
			_fail(errors, 9, "plate_height must be a number > 0, got %s" % var_to_str(d["plate_height"]))
	if d.has("footprint"):
		if _is_num(d["footprint"]) and float(d["footprint"]) > 0.0:
			footprint = float(d["footprint"])
		else:
			_fail(errors, 9, "footprint must be a number > 0, got %s" % var_to_str(d["footprint"]))


func _read_skills(d: Dictionary, errors: Array[String]) -> void:
	if not d.has("skills"):
		return
	var raw: Variant = d["skills"]
	if not raw is Dictionary:
		_fail(errors, 9, "skills must be an object, got %s" % var_to_str(raw))
		return
	if raw.has("default"):
		if raw["default"] is String:
			_skill_default = StringName(raw["default"])
		else:
			_fail(errors, 9, "skills.default must be a clip name (a string), got %s" % var_to_str(raw["default"]))
	for part in ["class", "skill"]:
		if not raw.has(part):
			continue
		var target: Dictionary = _skill_by_class if part == "class" else _skill_by_id
		var table: Variant = raw[part]
		if not table is Dictionary:
			_fail(errors, 9, "skills.%s must be an object {name: clip}, got %s" % [part, var_to_str(table)])
			continue
		for key in table:
			if table[key] is String:
				target[String(key)] = StringName(table[key])
			else:
				_fail(errors, 9, "skills.%s.%s must be a clip name (a string), got %s" % [part, key, var_to_str(table[key])])


func _read_motion(d: Dictionary, errors: Array[String]) -> void:
	if not d.has("motion"):
		return
	var raw: Variant = d["motion"]
	if not raw is Dictionary:
		_fail(errors, 9, "motion must be an object of numbers >= 0, got %s" % var_to_str(raw))
		return
	for key in raw:
		if not (_is_num(raw[key]) and float(raw[key]) >= 0.0):
			_fail(errors, 9, "motion.%s must be a number >= 0, got %s" % [key, var_to_str(raw[key])])
			continue
		# Only these are used; any other number is accepted and ignored.
		match key:
			"idle_bob_px":
				idle_bob_px = float(raw[key])
			"idle_bob_hz":
				idle_bob_hz = float(raw[key])
			"walk_bob_px":
				walk_bob_px = float(raw[key])
			"walk_sway_deg":
				walk_sway_rad = deg_to_rad(float(raw[key]))


func _read_meta(d: Dictionary, errors: Array[String]) -> void:
	if d.has("meta") and not d["meta"] is Dictionary:
		_fail(errors, 9, "meta must be an object, got %s" % var_to_str(d["meta"]))


## Whether `v` is a set id (R1) as a WHOLE string: an id becomes part of a res:// path (Assets.player_set_path), so even a trailing
## newline (which `$` lets through) is refused.
static func is_valid_id(v: Variant) -> bool:
	return _is_valid_id(v) and not (v as String).contains("\n")


static func _is_valid_id(v: Variant) -> bool:
	if not v is String:
		return false
	if _id_regex == null:
		_id_regex = RegEx.new()
		_id_regex.compile(ID_PATTERN)
	return _id_regex.search(v) != null


# R7: a file name, not a path: nothing that could leave the set's folder.
static func _is_plain_file_name(v: Variant) -> bool:
	return v is String and v != "" and not (v.contains("/") or v.contains("\\") or v.contains(".."))


static func _is_num(v: Variant) -> bool:
	return (v is int or v is float) and is_finite(float(v))


static func _is_whole(v: Variant) -> bool:
	return _is_num(v) and float(v) == floorf(float(v))


static func _all_num(a: Array) -> bool:
	for v in a:
		if not _is_num(v):
			return false
	return true
