class_name BakedMapView
extends Node3D
## Shows a BAKED map (MapBake: a pyramid of WebP tiles rendered offline from the live parchment look) in place of the live ground, paper and roofs. Every frame it looks at the active
## ORTHOGRAPHIC top-down camera: the world rectangle in view and the screen pixels per world unit pick the LOD (MapBake.choose_lod with hysteresis, kept within the tile memory budget), the
## tiles of that LOD the view touches (plus a margin) are fetched lazily over HTTP (Assets.fetch_bytes; at most MAX_DECODES_PER_FRAME WebP decodes a frame, so there is no hitch) and each is
## one textured quad (a MeshInstance3D with its own ShaderMaterial of baked_map.gdshader, pooled). While a tile is missing the loaded tile of a coarser LOD that covers it is drawn instead, and
## the whole coarsest LOD is requested first, so there are never holes; beyond the pyramid a flat quad of the manifest's `outer_color` is the far paper. Draw order is by render priority
## (finer over coarser, all under the markers), the screen frame (vignette) is one live multiply in the shader. Nothing here touches picking, occlusion or collision: they use the map model.
##
## `allow_bake` / the manifest freshness decision is GroundView's. Tools that render LIVE never create this node.

const SHADER := preload("res://src/world/shaders/baked_map.gdshader")
const MAX_DECODES_PER_FRAME := 3
## How much of the view the far paper quad is: huge, centred on the map.
const FAR_PAPER_UNITS := 200000.0
## How long a shown bake may draw no tile at all before GroundView falls back to the live look.
const GIVE_UP_SECONDS := 12.0

var _manifest := {}
var _map_id := ""
var _cache := MapBake.TileCache.new()
var _pending := {}                      # key -> true while its bytes are in flight
var _downloaded: Array = []             # [{key, bytes}] fetched, waiting to be decoded
var _failed := {}                       # key -> client ms of the failure
var _lod := -1
var _quads: Dictionary = {}             # key -> MeshInstance3D in use this frame
var _free: Array[MeshInstance3D] = []
var _unit_quad: ArrayMesh = null
var _far: MeshInstance3D = null
var _stats := {"lod": -1, "tiles_drawn": 0, "tiles_resident": 0, "resident_bytes": 0, "requests": 0, "decodes": 0, "failures": 0, "view_need": 0.0, "updates": 0}
## The last view this node was updated with (tests and tools set it through update_for): world rect and screen px per world unit.
var _forced_view := Rect2()
var _forced_need := 0.0


func _ready() -> void:
	_unit_quad = _make_unit_quad()
	set_process(true)


## Starts showing `manifest` (MapBake.parse output, already checked fresh) of map `map_id`.
func show_bake(map_id: String, manifest: Dictionary) -> void:
	hide_bake()
	_map_id = map_id
	_manifest = manifest
	visible = true
	if _unit_quad == null:
		_unit_quad = _make_unit_quad()
	_make_far_paper()


## Stops showing anything and drops every tile.
func hide_bake() -> void:
	_manifest = {}
	_map_id = ""
	_lod = -1
	_cache.clear()
	_pending.clear()
	_downloaded.clear()
	for q in _quads.values():
		_release(q)
	_quads.clear()
	if _far != null:
		_far.queue_free()
		_far = null
	visible = false


func is_showing() -> bool:
	return not _manifest.is_empty()


## Counters for tools and tests: lod, tiles_drawn, tiles_resident, resident_bytes, requests, decodes, failures, view_need, updates (frames the view was updated).
func stats() -> Dictionary:
	return _stats


## True when every tile the last update wanted is decoded (nothing in flight, nothing waiting): a tool waits for this before taking its picture.
func is_idle() -> bool:
	return is_showing() and _pending.is_empty() and _downloaded.is_empty()


## Test / tool seam: use this view rectangle and screen need (px per world unit) instead of the camera's on the next update.
func update_for(view: Rect2, need: float) -> void:
	_forced_view = view
	_forced_need = need
	_update(view, need)


func _process(_delta: float) -> void:
	if _manifest.is_empty():
		return
	var cam := get_viewport().get_camera_3d()
	if _forced_need > 0.0:
		_update(_forced_view, _forced_need)
	elif cam != null and cam.projection == Camera3D.PROJECTION_ORTHOGONAL:
		var px := Vector2(get_viewport().size)
		var world_h := cam.size / WorldSpace.SCALE
		var world := Vector2(world_h * px.x / maxf(px.y, 1.0), world_h)
		var centre := WorldSpace.to_world(cam.global_position)
		_update(Rect2(centre - world * 0.5, world), px.y / maxf(world_h, 0.001))


func _update(view: Rect2, need: float) -> void:
	_decode_some()
	var lods: Array = _manifest["lods"]
	# The finest LOD the screen wants, coarsened while its tiles would not fit the memory budget.
	var fit := MapBake.tiles_that_fit(_cache.capacity) - 2
	var lod_index := MapBake.choose_lod(lods, need, _lod)
	while lod_index < lods.size() - 1 and MapBake.tiles_in_view(lods[lod_index], view).size() > fit:
		lod_index += 1
	_lod = lod_index
	var lod: Dictionary = lods[lod_index]
	var wanted: Array[Vector2i] = MapBake.tiles_in_view(lod, view)
	var drawn := {}
	var keep := {}
	for t in wanted:
		var key := _key(lod_index, t.x, t.y)
		keep[key] = true
		var tex: Texture2D = _cache.get_value(key)
		if tex != null:
			drawn[key] = [lod_index, t]
			continue
		_request(lod_index, t.x, t.y)
		# A coarser tile that covers this one stands in until it arrives (the coarsest one is requested at once: the cheapest guarantee against a hole).
		var centre := MapBake.tile_rect(lod, t.x, t.y).get_center()
		for k in range(lod_index + 1, lods.size()):
			var ct := MapBake.tile_at(lods[k], centre)
			if ct.x < 0:
				continue
			var ckey := _key(k, ct.x, ct.y)
			keep[ckey] = true
			if k == lods.size() - 1:
				_request(k, ct.x, ct.y)
			if _cache.has(ckey):
				drawn[ckey] = [k, ct]
				break
	# Quads: reuse the ones already showing the same tile, release the rest.
	for key in _quads.keys():
		if not drawn.has(key):
			_release(_quads[key])
			_quads.erase(key)
	for key in drawn:
		if not _quads.has(key):
			var info: Array = drawn[key]
			_quads[key] = _acquire(info[0], info[1], _cache.get_value(key))
	_cache.trim(keep)
	_stats["lod"] = lod_index
	_stats["tiles_drawn"] = _quads.size()
	_stats["tiles_resident"] = _cache.size()
	_stats["resident_bytes"] = _cache.total_bytes()
	_stats["view_need"] = need
	_stats["updates"] += 1


func _key(lod: int, col: int, row: int) -> String:
	return "%d/%d/%d" % [lod, col, row]


## Starts fetching tile (col, row) of `lod` unless it is resident, in flight or recently failed.
func _request(lod: int, col: int, row: int) -> void:
	var key := _key(lod, col, row)
	if _cache.has(key) or _pending.has(key):
		return
	if _failed.has(key) and Clock.now_ms() - float(_failed[key]) < Assets.RETRY_DELAY_MS:
		return
	_pending[key] = true
	_stats["requests"] += 1
	_fetch(key, lod, col, row)


func _fetch(key: String, lod: int, col: int, row: int) -> void:
	var lods: Array = _manifest["lods"]
	var path := "%s/%s" % [MapBake.bake_dir(_map_id), String(lods[lod]["tiles"][row * int(lods[lod]["cols"]) + col])]
	var map_id := _map_id
	var bytes := await Assets.fetch_bytes(path, true)
	if map_id != _map_id or _manifest.is_empty():
		return                                              # the bake was swapped or dropped while the request was out
	if bytes.is_empty():
		_pending.erase(key)
		_failed[key] = Clock.now_ms()
		_stats["failures"] += 1
		return
	_downloaded.append({"key": key, "bytes": bytes})


## Decodes at most MAX_DECODES_PER_FRAME fetched tiles into textures.
func _decode_some() -> void:
	var n := 0
	while n < MAX_DECODES_PER_FRAME and not _downloaded.is_empty():
		var item: Dictionary = _downloaded.pop_front()
		var key: String = item["key"]
		_pending.erase(key)
		var img := Image.new()
		if img.load_webp_from_buffer(item["bytes"]) != OK or img.is_empty():
			_failed[key] = Clock.now_ms()
			_stats["failures"] += 1
			continue
		if img.get_format() != Image.FORMAT_RGB8:
			img.convert(Image.FORMAT_RGB8)
		var tex := ImageTexture.create_from_image(img)
		_cache.put(key, tex, img.get_width() * img.get_height() * 3)
		_stats["decodes"] += 1
		n += 1


func _acquire(lod: int, t: Vector2i, tex: Texture2D) -> MeshInstance3D:
	var lods: Array = _manifest["lods"]
	var rect := MapBake.tile_rect(lods[lod], t.x, t.y)
	var mi: MeshInstance3D
	if _free.is_empty():
		mi = MeshInstance3D.new()
		mi.mesh = _unit_quad
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mi.material_override = RenderBands.new_material(SHADER, RenderBands.GROUND)
		mi.custom_aabb = AABB(Vector3.ZERO, Vector3(1.0, 0.01, 1.0))
		add_child(mi)
	else:
		mi = _free.pop_back()
	var material := mi.material_override as ShaderMaterial
	# Finer LODs over coarser ones: the priority is the ground's, lowered by the LOD index (the markers, shadows and bodies above are untouched).
	material.render_priority = RenderBands.GROUND - lod
	material.set_shader_parameter("tile", tex)
	mi.position = WorldSpace.to_3d(rect.position)
	mi.scale = Vector3(rect.size.x * WorldSpace.SCALE, 1.0, rect.size.y * WorldSpace.SCALE)
	mi.visible = true
	return mi


func _release(mi: MeshInstance3D) -> void:
	mi.visible = false
	(mi.material_override as ShaderMaterial).set_shader_parameter("tile", null)
	_free.append(mi)


## The flat paper beyond the pyramid: one huge quad of the manifest's outer colour under everything.
func _make_far_paper() -> void:
	if _far != null:
		_far.queue_free()
	_far = MeshInstance3D.new()
	_far.mesh = _unit_quad
	_far.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	var material := RenderBands.new_material(SHADER, RenderBands.GROUND - 8)
	var img := Image.create(2, 2, false, Image.FORMAT_RGB8)
	img.fill(_manifest["outer_color"])
	material.set_shader_parameter("tile", ImageTexture.create_from_image(img))
	_far.material_override = material
	var bounds: Rect2 = _manifest["bounds"]
	var centre := bounds.get_center()
	_far.position = WorldSpace.to_3d(centre - Vector2.ONE * FAR_PAPER_UNITS * 0.5)
	_far.scale = Vector3(FAR_PAPER_UNITS * WorldSpace.SCALE, 1.0, FAR_PAPER_UNITS * WorldSpace.SCALE)
	_far.custom_aabb = AABB(Vector3.ZERO, Vector3(1.0, 0.01, 1.0))
	add_child(_far)


## True when a baked map that has been shown for `elapsed_s` seconds (counted from its first updated frame, `updates` > 0) still has NO tile drawn or decoded: the tiles do not come (a
## failed or blocked fetch, undecodable WebP) and the screen would show the bare far paper, so GroundView builds the live look instead. Pure.
static func should_give_up(elapsed_s: float, updates: int, tiles_drawn: int, tiles_resident: int) -> bool:
	return updates > 0 and tiles_drawn == 0 and tiles_resident == 0 and elapsed_s >= GIVE_UP_SECONDS


## A 1 x 1 quad in the XZ plane from (0, 0, 0) to (1, 0, 1), UV = position: scaled and moved per tile (scene y = server y, so v runs down the picture like its rows).
static func _make_unit_quad() -> ArrayMesh:
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = PackedVector3Array([Vector3(0, 0, 0), Vector3(1, 0, 0), Vector3(1, 0, 1), Vector3(0, 0, 1)])
	arrays[Mesh.ARRAY_TEX_UV] = PackedVector2Array([Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)])
	arrays[Mesh.ARRAY_INDEX] = PackedInt32Array([0, 1, 2, 0, 2, 3])
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh
