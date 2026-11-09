extends Node
## Throwaway probe, kept as a tool: does GeometryInstance3D.sorting_offset order BLENDED flat quads in the Compatibility renderer under an
## orthographic straight-down camera when their origins have the same depth (the top-down look draws every token on one plane)?
## Two overlapping unshaded blended quads (red A south of blue B, i.e. A has the LARGER server y) lie flat on y = 0; for each combination of
## add order and sorting_offset the colour at the overlap is read back: "A" = red on top. Needs a real window.
##   godot --path clientGodot res://tools/sort_probe.tscn
##
## Result (Compatibility renderer, Godot 4.7.2, NVIDIA, 2026-10-22): sorting_offset WORKS under the orthographic top-down camera and the sign is
## positive: the quad with the LARGER offset is drawn later, i.e. on top, whatever the add order (even 0.001 decides). With equal offsets the tie
## is not decided by the add order here, so the offset must always be set (WorldSpace.sort_offset, BillboardBody flat view).

const SHADER := "shader_type spatial;\nrender_mode unshaded, blend_mix, depth_draw_never, cull_disabled;\nuniform vec4 col : source_color;\nvoid fragment() { ALBEDO = col.rgb; ALPHA = 0.9; }\n"


func _ready() -> void:
	_run.call_deferred()


func _run() -> void:
	var cases := [
		["A first, offsets 0/0", true, 0.0, 0.0],
		["B first, offsets 0/0", false, 0.0, 0.0],
		["A first, A +1", true, 1.0, 0.0],
		["B first, A +1", false, 1.0, 0.0],
		["A first, A -1", true, -1.0, 0.0],
		["B first, A -1", false, -1.0, 0.0],
		["A first, B +1", true, 0.0, 1.0],
		["B first, B +1", false, 0.0, 1.0],
		["B first, A +0.001, B 0", false, 0.001, 0.0],
		["A first, A +0.001, B 0", true, 0.001, 0.0],
	]
	for c in cases:
		var top := await _case(c[1], c[2], c[3])
		print("sort_probe: %-28s -> %s on top" % [c[0], top])
	get_tree().quit(0)


func _case(a_first: bool, offset_a: float, offset_b: float) -> String:
	var vp := SubViewport.new()
	vp.size = Vector2i(200, 200)
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	add_child(vp)
	var cam := Camera3D.new()
	cam.projection = Camera3D.PROJECTION_ORTHOGONAL
	cam.keep_aspect = Camera3D.KEEP_HEIGHT
	cam.size = 2.0
	cam.near = 0.1
	cam.far = 50.0
	vp.add_child(cam)
	cam.global_transform = Transform3D(Basis.IDENTITY, Vector3(0, 10, 0)).looking_at(Vector3.ZERO, Vector3.FORWARD)
	var a := _quad(Color.RED, Vector3(0, 0, 0.3), offset_a)    # south (screen down): the larger server y
	var b := _quad(Color.BLUE, Vector3(0, 0, -0.3), offset_b)
	for q in ([a, b] if a_first else [b, a]):
		vp.add_child(q)
	for i in 6:
		await get_tree().process_frame
	var img := vp.get_texture().get_image()
	var px := img.get_pixel(100, 100)
	vp.queue_free()
	return "A (red)" if px.r > px.b else "B (blue)"


func _quad(color: Color, at: Vector3, offset: float) -> MeshInstance3D:
	var m := MeshInstance3D.new()
	var plane := PlaneMesh.new()   # lies flat in XZ, facing +y
	plane.size = Vector2(1.0, 1.0)
	m.mesh = plane
	var shader := Shader.new()
	shader.code = SHADER
	var mat := ShaderMaterial.new()
	mat.shader = shader
	mat.set_shader_parameter("col", color)
	m.material_override = mat
	m.position = at
	m.sorting_offset = offset
	return m
