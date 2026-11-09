class_name WorldInput
extends Node
## Raw mouse/keyboard/touch on the game world. Only sees input the UI did not consume (it listens in _unhandled_input), so a
## click on a window, the hotbar or the chat never also walks the character. Asks the WorldPicker what is under the
## cursor and hands that to WorldClickController / HotbarController. The camera never turns: the mouse wheel zooms it and a middle click or Home resets
## the zoom (CameraRig); in the joystick scheme a two-finger pinch on the world zooms it too (_pinch_event, PinchTracker).
##
## In the joystick scheme it also:
##   - polls WASD / the arrow keys into Session.move_input and ticks Session.stick EVERY frame (before the text-field
##     guard, so a release is always delivered);
##   - turns a real touch tap into WorldClickController.handle_tap_on (a finger stays a tap wherever it goes and fires where it lifts);
##   - ignores the mouse events the engine emulates from touches, so one tap never fires twice.

## Physical keys of the joystick scheme: [negative axis, positive axis] for x (left, right) and y (up, down).
const MOVE_KEYS_X := [[KEY_A, KEY_LEFT], [KEY_D, KEY_RIGHT]]
const MOVE_KEYS_Y := [[KEY_W, KEY_UP], [KEY_S, KEY_DOWN]]

var _picker: WorldPicker = null
var _rig: CameraRig = null
var _session: Session = null
var _clicks: WorldClickController = null

# The one finger being followed for a tap (its touch index, or -1).
var _touch_index := -1
# The two-finger pinch (zoom) and the user zoom it started from.
var _pinch := PinchTracker.new()
var _pinch_zoom_at_start := 1.0


func setup(picker: WorldPicker, rig: CameraRig, session: Session) -> void:
	_picker = picker
	_rig = rig
	_session = session
	_clicks = WorldClickController.new(session.state, session.commands, session.targeting, session.hotbar_controller)


# WASD / arrows steer in the joystick scheme. They are polled rather than event-driven so a key released while the chat box had
# the focus can never leave the character walking, and ignored while a text field is being typed in.
func _process(_delta: float) -> void:
	if _rig == null or _session == null or not _session.state.is_in_game():
		return
	if _session.stick != null:
		_poll_move_keys(_is_typing())
		_session.stick.tick(Clock.now_ms(), _rig.camera.global_basis)


func _is_typing() -> bool:
	var focus := get_viewport().gui_get_focus_owner()
	return focus is LineEdit or focus is TextEdit


func _poll_move_keys(typing: bool) -> void:
	var x := 0
	var y := 0
	if _session.state.controls.is_joystick() and not typing:
		x = MoveInput.keys_axis(_any_key_down(MOVE_KEYS_X[0]), _any_key_down(MOVE_KEYS_X[1]))
		y = MoveInput.keys_axis(_any_key_down(MOVE_KEYS_Y[0]), _any_key_down(MOVE_KEYS_Y[1]))
	_session.move_input.set_keys(x, y)


func _any_key_down(keys: Array) -> bool:
	for key in keys:
		if Input.is_physical_key_pressed(key):
			return true
	return false


func _unhandled_input(event: InputEvent) -> void:
	if _session == null or not _session.state.is_in_game():
		return

	var joystick := _session.state.controls.is_joystick()
	if joystick and PointerInput.is_emulated_mouse(event):
		return   # the same finger arrives as a real touch event too, and that one is handled below
	if event is InputEventScreenTouch:
		if joystick:
			_on_touch(event)
		return
	if event is InputEventScreenDrag:
		if joystick:
			_on_touch_drag(event)
		return

	if event is InputEventMouseMotion:
		# The aim reticle follows the cursor on every pixel of movement (a no-op unless a ground skill is armed). A
		# cursor over the sky has no ground point and leaves the reticle where it was.
		var ground: Variant = _picker.ground_at(event.position)
		if ground != null:
			_session.hotbar_controller.update_aim(ground)
	elif event is InputEventMouseButton and event.pressed:
		if _on_zoom_button(event):
			get_viewport().set_input_as_handled()
			return
		if event.button_index == MOUSE_BUTTON_LEFT or event.button_index == MOUSE_BUTTON_RIGHT:
			# Clicking the world takes the keyboard back from the chat box so the hotbar keys work again.
			get_viewport().gui_release_focus()
			var pick := _picker.pick(event.position)
			_clicks.handle_click_on(event.button_index, pick.hit(), pick.ground, event.ctrl_pressed or event.shift_pressed)
			get_viewport().set_input_as_handled()
	elif event is InputEventKey and event.pressed and not event.echo:
		_on_key(event)


# The mouse wheel zooms the camera (up = closer, about the screen centre = the followed character; a smooth wheel's `factor` scales the step) and a
# middle click puts the zoom back to the look's own. True when the event was one of those. A Control that scrolls (a list in a window) accepts the wheel itself and the engine never
# delivers it here, but a plain panel does NOT swallow a wheel turn the way it swallows a click, so the wheel is also dropped while any Control is
# under the cursor (a window, the hotbar, the chat, a modal's backdrop); the HUD roots let the mouse through, so the open world has none.
func _on_zoom_button(event: InputEventMouseButton) -> bool:
	if _rig == null:
		return false
	var wheel := event.button_index == MOUSE_BUTTON_WHEEL_UP or event.button_index == MOUSE_BUTTON_WHEEL_DOWN
	if wheel and get_viewport().gui_get_hovered_control() != null:
		return false
	match event.button_index:
		MOUSE_BUTTON_WHEEL_UP:
			_rig.zoom_by_steps(event.factor if event.factor > 0.0 else 1.0)
			return true
		MOUSE_BUTTON_WHEEL_DOWN:
			_rig.zoom_by_steps(-(event.factor if event.factor > 0.0 else 1.0))
			return true
		MOUSE_BUTTON_MIDDLE:
			_rig.reset_zoom()
			return true
	return false


# A finger on the world. The tap fires on release, where the finger lifts; the aim reticle of an armed ground skill follows the finger
# meanwhile, since a touch has no hovering cursor.
func _on_touch(event: InputEventScreenTouch) -> void:
	if _pinch_event(event):
		return
	if event.pressed:
		_touch_index = event.index
		_aim_at(event.position)
		return
	if event.index != _touch_index:
		return
	_touch_index = -1
	get_viewport().gui_release_focus()
	var pick := _picker.pick(event.position)
	_clicks.handle_tap_on(pick.hit(), pick.ground, false)
	get_viewport().set_input_as_handled()


# The two-finger pinch. Only the fingers that reached the world
# are seen here: a finger that went down on the stick or any HUD control was consumed by the GUI, so a pinch needs two fingers on the open world and
# one held on the stick never starts or joins one (a THIRD finger on the world can pinch while the stick is held). Returns true when the event belongs
# to the pinch gesture and must not be read as a tap: the second finger landing cancels the first one's pending tap, a third finger and
# the finger left after a pinch are ignored until they lift, and the zoom follows the finger distance (PinchTracker) about the screen centre.
func _pinch_event(event: InputEvent) -> bool:
	if event is InputEventScreenTouch:
		var touch := event as InputEventScreenTouch
		if touch.pressed:
			if _pinch.press(touch.index, touch.position):
				_touch_index = -1   # the first finger's tap is off
				_pinch_zoom_at_start = _rig.user_zoom
			return _pinch.is_ignored(touch.index)
		return _pinch.release(touch.index)
	var drag := event as InputEventScreenDrag
	if _pinch.drag(drag.index, drag.position) and _pinch.is_pinching():
		_rig.set_user_zoom(_pinch_zoom_at_start * _pinch.scale(), true)
	return _pinch.is_ignored(drag.index)


func _on_touch_drag(event: InputEventScreenDrag) -> void:
	if _pinch_event(event):
		return
	if event.index != _touch_index:
		return
	_aim_at(event.position)   # the finger stays a tap wherever it goes, and fires where it lifts


func _aim_at(screen: Vector2) -> void:
	var ground: Variant = _picker.ground_at(screen)
	if ground != null:
		_session.hotbar_controller.update_aim(ground)


# Hotbar keybinds (1-9, 0), Q (use the first usable bag item) and Escape-to-cancel-aim. Ignored on key-repeat (holding a key shouldn't re-fire a cast
# every tick); a focused text field never gets here (LineEdit consumes its own keys).
func _on_key(event: InputEventKey) -> void:
	var hotbar := _session.hotbar_controller
	if event.keycode == KEY_HOME:
		_rig.reset_zoom()
		get_viewport().set_input_as_handled()
		return
	if event.keycode == KEY_ESCAPE:
		if hotbar.is_aiming():
			hotbar.cancel_aim()
			get_viewport().set_input_as_handled()
		return
	if event.keycode == KEY_Q:
		# Quick use: the first usable bag stack (a potion). Not on the phone layout, which has no keyboard to speak of.
		if not Config.phone_layout and _session.item_use != null:
			_session.item_use.use_first_usable()
			get_viewport().set_input_as_handled()
		return
	var template_id := hotbar.template_for_key(event.keycode)
	if template_id != 0:
		hotbar.activate_slot(template_id, event.ctrl_pressed or event.shift_pressed)
		get_viewport().set_input_as_handled()
