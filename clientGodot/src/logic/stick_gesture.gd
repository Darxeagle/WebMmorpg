class_name StickGesture
extends RefCounted
## The pointer state machine of an on-screen stick, without any node: ONE pointer owns the stick from press to
## release (a second finger is refused), every position is an offset from the stick's centre, and the output is the
## offset clamped to a ring of `max_radius` with the dead zone cut out and the rest rescaled to 0..1.
##
## Pointer ids are the touch index of an InputEventScreenTouch/Drag, or MOUSE_POINTER for the mouse (LMB drag); see
## PointerInput.pointer_id.

## The mouse's pointer id (touch indices start at 0).
const MOUSE_POINTER := -1
const NO_POINTER := -100

## Ring radius in px: an offset at or beyond it reads as full deflection.
var max_radius := 80.0
## Fraction of the radius that reads as "centred": inside it the output is zero.
var dead_zone := 0.15

var _pointer := NO_POINTER
var _offset := Vector2.ZERO


func _init(p_max_radius: float = 80.0, p_dead_zone: float = 0.15) -> void:
	max_radius = p_max_radius
	dead_zone = p_dead_zone


func is_active() -> bool:
	return _pointer != NO_POINTER


## The pointer that owns the stick, or NO_POINTER.
func owner() -> int:
	return _pointer


## A pointer went down at `offset` from the centre. False (and nothing changes) when another pointer already owns it.
func press(pointer_id: int, offset: Vector2) -> bool:
	if _pointer != NO_POINTER:
		return false
	_pointer = pointer_id
	_offset = offset
	return true


## The owner moved. False for any other pointer (its motion is none of our business).
func drag(pointer_id: int, offset: Vector2) -> bool:
	if pointer_id != _pointer:
		return false
	_offset = offset
	return true


## The owner let go. False for a pointer that does not own the stick: it must not end someone else's gesture.
func release(pointer_id: int) -> bool:
	if pointer_id != _pointer:
		return false
	cancel()
	return true


## Drops the gesture whoever owns it (the widget hid, a window opened, the app lost focus).
func cancel() -> void:
	_pointer = NO_POINTER
	_offset = Vector2.ZERO


## The thumb's offset from the centre, clamped to the ring: where the knob is drawn.
func knob_offset() -> Vector2:
	return _offset.limit_length(max_radius) if max_radius > 0.0 else Vector2.ZERO


## The stick's output in screen space (+y down), length 0..1: zero inside the dead zone, then (len - dz) / (1 - dz).
func value() -> Vector2:
	if _pointer == NO_POINTER or max_radius <= 0.0:
		return Vector2.ZERO
	var unit := _offset / max_radius
	var length := minf(unit.length(), 1.0)
	if length <= dead_zone:
		return Vector2.ZERO
	return unit.normalized() * ((length - dead_zone) / (1.0 - dead_zone))
