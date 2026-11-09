class_name PinchTracker
extends RefCounted
## The two-finger pinch of the world (touch zoom), as pure maths: it is fed the touch presses, drags and releases that
## reached the world (index + position, WorldInput's `_unhandled_input`: a finger that went down on a HUD control never gets here) and answers
## "is this finger part of a pinch (or to be ignored)" and "by what factor has the pinch scaled".
##
## The rules:
##   - the first finger down is tracked alone (state ONE): it is an ordinary tap / swipe and the caller handles it as before;
##   - the second finger down starts the PINCH (state PINCHING): both fingers are now the gesture's, the caller cancels the pending tap;
##   - a third finger (or any finger that lands while two are down) is IGNORED until it lifts: it never taps, swipes or zooms;
##   - lifting either finger ends the pinch; the finger still down is IGNORED until it lifts too, so a pinch never ends in a tap or a swipe;
##   - the pinch scale is 1 until the fingers have moved apart / together by more than JITTER_PX (a steady two-finger hold does not zoom), then
##     current finger distance / distance at the start, continuously.
## Indices are the engine's touch indices (InputEventScreenTouch.index).

enum State { IDLE, ONE, PINCHING }

## Change of the finger distance (px) below which the pinch has not started to zoom yet.
const JITTER_PX := 12.0

var _fingers := {}   # tracked touch index -> position (at most two)
var _ignored := {}   # touch index -> true: down, and none of the gesture's business
var _start_distance := 0.0
var _engaged := false
var _scale := 1.0


func state() -> int:
	if _fingers.size() >= 2:
		return State.PINCHING
	return State.ONE if _fingers.size() == 1 else State.IDLE


func is_pinching() -> bool:
	return _fingers.size() >= 2


## True for a finger the caller must not treat as a tap or a swipe: part of the pinch, a third finger, or the one left over after a pinch.
func is_ignored(index: int) -> bool:
	return _ignored.has(index) or (is_pinching() and _fingers.has(index))


## The pinch's factor on the zoom it started with: 1 until the fingers moved more than JITTER_PX, then distance / start distance.
func scale() -> float:
	return _scale


## A finger went down at `position`. Returns true when this press started the pinch (the second finger).
func press(index: int, position: Vector2) -> bool:
	if _fingers.has(index) or _ignored.has(index):
		return false   # a repeated press of a finger already known
	if _fingers.size() >= 2:
		_ignored[index] = true
		return false
	_fingers[index] = position
	if _fingers.size() == 2:
		_start_distance = _distance()
		_engaged = false
		_scale = 1.0
		return true
	return false


## A finger moved to `position`. Returns true while it is one of the two fingers of a pinch (the scale may have changed).
func drag(index: int, position: Vector2) -> bool:
	if not _fingers.has(index):
		return false
	_fingers[index] = position
	if not is_pinching():
		return false
	var distance := _distance()
	if not _engaged and absf(distance - _start_distance) > JITTER_PX:
		_engaged = true
	if _engaged:
		_scale = distance / maxf(_start_distance, 1.0)
	return true


## A finger lifted. Returns true when the caller must not treat the lift as a tap (the finger was in a pinch or ignored).
func release(index: int) -> bool:
	if _ignored.has(index):
		_ignored.erase(index)
		return true
	if not _fingers.has(index):
		return false
	var was_pinching := is_pinching()
	_fingers.erase(index)
	if was_pinching:
		for left in _fingers:   # the other finger of the pair stays down: it is nobody's tap
			_ignored[left] = true
		_fingers.clear()
		_scale = 1.0
		_engaged = false
	return was_pinching


## Forgets every finger (the world was hidden, the app lost focus, the look changed).
func reset() -> void:
	_fingers.clear()
	_ignored.clear()
	_scale = 1.0
	_engaged = false


func _distance() -> float:
	var points: Array = _fingers.values()
	return (points[0] as Vector2).distance_to(points[1] as Vector2)
