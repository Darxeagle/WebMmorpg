extends TestCase
## Using an item from the UI: the inventory window's Use button (visibility, cooldown countdown, the packet it sends), the double click
## on a cell, and the quick-use controller. The Q key itself is in test_world_input. Packets go through the real router.

var _nodes: Array = []
var _session: Session = null
var _net: FakeNet = null
var _hud: GameHud = null
var _modal: InventoryModal = null

const POTION := {"objectId": 7, "templateId": 1, "name": "Health Potion", "stackable": true, "count": 3, "price": 25,
		"use": {"healHp": 50, "healPct": 0.0, "cooldownMs": 15000, "cooldownGroup": "potion"}}
const APPLE := {"objectId": 8, "templateId": 2, "name": "Apple", "stackable": true, "count": 2,
		"use": {"healHp": 15, "healPct": 0.0, "cooldownMs": 5000, "cooldownGroup": "food"}}
const SWORD := {"objectId": 9, "templateId": 5, "name": "Iron Sword", "equipSlot": "Weapon", "stackable": false, "count": 1, "use": null}


func before_each() -> void:
	_session = Session.new()
	root.add_child(_session)
	_nodes.append(_session)
	_net = FakeNet.new()
	_session.commands = GameCommands.new(_net)
	_session.item_use = ItemUseController.new(_session.state, _session.commands)
	_session.state.begin_session(1)
	_hud = (load("res://ui/hud/game_hud.tscn") as PackedScene).instantiate() as GameHud
	root.add_child(_hud)
	_nodes.append(_hud)
	_hud.bind(_session)
	_hud.set_active(true)
	_modal = _hud.inventory_modal


func after_each() -> void:
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame
	_net.free()


func _send(type: String, payload: Variant) -> void:
	_session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _bag(items: Array) -> void:
	_send("Inventory", {"items": items, "stats": {}})


func _use_button() -> Button:
	return _modal.get_node("%UseButton") as Button


func _cell(object_id: int) -> ItemCell:
	for child in (_modal.get_node("%Grid") as Container).get_children():
		if child is ItemCell and not child.is_queued_for_deletion() and child.object_id == object_id:
			return child
	return null


func _select(object_id: int) -> void:
	_cell(object_id).pressed.emit()


# --- the Use button -------------------------------------------------------------------------------------------------------------

func test_the_use_button_shows_only_for_a_usable_item() -> void:
	_bag([POTION, SWORD])
	_modal.open_window()
	_select(7)
	assert_true(_use_button().visible)
	assert_eq(_use_button().text, "Использовать")
	assert_false(_use_button().disabled)
	assert_false((_modal.get_node("%EquipButton") as Button).visible, "a potion has no equip slot")
	_select(9)   # the sword: equippable, not usable
	assert_false(_use_button().visible)
	assert_true((_modal.get_node("%EquipButton") as Button).visible)
	_select(9)   # deselect: the detail bar goes
	assert_false(_use_button().visible)


func test_the_use_button_sends_the_use_packet_for_the_selected_stack() -> void:
	_bag([APPLE, POTION])
	_modal.open_window()
	_select(7)
	_use_button().pressed.emit()
	assert_eq(_net.types(), ["UseItem"])
	assert_eq(_net.last()["payload"], {"objectId": 7})


func test_the_use_button_counts_the_cooldown_down_and_frees_itself() -> void:
	_bag([POTION, APPLE])
	_modal.open_window()
	_select(7)
	_send("ItemUsed", {"objectId": 7, "templateId": 1, "name": "Health Potion", "cooldownMs": 15000, "cooldownGroup": "potion"})
	_bag([POTION, APPLE])   # the resend that follows
	assert_true(_use_button().disabled, "cooling down")
	assert_true(_use_button().text.begins_with("Использовать ("), _use_button().text)
	assert_true(_use_button().text.ends_with(" с)"))
	# Time passes (the group's start moves back): the per-frame refresh frees the button.
	_session.state.inventory.item_cooldowns["potion"]["start"] = Clock.server_now_ms() - 16000.0
	_modal._process(0.016)
	assert_false(_use_button().disabled)
	assert_eq(_use_button().text, "Использовать")
	# Another group is not blocked.
	_session.state.inventory.item_cooldowns["potion"]["start"] = Clock.server_now_ms()
	_select(8)
	assert_false(_use_button().disabled, "the apple is food, not potion")


func test_a_stack_used_up_by_the_inventory_resend_drops_the_selection() -> void:
	_bag([POTION])
	_modal.open_window()
	_select(7)
	assert_true(_use_button().visible)
	_bag([])   # the last unit went
	assert_false(_use_button().visible)
	assert_false((_modal.get_node("%DetailBar") as Control).visible)


# --- the double click ------------------------------------------------------------------------------------------------------------

func _double_click(cell: ItemCell) -> void:
	var e := InputEventMouseButton.new()
	e.button_index = MOUSE_BUTTON_LEFT
	e.pressed = true
	e.double_click = true
	cell.gui_input.emit(e)


func test_a_double_click_on_a_usable_cell_uses_it_and_selects_it() -> void:
	_bag([POTION, SWORD])
	_modal.open_window()
	_double_click(_cell(7))
	assert_eq(_net.types(), ["UseItem"])
	assert_eq(_net.last()["payload"], {"objectId": 7})
	assert_true(_use_button().visible, "the stack is selected")


func test_a_double_click_after_the_first_click_does_not_deselect_and_a_plain_item_sends_nothing() -> void:
	_bag([POTION, SWORD])
	_modal.open_window()
	_select(7)
	_double_click(_cell(7))
	assert_true(_use_button().visible, "still selected")
	_net.sent.clear()
	_double_click(_cell(9))
	assert_true(_net.sent.is_empty(), "an item with no use effect: nothing to send")


func test_the_swallowed_second_press_of_a_double_click_does_not_toggle_the_cell() -> void:
	# Real events through a viewport: the second press arrives with double_click set; the cell eats it, so the button never toggles back off.
	var viewport := SubViewport.new()
	viewport.size = Vector2i(300, 300)
	root.add_child(viewport)
	_nodes.append(viewport)
	var cell: ItemCell = load("res://ui/components/item_cell.tscn").instantiate()
	viewport.add_child(cell)
	cell.setup(POTION)
	await root.get_tree().process_frame
	var presses := [0]
	var doubles := []
	cell.pressed.connect(func(): presses[0] += 1)
	cell.double_clicked.connect(func(id): doubles.append(id))
	var at := cell.position + cell.size / 2.0
	_push_click(viewport, at, false)
	assert_eq([presses[0], cell.button_pressed], [1, true], "the first click selects")
	_push_click(viewport, at, true)
	assert_eq(doubles, [7])
	assert_eq([presses[0], cell.button_pressed], [1, true], "the double click leaves the selection as it was")


func _push_click(viewport: Viewport, at: Vector2, double: bool) -> void:
	var move := InputEventMouseMotion.new()
	move.position = at
	viewport.push_input(move, true)
	var down := InputEventMouseButton.new()
	down.button_index = MOUSE_BUTTON_LEFT
	down.pressed = true
	down.double_click = double
	down.position = at
	viewport.push_input(down, true)
	var up := InputEventMouseButton.new()
	up.button_index = MOUSE_BUTTON_LEFT
	up.pressed = false
	up.position = at
	viewport.push_input(up, true)


# --- the quick-use controller --------------------------------------------------------------------------------------------------------

func test_use_first_usable_sends_the_first_usable_stack() -> void:
	_bag([SWORD, APPLE, POTION])
	assert_true(_session.item_use.use_first_usable())
	assert_eq(_net.last()["payload"], {"objectId": 8})


func test_use_first_usable_moves_on_while_the_first_group_cools_down() -> void:
	_bag([APPLE, POTION])
	_send("ItemUsed", {"objectId": 8, "templateId": 2, "name": "Apple", "cooldownMs": 5000, "cooldownGroup": "food"})
	_session.item_use.use_first_usable()
	assert_eq(_net.last()["payload"], {"objectId": 7}, "the potion, the apple's group is cooling down")


func test_use_first_usable_with_nothing_usable_flashes_and_sends_nothing() -> void:
	_bag([SWORD])
	var flashes: Array = []
	_session.state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	assert_false(_session.item_use.use_first_usable())
	assert_true(_net.sent.is_empty())
	assert_eq(flashes, ["Нечего использовать"])


func test_use_first_usable_does_nothing_on_a_closed_socket() -> void:
	_bag([POTION])
	_net.open = false
	assert_false(_session.item_use.use_first_usable())
	assert_true(_net.sent.is_empty())
