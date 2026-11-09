class_name LogCard
extends PanelContainer
## One journal entry (a discovery or an achievement), the QuestCard's plainer cousin: a name, a state on its right, an optional
## description and an optional extra line (the title an achievement grants). A card that is not earned yet is dimmed.

## How much of a not-yet-earned card shows through.
const DIM_ALPHA := 0.55

@onready var _title: Label = %Name
@onready var _state: Label = %State
@onready var _desc: Label = %Desc
@onready var _extra: Label = %Extra


## Safe to call before the card enters the tree.
func setup(title: String, state: String, description: String = "", extra: String = "", dimmed: bool = false) -> void:
	if not is_node_ready():
		await ready
	_title.text = title
	_state.text = state
	_desc.text = description
	_desc.visible = description != ""
	_extra.text = extra
	_extra.visible = extra != ""
	modulate.a = DIM_ALPHA if dimmed else 1.0
