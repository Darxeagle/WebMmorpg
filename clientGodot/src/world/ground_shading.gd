class_name GroundShading
extends RefCounted
## The shadows and the haze of the zone relief, from ONE HEIGHT FIELD (replaces the shadow quad and the haze of every zone: those stacked). GroundView hands over the raised and sunk pieces of
## the ground (`records`: {mesh (the body), height cm, rects (the box of each piece), feather_px, wobble, outline}); this class
##   * plans the chunks (CHUNK_PX squares of the world that a shadow or a haze can touch) and the height range of the map (plan(), pure),
##   * for each chunk draws the pieces, low to high, into two world-anchored textures (ground_height_mask.gdshader, in a SubViewport of its own, once): the SOFT field (the wash's own soft
##     edge, shadows are cast from it) and the HARD one (cut at the visible edge, the haze is read from it), the height of the topmost zone at each pixel encoded 0 .. 1 over the map's range,
##   * and puts ONE quad per chunk over the chunk, drawn after every body (ground_relief_shade.gdshader): the shadow (as long as the height DIFFERENCE, lighter for a low step, never on a
##     higher pixel) and the haze (strength and width shrink with the step) of every pixel from the two fields, joined by max, so nothing stacks.
## A texture covers its chunk grown by `margin` (the longest shadow plus the haze reach), so a chunk never needs its neighbour's pixels, and the quads of two chunks meet at an exact edge: a
## baked tile and a live frame draw the same pixels wherever the tile boundary lies.

const HEIGHT_MASK_SHADER := preload("res://src/world/shaders/ground_height_mask.gdshader")
const SHADE_SHADER := preload("res://src/world/shaders/ground_relief_shade.gdshader")
## The side of a chunk (world px), the world px per texel of the height textures (ONE pixel: a coarser texel showed as steps along every edge of the haze and the shadow; it is also the grid the texture
## areas snap to), and the room (px) added to the margin.
const CHUNK_PX := 1024.0
const TEXEL_PX := 1.0
const MARGIN_EXTRA_PX := 8.0
## The radius (px) of the disc of taps of the haze (HAZE_TAP_PX of ground_relief_shade.gdshader).
const HAZE_REACH_PX := 11.0


## The plan of `records`: {h_min, h_range (cm: the encoding), reach_max (px), margin (px), chunks (Array[Vector2i], the chunk indices that have something to draw), empty}.
static func plan(records: Array) -> Dictionary:
	var h_min := 0.0
	var h_max := 0.0
	for record: Dictionary in records:
		h_min = minf(h_min, float(record["height"]))
		h_max = maxf(h_max, float(record["height"]))
	var reach_max := h_max * ObjectZones.SHADOW_PX_PER_CM
	var chunks := {}
	for record: Dictionary in records:
		var around := maxf(maxf(float(record["height"]), 0.0) * ObjectZones.SHADOW_PX_PER_CM, HAZE_REACH_PX) + influence_px(record)
		for rect: Rect2 in record["rects"]:
			var grown := rect.grow(around)
			for cx in range(floori(grown.position.x / CHUNK_PX), floori(grown.end.x / CHUNK_PX) + 1):
				for cy in range(floori(grown.position.y / CHUNK_PX), floori(grown.end.y / CHUNK_PX) + 1):
					chunks[Vector2i(cx, cy)] = true
	var list: Array[Vector2i] = []
	list.assign(chunks.keys())
	list.sort_custom(func(a: Vector2i, b: Vector2i) -> bool: return a.y < b.y or (a.y == b.y and a.x < b.x))
	return {"h_min": h_min, "h_range": maxf(h_max - h_min, 1.0), "reach_max": reach_max, "margin": ceilf(reach_max + HAZE_REACH_PX + MARGIN_EXTRA_PX), "chunks": list, "empty": list.is_empty()}


## How far (px) the painted edge of a record can lie beyond the outline of its pieces: half the feather, the wobble, the outline and the anti-aliasing margin.
static func influence_px(record: Dictionary) -> float:
	return GroundMeshBuilder.PW_OUT_SHARE * float(record.get("feather_px", 0.0)) + float(record.get("wobble", 0.0)) + float(record.get("outline", 0.0)) + GroundMeshBuilder.QUAD_MARGIN_PX + GroundMeshBuilder.RAMP_PX


static func chunk_rect(chunk: Vector2i) -> Rect2:
	return Rect2(Vector2(chunk) * CHUNK_PX, Vector2(CHUNK_PX, CHUNK_PX))


## The world rectangle the textures of `chunk` cover: the chunk grown by the margin, on the texel grid.
static func texture_area(chunk: Vector2i, margin: float) -> Rect2:
	var grown := chunk_rect(chunk).grow(margin)
	var origin := (grown.position / TEXEL_PX).floor() * TEXEL_PX
	var size := ((grown.end - origin) / TEXEL_PX).ceil() * TEXEL_PX
	return Rect2(origin, size)


## The value (0 .. 1) of a height in the textures.
static func encode(height_cm: float, plan_data: Dictionary) -> float:
	return (height_cm - float(plan_data["h_min"])) / float(plan_data["h_range"])


## Builds the chunks into `host` (the GroundView): {nodes (everything added to the host, for freeing), materials (the shade materials, they fade with the territory), chunks (how many)}.
## `edge_texture` / `edge_lite` / `px_per_unit` are the painted ground's (the height masks read the same edge list), `order` the sorting offset of the shade quads (after every body).
static func build(host: Node3D, records: Array, plan_data: Dictionary, edge_texture: Texture2D, edge_lite: bool, px_per_unit: float, order: int) -> Dictionary:
	var nodes: Array[Node] = []
	var materials: Array[ShaderMaterial] = []
	if bool(plan_data["empty"]):
		return {"nodes": nodes, "materials": materials, "chunks": 0}
	var mask_materials: Array = []      # per record: [soft, hard, ramp]
	for record: Dictionary in records:
		var pair: Array[ShaderMaterial] = []
		for mode in 3:
			var mask_material := RenderBands.new_material(HEIGHT_MASK_SHADER, RenderBands.GROUND)
			mask_material.set_shader_parameter("px_per_unit", px_per_unit)
			mask_material.set_shader_parameter("edge_lite", edge_lite)
			mask_material.set_shader_parameter("edge_tex", edge_texture)
			mask_material.set_shader_parameter("enc", encode(float(record["height"]), plan_data))
			mask_material.set_shader_parameter("mode", mode)
			pair.append(mask_material)
		mask_materials.append(pair)
	var margin: float = plan_data["margin"]
	for chunk: Vector2i in plan_data["chunks"]:
		var area := texture_area(chunk, margin)
		var included: Array[int] = []
		for k in records.size():
			var record: Dictionary = records[k]
			for rect: Rect2 in record["rects"]:
				if rect.grow(influence_px(record)).intersects(area):
					included.append(k)
					break
		if included.is_empty():
			continue
		var textures: Array[ViewportTexture] = []
		for pass_index in 3:
			var viewport := _height_viewport(area, plan_data)
			host.add_child(viewport)
			nodes.append(viewport)
			var sorting := 0
			for k in included:
				var body := MeshInstance3D.new()
				body.mesh = records[k]["mesh"]
				body.material_override = mask_materials[k][pass_index]
				body.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
				body.custom_aabb = AABB(WorldSpace.to_3d(area.position, -1.0), WorldSpace.to_3d(area.size, 2.0))
				body.sorting_offset = float(sorting)
				sorting += 1
				viewport.add_child(body)
			textures.append(viewport.get_texture())
		var material := RenderBands.new_material(SHADE_SHADER, RenderBands.GROUND)
		material.set_shader_parameter("px_per_unit", px_per_unit)
		material.set_shader_parameter("soft_tex", textures[0])
		material.set_shader_parameter("hard_tex", textures[1])
		material.set_shader_parameter("ramp_tex", textures[2])
		material.set_shader_parameter("height_rect", Vector4(area.position.x, area.position.y, area.size.x, area.size.y))
		material.set_shader_parameter("height_range", Vector2(plan_data["h_min"], plan_data["h_range"]))
		material.set_shader_parameter("reach_max", plan_data["reach_max"])
		material.set_shader_parameter("px_per_cm", ObjectZones.SHADOW_PX_PER_CM)
		material.set_shader_parameter("shadow_full_cm", ObjectZones.SHADOW_FULL_CM)
		material.set_shader_parameter("shadow_power", ObjectZones.SHADOW_POWER)
		materials.append(material)
		var quad := ArrayMesh.new()
		var rect := chunk_rect(chunk)
		quad.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, ParchmentPaper.quad_arrays(rect))
		var shade := MeshInstance3D.new()
		shade.mesh = quad
		shade.material_override = material
		shade.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		shade.custom_aabb = AABB(WorldSpace.to_3d(rect.position, -1.0), WorldSpace.to_3d(rect.size, 2.0))
		shade.sorting_offset = float(order)
		host.add_child(shade)
		nodes.append(shade)
	return {"nodes": nodes, "materials": materials, "chunks": materials.size()}


## A SubViewport (own world, rendered once) over the world rectangle `area` with the top-down camera, cleared to the encoded height 0.
static func _height_viewport(area: Rect2, plan_data: Dictionary) -> SubViewport:
	var viewport := SubViewport.new()
	viewport.own_world_3d = true
	viewport.transparent_bg = false
	viewport.msaa_3d = Viewport.MSAA_DISABLED
	viewport.gui_disable_input = true
	viewport.size = Vector2i(roundi(area.size.x / TEXEL_PX), roundi(area.size.y / TEXEL_PX))
	viewport.render_target_update_mode = SubViewport.UPDATE_ONCE
	var environment := Environment.new()
	environment.background_mode = Environment.BG_COLOR
	var ground_level := clampf(encode(0.0, plan_data), 0.0, 1.0)
	environment.background_color = Color(ground_level, ground_level, ground_level)
	var camera := Camera3D.new()
	camera.environment = environment
	camera.projection = Camera3D.PROJECTION_ORTHOGONAL
	camera.keep_aspect = Camera3D.KEEP_HEIGHT
	camera.near = 0.1
	camera.far = WorldSpace.units(OverviewRender.CAMERA_HEIGHT_PX * 2.0)
	viewport.add_child(camera)
	OverviewRender.frame_camera(camera, area)
	return viewport
