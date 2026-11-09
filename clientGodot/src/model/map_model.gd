class_name MapModel
extends RefCounted
## The compiled client-facing map (shared/maps/<id>/<id>.client.json, written by tools/map-editor's
## compileClientMap.js): obstacle outlines plus ground colorZones to draw directly (no rasterization) and a
## `center` point (the active location's bounding-box center) the house-facing heuristic uses, and an optional `look` (an ignored string: every map is drawn
## with the parchment look, see `look` below).

## The colour of a forest entry that has none (or an unreadable one): the darkest of Hearthfield's forest greens.
const FOREST_DEFAULT_COLOR := Color("#2b4725")
## ... and of a bushes entry: the middle of Hearthfield's Tree dots (#356126 .. #477534), a green the undergrowth floor reaches without clamping.
const BUSHES_DEFAULT_COLOR := Color("#3a6529")
## The rim bands of the territory (the long jagged ground zones the parchment look relaxes, `ground_zones` option `flat`) have at least this many points.
const RIM_MIN_POINTS := 100
## The VEGETATION kinds and the key of the compiled file whose entries are of that kind; the same word names the
## member list below. Every area kind is parsed and floored (ground_zones) through this one table.
const AREA_KEYS := {"forest": "forests", "bushes": "bushes"}
const AREA_DEFAULT_COLORS := {"forest": FOREST_DEFAULT_COLOR, "bushes": BUSHES_DEFAULT_COLOR}

var map_id: String = ""
var center := Vector2.ZERO
## The file's top-level `look` key, trimmed and lower-case ("" = the file has none, or it is not a string). Parsed and IGNORED: nothing branches on it, every map is drawn
## with MapLook.PARCHMENT (the map-agent toolkit still writes `look: parchment`).
var look := ""
## Raw obstacles, each { points: PackedVector2Array, kind: String, npc: bool, height?: int, color?: String, group?: int, depth?: int }. Drawn individually only when
## the map was never baked. `height` (integer centimetres) and `color` (a hex string such as "#8a7350") are optional, absent when the file has none
## (or a JSON null): FootprintMeshBuilder then takes the kind's default; the height decides which obstacle is drawn over which and the shadows,
## the colour the fill (D22). `group` (the compile's small integer key of the obstacle's map group) is kept but no longer used: it is ignored (D23).
## `depth` (integer centimetres, the signed level of a Hole's floor measured UP from the ground: +150 a raised floor, -200 a pit; absent when the file has
## none or a JSON null) is read by a `Hole` only: the floor level is f = depth, see FootprintMeshBuilder (D24).
var obstacles: Array = []:
	set(value):
		obstacles = value
		_object_zones = null
## The drawn objects as zones (ObjectZones.zones_of), made on first use; null = not made yet. Reset when `obstacles`, `forests` or `bushes` change (invalidate_objects).
var _object_zones = null
## Ground colorZones, each { points: PackedVector2Array, color: Color }. Painter's algorithm: later
## entries paint over earlier ones, the same order the editor authored them in. A zone is a colour and nothing else (no material, no texture):
## `color` is what the author previewed, and what every tier of the ground draws (the painted tiers add the client's noise and the watercolour edge). A zone may also
## carry `feather` and `edge` (numbers, see GroundStyle) to tune that edge, and `height` (cm, signed: raised above / sunk below the ground) and `order` (a tie-breaker of the paint
## order), see GroundZones; all four are absent unless the file has them. The list keeps the file's order: the paint order (height, order, position) and the merging of
## identical zones are GroundZones.arrange's, done where the mesh is built.
var ground: Array = []
## Forests (the compiled `forests` array; absent on a map without any): impassable, shot-blocking massifs the client floors with a ground
## zone (ground_zones()) and the marks builders draw. Each { points: PackedVector2Array
## (a simple outer ring in server px, no holes, overlaps already merged by the compile), color: Color (the forest's colour: it tints the floor) }.
## Order is the file's. The ring is NOT drawn as a wall: the compile takes forests out of the drawn obstacles.
var forests: Array = []
## The freshness hash of the client.json this map was loaded from (MapBake.hash_bytes; "" for a map made in code) and the parsed manifest of its baked tile pyramid (MapBake.parse; {} when it
## has none or an unreadable one): load_map fills both, GroundView compares them.
var source_hash := ""
## The client.json bytes of a loaded map (the hash of a map WITHOUT a bake is not worth computing at every load: tools that bake call compute_source_hash).
var source_bytes := PackedByteArray()
var bake_manifest := {}
## Bushes (the compiled `bushes` array, same shape and rules as `forests`; absent on a map without any): PASSABLE, shoot-through thickets of small
## bushes (D23), floored by the same kind of ground zone as a forest.
var bushes: Array = []


static func from_dict(data: Dictionary) -> MapModel:
	Wire.strip_nulls(data)
	var map := MapModel.new()
	map.map_id = String(data.get("mapId", ""))
	map.center = Wire.vec(data.get("center", {}))
	var look_value: Variant = data.get("look")
	map.look = (look_value as String).strip_edges().to_lower() if look_value is String else ""

	for o in data.get("obstacles", []):
		var obstacle := {
			"points": _points(o.get("points", [])),
			"kind": String(o.get("kind", "") if o.get("kind") != null else ""),
			"npc": _truthy(o.get("npc")),
		}
		# `group` (absent = none): the compile's small integer key of the obstacle's map group (JSON numbers parse as floats: stored as an int).
		if o.has("group") and (o["group"] is float or o["group"] is int):
			obstacle["group"] = Wire.id(o["group"])
		# The optional look overrides of an object (ObjectZones; absent = the defaults of its kind): `feather`, `edge`, `outline`, `wobble`, `vertexWobble`, `outlineVary`, `order`, as numbers.
		for key in ObjectZones.OVERRIDE_KEYS:
			if o.has(key) and (o[key] is float or o[key] is int):
				obstacle[key] = float(o[key])
		# `height` (integer centimetres, absent = the kind's default) and `color` (a hex string, absent = the kind's colour): see ObjectZones.
		if o.has("height") and (o["height"] is float or o["height"] is int):
			obstacle["height"] = roundi(o["height"])
		if o.has("color") and o["color"] is String and o["color"] != "":
			obstacle["color"] = o["color"]
		# `depth` (integer centimetres, signed, absent = 0): only a `Hole` reads it, see FootprintMeshBuilder (D24).
		if o.has("depth") and (o["depth"] is float or o["depth"] is int):
			obstacle["depth"] = roundi(o["depth"])
		map.obstacles.append(obstacle)

	for g in data.get("ground", []):
		var zone := {
			"points": _points(g.get("points", [])),
			"color": Wire.color(g.get("color"), Color.GRAY),
		}
		# `feather` / `edge` (optional numbers): the zone's own watercolour edge, see GroundStyle (absent = the default of its colour).
		for key in ["feather", "edge", "height", "order", "outline", "wobble", "outlineVary", "vertexWobble", "relax"]:
			if g.has(key) and (g[key] is float or g[key] is int):
				zone[key] = float(g[key])
		# `circles` (optional flat list x, y, r, x, y, r ...): circle primitives a circle renderer draws; the polygon above is the fallback outline (the server file knows nothing of them)
		if g.has("circles") and g["circles"] is Array and (g["circles"] as Array).size() % 3 == 0:
			zone["circles"] = PackedFloat32Array(g["circles"])
		map.ground.append(zone)

	for kind in AREA_KEYS:
		map._read_areas(data.get(AREA_KEYS[kind], []), kind)
	return map


## Appends the area entries `entries` (the file's `forests` / `bushes` array) to the list of `kind`: {points, color}; an entry with fewer than 3
## points is left out with one warning for the lot.
func _read_areas(entries: Variant, kind: String) -> void:
	var list: Array = get(AREA_KEYS[kind])
	var thin := 0
	for a in entries if entries is Array else []:
		var ring: PackedVector2Array = _points(a.get("points", [])) if a is Dictionary else PackedVector2Array()
		if ring.size() < 3:
			thin += 1
		else:
			list.append({"points": ring, "color": Wire.color(a.get("color"), AREA_DEFAULT_COLORS[kind])})
	if thin > 0:
		push_warning("MapModel: %d %s entr%s of map \"%s\" had fewer than 3 points and %s left out" % [thin, kind, "y" if thin == 1 else "ies", map_id, "was" if thin == 1 else "were"])


## Loads /maps/<id>/<id>.client.json through the asset loader; null on failure.
## `client_bytes` (non-empty) are the client file's bytes from elsewhere (a map in a scratch folder, for the offline tools): the file and the bake manifest are then not fetched
## (`bake_manifest` stays {}).
static func load_map(map_id: String, client_bytes := PackedByteArray()) -> MapModel:
	# The map's files are fetched side by side, not one after the other: every request costs a few frames, and the world stays black until the last one is in (seconds on a phone
	# that renders 5 fps while the sprites load). The bake manifest needs only the map id.
	var from_file := not client_bytes.is_empty()
	var manifest_job := _Job.new()
	if Config.map_bake != Config.BAKE_OFF and not from_file:
		manifest_job.start(func() -> Variant: return await Assets.fetch_json(MapBake.manifest_path(map_id), true))
	var bytes := client_bytes if from_file else await Assets.fetch_bytes("/maps/%s/%s.client.json" % [map_id, map_id])
	var data: Variant = JSON.parse_string(bytes.get_string_from_utf8()) if not bytes.is_empty() else null
	if not data is Dictionary:
		return null
	var map := from_dict(data)
	map.source_bytes = bytes
	if Config.map_bake != Config.BAKE_OFF and not from_file:
		map.bake_manifest = MapBake.parse(await manifest_job.result())
		if not map.bake_manifest.is_empty():
			map.source_hash = MapBake.hash_bytes(bytes)   # only a map with a bake needs it (hashing is not free on a phone)
	return map


## A coroutine started now whose result is awaited later (`start` returns at its first await; `result` waits only if it is not done yet).
class _Job extends RefCounted:
	signal finished
	var done := false
	var value: Variant = null

	func start(work: Callable) -> void:
		value = await work.call()
		done = true
		finished.emit()

	func result() -> Variant:
		if not done:
			await finished
		return value


## Computes `source_hash` from `source_bytes` (load_map only does it for a map that has a bake manifest): the baking tool needs it for a map that has none yet.
func compute_source_hash() -> void:
	source_hash = MapBake.hash_bytes(source_bytes)


## The zones the client PAINTS: the file's colour zones (`ground`, the territory's rim bands relaxed when `floors.flat` says so: the look's) followed by every drawn OBJECT of the map as a zone
## (ObjectZones: the obstacles, forests and bushes the file lists, by the defaults of their kind; they are data of what blocks walking and shots, the client draws only zones). The ground mesh
## and the marks that follow it are built from this list. Cached per map (the object zones are cut by the holes: not cheap); callers must not change what they get.
func ground_zones(floors: Dictionary = {}) -> Array:
	var base := ground
	var flat: Dictionary = floors.get("flat", {})
	if not flat.is_empty():
		base = _relaxed_flat_zones(flat)
	if _object_zones == null:
		_object_zones = ObjectZones.zones_of(self)
	if _object_zones.is_empty():
		return base
	var zones := base.duplicate()
	zones.append_array(_object_zones)
	return zones


## `ground` with the long jagged zones (at least `flat.min_points` points: the territory rim bands) relaxed `flat.passes` times (RingRelax.relaxed). A new list; the zones that are not relaxed are the same dictionaries.
func _relaxed_flat_zones(flat: Dictionary) -> Array:
	var out: Array = []
	for zone in ground:
		var ring: PackedVector2Array = zone["points"]
		if ring.size() >= int(flat.get("min_points", RIM_MIN_POINTS)):
			var copy: Dictionary = zone.duplicate()
			copy["points"] = RingRelax.relaxed(ring, int(flat.get("passes", 0)))
			out.append(copy)
		else:
			out.append(zone)
	return out


## JS-style truthiness for a field that is either absent, a flag or an owner name (House obstacles carry the NPC id).
static func _truthy(v: Variant) -> bool:
	if v == null:
		return false
	if v is bool:
		return v
	if v is String:
		return v != ""
	if v is int or v is float:
		return v != 0
	return true


static func _points(arr: Variant) -> PackedVector2Array:
	var out := PackedVector2Array()
	if arr is Array:
		for p in arr:
			out.append(Vector2(float(p.get("x", 0.0)), float(p.get("y", 0.0))))
	return out


## Forgets the cached object zones (call after changing `obstacles`, `forests` or `bushes` in place).
func invalidate_objects() -> void:
	_object_zones = null
