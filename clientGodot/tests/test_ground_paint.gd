extends TestCase
## The painted-ground tiers: GroundView drawing the ground as FLAT / LITE / PAINT from the same map (still ONE surface and one material, the UV payload
## present, the skirts only in the painted tiers, every vertex in its zone's own colour). The Config side (Config.ground_quality, its flag / env / cfg chain) is in
## test_config.gd.

const PAINT_SHADER := "ground_parchment.gdshader"
const LITE_SHADER := "ground_parchment_lite.gdshader"
const FLAT_SHADER := "ground_flat.gdshader"

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


var _meadow := MapFixtures.colour("meadow")
var _dirt_road := MapFixtures.colour("dirt_road")
var _wood_planks := MapFixtures.colour("wood_planks")


## A big meadow with a dirt road and a house floor on it.
func _map() -> MapModel:
	return MapFixtures.ground_map([
		[MapFixtures.square(0, 0, 2000), _meadow],
		[MapFixtures.square(500, 500, 600), _dirt_road],
		[MapFixtures.square(700, 700, 100), _wood_planks],
	])


func _view() -> GroundView:
	return MapFixtures.ground_view(root, _nodes)


func _ground(view: GroundView) -> MeshInstance3D:
	return view.get_node("%GroundMesh") as MeshInstance3D


func _shader_name(view: GroundView) -> String:
	return ((_ground(view).material_override as ShaderMaterial).shader.resource_path as String).get_file()


## The names of the uniforms the ground shader of `view` declares.
func _uniforms(view: GroundView) -> Array[String]:
	var out: Array[String] = []
	for u in (_ground(view).material_override as ShaderMaterial).shader.get_shader_uniform_list():
		out.append(String(u["name"]))
	return out


# --- GroundView -------------------------------------------------------------------------------------------------

func test_the_paint_tier_is_one_surface_with_the_edge_list_and_the_noise() -> void:
	var view := _view()
	view.set_quality(Config.GROUND_PAINT)
	view.set_map(_map())
	var ground := _ground(view)
	assert_eq(view.quality(), Config.GROUND_PAINT)
	assert_true(ground.mesh is ArrayMesh)
	assert_eq(ground.mesh.get_surface_count(), 1, "still ONE surface, so one draw call")
	var arrays: Array = ground.mesh.surface_get_arrays(0)
	assert_eq((arrays[Mesh.ARRAY_TEX_UV] as PackedVector2Array).size(), (arrays[Mesh.ARRAY_VERTEX] as PackedVector3Array).size(), "UV = (style code, 1) per vertex")
	assert_eq((arrays[Mesh.ARRAY_TEX_UV2] as PackedVector2Array).size(), (arrays[Mesh.ARRAY_VERTEX] as PackedVector3Array).size(), "UV2 = the piece's span in the edge list")
	assert_eq(_shader_name(view), PAINT_SHADER)
	var material := ground.material_override as ShaderMaterial
	assert_eq(material.render_priority, RenderBands.GROUND, "same tier as the flat ground")
	assert_null(material.get_shader_parameter("noise_tex"), "the noise is procedural: no texture")
	assert_almost(material.get_shader_parameter("px_per_unit"), 1.0 / WorldSpace.SCALE)
	var stats := view.stats()
	assert_eq(stats["ground_triangles"], 2 + 2 + 2, "three squares, nothing else: no skirt, the edge is cut inside the fill by the shader")
	assert_false(stats.has("layers"), "no layer set any more")
	assert_not_null(material.get_shader_parameter("edge_tex"), "the edge list the wash is measured from")


func test_the_painted_shaders_declare_no_material_tables() -> void:
	var view := _view()
	view.set_map(_map())
	for tier in [Config.GROUND_LITE, Config.GROUND_PAINT]:
		view.set_quality(tier)
		var names := _uniforms(view)
		assert_true(names.has("px_per_unit"))
		for gone in ["mats", "mat_params", "edge_params", "ground_tint", "ground_layer", "noise_tex"]:
			assert_false(names.has(gone), "tier %d: `%s` is gone with the materials" % [tier, gone])


func test_the_lite_tier_has_the_same_mesh_and_its_own_shader() -> void:
	var view := _view()
	view.set_quality(Config.GROUND_PAINT)
	view.set_map(_map())
	var paint_triangles: int = view.stats()["ground_triangles"]
	view.set_quality(Config.GROUND_LITE)
	assert_eq(view.quality(), Config.GROUND_LITE)
	assert_eq(_shader_name(view), LITE_SHADER)
	assert_eq(view.stats()["ground_triangles"], paint_triangles, "the same fills")
	var material := _ground(view).material_override as ShaderMaterial
	assert_eq(material.render_priority, RenderBands.GROUND)


func test_the_flat_tier_rebuilds_in_the_zones_own_colours() -> void:
	var view := _view()
	view.set_quality(Config.GROUND_PAINT)
	view.set_map(_map())
	view.set_quality(Config.GROUND_FLAT)
	assert_eq(view.quality(), Config.GROUND_FLAT)
	assert_eq(_shader_name(view), FLAT_SHADER)
	assert_eq(view.stats()["skirt_triangles"], 0)
	assert_eq(view.stats()["ground_triangles"], 6, "three squares, nothing else")
	assert_eq(_ground(view).mesh.get_surface_count(), 1)
	var colors: PackedColorArray = _ground(view).mesh.surface_get_arrays(0)[Mesh.ARRAY_COLOR]
	assert_eq(colors[0], _meadow, "the author's colour")
	assert_eq(colors[4], _dirt_road)
	assert_eq(colors[8], _wood_planks, "the house floor draws the colour its author previewed")
	view.set_quality(Config.GROUND_PAINT)
	assert_eq(_shader_name(view), PAINT_SHADER, "and back")


## The bytes of a colour (the mesh stores vertex colours as 8 bits per channel).
func _bytes(c: Color) -> Vector3i:
	return Vector3i(roundi(c.r * 255.0), roundi(c.g * 255.0), roundi(c.b * 255.0))


func test_every_painted_vertex_carries_the_zone_colour_in_every_tier() -> void:
	var map := _map()
	var colours := [_meadow, _dirt_road, _wood_planks]
	var built := GroundMeshBuilder.build_ground(map, {"painted": true, "ink": true})
	var built_colors: PackedColorArray = built["colors"]
	var indices: PackedInt32Array = built["indices"]
	assert_eq((built["zones"] as Array).size(), 3)
	for entry in built["zones"]:
		var expected: Color = colours[entry["zone"]]
		for k in range(entry["first_index"], entry["first_index"] + entry["index_count"]):
			assert_eq(_bytes(built_colors[indices[k]]), _bytes(expected), "zone %d: fill vertices are the zone's colour, not a tint" % entry["zone"])
	# ... and the engine keeps those 8 bits when the mesh is made, in all three tiers.
	var view := _view()
	view.set_map(map)
	for tier in [Config.GROUND_FLAT, Config.GROUND_LITE, Config.GROUND_PAINT]:
		view.set_quality(tier)
		var mesh_colors: PackedColorArray = _ground(view).mesh.surface_get_arrays(0)[Mesh.ARRAY_COLOR]
		var mesh_indices: PackedInt32Array = _ground(view).mesh.surface_get_arrays(0)[Mesh.ARRAY_INDEX]
		var seen := {}
		for i in mesh_indices:
			seen[_bytes(mesh_colors[i])] = true
		assert_eq(seen.size(), 3, "tier %d: exactly the three zone colours" % tier)
		for c in colours:
			assert_true(seen.has(_bytes(c)), "tier %d carries %s" % [tier, str(c)])


func test_a_zone_without_style_fields_gets_the_default_of_its_colour() -> void:
	var map := _map()
	var built := GroundMeshBuilder.build_ground(map, {"painted": true})
	var colours := [_meadow, _dirt_road, _wood_planks]
	for i in 3:
		var style := GroundStyle.defaults(colours[i])
		assert_eq(built["zones"][i]["edge"], style["edge"], "zone %d: the colour's edge strength" % i)
		assert_eq(built["zones"][i]["style_code"], GroundStyle.code(style["feather"], style["edge"]), "zone %d: the colour's style code" % i)
	assert_eq(built["zones"][0]["feather_px"], GroundStyle.defaults(_meadow)["feather"], "the meadow: a soft, wide edge")
	assert_eq(built["zones"][1]["feather_px"], GroundStyle.defaults(_dirt_road)["feather"], "the road: its own, narrower feather")
	assert_true(built["zones"][1]["feather_px"] < built["zones"][0]["feather_px"])
	assert_eq(built["zones"][2]["feather_px"], GroundStyle.defaults(_wood_planks)["feather"], "planks: nearly crisp")


func test_set_quality_clamps_and_survives_before_a_map() -> void:
	var view := _view()
	view.set_quality(7)
	assert_eq(view.quality(), Config.GROUND_PAINT)
	view.set_quality(-2)
	assert_eq(view.quality(), Config.GROUND_FLAT)
	view.set_quality(Config.GROUND_LITE)
	assert_eq(view.quality(), Config.GROUND_LITE)
	assert_null(_ground(view).mesh, "no map, no ground")


func test_set_map_null_clears_the_painted_ground_too() -> void:
	var view := _view()
	view.set_quality(Config.GROUND_PAINT)
	view.set_map(_map())
	assert_not_null(_ground(view).mesh)
	view.set_map(null)
	assert_null(_ground(view).mesh)
	assert_eq(view.stats(), {"ground_triangles": 0, "skirt_triangles": 0, "skipped": 0})


# --- the parchment shaders --------------------------------------------------------------------------------------

func test_each_painted_tier_picks_its_parchment_shader_and_the_flat_tier_stays_ungraded() -> void:
	var view := _view()
	view.set_map(_map())
	view.set_quality(Config.GROUND_PAINT)
	assert_eq(_shader_name(view), PAINT_SHADER)
	view.set_quality(Config.GROUND_LITE)
	assert_eq(_shader_name(view), LITE_SHADER)
	view.set_quality(Config.GROUND_FLAT)
	assert_eq(_shader_name(view), FLAT_SHADER, "the flat tier stays ungraded")
	assert_true(view.current_look() == MapLook.PARCHMENT)


func test_a_graded_material_gets_the_scale_and_no_noise_texture_in_both_tiers() -> void:
	var view := _view()
	view.set_map(_map())
	for tier in [Config.GROUND_LITE, Config.GROUND_PAINT]:
		view.set_quality(tier)
		var material := _ground(view).material_override as ShaderMaterial
		assert_null(material.get_shader_parameter("noise_tex"), "tier %d: the noise is procedural, nothing to hand over" % tier)
		assert_almost(material.get_shader_parameter("px_per_unit"), 1.0 / WorldSpace.SCALE)
		assert_eq(material.render_priority, RenderBands.GROUND)


func test_a_look_set_before_the_first_map_is_used_by_it() -> void:
	var view := _view()
	view.set_look(MapLook.PARCHMENT, false)
	view.set_map(_map())
	assert_eq(_shader_name(view), PAINT_SHADER)
