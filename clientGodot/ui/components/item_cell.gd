class_name ItemCell
extends Button
## One bag slot: item icon, name along the top, stack count badge bottom-right. A toggle button, so "pressed" IS
## "selected" and the hover/selected looks come straight from the ItemCellButton theme variation.

## The left button was pressed twice quickly on this cell. The second press is swallowed (no toggle), so a double click leaves the
## selection as the first click made it.
signal double_clicked(object_id: int)

@onready var _name: Label = %Name
@onready var _icon: Label = %Icon
@onready var _count_badge: PanelContainer = %CountBadge
@onready var _count: Label = %Count

var object_id: int = -1


func _ready() -> void:
	gui_input.connect(_on_gui_input)


# The signal runs before the button's own handling, so accepting the second press here keeps it from toggling the selection off again.
func _on_gui_input(event: InputEvent) -> void:
	if event is InputEventMouseButton and event.pressed and event.double_click and event.button_index == MOUSE_BUTTON_LEFT:
		accept_event()
		double_clicked.emit(object_id)


## item = an InventoryModel item ({ objectId, name, templateId, equipSlot, stackable, count ... }).
func setup(item: Dictionary) -> void:
	if not is_node_ready():
		await ready
	object_id = int(item.get("objectId", -1))
	_name.text = String(item.get("name", ""))
	_icon.text = ItemIcons.icon(item)
	var show_count := bool(item.get("stackable", false)) and int(item.get("count", 1)) > 1
	_count_badge.visible = show_count
	if show_count:
		_count.text = str(int(item["count"]))
	tooltip_text = _name.text
