class_name GroundView
extends Node3D
## The static map in 3D, rebuilt wholesale (synchronously, once) on every map change; set_map(null) empties it, which is
## also what an inactive world does. The ground is built by the pure GroundMeshBuilder, the buildings and marks by FootprintMeshBuilder and the
## marks builders, so the whole map is three draws (four with the paper):
##   %GroundMesh  every ground colour zone in ONE surface (VERTEX, COLOR = the zone's colour, UV = (0, feather t)): unshaded and
##                writing no depth, so the zones overpaint each other in index order (painter's order). The Compatibility
##                renderer draws a depth_draw_never material in the blended pass, so its material carries the lowest tier,
##                RenderBands.GROUND: the ground draws before the ground markers, shadows and bodies. Its shader is chosen
##                by the quality tier (Config.ground_quality, set_quality): FLAT = shaders/ground_flat.gdshader, every zone in
##                its own colour, no skirts; LITE = ground_parchment_lite.gdshader and PAINT = ground_parchment.gdshader, the parchment
##                look: the zone's colour with the client's noise and the feather skirts around every zone (the watercolour edge).
##   %FootprintMesh  (footprint_parchment.gdshader, RenderBands.GROUND + 1: after the ground, before the markers, shadows and bodies, no depth)
##                FootprintMeshBuilder's flat inked roofs built from the RAW obstacles of the map (kinds survive there), joined with the rock and
##                forest marks (LookMarks).
##   %PaperMesh   the paper quad under the whole ground (paper_parchment.gdshader).
## The meshes get a culling box around the whole map (custom_aabb), so none is ever culled wrongly. Nothing here is a solid: there are no
## walls, so no line of sight and no plate-occlusion test against the ground.
##
## The map LOOK (MapLook, set_look): the painted tiers use the parchment shaders (ground_parchment_lite / ground_parchment: the painted ground, then a
## colour grade); the flat tier stays ungraded. The flat roofs and marks are always drawn.

## Margin (scene units) around the map's extents in the culling boxes.
const CULL_MARGIN_UNITS := 1.0

const PARCHMENT_LITE_SHADER := preload("res://src/world/shaders/ground_parchment_lite.gdshader")
const PARCHMENT_PAINT_SHADER := preload("res://src/world/shaders/ground_parchment.gdshader")
const PAPER_SHADER := preload("res://src/world/shaders/paper_parchment.gdshader")
## The edge list texture (the painted ground's signed distance field): this many ring edges a row; ground_paint.gdshaderinc EDGE_TEX_WIDTH mirrors it (a test pins them).
const EDGE_TEX_WIDTH := 2048

var _map: MapModel = null
## The requested tier and the one actually showing (they differ when the painted ground built nothing).
var _quality := Config.ground_quality
var _shown_quality := Config.ground_quality
## The map look (set_look): the marks, the zone floors and the rim relaxation.
var _look: MapLook = MapLook.PARCHMENT
## One ShaderMaterial per tier, indexed by tier (Config.GROUND_FLAT / LITE / PAINT; no instance uniforms on web: each view owns its materials), made in _ready.
var _materials: Array[ShaderMaterial] = []
## The paper quad's rectangle (server px) while it is shown, else Rect2().
var _paper_rect := Rect2()
## The BAKED map (MapBake / BakedMapView): shown instead of the live ground, paper and roofs when `Config.map_bake` is on and the map carries a FRESH
## bake. Tools that render the live look (map_overview, bake_map, map_tour) leave `allow_bake` false.
var allow_bake := true
var _baked: BakedMapView = null
## The screen vignette's strength of the graded materials (1 = as authored; the offline bake renders with 0).
var _frame_gain := 1.0
var _stats := _empty_stats()
## The id of the map whose baked picture drew nothing for BakedMapView.GIVE_UP_SECONDS: that map is drawn live from then on (for the session), and why ("" while nothing went wrong).
var _bake_gave_up_map := ""
var _bake_gave_up_reason := ""
var _baked_wait := 0.0
var _fallback_reason := ""
## What the zone relief made (see _build_relief): the body meshes and GroundShading's height viewports and shade quads; freed on every rebuild.
var _relief_nodes: Array[Node] = []
## The materials of the shade quads (they fade with the territory like the ground: _territory_materials).
var _relief_shadow_materials: Array[ShaderMaterial] = []
var _relief_pieces := 0
## The edge list of the painted ground as a texture (RGBA32F, one ring edge a texel): every painted material and the relief masks read it.
var _edge_texture: ImageTexture = null

@onready var _ground_mesh: MeshInstance3D = %GroundMesh
@onready var _paper_mesh: MeshInstance3D = %PaperMesh


func _ready() -> void:
	add_to_group("ground_view")   # the FPS overlay finds the ground through it (diagnostics)
	set_process(false)
	# FLAT is the scene's own material (a copy of it, as every world mesh has); the painted tiers are made here. Only the
	# shown tier's shader ever compiles.
	_materials = [RenderBands.own_material(_ground_mesh, RenderBands.GROUND),
			RenderBands.new_material(PARCHMENT_LITE_SHADER, RenderBands.GROUND), RenderBands.new_material(PARCHMENT_PAINT_SHADER, RenderBands.GROUND)]
	var paper_material := RenderBands.new_material(PAPER_SHADER, RenderBands.GROUND - 1)
	_paper_mesh.material_override = paper_material
	_apply_frame_gain()
	_rebuild()


## The strength of the graded materials' screen vignette (parchment_frame.gdshaderinc `frame_gain`): 1 = the live look, 0 = none (the offline bake: a frame is the window's, not the world's).
func set_frame_gain(gain: float) -> void:
	_frame_gain = gain
	if is_node_ready():
		_apply_frame_gain()


func _apply_frame_gain() -> void:
	for material: ShaderMaterial in [_materials[Config.GROUND_LITE], _materials[Config.GROUND_PAINT], _paper_mesh.material_override]:
		material.set_shader_parameter("frame_gain", _frame_gain)


## True while the baked map is what this view shows (nothing live is built then).
func baked_active() -> bool:
	return _baked != null and _baked.is_showing()


## True when the baked map has every tile it wants decoded (tools wait for it); true for a live view.
func baked_idle() -> bool:
	return _baked == null or not _baked.is_showing() or _baked.is_idle()


## The BakedMapView of this ground (null while none was ever needed): for tools and tests.
func baked_view() -> BakedMapView:
	return _baked


## Builds `map`'s ground, roofs and marks (null = nothing).
func set_map(map: MapModel) -> void:
	_map = map
	_fallback_reason = ""
	if is_node_ready():
		_rebuild()


## Draws the ground with map look `look` (null = MapLook.PARCHMENT) and rebuilds it (a rebuild of the map it holds; nothing when the look
## is the one already set). `rebuild = false` only stores the look: WorldView does that right before set_map, which builds once.
func set_look(look: MapLook, rebuild: bool = true) -> void:
	var new_look := look if look != null else MapLook.PARCHMENT
	var changed := new_look != _look
	_look = new_look
	if rebuild and changed and is_node_ready():
		_rebuild()


## The look the ground is drawn with.
func current_look() -> MapLook:
	return _look


## Switches the ground to quality tier `tier` (Config.GROUND_FLAT / GROUND_LITE / GROUND_PAINT, clamped) and rebuilds it.
func set_quality(tier: int) -> void:
	_quality = Config.clamp_ground_quality(tier)
	if is_node_ready():
		_rebuild()


## The rectangle (server px) of the paper quad under the ground, Rect2() when the look draws none; for tests and tools.
func paper_rect() -> Rect2:
	return _paper_rect


## The tier actually showing: set_quality's, or FLAT when the painted ground built nothing.
func quality() -> int:
	return _shown_quality


## What the current map built: {ground_triangles (all of them), skirt_triangles (the feather skirts among them), footprint_triangles (the
## parchment look's flat roofs, shadows and rims), skipped} (all 0 without a map); for tests and tools.
func stats() -> Dictionary:
	return _stats


func _rebuild() -> void:
	_shown_quality = _quality
	_baked_wait = 0.0
	set_process(false)
	var floors := {"flat": {"min_points": MapModel.RIM_MIN_POINTS, "passes": _look.flat_relax}} if _look.flat_relax > 0 else {}
	if _map == null:
		_ground_mesh.mesh = null
		_clear_paper()
		_clear_relief()
		if _baked != null:
			_baked.hide_bake()
		_fallback_reason = ""
		_stats = _empty_stats()
		return
	if _bake_usable():
		# The picture is baked: nothing of the live ground, paper and roofs is built or uploaded (their CPU bake is saved too).
		_ground_mesh.mesh = null
		_clear_paper()
		_clear_relief()
		_stats = _empty_stats()
		_stats["baked"] = true
		if _baked == null:
			_baked = BakedMapView.new()
			add_child(_baked)
		_baked.show_bake(_map.map_id, _map.bake_manifest)
		set_process(true)   # the watchdog: no tile drawn for a few seconds means the live look
		return
	if _baked != null and _baked.is_showing():
		_baked.hide_bake()
	var painted := _shown_quality != Config.GROUND_FLAT
	if painted:
		_use_painted_material()
	else:
		_ground_mesh.material_override = _materials[Config.GROUND_FLAT]
	var profile_start := Time.get_ticks_msec()
	var ground := GroundMeshBuilder.build_ground(_map, {"painted": true, "ink": true, "floors": floors} if painted else {})
	if OS.has_environment("GROUND_PROFILE"):
		print("GROUND_PROFILE build_ground (arrange + triangulate): %d ms" % (Time.get_ticks_msec() - profile_start))
	if int(ground["triangle_count"]) == 0 and needs_flat_fallback(_shown_quality, 0, _map.ground_zones(floors).size()):
		# The painted tier built nothing for a map that has ground: draw the plain coloured zones instead of an empty screen.
		_shown_quality = Config.GROUND_FLAT
		_ground_mesh.material_override = _materials[Config.GROUND_FLAT]
		_fallback_reason = "painted ground built no triangles"
		ground = GroundMeshBuilder.build_ground(_map, {})
	_set_edge_texture(ground)
	_ground_mesh.mesh = null if _shown_quality != Config.GROUND_FLAT and bool(ground.get("relief", false)) else _to_mesh(ground)
	var box := _map_box(ground)
	_ground_mesh.custom_aabb = box
	_clear_relief()
	if _shown_quality != Config.GROUND_FLAT and bool(ground.get("relief", false)):
		_build_relief(ground, box)
	_rebuild_paper()
	var skipped: int = ground["skipped"]
	_stats = {
		"ground_triangles": ground["triangle_count"],
		"skirt_triangles": 0,
		"skipped": skipped,
	}
	if int(ground.get("merged_zones", 0)) > 0:
		_stats["merged_zones"] = int(ground["merged_zones"])      # zones that joined another zone of identical colour / style / height / order (GroundZones)
	if _relief_pieces > 0:
		_stats["relief"] = _relief_pieces      # the raised / sunk pieces drawn with a shadow of their own (zone `height`)
	if skipped > 0:
		push_warning("GroundView: %d map polygon(s) could not be triangulated and were left out" % skipped)


## True when the baked map should be shown instead of the live look: allowed (not a tool rendering live), baking not switched off (`Config.map_bake`), not the flat
## ground tier, and the map's bake manifest fresh against the client.json it was loaded from (MapBake.is_fresh). A stale or missing bake silently means live.
func _bake_usable() -> bool:
	return allow_bake and _map.map_id != _bake_gave_up_map and Config.map_bake != Config.BAKE_OFF and _quality != Config.GROUND_FLAT \
			and MapBake.is_fresh(_map.bake_manifest, _map.source_hash)


## The watchdog of a shown bake: tiles that never arrive (a blocked fetch, undecodable WebP) would leave only the far paper, so after BakedMapView.GIVE_UP_SECONDS without one the live look is built.
func _process(delta: float) -> void:
	if _baked == null or not _baked.is_showing():
		set_process(false)
		return
	_baked_wait += delta
	var s := _baked.stats()
	if BakedMapView.should_give_up(_baked_wait, int(s["updates"]), int(s["tiles_drawn"]), int(s["tiles_resident"])):
		push_warning("GroundView: the baked map of %s drew no tile in %.0f s (requests %d, failures %d): drawing it live" % [_map.map_id, _baked_wait, int(s["requests"]), int(s["failures"])])
		_bake_gave_up_map = _map.map_id
		_bake_gave_up_reason = "bake drew no tile (requests %d, failures %d)" % [int(s["requests"]), int(s["failures"])]
		_rebuild()
	elif int(s["tiles_drawn"]) > 0:
		set_process(false)   # it works: stop watching


## True when a painted ground tier built no triangle for a map that has ground zones (the flat tier is the way out). Pure.
static func needs_flat_fallback(shown_quality: int, ground_triangles: int, zone_count: int) -> bool:
	return shown_quality != Config.GROUND_FLAT and ground_triangles == 0 and zone_count > 0


## What this ground shows, for the FPS overlay and tools: {tier ("baked" / "live" / "none"), quality (tier name), ground_built, ground_triangles, footprint_triangles, paper (Rect2), fallback
## (why it fell back, "" = it did not), baked ({lod, tiles_drawn, requests, decodes, failures, updates} while a bake is shown, else {})}.
func diagnostics() -> Dictionary:
	var baked := baked_active()
	return {
		"tier": "none" if _map == null else ("baked" if baked else "live"),
		"quality": String(Config.GROUND_TIER_NAMES[_shown_quality]),
		"ground_built": _ground_mesh != null and _ground_mesh.mesh != null,
		"ground_triangles": int(_stats.get("ground_triangles", 0)),
		"paper": _paper_rect,
		"fallback": _fallback_reason if _fallback_reason != "" or _map == null or _map.map_id != _bake_gave_up_map else _bake_gave_up_reason,
		"baked": _baked.stats() if baked else {},
	}


## The paper (ParchmentPaper): ONE quad under the whole ground (%PaperMesh, RenderBands.GROUND - 1) and the blurred territory mask
## the parchment ground shaders fade their alpha with, so the ground's outer edge melts into the paper. Only on a painted tier
## (the flat tier is ungraded and keeps its plain clear colour and the plain ground alpha).
func _rebuild_paper() -> void:
	if _shown_quality == Config.GROUND_FLAT:
		_clear_paper()
		return
	var rings: Array = []
	for zone in _map.ground_zones():
		var ring: PackedVector2Array = zone["points"]
		if ring.size() >= 3:
			rings.append(ring)
	if rings.is_empty():
		_clear_paper()
		return
	var bounds := PolygonFill.union_bounds(rings)
	_paper_rect = ParchmentPaper.quad_rect(bounds)
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, ParchmentPaper.quad_arrays(_paper_rect))
	_paper_mesh.mesh = mesh
	_paper_mesh.custom_aabb = AABB(WorldSpace.to_3d(_paper_rect.position, -1.0), WorldSpace.to_3d(_paper_rect.size, 2.0))
	_paper_mesh.visible = true
	var mask := ParchmentPaper.territory_mask(rings, bounds)
	var texture: Texture2D = null
	if mask["image"] != null:
		texture = ImageTexture.create_from_image(mask["image"])
	var rect: Rect2 = mask["rect"]
	for material in _territory_materials():
		material.set_shader_parameter("territory_tex", texture)
		material.set_shader_parameter("territory_rect", Vector4(rect.position.x, rect.position.y, rect.size.x, rect.size.y))


## The materials that fade out at the edge of the territory: the two parchment ground twins and the footprints.
func _territory_materials() -> Array[ShaderMaterial]:
	var all: Array[ShaderMaterial] = [_materials[Config.GROUND_LITE], _materials[Config.GROUND_PAINT]]
	all.append_array(_relief_shadow_materials)
	return all


## No paper and no territory fade (an empty map, the flat tier).
func _clear_paper() -> void:
	_paper_mesh.mesh = null
	_paper_mesh.visible = false
	_paper_rect = Rect2()
	for material in _territory_materials():
		material.set_shader_parameter("territory_tex", null)


## Makes the texture of the edge list `built["edges"]` (build_ground, painted) and gives it to the painted materials; null when there are no edges.
func _set_edge_texture(built: Dictionary) -> void:
	_edge_texture = null
	var edges: PackedFloat32Array = built.get("edges", PackedFloat32Array())
	if not edges.is_empty():
		var rows := ceili(float(edges.size() / 4.0) / EDGE_TEX_WIDTH)
		var padded := edges.duplicate()
		padded.resize(EDGE_TEX_WIDTH * rows * 4)
		_edge_texture = ImageTexture.create_from_image(Image.create_from_data(EDGE_TEX_WIDTH, rows, false, Image.FORMAT_RGBAF, padded.to_byte_array()))
	for tier: int in [Config.GROUND_LITE, Config.GROUND_PAINT]:
		(_materials[tier] as ShaderMaterial).set_shader_parameter("edge_tex", _edge_texture)


## The ground of a map with zone relief: instead of ONE mesh, the zones in paint order as separate draws, so a raised piece can be drawn right over what lies below it (D4 of
## .claude/design/zone-height/DECISIONS.md). Runs of zones at height 0 stay one mesh each; every piece with a height gets its body mesh. The shadows and the haze are NOT per piece: GroundShading
## draws the pieces into a height field and shades the whole relief in one pass per chunk, after the last body, so nothing stacks. The draws are ordered by `sorting_offset` (equal
## render_priority, blended pass).
func _build_relief(ground: Dictionary, box: AABB) -> void:
	var material := _materials[_shown_quality]
	var order := 0
	var run_first := -1
	var run_end := 0
	_relief_pieces = 0
	var pieces: Array = []
	for record: Dictionary in ground["zones"]:
		var first: int = record["first_index"]
		var end: int = first + int(record["index_count"])
		var height: float = record["height"]
		if height == 0.0:
			if run_first < 0:
				run_first = first
			run_end = end
			continue
		if run_first >= 0:
			_relief_body(_slice_mesh(ground, run_first, run_end - run_first), material, box, order)
			order += 1
			run_first = -1
		var body := _slice_mesh(ground, first, end - first)
		_relief_body(body, material, box, order)
		order += 1
		if body != null:
			pieces.append({"mesh": body, "height": height, "rects": record["rects"], "feather_px": record["feather_px"], "wobble": record["wobble"], "outline": record["outline"]})
	if run_first >= 0:
		_relief_body(_slice_mesh(ground, run_first, run_end - run_first), material, box, order)
		order += 1
	var shading := GroundShading.build(self, pieces, GroundShading.plan(pieces), _edge_texture, _shown_quality == Config.GROUND_LITE, 1.0 / WorldSpace.SCALE, order)
	_relief_nodes.append_array(shading["nodes"])
	_relief_shadow_materials.append_array(shading["materials"])
	_relief_pieces = pieces.size()


## A MeshInstance3D of `mesh` drawn with `material` in the ground's tier, `order`-th among the relief draws.
func _relief_body(mesh: ArrayMesh, material: ShaderMaterial, box: AABB, order: int) -> void:
	if mesh == null:
		return
	var instance := MeshInstance3D.new()
	instance.mesh = mesh
	instance.material_override = material
	instance.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	instance.custom_aabb = box
	instance.sorting_offset = float(order)
	add_child(instance)
	_relief_nodes.append(instance)


## Frees everything the relief made (the ground is one mesh again, or none).
func _clear_relief() -> void:
	for node in _relief_nodes:
		remove_child(node)
		node.queue_free()
	_relief_nodes.clear()
	_relief_shadow_materials.clear()
	_relief_pieces = 0


## A mesh of the triangles `first` .. `first + count` of the built ground's index list (their vertices copied and renumbered), null when there are none.
static func _slice_mesh(built: Dictionary, first: int, count: int) -> ArrayMesh:
	if count <= 0:
		return null
	var source_vertices: PackedVector3Array = built["vertices"]
	var source_colors: PackedColorArray = built["colors"]
	var source_uvs: PackedVector2Array = built["uvs"]
	var source_uv2s: PackedVector2Array = built["uv2s"]
	var source_indices: PackedInt32Array = built["indices"]
	var renumbered := {}
	var vertices := PackedVector3Array()
	var colors := PackedColorArray()
	var uvs := PackedVector2Array()
	var uv2s := PackedVector2Array()
	var indices := PackedInt32Array()
	for k in range(first, first + count):
		var old := source_indices[k]
		if not renumbered.has(old):
			renumbered[old] = vertices.size()
			vertices.append(source_vertices[old])
			colors.append(source_colors[old])
			uvs.append(source_uvs[old])
			uv2s.append(source_uv2s[old])
		indices.append(renumbered[old])
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = vertices
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	arrays[Mesh.ARRAY_TEX_UV2] = uv2s
	arrays[Mesh.ARRAY_INDEX] = indices
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh


## Gives the mesh the painted material of the requested tier.
func _use_painted_material() -> void:
	var material := _materials[_shown_quality]
	material.set_shader_parameter("px_per_unit", 1.0 / WorldSpace.SCALE)
	_ground_mesh.material_override = material


## What a mesh that is not built is: no triangles, nothing skipped.
static func _not_built() -> Dictionary:
	return {"vertices": PackedVector3Array(), "colors": PackedColorArray(), "uvs": PackedVector2Array(), "indices": PackedInt32Array(),
			"aabb": AABB(), "triangle_count": 0, "skipped": 0}


static func _empty_stats() -> Dictionary:
	return {"ground_triangles": 0, "skirt_triangles": 0, "skipped": 0}


## One surface of the built triangles, or null when there are none.
static func _to_mesh(built: Dictionary) -> ArrayMesh:
	var vertices: PackedVector3Array = built["vertices"]
	if vertices.is_empty():
		return null
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = vertices
	arrays[Mesh.ARRAY_COLOR] = built["colors"]
	if (built["uvs"] as PackedVector2Array).size() == vertices.size():
		arrays[Mesh.ARRAY_TEX_UV] = built["uvs"]
	if built.has("uv2s") and (built["uv2s"] as PackedVector2Array).size() == vertices.size():
		arrays[Mesh.ARRAY_TEX_UV2] = built["uv2s"]       # the piece's span in the edge list (painted ground)
	arrays[Mesh.ARRAY_INDEX] = built["indices"]
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return mesh


## The culling box of the whole map, grown by the margin (so a flat ground still has volume).
static func _map_box(ground: Dictionary) -> AABB:
	if (ground["vertices"] as PackedVector3Array).is_empty():
		return AABB()
	return (ground["aabb"] as AABB).grow(CULL_MARGIN_UNITS)
