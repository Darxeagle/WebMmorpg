class_name InventoryModal
extends ModalWindow
## Inventory window: character level + equipment bonuses and the two-slot paper doll on the left, the bag grid on the
## right, and a detail bar for the selected stack. Only unequipped stacks appear in the grid (equipped gear is on the
## doll already). Server-authoritative: it only ever displays the Inventory packet and emits intents.

signal equip_requested(object_id: int)
signal unequip_requested(slot: String)
## Use one unit of this bag item (the Use button, or a double click on its cell).
signal use_requested(object_id: int)

const CELL_SCENE := preload("res://ui/components/item_cell.tscn")
const SLOTS := ["Weapon", "Armor"]

var _inventory: InventoryModel = null
var _selected_id: int = Wire.NO_ID

@onready var _level_num: Label = %LevelNum
@onready var _stats: VBoxContainer = %Stats
@onready var _weapon_slot: EquipSlot = %WeaponSlot
@onready var _armor_slot: EquipSlot = %ArmorSlot
@onready var _grid: HFlowContainer = %Grid
@onready var _detail: PanelContainer = %DetailBar
@onready var _detail_icon: Label = %DetailIcon
@onready var _detail_name: Label = %DetailName
@onready var _equip_button: Button = %EquipButton
@onready var _use_button: Button = %UseButton
@onready var _detail_bottom: HBoxContainer = %DetailBottom
@onready var _detail_desc: Label = %DetailDesc
@onready var _detail_price: Label = %DetailPrice


func _ready() -> void:
	super._ready()
	for child in _grid.get_children():   # editor placeholders
		child.queue_free()
	_weapon_slot.unequip_pressed.connect(func(slot: String): unequip_requested.emit(slot))
	_armor_slot.unequip_pressed.connect(func(slot: String): unequip_requested.emit(slot))
	_equip_button.pressed.connect(func():
		if _selected_id != Wire.NO_ID:
			equip_requested.emit(_selected_id))
	_use_button.pressed.connect(func():
		if _selected_id != Wire.NO_ID:
			use_requested.emit(_selected_id))


func bind(state: GameState) -> void:
	_inventory = state.inventory
	_inventory.changed.connect(_render)
	state.self_player_changed.connect(_on_self_player_changed)
	state.reset_done.connect(func():
		_selected_id = Wire.NO_ID
		close_window())
	if state.self_player != null:
		_on_self_player_changed(state.self_player)
	_render()


func _on_self_player_changed(player: PlayerModel) -> void:
	player.changed.connect(func(): _level_num.text = str(player.level))
	_level_num.text = str(player.level)


func _render() -> void:
	# Drop the selection if that stack got equipped / sold / consumed out from under it.
	if _selected_id != Wire.NO_ID and _find_bag_item(_selected_id).is_empty():
		_selected_id = Wire.NO_ID
	_render_stats()
	_weapon_slot.setup("Weapon", _inventory.equipped_in_slot("Weapon"))
	_armor_slot.setup("Armor", _inventory.equipped_in_slot("Armor"))
	_render_grid()
	_render_detail()


func _render_stats() -> void:
	for child in _stats.get_children():
		_stats.remove_child(child)
		child.queue_free()
	var lines := StatsFormat.format_stats(_inventory.stats)
	if lines.is_empty():
		lines = ["No equipment bonuses"]
	for line in lines:
		_stats.add_child(StatLine.make(line))


func _render_grid() -> void:
	for child in _grid.get_children():
		_grid.remove_child(child)
		child.queue_free()
	var bag := _inventory.bag_items()
	if bag.is_empty():
		_grid.add_child(NoteLabel.make("Empty"))
		return
	for item in bag:
		var cell: ItemCell = CELL_SCENE.instantiate()
		_grid.add_child(cell)
		cell.setup(item)
		cell.set_pressed_no_signal(Wire.id(item.get("objectId", 0)) == _selected_id)
		var id := Wire.id(item.get("objectId", 0))
		cell.pressed.connect(func(): _on_cell_pressed(id))
		cell.double_clicked.connect(_on_cell_double_clicked)


func _on_cell_pressed(object_id: int) -> void:
	_selected_id = Wire.NO_ID if _selected_id == object_id else object_id
	for cell in _grid.get_children():
		if cell is ItemCell:
			cell.set_pressed_no_signal(cell.object_id == _selected_id)
	_render_detail()


# A double click is the quick use: it selects the stack (the first click already did) and asks to use it when it can be used. The
# cooldown is not checked here: the server's "cooldown" answer is the feedback.
func _on_cell_double_clicked(object_id: int) -> void:
	if _selected_id != object_id:
		_on_cell_pressed(object_id)
	if _inventory.is_usable(_find_bag_item(object_id)):
		use_requested.emit(object_id)


func _process(_delta: float) -> void:
	if _inventory != null and _use_button.is_visible_in_tree():
		_refresh_use_button(_find_bag_item(_selected_id))


## The Use button follows its item's cooldown group: disabled with the seconds left while it cools down (display only).
func _refresh_use_button(item: Dictionary) -> void:
	var remaining := _inventory.cooldown_remaining_ms(item, Clock.server_now_ms())
	_use_button.disabled = remaining > 0.0
	_use_button.text = ItemUseText.button_text(remaining)


func _find_bag_item(object_id: int) -> Dictionary:
	for item in _inventory.bag_items():
		if Wire.id(item.get("objectId", 0)) == object_id:
			return item
	return {}


func _render_detail() -> void:
	var item := _find_bag_item(_selected_id) if _selected_id != Wire.NO_ID else {}
	_detail.visible = not item.is_empty()
	if item.is_empty():
		_use_button.visible = false
		return
	_detail_icon.text = ItemIcons.icon(item)
	var stack_count := int(item.get("count", 1))
	_detail_name.text = "%s x%d" % [item.get("name", ""), stack_count] \
			if bool(item.get("stackable", false)) and stack_count > 1 else String(item.get("name", ""))
	_equip_button.visible = String(item.get("equipSlot", "") if item.get("equipSlot") != null else "") != ""
	_use_button.visible = _inventory.is_usable(item)
	if _use_button.visible:
		_refresh_use_button(item)

	# Stats (if it's equipment) and/or the lore text on the left, sell price on the right: only shown at all when
	# there is something to show, so plain junk items don't leave a dangling empty row.
	var parts: Array = StatsFormat.format_stats(item.get("itemStats"))
	var description := Wire.text(item, "description")
	if description != "":
		parts.append(description)
	var price := float(item.get("price", 0))
	_detail_desc.text = " — ".join(parts)
	_detail_price.text = "%s gold" % Fmt.num(price) if price > 0.0 else ""
	_detail_price.visible = price > 0.0
	_detail_bottom.visible = not parts.is_empty() or price > 0.0
