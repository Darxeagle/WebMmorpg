class_name CharacterSlot
extends Button
## A character-select card (avatar, name, level) or the dashed "+ Create" card. A toggle button: pressed == selected.

var character_id: int = -1
var is_empty_slot := false

@onready var _filled: VBoxContainer = %Filled
@onready var _empty: VBoxContainer = %Empty
@onready var _name: Label = %Name
@onready var _level: Label = %Level


## c = a CharacterList entry ({ id, name, level }).
func setup_character(c: Dictionary) -> void:
	if not is_node_ready():
		await ready
	is_empty_slot = false
	character_id = int(c.get("id", -1))
	theme_type_variation = &"CharSlotButton"
	_filled.show()
	_empty.hide()
	_name.text = String(c.get("name", ""))
	_level.text = "lvl %s" % Fmt.num(c.get("level", 1))


func setup_empty() -> void:
	if not is_node_ready():
		await ready
	is_empty_slot = true
	character_id = -1
	toggle_mode = false
	theme_type_variation = &"CharSlotEmptyButton"
	_filled.hide()
	_empty.show()
