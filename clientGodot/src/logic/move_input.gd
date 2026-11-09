class_name MoveInput
extends RefCounted
## Merges every direction source of the joystick scheme into the one screen-space vector StickMoveController reads: the
## on-screen stick (`set_pad`) and WASD / arrow keys (`set_keys`). The pad wins whenever it is deflected, so a thumb on
## the glass is never fought by a stuck key. Screen space: +x right, +y DOWN, length 0..1.

## The effective vector changed (not emitted for a set that leaves it as it was, e.g. keys while the pad is held).
signal changed(vector: Vector2)

var _pad := Vector2.ZERO
var _keys := Vector2.ZERO
var _last := Vector2.ZERO


## -1 / 0 / +1 from two opposing keys: both held cancel out.
static func keys_axis(negative_pressed: bool, positive_pressed: bool) -> int:
	return int(positive_pressed) - int(negative_pressed)


func set_pad(v: Vector2) -> void:
	_pad = v.limit_length(1.0)
	_emit_if_changed()


## `x` / `y` are the key axes (keys_axis): screen right / down positive. A diagonal is normalised so it is not faster
## than a straight line.
func set_keys(x: float, y: float) -> void:
	_keys = Vector2(signf(x), signf(y)).normalized()
	_emit_if_changed()


func vector() -> Vector2:
	return _pad if _pad.length_squared() > 0.0 else _keys


func is_active() -> bool:
	return vector().length_squared() > 0.0


## Forgets every source (scheme switch, map change, focus loss, a closed session).
func clear() -> void:
	_pad = Vector2.ZERO
	_keys = Vector2.ZERO
	_emit_if_changed()


func _emit_if_changed() -> void:
	var v := vector()
	if not v.is_equal_approx(_last):
		_last = v
		changed.emit(v)
