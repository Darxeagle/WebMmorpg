class_name ListRow
extends PanelContainer
## One row of a window list: optional quest glyph, a name, and a small action button. Extra lines under the name (add_detail)
## are for rows that need more than one line, like a recipe's ingredients. Used by the shop (buy and sell
## lists) and the gossip menu, which were hand-built copies of this row in the web client.

signal action_pressed

@onready var _glyph: Label = %Glyph
@onready var _name: Label = %Name
@onready var _action: Button = %Action
@onready var _details: VBoxContainer = %Details


func _ready() -> void:
	_action.pressed.connect(func(): action_pressed.emit())


## `glyph` = QuestIndicatorGlyphs.lookup(...) result ({} for none). Safe to call before the row enters the tree.
func setup(text: String, action_text: String, action_disabled: bool = false, glyph: Dictionary = {}) -> void:
	if not is_node_ready():
		await ready
	_name.text = text
	_action.text = action_text
	_action.disabled = action_disabled
	_glyph.visible = not glyph.is_empty()
	if not glyph.is_empty():
		_glyph.text = String(glyph["glyph"])
		_glyph.theme_type_variation = &"GlyphGold" if glyph["tier"] == "gold" else &"GlyphGray"


## Adds a line (any Control, usually a StatLine) under the name. Safe to call before the row enters the tree.
func add_detail(line: Control) -> void:
	if not is_node_ready():
		await ready
	_details.add_child(line)
	_details.show()
