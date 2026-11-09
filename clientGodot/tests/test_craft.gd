extends TestCase
## The crafting window: CraftOpen -> rows (ingredient lines, red when short, the Craft button off when the server says no), the
## packet a click sends, the gossip menu's Craft row, and the EXP bar at the level cap. Packets go through the real router.

var _nodes: Array = []
var _session: Session = null
var _net: FakeNet = null
var _hud: GameHud = null
var _modal: CraftModal = null

const SWORD := {"recipeId": 3, "name": "Iron Sword", "resultTemplateId": 5, "resultItemName": "Iron Sword", "minLevel": 1,
		"meetsLevel": true, "canCraft": true,
		"ingredients": [{"templateId": 20, "name": "Iron Ore", "need": 3, "have": 4}, {"templateId": 21, "name": "Wood", "need": 1, "have": 1}]}
const BELT := {"recipeId": 4, "name": "Sturdy Belt", "resultTemplateId": 6, "resultItemName": "Belt", "minLevel": 5,
		"meetsLevel": false, "canCraft": false,
		"ingredients": [{"templateId": 22, "name": "Leather", "need": 4, "have": 1}]}


func before_each() -> void:
	_session = Session.new()
	root.add_child(_session)
	_nodes.append(_session)
	_net = FakeNet.new()
	_session.commands = GameCommands.new(_net)
	_session.state.begin_session(1)
	_hud = (load("res://ui/hud/game_hud.tscn") as PackedScene).instantiate() as GameHud
	root.add_child(_hud)
	_nodes.append(_hud)
	_hud.bind(_session)
	_hud.set_active(true)
	_modal = _hud.craft_modal


func after_each() -> void:
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame
	_net.free()


func _send(type: String, payload: Variant) -> void:
	_session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _open(recipes: Array) -> void:
	_send("CraftOpen", {"npcId": -9, "npcName": "Smith Borin", "recipes": recipes})


func _rows() -> Array:
	return (_modal.get_node("%RecipeList") as Container).get_children().filter(func(c: Node): return not c.is_queued_for_deletion())


func _button(row: Node) -> Button:
	return row.get_node("%Action") as Button


func _detail_lines(row: Node) -> Array:
	return (row.get_node("%Details") as Container).get_children()


func test_craft_open_shows_the_window_with_one_row_per_recipe() -> void:
	assert_false(_modal.is_open())
	_open([SWORD, BELT])
	await root.get_tree().process_frame
	assert_true(_modal.is_open())
	assert_eq(_modal.title, "Smith Borin")
	var rows := _rows()
	assert_eq(rows.size(), 2, "the editor placeholder is gone")
	assert_eq((rows[0].get_node("%Name") as Label).text, "Iron Sword")


func test_ingredient_lines_read_have_over_need_and_turn_red_only_when_short() -> void:
	_open([SWORD, BELT])
	await root.get_tree().process_frame
	var lines := _detail_lines(_rows()[0])
	var texts := lines.map(func(l: Label): return l.text)
	assert_eq(texts, ["Makes: Iron Sword", "Iron Ore 4/3", "Wood 1/1"])
	assert_ne(lines[1].theme_type_variation, &"ErrorLabel", "4/3 is enough")
	assert_ne(lines[2].theme_type_variation, &"ErrorLabel", "1/1 is enough")
	var belt_lines := _detail_lines(_rows()[1])
	assert_eq(belt_lines[1].text, "Leather 1/4")
	assert_eq(belt_lines[1].theme_type_variation, &"ErrorLabel", "1/4 is short")


func test_the_craft_button_follows_can_craft_and_a_level_line_shows_when_the_level_is_short() -> void:
	_open([SWORD, BELT])
	await root.get_tree().process_frame
	var rows := _rows()
	assert_false(_button(rows[0]).disabled)
	assert_eq(_button(rows[0]).text, "Craft")
	assert_true(_button(rows[1]).disabled)
	assert_eq(_detail_lines(rows[0]).size(), 3, "no level line when the level is met")
	var last: Label = _detail_lines(rows[1]).back()
	assert_eq(last.text, "Requires level 5")
	assert_eq(last.theme_type_variation, &"ErrorLabel")


func test_a_craftable_recipe_the_server_says_is_not_stays_disabled_even_with_enough_items() -> void:
	var recipe := SWORD.duplicate(true)
	recipe["canCraft"] = false   # e.g. the bag is full: the server decides, the window only shows it
	_open([recipe])
	await root.get_tree().process_frame
	assert_true(_button(_rows()[0]).disabled)


func test_pressing_craft_sends_craft_item_with_the_npc_and_recipe_ids() -> void:
	_open([SWORD, BELT])
	await root.get_tree().process_frame
	_button(_rows()[0]).pressed.emit()
	assert_eq(_net.last()["type"], "CraftItem")
	assert_eq(_net.last()["payload"], {"npcId": -9, "recipeId": 3})


func test_the_resend_after_a_craft_rerenders_the_rows_in_place() -> void:
	_open([SWORD])
	await root.get_tree().process_frame
	var again := SWORD.duplicate(true)
	again["ingredients"] = [{"templateId": 20, "name": "Iron Ore", "need": 3, "have": 1}]
	again["canCraft"] = false
	_open([again, BELT])
	await root.get_tree().process_frame
	assert_true(_modal.is_open(), "still open")
	var rows := _rows()
	assert_eq(rows.size(), 2)
	assert_true(_button(rows[0]).disabled)
	assert_eq(_detail_lines(rows[0])[1].text, "Iron Ore 1/3")


func test_no_recipes_shows_a_note_and_a_window_close_clears_nothing_else() -> void:
	_open([])
	await root.get_tree().process_frame
	assert_true(_modal.is_open())
	assert_eq(_rows().size(), 1)
	assert_true(_rows()[0] is NoteLabel)


func test_the_craft_window_replaces_the_gossip_menu() -> void:
	_send("NpcGossip", {"npcId": -9, "npcName": "Smith Borin", "greetingText": "Hm.", "options": [{"kind": "Craft", "name": "Forge", "indicator": null}]})
	await root.get_tree().process_frame
	assert_true(_hud.gossip_modal.is_open())
	_open([SWORD])
	await root.get_tree().process_frame
	assert_true(_modal.is_open())
	assert_false(_hud.gossip_modal.is_open(), "windows are exclusive")


func test_a_craft_gossip_row_asks_the_npc_to_open_its_craft_window() -> void:
	_send("NpcGossip", {"npcId": -9, "npcName": "Smith Borin", "greetingText": "",
			"options": [{"kind": "Quest", "name": "Ore run", "questId": 7, "indicator": "GoldExclamation"}, {"kind": "Craft", "name": "Forge", "indicator": null}]})
	await root.get_tree().process_frame
	var rows := (_hud.gossip_modal.get_node("%List") as Container).get_children().filter(func(c: Node): return not c.is_queued_for_deletion())
	assert_eq(rows.size(), 2)
	assert_eq((rows[1].get_node("%Name") as Label).text, "Forge")
	_button(rows[1]).pressed.emit()
	assert_eq(_net.last()["type"], "OpenCraft")
	assert_eq(_net.last()["payload"], {"npcId": -9})
	_button(rows[0]).pressed.emit()
	assert_eq(_net.last()["type"], "TalkToNpc", "the quest row is unchanged")


func test_the_window_closes_with_the_others() -> void:
	_open([SWORD])
	await root.get_tree().process_frame
	_session.state.close_windows()
	assert_false(_modal.is_open())


func test_the_exp_bar_reads_full_and_max_at_the_level_cap() -> void:
	var status: PlayerStatusView = _hud.player_status
	var exp_row: StatRow = status.get_node("%ExpRow")
	_send("ExpUpdate", {"level": 14, "exp": 40, "expToNext": 300, "maxLevel": 15})
	assert_eq(exp_row.value_label.text, "40/300")
	_send("ExpUpdate", {"level": 15, "exp": 0, "expToNext": 300, "maxLevel": 15})
	assert_eq(exp_row.value_label.text, "MAX")
	await root.get_tree().create_timer(0.4).timeout   # the bar eases to its ratio
	assert_eq(exp_row.bar.value, 1.0, "a full bar")


func test_without_a_max_level_the_exp_bar_is_as_before() -> void:
	var exp_row: StatRow = _hud.player_status.get_node("%ExpRow")
	_send("ExpUpdate", {"level": 15, "exp": 12, "expToNext": 300})
	assert_eq(exp_row.value_label.text, "12/300")
