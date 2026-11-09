class_name ViewScaler
extends Node
## Applies the phone layout's UI scale (ViewScale) to the main window, and keeps it right when the window changes (a phone turned on its side, a resized
## browser tab). Does nothing unless Config.phone_layout is on, so the desktop client keeps the project's stretch (canvas_items / expand from 1600x900).
##
## The window gets content_scale_size ZERO: the engine then takes the logical viewport as window px / content_scale_factor, with no reference size to
## fit, and the factor is `css scale x devicePixelRatio` (ViewScale.content_scale_factor): a UI px is about `css scale` CSS px on a phone, sharp on a 2-3x screen.


func _ready() -> void:
	if not Config.phone_layout:
		return
	get_window().size_changed.connect(apply)
	apply()


## Reads the browser's size and pixel ratio and sets the window's scale.
func apply() -> void:
	var window := get_window()
	var window_px := Vector2(window.size)
	var dpr := _device_pixel_ratio()
	apply_to(window, _css_size(window_px, dpr), dpr, Config.ui_scale_override)


## The window scaled for a page of `css_size` CSS px at `dpr` (testable on any Window).
static func apply_to(window: Window, css_size: Vector2, dpr: float, override: float = 0.0) -> void:
	window.content_scale_mode = Window.CONTENT_SCALE_MODE_CANVAS_ITEMS
	window.content_scale_size = Vector2i.ZERO
	var factor := ViewScale.content_scale_factor(css_size, dpr, override)
	if not is_equal_approx(window.content_scale_factor, factor):
		window.content_scale_factor = factor


# The page's size in CSS px: the browser's own numbers in a web export, the window itself elsewhere (a desktop run with --phone=1).
func _css_size(window_px: Vector2, dpr: float) -> Vector2:
	if OS.has_feature("web"):
		var text: Variant = JavaScriptBridge.eval("window.innerWidth + ',' + window.innerHeight", true)
		var parts := String(text).split(",") if text != null else PackedStringArray()
		if parts.size() == 2 and float(parts[0]) > 0.0 and float(parts[1]) > 0.0:
			return Vector2(float(parts[0]), float(parts[1]))
	return window_px / maxf(dpr, 0.5)


func _device_pixel_ratio() -> float:
	if OS.has_feature("web"):
		var ratio: Variant = JavaScriptBridge.eval("window.devicePixelRatio", true)
		if ratio != null and float(ratio) > 0.0:
			return float(ratio)
	return 1.0
