class_name PointerInput
extends RefCounted
## The multi-touch shim: what a "press" is when the same finger can arrive as a real touch event AND as the mouse event
## the engine emulates from it (`emulate_mouse_from_touch`). Only the first finger is emulated as a mouse, so a handler
## that listens to mouse events alone goes deaf for the second finger; a handler that listens to both would fire twice
## for the first one. Code that wants "a pointer went down" asks here: real touches and real mouse buttons count, the
## emulated mouse events never do.


## True for a real left-mouse press or a touch press; false for a touch-emulated mouse press, a release, anything else.
static func is_primary_press(event: InputEvent) -> bool:
	if event is InputEventScreenTouch:
		return (event as InputEventScreenTouch).pressed
	if event is InputEventMouseButton:
		var mouse := event as InputEventMouseButton
		return mouse.pressed and mouse.button_index == MOUSE_BUTTON_LEFT and not is_emulated_mouse(event)
	return false


## For a Control's _gui_input / gui_input handler: true when `event` is a primary press (see is_primary_press), which it
## also accepts so it goes no further. The mouse twin of a touch is accepted too (and reported as no press) so the Control's
## own mouse handling (a Button's native click) cannot fire a second time for the same finger.
static func claim_press(control: Control, event: InputEvent) -> bool:
	if is_primary_press(event):
		control.accept_event()
		return true
	if is_emulated_mouse(event) and event is InputEventMouseButton:
		control.accept_event()
	return false


## True for a mouse event the engine synthesised from a touch (its device id is DEVICE_ID_EMULATION).
static func is_emulated_mouse(event: InputEvent) -> bool:
	return event is InputEventMouse and event.device == InputEvent.DEVICE_ID_EMULATION


## True for the notifications (Node._notification) that mean the app or its window stopped listening: a finger or key
## released meanwhile would never be seen, so whatever holds the stick must let go. Includes the app being paused (a phone
## switching apps), which on the web / mobile export is how the app goes away.
static func is_focus_loss(what: int) -> bool:
	return what == Node.NOTIFICATION_APPLICATION_FOCUS_OUT or what == Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT \
			or what == Node.NOTIFICATION_APPLICATION_PAUSED


## Which pointer an event belongs to, in StickGesture's id space: the touch index, MOUSE_POINTER for a real mouse
## event, NO_POINTER for anything that is not a pointer event (or is an emulated mouse event, which has no identity of
## its own: it is the first finger again).
static func pointer_id(event: InputEvent) -> int:
	if event is InputEventScreenTouch:
		return (event as InputEventScreenTouch).index
	if event is InputEventScreenDrag:
		return (event as InputEventScreenDrag).index
	if event is InputEventMouse and not is_emulated_mouse(event):
		return StickGesture.MOUSE_POINTER
	return StickGesture.NO_POINTER
