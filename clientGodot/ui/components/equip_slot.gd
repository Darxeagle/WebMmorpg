class_name EquipSlot
extends VBoxContainer
## One paper-doll slot (Weapon / Armor): big icon box, item name, Unequip button. An equipped item isn't in the bag
## grid, so hover is the only way to inspect its stats/description without unequipping it: this slot owns that tooltip.

signal unequip_pressed(slot: String)

var slot_name: String = ""
var _tooltip_content: Dictionary = {}

@onready var _icon_box: PanelContainer = %IconBox
@onready var _icon: Label = %Icon
@onready var _name: Label = %Name
@onready var _unequip: Button = %Unequip

const EMPTY_ICONS := {"Weapon": "⚔️", "Armor": "🛡️"}


func _ready() -> void:
	_unequip.pressed.connect(func(): unequip_pressed.emit(slot_name))


## `item` is {} for an empty slot.
func setup(p_slot_name: String, item: Dictionary) -> void:
	if not is_node_ready():
		await ready
	slot_name = p_slot_name
	var equipped := not item.is_empty()
	_icon.text = ItemIcons.icon(item) if equipped else String(EMPTY_ICONS.get(slot_name, "📦"))
	_name.text = String(item.get("name", "")) if equipped else slot_name
	_name.theme_type_variation = &"ItemName" if equipped else &"DimLabel"
	_icon_box.theme_type_variation = &"EquipSlotIcon" if equipped else &"EquipSlotIconEmpty"
	_icon.modulate.a = 1.0 if equipped else 0.45
	_unequip.visible = equipped
	_tooltip_content = ItemTooltipText.build(item) if equipped else {}
	tooltip_text = _name.text if equipped else ""


func _make_custom_tooltip(_for_text: String) -> Object:
	return TooltipBox.make(_tooltip_content) if not _tooltip_content.is_empty() else null
