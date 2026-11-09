class_name AutopilotBadgeView
extends PanelContainer
## The status line just above the stick: what the auto mode is doing ("Auto-battle: fighting", "Auto-attack: paused
## (moving)", "Auto-battle stopped: died"), straight from AutopilotState.text(). Hidden when there is nothing to say. It
## needs no scheme check of its own: Auto-attack writes no status outside the joystick scheme, and Auto-battle's is shown
## in any scheme while it runs. Never catches the pointer.

var _state: GameState = null

@onready var _label: Label = %Text


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE


func bind(state: GameState) -> void:
	_state = state
	state.autopilot.status_changed.connect(func(_status: int, _reason: String): _render())
	_render()


func _render() -> void:
	var text := _state.autopilot.text()
	_label.text = text
	visible = text != ""
