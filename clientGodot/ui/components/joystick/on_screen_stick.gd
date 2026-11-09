class_name OnScreenStick
extends Control
## The on-screen stick of the joystick scheme: a FIXED base (a disc and a knob, both drawn from the theme's
## `OnScreenStick/base` and `/knob` styles) that turns the first pointer pressed on it into a screen-space vector
## (+x right, +y down, length 0..1; zero inside the dead zone) and says so through `vector_changed`. It knows nothing
## about the game: GameHud connects the signal to Session.move_input.
##
## The pointer rules live in StickGesture (one pointer owns the stick from press to release, a second finger is refused);
## this node only feeds it:
##   - a press is claimed in _gui_input (the Control under the pointer gets it, so the HUD widgets above win hit-tests);
##   - the owned pointer is then FOLLOWED and RELEASED in _input, wherever it is by then: a thumb that slides off the
##     base, or a finger that lifts after another one went down, must still be seen;
##   - the mouse events the engine emulates from a touch are accepted and ignored (the same finger arrives as a real
##     touch event, and as a mouse event that would otherwise reach WorldInput and be taken for a world click);
##   - a real mouse can drive it with the left button (desktop).
## The widget also lets go of the stick (cancel) when it is hidden or the app loses focus; GameHud also cancels it when a
## window opens.

## The stick's output changed (also back to Vector2.ZERO when the pointer lets go or the gesture is cancelled).
signal vector_changed(vector: Vector2)

## Theme type holding the `base` and `knob` styles.
const THEME_TYPE := &"OnScreenStick"

## Radius of the drawn base disc, px.
@export var base_radius := 90.0
## Radius of the drawn knob, px.
@export var knob_radius := 34.0
## Opacity while nothing touches the stick, and while a pointer holds it.
@export_range(0.0, 1.0) var idle_alpha := 0.4
@export_range(0.0, 1.0) var active_alpha := 0.9
## Fraction of the knob's travel that reads as "centred".
@export_range(0.0, 0.9) var dead_zone := 0.15

var _gesture := StickGesture.new()
var _last := Vector2.ZERO
var _deaf_frame := -1
## A deflection shown without any pointer (the UI sheet and the gallery), in -1..1 units of the knob's travel.
var _preview := Vector2.ZERO
var _previewing := false


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_STOP
	focus_mode = Control.FOCUS_NONE
	# The knob travels until its rim touches the base's rim.
	_gesture.max_radius = maxf(base_radius - knob_radius, 1.0)
	_gesture.dead_zone = dead_zone
	_refresh()


## Shows the stick only while the joystick scheme is on (hiding it lets go of whatever holds it).
func bind(controls: ControlSettings) -> void:
	controls.scheme_changed.connect(func(_scheme: StringName): visible = controls.is_joystick())
	visible = controls.is_joystick()


func is_held() -> bool:
	return _gesture.is_active()


## The current output, as last announced through vector_changed.
func vector() -> Vector2:
	return _last


## Lets go of whatever holds the stick: the output falls back to zero (and is announced if it was not).
func cancel() -> void:
	_gesture.cancel()
	_previewing = false
	_after_change()


## Refuses presses for the rest of this frame. A tap on the dim backdrop of a window arrives as its mouse twin (which closes
## the window) and then as the real touch event, which would find the stick that lay under the backdrop and steer with it.
func ignore_presses_this_frame() -> void:
	_deaf_frame = Engine.get_process_frames()


## Draws the knob deflected by `unit` (-1..1 of its travel) with nobody touching, for the UI sheet / gallery. No signal.
func preview(unit: Vector2) -> void:
	_preview = unit.limit_length(1.0)
	_previewing = true
	_refresh()


func _notification(what: int) -> void:
	if what == NOTIFICATION_VISIBILITY_CHANGED:
		if not is_visible_in_tree():
			cancel()
	elif PointerInput.is_focus_loss(what):
		cancel()


## A press on the stick: claims it for that pointer, or (a second finger, a second button) is swallowed and ignored.
func _gui_input(event: InputEvent) -> void:
	if PointerInput.is_emulated_mouse(event):
		accept_event()
		return
	if not PointerInput.is_primary_press(event):
		return
	accept_event()
	if Engine.get_process_frames() == _deaf_frame:
		return
	if _gesture.press(PointerInput.pointer_id(event), event.position - size / 2.0):
		_previewing = false
		get_viewport().gui_release_focus()   # the chat box (or a button) keeps the keyboard otherwise, and WASD would go dead
		_after_change()


## The owned pointer moving or letting go. Not marked as handled: a mouse release has to reach the GUI as well, or the
## viewport would keep the stick as its mouse-focus control after the button went up.
func _input(event: InputEvent) -> void:
	if not _gesture.is_active():
		return
	var id := PointerInput.pointer_id(event)
	if id != _gesture.owner():
		return
	if event is InputEventScreenDrag:
		if _gesture.drag(id, make_canvas_position_local(event.position) - size / 2.0):
			_after_change()
	elif event is InputEventMouseMotion:
		if (event.button_mask & MOUSE_BUTTON_MASK_LEFT) == 0:
			cancel()   # the release happened where nobody could see it (outside the window)
		elif _gesture.drag(id, make_canvas_position_local(event.position) - size / 2.0):
			_after_change()
	elif _is_release(event):
		_gesture.release(id)
		_after_change()


func _is_release(event: InputEvent) -> bool:
	if event is InputEventScreenTouch:
		return not (event as InputEventScreenTouch).pressed
	if event is InputEventMouseButton:
		var button := event as InputEventMouseButton
		return not button.pressed and button.button_index == MOUSE_BUTTON_LEFT
	return false


func _after_change() -> void:
	_refresh()
	var v := _gesture.value()
	if not v.is_equal_approx(_last):
		_last = v
		vector_changed.emit(v)


func _refresh() -> void:
	self_modulate.a = active_alpha if (_gesture.is_active() or _previewing) else idle_alpha
	queue_redraw()


func _draw() -> void:
	var center := size / 2.0
	var base_extent := Vector2.ONE * base_radius
	var knob_extent := Vector2.ONE * knob_radius
	var knob_at := _gesture.knob_offset() if not _previewing else _preview * _gesture.max_radius
	draw_style_box(get_theme_stylebox(&"base", THEME_TYPE), Rect2(center - base_extent, base_extent * 2.0))
	draw_style_box(get_theme_stylebox(&"knob", THEME_TYPE), Rect2(center + knob_at - knob_extent, knob_extent * 2.0))
