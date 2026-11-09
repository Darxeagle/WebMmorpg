class_name FpsOverlay
extends CanvasLayer
## A tiny performance readout for comparing builds on a phone (`?fps=1` in the page URL, `--fps` on the command line): frames per second, the frame time in ms and what the renderer
## was asked to draw (draw calls, primitives, objects: RenderingServer.get_rendering_info; the Compatibility renderer reports them too). Refreshed twice a second, top left, above
## everything, never takes input. Created by App only when Config.show_fps is on.

const REFRESH_SECONDS := 0.5

var _label: Label = null
var _since := 0.0
var _frames := 0


func _init() -> void:
	layer = 128
	name = "FpsOverlay"


func _ready() -> void:
	_label = Label.new()
	_label.position = Vector2(8.0, 8.0)
	_label.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_label.add_theme_font_size_override("font_size", 16)
	_label.add_theme_color_override("font_color", Color(1.0, 1.0, 0.6))
	_label.add_theme_color_override("font_outline_color", Color.BLACK)
	_label.add_theme_constant_override("outline_size", 4)
	add_child(_label)
	_label.text = "fps ..."


func _process(delta: float) -> void:
	_since += delta
	_frames += 1
	if _since < REFRESH_SECONDS:
		return
	_label.text = format_line(_frames / _since, 1000.0 * _since / float(_frames), _rendering_info())
	var ground := get_tree().get_first_node_in_group("ground_view") as GroundView
	if ground != null:
		_label.text += "
" + format_ground_line(ground.diagnostics())
	_label.text += "
" + GpuInfo.format_line(Config.gpu_info, Config.safe_mode)
	var failed := map_failure(Assets.failures)
	if failed != "":
		_label.text += "
MAP LOAD FAILED: " + failed
	_since = 0.0
	_frames = 0


## "60 fps  16.7 ms  draws 42  prims 51k  objs 40" (pure: the numbers in, the text out).
static func format_line(fps: float, frame_ms: float, info: Dictionary) -> String:
	var line := "%d fps  %.1f ms" % [roundi(fps), frame_ms]
	if not info.is_empty():
		var prims: int = info.get("primitives", 0)
		line += "  draws %d  prims %s  objs %d" % [info.get("draw_calls", 0), ("%dk" % roundi(prims / 1000.0)) if prims >= 10000 else str(prims), info.get("objects", 0)]
	return line


## The ground's line: what it shows and whether it worked. "ground baked lod 1  tiles 6  req 8 ok 8 fail 0", "ground live lite  built yes  tris 51k  foot 12k  paper 0,0 4096x2048",
## a trailing "  FALLBACK: why" when it had to drop to a simpler look (pure: the diagnostics in, the text out).
static func format_ground_line(diag: Dictionary) -> String:
	var line := ""
	match String(diag.get("tier", "none")):
		"baked":
			var b: Dictionary = diag.get("baked", {})
			line = "ground baked  lod %d  tiles %d  req %d ok %d fail %d" % [int(b.get("lod", -1)), int(b.get("tiles_drawn", 0)), int(b.get("requests", 0)), int(b.get("decodes", 0)), int(b.get("failures", 0))]
		"live":
			var paper: Rect2 = diag.get("paper", Rect2())
			var paper_text := "-" if paper.size == Vector2.ZERO else "%d,%d %dx%d" % [roundi(paper.position.x), roundi(paper.position.y), roundi(paper.size.x), roundi(paper.size.y)]
			line = "ground live %s  built %s  tris %s  foot %s  paper %s" % [String(diag.get("quality", "?")), "yes" if diag.get("ground_built", false) else "NO", _count(int(diag.get("ground_triangles", 0))),
					_count(int(diag.get("footprint_triangles", 0))), paper_text]
		_:
			line = "ground none (no map)"
	if String(diag.get("fallback", "")) != "":
		line += "  FALLBACK: " + String(diag["fallback"])
	return line


## The first failed request among the map's files (its client.json; a missing bake is not a failure) as NetHttp.failure_text, "" when none failed (pure).
static func map_failure(failures: Dictionary) -> String:
	var urls := failures.keys()
	urls.sort()
	for url: String in urls:
		if url.ends_with(".client.json"):
			return String(failures[url])
	return ""


static func _count(n: int) -> String:
	return ("%dk" % roundi(n / 1000.0)) if n >= 10000 else str(n)


func _rendering_info() -> Dictionary:
	var vp := get_viewport().get_viewport_rid()
	return {
		"draw_calls": RenderingServer.viewport_get_render_info(vp, RenderingServer.VIEWPORT_RENDER_INFO_TYPE_VISIBLE, RenderingServer.VIEWPORT_RENDER_INFO_DRAW_CALLS_IN_FRAME),
		"primitives": RenderingServer.viewport_get_render_info(vp, RenderingServer.VIEWPORT_RENDER_INFO_TYPE_VISIBLE, RenderingServer.VIEWPORT_RENDER_INFO_PRIMITIVES_IN_FRAME),
		"objects": RenderingServer.viewport_get_render_info(vp, RenderingServer.VIEWPORT_RENDER_INFO_TYPE_VISIBLE, RenderingServer.VIEWPORT_RENDER_INFO_OBJECTS_IN_FRAME),
	}
