class_name ModalManager
extends Control
## Shared exclusivity + dimming backdrop for the large centered windows (inventory / shop / quest dialogue /
## quest log / gossip): only one is ever open, opening one dims the screen behind a single scrim, and a click
## outside (on the scrim) or Escape closes it. Port of ModalGroup.js.
##
## Put the Backdrop first and every ModalWindow after it as children; windows register themselves on _ready.

## The first window opened (true) or the last one closed (false). Switching from one window to another stays true. The HUD
## uses it to let go of a held stick when a window takes the screen.
signal open_changed(any_open: bool)

var _windows: Array[ModalWindow] = []
var _any_open := false

@onready var _backdrop: Control = %Backdrop


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	_backdrop.hide()
	_backdrop.gui_input.connect(_on_backdrop_input)
	for child in get_children():
		if child is ModalWindow:
			register(child)


func register(window: ModalWindow) -> void:
	_windows.append(window)
	window.opened.connect(_on_opened.bind(window))
	window.closed.connect(_sync_backdrop)


func close_all() -> void:
	for w in _windows:
		w.close_window()


func is_any_open() -> bool:
	for w in _windows:
		if w.is_open():
			return true
	return false


func _on_opened(window: ModalWindow) -> void:
	for w in _windows:
		if w != window and w.is_open():
			w.close_window()
	_backdrop.show()
	_emit_open_changed()


func _sync_backdrop() -> void:
	_backdrop.visible = is_any_open()
	_emit_open_changed()


func _emit_open_changed() -> void:
	var now_open := is_any_open()
	if now_open != _any_open:
		_any_open = now_open
		open_changed.emit(now_open)


# Click outside any window: the scrim sits behind them and swallows the click (so it never reaches the world).
func _on_backdrop_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed:
		close_all()
		accept_event()


func _unhandled_key_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_ESCAPE and is_any_open():
		close_all()
		get_viewport().set_input_as_handled()
