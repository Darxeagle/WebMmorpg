class_name GpuInfo
extends RefCounted
## What the GPU behind the web canvas can do, for the `?fps=1` overlay and for the automatic SAFE ground tier. On the web it asks the page's own WebGL2 context (the canvas Godot already
## draws into: asking a canvas for the same context type returns that context, so no second context is created and none can be lost) for the renderer string and the limits that a heavy
## shader or a texture array can trip on; elsewhere it reports the rendering device only. Everything but read() is pure.

## Below these a phone GPU is treated as weak: WebGL2 guarantees at least 224 fragment uniform vectors, 16 fragment texture units and 15 varying vectors.
const MIN_FRAGMENT_UNIFORM_VECTORS := 256
const MIN_TEXTURE_UNITS := 16
const MIN_VARYING_VECTORS := 15
const MIN_TEXTURE_SIZE := 4096

const _JS := "(function(){try{var c=document.querySelector('canvas');var g=c&&c.getContext('webgl2');if(!g)return JSON.stringify({error:'no webgl2 context'});" \
		+ "var d=g.getExtension('WEBGL_debug_renderer_info');" \
		+ "return JSON.stringify({renderer:String(d?g.getParameter(d.UNMASKED_RENDERER_WEBGL):g.getParameter(g.RENDERER)),vendor:String(d?g.getParameter(d.UNMASKED_VENDOR_WEBGL):g.getParameter(g.VENDOR))," \
		+ "frag_uniforms:g.getParameter(g.MAX_FRAGMENT_UNIFORM_VECTORS),vert_uniforms:g.getParameter(g.MAX_VERTEX_UNIFORM_VECTORS),varyings:g.getParameter(g.MAX_VARYING_VECTORS)," \
		+ "tex_units:g.getParameter(g.MAX_TEXTURE_IMAGE_UNITS),tex_size:g.getParameter(g.MAX_TEXTURE_SIZE),layers:g.getParameter(g.MAX_ARRAY_TEXTURE_LAYERS)});}" \
		+ "catch(e){return JSON.stringify({error:String(e)});}})()"


## The GPU facts of this run: {renderer, vendor, frag_uniforms, vert_uniforms, varyings, tex_units, tex_size, layers} (a web page), or {renderer} (anything else); {error} when the page
## could not be asked.
static func read() -> Dictionary:
	var info := {"renderer": RenderingServer.get_video_adapter_name()}
	if OS.has_feature("web"):
		var text: Variant = JavaScriptBridge.eval(_JS, true)
		var parsed := parse(String(text) if text != null else "")
		if not parsed.is_empty():
			info.merge(parsed, true)
	return info


## The JSON the page script returns, as a Dictionary with whole numbers as ints ({} for unreadable text).
static func parse(text: String) -> Dictionary:
	if not text.strip_edges().begins_with("{"):
		return {}
	var data: Variant = JSON.parse_string(text)
	if not (data is Dictionary):
		return {}
	var out := {}
	for key: String in data:
		var value: Variant = data[key]
		out[key] = int(value) if (value is float or value is int) else value
	return out


## Why this GPU should get the safe ground tier ("" = it should not). Unknown limits (a desktop, an unreadable page) never count as weak.
static func weak_reason(info: Dictionary) -> String:
	var reasons: Array[String] = []
	if info.has("frag_uniforms") and int(info["frag_uniforms"]) < MIN_FRAGMENT_UNIFORM_VECTORS:
		reasons.append("fragment uniforms %d" % int(info["frag_uniforms"]))
	if info.has("tex_units") and int(info["tex_units"]) < MIN_TEXTURE_UNITS:
		reasons.append("texture units %d" % int(info["tex_units"]))
	if info.has("varyings") and int(info["varyings"]) < MIN_VARYING_VECTORS:
		reasons.append("varyings %d" % int(info["varyings"]))
	if info.has("tex_size") and int(info["tex_size"]) < MIN_TEXTURE_SIZE:
		reasons.append("texture size %d" % int(info["tex_size"]))
	return ", ".join(reasons)


static func is_weak(info: Dictionary) -> bool:
	return weak_reason(info) != ""


## The safe tier switch: `setting` is `?safe=` ("1" / "on" / "true" = always, "0" / "off" / "false" = never, anything else = automatic: when the GPU is weak).
static func decide_safe(setting: String, info: Dictionary) -> bool:
	match setting.strip_edges().to_lower():
		"1", "on", "true", "yes":
			return true
		"0", "off", "false", "no":
			return false
	return is_weak(info)


## One overlay line, the facts that decide things first and the (long) renderer string last: "gpu fu 1024 tu 16 var 30 tex 8192 safe off  ANGLE (...)".
static func format_line(info: Dictionary, safe: bool) -> String:
	var line := "gpu"
	if info.has("frag_uniforms"):
		line += " fu %d tu %d var %d tex %d" % [int(info["frag_uniforms"]), int(info.get("tex_units", 0)), int(info.get("varyings", 0)), int(info.get("tex_size", 0))]
	line += " safe " + ("ON" if safe else "off")
	var reason := weak_reason(info)
	if reason != "":
		line += " (weak: %s)" % reason
	if info.has("error"):
		line += " (limits unreadable: %s)" % String(info["error"])
	return line + "  " + String(info.get("renderer", "?"))
