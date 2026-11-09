class_name ToggleStrip
extends HBoxContainer
## A row of toggle buttons that act as one radio choice (Settings' Mouse / Joystick, the journal's Открытия / Достижения): its
## children are the buttons (secondary_toggle_button.tscn instances), `chosen(index)` says which one the player pressed and the
## owner lights one with select(). Pressing the lit button again keeps it lit: a choice cannot be switched off.

## The player pressed the button at `index` (also when it was the lit one already).
signal chosen(index: int)

var _selected := 0


func _ready() -> void:
	var i := 0
	for child in get_children():
		if child is BaseButton:
			child.pressed.connect(_on_pressed.bind(i))
			i += 1
	_sync()


## Lights the button at `index` and darkens the rest, without emitting `chosen`.
func select(index: int) -> void:
	_selected = index
	_sync()


func selected() -> int:
	return _selected


func _on_pressed(index: int) -> void:
	select(index)   # re-lights a button that a click just toggled off
	chosen.emit(index)


func _sync() -> void:
	var i := 0
	for child in get_children():
		if child is BaseButton:
			(child as BaseButton).set_pressed_no_signal(i == _selected)
			i += 1
