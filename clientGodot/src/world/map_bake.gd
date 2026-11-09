class_name MapBake
extends RefCounted
## The pure half of the BAKED parchment map: the whole static top-down picture of a map (ground, paper, territory fade, roofs, rocks, forests, shadows, every mark) rendered
## OFFLINE by `tools/bake_map.tscn` into a TILE PYRAMID of WebP images shipped next to the map (`shared/maps/<id>/<id>.bake/`, fetched lazily over HTTP, never in the .pck), and
## displayed by BakedMapView as textured quads. This file knows no scene: file names, the manifest, its freshness hash, the sizing of a pyramid, which LOD to show at a zoom
## (with hysteresis), which tiles a view needs, and the LRU that keeps decoded tiles within a memory budget.
##
## A manifest (`<id>.bake.json`): {version, map, look_bake_version, input_hash, baked_at, bounds [x, y, w, h] (the map's own extent), tile (px), outer_color "#rrggbb" (the paper
## beyond the coarsest LOD), lods: [{px_per_unit, rect [x, y, w, h] (a whole number of tiles, snapped to the tile lattice), cols, rows, tiles: [file, ...] (row-major)}], bytes}, LODs
## finest first. A bake is FRESH when its input_hash equals the hash of the client.json the client loaded (hash_bytes: line endings ignored, LOOK_BAKE_VERSION mixed in): after
## a new compile of the map, a map-agent publish without its bake or a change of the parchment look's constants the bake is stale and the client silently draws the live look again.

## Bump when anything the baked picture depends on changes besides the map file: a parchment shader constant, a palette, a marks option default, a look default.
const LOOK_BAKE_VERSION := 21
const MANIFEST_VERSION := 1
## Tile edge in px, and the supersampling the offline bake renders with (each tile is rendered SUPERSAMPLE times larger and filtered down: thin ink lines survive every LOD).
const TILE_PX := 512
const SUPERSAMPLE := 2
## The LODs the bake makes, finest first: px per world unit and how far (world units) the pyramid reaches beyond the map's extent at that LOD. The coarsest reaches farthest, so
## zooming out never shows an edge before the far paper does.
const DEFAULT_LODS := [{"px_per_unit": 1.0, "margin": 400.0}, {"px_per_unit": 0.5, "margin": 1600.0}, {"px_per_unit": 0.2, "margin": 5000.0}]
## A LOD is kept while the screen needs at most this much more detail than it has (and is only left for a finer one beyond it): no flicker at a threshold.
const LOD_HYSTERESIS := 1.25
## The decoded tiles of the display stay under this many bytes (RGB8, no mipmaps: 512 x 512 x 3 = 0.75 MiB a tile).
const MEMORY_BUDGET_BYTES := 48 * 1024 * 1024
const TILE_BYTES := TILE_PX * TILE_PX * 3
## The view is padded by this many world units when tiles are requested, so a tile is there before the camera needs it.
const VIEW_MARGIN_UNITS := 200.0


## The folder and files of a map's bake as server paths (served from shared/maps like the map itself).
static func bake_dir(map_id: String) -> String:
	return "/maps/%s/%s.bake" % [map_id, map_id]


static func manifest_path(map_id: String) -> String:
	return "%s/%s.bake.json" % [bake_dir(map_id), map_id]


## `tile_name(lod, col, row)`: the file of a tile relative to the bake folder.
static func tile_name(lod: int, col: int, row: int) -> String:
	return "lod%d/t_%d_%d.webp" % [lod, col, row]


## The freshness hash of the inputs: SHA-256 (hex) of the client.json bytes with every CR removed (a Windows checkout and a Linux server then agree) followed by the look bake version.
static func hash_bytes(bytes: PackedByteArray) -> String:
	# Natively (a byte loop in GDScript took seconds on a phone's single web thread and blocked every map load): the JSON is UTF-8 text, so the string round trip is exact.
	var clean := bytes.get_string_from_utf8().replace("", "").to_utf8_buffer() if bytes.has(13) else bytes
	var ctx := HashingContext.new()
	ctx.start(HashingContext.HASH_SHA256)
	ctx.update(clean)
	ctx.update(("|look%d" % LOOK_BAKE_VERSION).to_utf8_buffer())
	return ctx.finish().hex_encode()


## The lattice of one LOD: `bounds` grown by `margin` and snapped outward to whole tiles of `tile_px` px at `px_per_unit`: {rect (world), cols, rows, tile_world}.
static func grid(bounds: Rect2, margin: float, px_per_unit: float, tile_px: int = TILE_PX) -> Dictionary:
	var tile_world := float(tile_px) / px_per_unit
	var grown := bounds.grow(margin)
	var x0 := floorf(grown.position.x / tile_world) * tile_world
	var y0 := floorf(grown.position.y / tile_world) * tile_world
	var cols := maxi(1, ceili((grown.end.x - x0) / tile_world))
	var rows := maxi(1, ceili((grown.end.y - y0) / tile_world))
	return {"rect": Rect2(x0, y0, float(cols) * tile_world, float(rows) * tile_world), "cols": cols, "rows": rows, "tile_world": tile_world}


## The world rectangle of tile (col, row) of `lod` (a parsed LOD of a manifest).
static func tile_rect(lod: Dictionary, col: int, row: int) -> Rect2:
	var tw: float = lod["tile_world"]
	var origin: Vector2 = (lod["rect"] as Rect2).position
	return Rect2(origin + Vector2(float(col), float(row)) * tw, Vector2(tw, tw))


## A manifest parsed and validated (a parsed JSON Dictionary in): the same keys with the `rect` / `bounds` as Rect2, the LODs sorted finest first and each with `tile_world`; {} when it
## is not a usable manifest (wrong version, a missing or inconsistent field, a tile list that does not match cols x rows).
static func parse(data: Variant) -> Dictionary:
	if not data is Dictionary:
		return {}
	var d: Dictionary = data
	if int(d.get("version", 0)) != MANIFEST_VERSION or String(d.get("input_hash", "")) == "" or not d.get("lods") is Array or (d["lods"] as Array).is_empty():
		return {}
	var tile := int(d.get("tile", 0))
	var bounds := _rect_of(d.get("bounds"))
	if tile < 64 or bounds == Rect2():
		return {}
	var lods: Array = []
	for raw in d["lods"]:
		if not raw is Dictionary:
			return {}
		var px := float(raw.get("px_per_unit", 0.0))
		var rect := _rect_of(raw.get("rect"))
		var cols := int(raw.get("cols", 0))
		var rows := int(raw.get("rows", 0))
		var tiles: Variant = raw.get("tiles")
		if px <= 0.0 or rect == Rect2() or cols < 1 or rows < 1 or not tiles is Array or (tiles as Array).size() != cols * rows:
			return {}
		var tile_world := float(tile) / px
		if absf(rect.size.x - float(cols) * tile_world) > 0.01 or absf(rect.size.y - float(rows) * tile_world) > 0.01:
			return {}
		lods.append({"px_per_unit": px, "rect": rect, "cols": cols, "rows": rows, "tiles": (tiles as Array).duplicate(), "tile_world": tile_world})
	lods.sort_custom(func(a, b): return a["px_per_unit"] > b["px_per_unit"])
	return {"version": MANIFEST_VERSION, "map": String(d.get("map", "")), "look_bake_version": int(d.get("look_bake_version", 0)), "input_hash": String(d["input_hash"]),
			"baked_at": String(d.get("baked_at", "")), "bounds": bounds, "tile": tile, "outer_color": Color.html(String(d.get("outer_color", "#9a7e4c"))),
			"lods": lods, "bytes": int(d.get("bytes", 0))}


## True when `manifest` (parsed, non-empty) was baked from exactly the inputs `source_hash` names (and by this look version).
static func is_fresh(manifest: Dictionary, source_hash: String) -> bool:
	return not manifest.is_empty() and source_hash != "" and String(manifest["input_hash"]) == source_hash and int(manifest["look_bake_version"]) == LOOK_BAKE_VERSION


## The LOD to show for a screen that needs `need` px per world unit (zoom x device pixel ratio): the COARSEST LOD that has at least that many (the cheapest sharp one), the finest when none
## does. `current` (-1 = none) is kept while it is within LOD_HYSTERESIS of what the screen needs: coarser than needed up to that factor, or finer than needed.
static func choose_lod(lods: Array, need: float, current: int = -1) -> int:
	var ideal := 0
	for i in range(lods.size() - 1, -1, -1):
		if float(lods[i]["px_per_unit"]) >= need:
			ideal = i
			break
	if current < 0 or current >= lods.size() or current == ideal:
		return ideal
	var cur_px := float(lods[current]["px_per_unit"])
	if current > ideal:
		return current if need <= cur_px * LOD_HYSTERESIS else ideal      # coarser than ideal: blurry by need / cur_px; tolerate a little
	return current if need >= float(lods[ideal]["px_per_unit"]) / LOD_HYSTERESIS else ideal   # finer than ideal: keep until clearly not needed


## The (col, row) tiles of `lod` that `view` (world rect), padded by `margin`, touches; clipped to the lattice.
static func tiles_in_view(lod: Dictionary, view: Rect2, margin: float = VIEW_MARGIN_UNITS) -> Array[Vector2i]:
	var out: Array[Vector2i] = []
	var rect: Rect2 = lod["rect"]
	var tw: float = lod["tile_world"]
	var v := view.grow(margin)
	var c0 := maxi(0, floori((v.position.x - rect.position.x) / tw))
	var c1 := mini(int(lod["cols"]) - 1, floori((v.end.x - rect.position.x) / tw))
	var r0 := maxi(0, floori((v.position.y - rect.position.y) / tw))
	var r1 := mini(int(lod["rows"]) - 1, floori((v.end.y - rect.position.y) / tw))
	for r in range(r0, r1 + 1):
		for c in range(c0, c1 + 1):
			out.append(Vector2i(c, r))
	return out


## The tile of `lod` that contains world point `p`, or Vector2i(-1, -1) outside the lattice.
static func tile_at(lod: Dictionary, p: Vector2) -> Vector2i:
	var rect: Rect2 = lod["rect"]
	if not rect.has_point(p):
		return Vector2i(-1, -1)
	var tw: float = lod["tile_world"]
	return Vector2i(mini(int(lod["cols"]) - 1, floori((p.x - rect.position.x) / tw)), mini(int(lod["rows"]) - 1, floori((p.y - rect.position.y) / tw)))


## How many tiles of RGB8 `tile_px` a byte budget holds.
static func tiles_that_fit(budget_bytes: int, tile_px: int = TILE_PX) -> int:
	return maxi(1, budget_bytes / (tile_px * tile_px * 3))


static func _rect_of(v: Variant) -> Rect2:
	if v is Array and (v as Array).size() == 4:
		var a: Array = v
		return Rect2(float(a[0]), float(a[1]), float(a[2]), float(a[3]))
	return Rect2()


## The least-recently-used store of decoded tiles: `put` / `get` by key, each entry has a byte size; `trim(protect)` evicts the oldest entries (never a key in `protect`) until the total is
## within the capacity. Holds Texture2D values (or anything, for tests).
class TileCache:
	extends RefCounted
	var capacity := MapBake.MEMORY_BUDGET_BYTES
	var _entries: Dictionary = {}          # key -> {value, bytes}; insertion order = recency (oldest first)
	var _total := 0

	func has(key: String) -> bool:
		return _entries.has(key)

	## The value of `key` (null when absent); marks it most recently used.
	func get_value(key: String) -> Variant:
		if not _entries.has(key):
			return null
		var entry: Dictionary = _entries[key]
		_entries.erase(key)
		_entries[key] = entry
		return entry["value"]

	func put(key: String, value: Variant, bytes: int) -> void:
		if _entries.has(key):
			_total -= int(_entries[key]["bytes"])
			_entries.erase(key)
		_entries[key] = {"value": value, "bytes": bytes}
		_total += bytes

	## Evicts the oldest entries not in `protect` until the total fits; returns the evicted keys.
	func trim(protect: Dictionary = {}) -> Array:
		var gone: Array = []
		for key in _entries.keys():
			if _total <= capacity:
				break
			if protect.has(key):
				continue
			_total -= int(_entries[key]["bytes"])
			_entries.erase(key)
			gone.append(key)
		return gone

	func total_bytes() -> int:
		return _total

	func size() -> int:
		return _entries.size()

	func clear() -> void:
		_entries.clear()
		_total = 0
