class_name ButtonFx
extends Node
## Hover / press motion for the button this node is a child of: a slight grow on hover, a slight squeeze while held.
## The look of every state (colors, borders) stays in the theme; this only moves the button, so it can be dropped under
## ANY BaseButton (the button prefabs carry one; slots like the hotbar cell or the item cell add their own).
##
## Only `scale` is animated, around the button's center - nothing else on the button is touched, so scripts are free to
## use `modulate` / `disabled` / text as they like. Disabled buttons do not move.

## Scale while the mouse is over the button.
@export var hover_scale: float = 1.04
## Scale while the button is held down.
@export var press_scale: float = 0.96
## Seconds to ease between states (0 = jump straight to the new scale).
@export var duration: float = 0.09

var _button: BaseButton = null
var _hovered := false
var _pressed := false
var _tween: Tween = null


func _ready() -> void:
	_button = get_parent() as BaseButton
	if _button == null:
		push_warning("ButtonFx must be a child of a button (%s)" % get_path())
		return
	_button.resized.connect(_update_pivot)
	_button.mouse_entered.connect(func(): _set_state(true, _pressed))
	_button.mouse_exited.connect(func(): _set_state(false, false))
	_button.button_down.connect(func(): _set_state(_hovered, true))
	_button.button_up.connect(func(): _set_state(_hovered, false))
	_button.visibility_changed.connect(func():
		if not _button.is_visible_in_tree():
			_set_state(false, false, true))
	_update_pivot()


## The scale the button is heading to right now (1.0 when idle or disabled).
func target_scale() -> float:
	if _button == null or _button.disabled:
		return 1.0
	if _pressed:
		return press_scale
	if _hovered:
		return hover_scale
	return 1.0


func _set_state(hovered: bool, pressed: bool, immediate: bool = false) -> void:
	_hovered = hovered
	_pressed = pressed
	var target := Vector2.ONE * target_scale()
	if _tween != null:
		_tween.kill()
		_tween = null
	if immediate or duration <= 0.0 or not _button.is_inside_tree():
		_button.scale = target
		return
	_tween = _button.create_tween()
	_tween.tween_property(_button, "scale", target, duration).set_trans(Tween.TRANS_QUAD).set_ease(Tween.EASE_OUT)


func _update_pivot() -> void:
	_button.pivot_offset = _button.size / 2.0
