class_name ControlsPanelView
extends HBoxContainer
## The two auto-mode buttons ("Auto-attack", "Auto-battle"), bottom-right above the guest nag. They are a radio over
## ControlSettings.auto_mode (pressing the lit one switches it off) and mirror the model, so the Settings window, a stored
## preference or the server (a login that attached to a character left fighting) moves them too. Which of them show is
## ControlSettings.shows_mode: both in the joystick scheme; in the mouse scheme only Auto-battle, and only while it runs
## (so a mouse client that attaches to a running one can see it and stop it). The row hides when neither shows.
##
## Only the buttons catch the pointer (the row itself ignores it). A press is read through PointerInput.claim_press, not
## through the Button's own mouse handling: the finger that holds the stick is the first one down, so a second finger on
## one of these buttons produces no emulated mouse click at all, only a touch event.

var _controls: ControlSettings = null
## ControlSettings.AutoMode -> its button.
var _buttons := {}


## The buttons' names come from ControlSettings.MODES (the text in the scene is only what the editor shows).
func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	_buttons = {
		ControlSettings.AutoMode.ATTACK: %AttackButton as Button,
		ControlSettings.AutoMode.BATTLE: %BattleButton as Button,
	}
	for mode in _buttons:
		var button: Button = _buttons[mode]
		button.text = ControlSettings.label_of(mode)
		button.gui_input.connect(_on_button_input.bind(mode, button))


func bind(controls: ControlSettings) -> void:
	_controls = controls
	controls.auto_mode_changed.connect(func(_mode: int): _sync())
	controls.scheme_changed.connect(func(_scheme: StringName): _sync())
	_sync()


func _on_button_input(event: InputEvent, mode: int, button: Button) -> void:
	if PointerInput.claim_press(button, event) and _controls != null:
		_controls.toggle_auto_mode(mode)


func _sync() -> void:
	var any_shown := false
	for mode in _buttons:
		var button: Button = _buttons[mode]
		button.visible = _controls.shows_mode(mode)
		button.set_pressed_no_signal(_controls.auto_mode == mode)
		any_shown = any_shown or button.visible
	visible = any_shown
