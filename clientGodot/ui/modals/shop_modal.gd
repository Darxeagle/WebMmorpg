class_name ShopModal
extends ModalWindow
## Merchant window: stock for sale on the left, the player's own sellable stacks on the right. Re-renders the sell list
## whenever the inventory changes while open (a sale removes a stack), not just when first opened.

signal buy_requested(template_id: int)
signal sell_requested(object_id: int)

const ROW_SCENE := preload("res://ui/components/list_row.tscn")

var _shop: ShopModel = null
var _inventory: InventoryModel = null

@onready var _desc: Label = %Desc
@onready var _gold: Label = %Gold
@onready var _buy_list: VBoxContainer = %BuyList
@onready var _sell_list: VBoxContainer = %SellList


func _ready() -> void:
	super._ready()
	for list in [_buy_list, _sell_list]:   # editor placeholders
		for child in list.get_children():
			child.queue_free()


func bind(state: GameState) -> void:
	_shop = state.shop
	_inventory = state.inventory
	_shop.opened.connect(_on_opened)
	_shop.closed.connect(close_window)
	_inventory.changed.connect(func():
		if is_open():
			_render_sell_list())


func _on_opened() -> void:
	title = _shop.npc_name if _shop.npc_name != "" else "Merchant"
	_desc.text = _shop.npc_description
	_desc.visible = _shop.npc_description != ""
	_gold.text = "Your gold: %d" % _shop.gold
	_render_buy_list()
	_render_sell_list()
	open_window()


func _clear(list: VBoxContainer) -> void:
	for child in list.get_children():
		list.remove_child(child)
		child.queue_free()


func _note(list: VBoxContainer, text: String) -> void:
	list.add_child(NoteLabel.make(text))


func _render_buy_list() -> void:
	_clear(_buy_list)
	if _shop.items.is_empty():
		_note(_buy_list, "No items for sale")
		return
	for item in _shop.items:
		var row: ListRow = ROW_SCENE.instantiate()
		_buy_list.add_child(row)
		var price := float(item.get("price", 0))
		row.setup("%s %s — %s gold" % [ItemIcons.icon(item), item.get("name", ""), Fmt.num(price)], "Buy", float(_shop.gold) < price)
		var template_id := int(item.get("templateId", 0))
		row.action_pressed.connect(func(): buy_requested.emit(template_id))


## Only unequipped, merchant-sellable (price > 0) stacks can be sold: mirrors MerchantController.TrySell's own checks
## server-side, so a button here never surprises the player with a rejected sale.
func _render_sell_list() -> void:
	_clear(_sell_list)
	var sellable := _inventory.bag_items().filter(func(i): return float(i.get("price", 0)) > 0.0)
	if sellable.is_empty():
		_note(_sell_list, "Nothing to sell")
		return
	for item in sellable:
		var offer := maxi(1, floori(float(item["price"]) / 2.0))
		var count := int(item.get("count", 1))
		var label := "%s %s x%d — %d gold/ea" % [ItemIcons.icon(item), item.get("name", ""), count, offer] \
				if bool(item.get("stackable", false)) and count > 1 \
				else "%s %s — %d gold" % [ItemIcons.icon(item), item.get("name", ""), offer]
		var row: ListRow = ROW_SCENE.instantiate()
		_sell_list.add_child(row)
		row.setup(label, "Sell")
		var object_id := Wire.id(item.get("objectId", 0))
		row.action_pressed.connect(func(): sell_requested.emit(object_id))
