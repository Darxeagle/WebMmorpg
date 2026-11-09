extends Node
## The Godot half of the web soft-keyboard bridge (the page half: web/telegram_shell.html, "Soft-keyboard bridge"; docs/telegram-mini-app.md "Keyboard").
## A phone browser opens its keyboard only for an HTML <input> focused inside the tap's own event handler, which Godot cannot do (it reads the tap a frame
## later), so the page keeps a transparent <input> and needs to know where Godot's text fields are: this node publishes every visible, editable LineEdit /
## TextEdit (position in canvas pixels, text, caret, password or not, focus) whenever it changes, and applies what the page sends back (typed text, focus,
## blur) to the control. Does nothing outside a web export, or when the page did not switch the bridge on (`window.__wti.active`: touch device, `?kb=`).
## (Autoload: no class_name on purpose, the autoload name is the global identifier.)

## How often (in frames) the covered-or-not test of every field runs.
const OCCLUSION_EVERY_FRAMES := 6

var _fields: Array[Control] = []
## instance id -> whether the field is really topmost at its centre (refreshed every few frames: a tree walk per field).
var _on_top: Dictionary = {}
var _published := ""
var _page: Variant = null   # the page's window.__wti, a JavaScriptObject (untyped: its members are the page's)
# The callbacks must be kept referenced, or they are freed and the page calls a dead function.
var _on_text_cb: Variant = null
var _on_focus_cb: Variant = null
var _on_blur_cb: Variant = null


func _ready() -> void:
	set_process(false)
	if not OS.has_feature("web"):
		return
	_page = JavaScriptBridge.get_interface("__wti")
	if _page == null or not bool(_page.active):
		return
	_on_text_cb = JavaScriptBridge.create_callback(_on_text)
	_on_focus_cb = JavaScriptBridge.create_callback(_on_focus)
	_on_blur_cb = JavaScriptBridge.create_callback(_on_blur)
	_page.onText = _on_text_cb
	_page.onFocus = _on_focus_cb
	_page.onBlur = _on_blur_cb
	var tree := get_tree()
	tree.node_added.connect(_track)
	_scan(tree.root)
	set_process(true)


# Tracks every LineEdit / TextEdit that is or becomes part of the tree (a few: publishing walks this list, never the whole tree).
func _track(node: Node) -> void:
	if WebTextFields.is_text_field(node) and not _fields.has(node):
		_fields.append(node)
		node.tree_exited.connect(func(): _fields.erase(node), CONNECT_ONE_SHOT)


func _scan(node: Node) -> void:
	_track(node)
	for child in node.get_children():
		_scan(child)


func _process(_delta: float) -> void:
	var transform_to_window := get_viewport().get_screen_transform()
	var list: Array = []
	var refresh := Engine.get_process_frames() % OCCLUSION_EVERY_FRAMES == 0
	for control in _fields:
		var item: Variant = WebTextFields.describe(control, transform_to_window * control.get_global_transform_with_canvas())
		if item == null:
			_on_top.erase(control.get_instance_id())
			continue
		var key := control.get_instance_id()
		if refresh or not _on_top.has(key):
			var centre := control.get_global_transform_with_canvas() * (control.size * 0.5)
			_on_top[key] = WebTextFields.topmost_control(get_tree().root, centre) == control
		if _on_top[key]:
			list.append(item)
	var json := JSON.stringify(list)
	if json != _published:
		_published = json
		_page.setFields(json)


func _control_for(id: Variant) -> Control:
	var instance_id := String(id).to_int()
	var node := instance_from_id(instance_id) if instance_id != 0 else null
	return node as Control if node is Control and _fields.has(node) else null


func _on_text(args: Array) -> void:
	# (id, text, caret, submit)
	if args.size() < 4:
		return
	var control := _control_for(args[0])
	if control != null:
		WebTextFields.apply_text(control, String(args[1]), int(args[2]), bool(args[3]))


func _on_focus(args: Array) -> void:
	var control := _control_for(args[0]) if args.size() > 0 else null
	if control != null and not control.has_focus():
		control.grab_focus()


func _on_blur(args: Array) -> void:
	var control := _control_for(args[0]) if args.size() > 0 else null
	if control != null and control.has_focus():
		control.release_focus()
