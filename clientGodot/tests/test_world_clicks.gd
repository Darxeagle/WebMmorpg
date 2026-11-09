extends TestCase
## What a mouse click does in the world: hit-testing and the right/left-click decision table
## (port of the mousedown handler in AppController).

var net: FakeNet
var state: GameState
var clicks: WorldClickController
var hotbar: HotbarController


func before_each() -> void:
	net = FakeNet.new()
	var cmd := GameCommands.new(net)
	state = GameState.new()
	state.begin_session(1)
	var targeting := TargetingController.new(state, cmd)
	hotbar = HotbarController.new(state, cmd)
	clicks = WorldClickController.new(state, cmd, targeting, hotbar)


func after_each() -> void:
	net.free()


func _npc(id: int, kind: String, pos: Vector2, size: float = 72.0) -> void:
	state.world.add_npc(NpcModel.from_spawn({"objectId": id, "name": "N%d" % id, "hp": 10, "maxHp": 10, "kind": kind,
			"size": size, "pos": {"x": pos.x, "y": pos.y}}))


func test_hit_test_uses_each_npcs_own_size() -> void:
	_npc(-1, "Monster", Vector2(100, 100), 30.0)
	assert_eq(clicks.hit_test_npc(Vector2(120, 100)), -1, "inside the 30px radius")
	assert_eq(clicks.hit_test_npc(Vector2(140, 100)), Wire.NO_ID, "outside it")


func test_hit_test_follows_a_walking_npc() -> void:
	_npc(-1, "Monster", Vector2(0, 0), 20.0)
	var npc: NpcModel = state.world.npcs[-1]
	# The leg started long ago and ends far in the future: the NPC is partway along it right now.
	var now := Clock.now_ms() + Clock.offset_ms
	npc.set_move(Vector2(0, 0), Vector2(1000, 0), now - 1000.0, now + 1000.0)
	assert_eq(clicks.hit_test_npc(Vector2(500, 0)), -1)
	assert_eq(clicks.hit_test_npc(Vector2(0, 0)), Wire.NO_ID)


func test_resource_node_hit_test_accounts_for_the_canopy_offset() -> void:
	state.world.add_resource_node(ResourceNodeModel.from_spawn({"objectId": 5, "name": "Oak", "available": true,
			"size": 20, "pos": {"x": 100, "y": 100}}))
	assert_eq(clicks.hit_test_resource_node(Vector2(100, 90)), 5, "the canopy is drawn 10px above the node")
	assert_eq(clicks.hit_test_resource_node(Vector2(100, 125)), Wire.NO_ID)


func test_ground_item_and_player_hit_tests() -> void:
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": 9, "name": "Log", "pos": {"x": 10, "y": 10}}))
	assert_eq(clicks.hit_test_ground_item(Vector2(15, 10)), 9)
	assert_eq(clicks.hit_test_ground_item(Vector2(30, 10)), Wire.NO_ID)
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(200, 200))
	assert_eq(clicks.hit_test_player(Vector2(210, 200)), 42)
	assert_eq(clicks.hit_test_player(Vector2(230, 200)), Wire.NO_ID)


func test_left_click_selects_without_sending_anything() -> void:
	_npc(-1, "Civilian", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(100, 100), false)
	assert_eq(state.targeting.target_id, -1)
	assert_eq(net.types(), [])


func test_left_click_on_ground_clears_the_selection() -> void:
	_npc(-1, "Civilian", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(100, 100), false)
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(5000, 5000), false)
	assert_false(state.targeting.has_target())


func test_left_click_prefers_npcs_over_players_under_the_cursor() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(100, 100), false)
	assert_eq(state.targeting.target_id, -1)


func test_right_click_monster_starts_an_attack() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), false)
	assert_eq(net.last()["type"], "AttackStart")
	assert_eq(net.last()["payload"], {"targetId": -1, "force": false})


func test_right_click_monster_ignores_the_force_modifier() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), true)
	assert_eq(net.last()["payload"]["force"], false, "force is a Civilian/Merchant/Guard/player gesture")


func test_right_click_peaceful_npcs_interact_through_the_server() -> void:
	for kind in ["Civilian", "Merchant", "Guard"]:
		net.sent.clear()
		state.world.npcs.clear()
		_npc(-7, kind, Vector2(100, 100))
		clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), false)
		assert_eq(net.types().back(), "InteractNpc", kind)
		assert_eq(net.last()["payload"], {"npcId": -7}, kind)
		assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_NPC, kind)
		assert_false(state.targeting.has_target(), "interacting drops the combat target (%s)" % kind)


func test_force_right_click_turns_talk_into_attack() -> void:
	for kind in ["Civilian", "Merchant", "Guard"]:
		net.sent.clear()
		state.world.npcs.clear()
		state.targeting.clear_target()
		_npc(-7, kind, Vector2(100, 100))
		clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), true)
		assert_eq(net.last()["type"], "AttackStart", kind)
		assert_eq(net.last()["payload"], {"targetId": -7, "force": true}, kind)


func test_right_click_unknown_npc_kind_is_inert() -> void:
	_npc(-7, "Scenery", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), false)
	assert_eq(net.types(), [])


func test_right_click_player_attacks_with_the_force_flag() -> void:
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), true)
	assert_eq(net.last()["payload"], {"targetId": 42, "force": true})


func test_right_click_loot_picks_it_up() -> void:
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": 9, "name": "Log", "pos": {"x": 10, "y": 10}}))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(10, 10), false)
	assert_eq(net.last()["type"], "PickupItem")
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_ITEM)
	assert_eq(state.targeting.interact_id, 9)


func test_right_click_resource_node_starts_gathering() -> void:
	state.world.add_resource_node(ResourceNodeModel.from_spawn({"objectId": 5, "name": "Oak", "available": true,
			"size": 20, "pos": {"x": 100, "y": 100}}))
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 90), false)
	assert_eq(net.last()["type"], "GatherStart")
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_RESOURCE)


func test_right_click_ground_moves_and_keeps_the_selection() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(100, 100), false)   # select it
	net.sent.clear()
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(3000, 3000), false)
	assert_eq(net.types(), ["GatherStop", "MoveRequest"])
	assert_eq(net.last()["payload"]["dest"], {"x": 3000, "y": 3000, "z": 0})
	assert_eq(state.targeting.target_id, -1, "moving away must not drop the selection")


func test_ground_click_clears_the_interact_ring() -> void:
	state.targeting.set_interact(TargetingState.INTERACT_NPC, -7)
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(3000, 3000), false)
	assert_false(state.targeting.has_interact())


func _hit(kind: StringName, id: int) -> Dictionary:
	return {"kind": kind, "id": id}


func test_a_picked_entity_is_used_as_is_with_no_radius_involved() -> void:
	# Two monsters whose legacy 72 px radii overlap: the one the picker resolved wins, not the earlier-spawned one.
	_npc(-1, "Monster", Vector2(100, 100))
	_npc(-2, "Monster", Vector2(130, 100))
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NPC, -2), Vector2(100, 100), false)
	assert_eq(state.targeting.target_id, -2)
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_NPC, -2), Vector2(100, 100), false)
	assert_eq(net.last()["payload"], {"targetId": -2, "force": false})


func test_picked_player_selects_and_force_attacks() -> void:
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(500, 500))
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_PLAYER, 42), null, false)
	assert_eq(state.targeting.target_id, 42)
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_PLAYER, 42), null, true)
	assert_eq(net.last()["payload"], {"targetId": 42, "force": true})


func test_picked_loot_and_node_act_without_any_ground_point() -> void:
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_ITEM, 9), null, false)
	assert_eq(net.last()["type"], "PickupItem")
	assert_eq(state.targeting.interact_id, 9)
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_NODE, 5), null, false)
	assert_eq(net.last()["type"], "GatherStart")
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_RESOURCE)


func test_left_click_on_loot_or_a_node_clears_the_selection_like_empty_ground() -> void:
	_npc(-1, "Civilian", Vector2(100, 100))
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NPC, -1), null, false)
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_ITEM, 9), null, false)
	assert_false(state.targeting.has_target())
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NPC, -1), null, false)
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NODE, 5), null, false)
	assert_false(state.targeting.has_target())
	assert_false(net.types().has("PickupItem") or net.types().has("GatherStart"), "a left click never interacts")


func test_no_hit_with_a_ground_point_moves_there() -> void:
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, Vector2(321, 654), false)
	assert_eq(net.types(), ["GatherStop", "MoveRequest"])
	assert_eq(net.last()["payload"]["dest"], {"x": 321, "y": 654, "z": 0})


func test_no_hit_and_no_ground_does_nothing_on_right_click_and_clears_on_left() -> void:
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, null, false)
	assert_eq(net.types(), [], "a click on the sky is ignored")
	_npc(-1, "Civilian", Vector2(100, 100))
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NPC, -1), null, false)
	assert_true(state.targeting.has_target())
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, {}, null, false)
	assert_false(state.targeting.has_target(), "but a left click still deselects")


func test_aiming_uses_the_ground_point_and_ignores_what_is_under_the_cursor() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	_npc(-1, "Monster", Vector2(100, 100))
	hotbar.activate_slot(3)
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, _hit(WorldModel.KIND_NPC, -1), Vector2(700, 800), false)
	assert_eq(net.last()["type"], "CastSkillStart")
	assert_eq(net.last()["payload"]["pos"], {"x": 700, "y": 800, "z": 0})
	assert_false(state.targeting.has_target())


func test_aiming_over_the_sky_waits_and_right_click_still_cancels() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	hotbar.activate_slot(3)
	clicks.handle_click_on(MOUSE_BUTTON_LEFT, {}, null, false)
	assert_true(hotbar.is_aiming(), "no ground point, nothing to confirm")
	assert_eq(net.types(), [])
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, null, false)
	assert_false(hotbar.is_aiming())


func test_resolve_at_follows_the_legacy_priority_order() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(100, 100))
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": 9, "name": "Log", "pos": {"x": 100, "y": 100}}))
	assert_eq(clicks.resolve_at(Vector2(100, 100)), _hit(WorldModel.KIND_NPC, -1))
	state.world.npcs.clear()
	assert_eq(clicks.resolve_at(Vector2(100, 100)), _hit(WorldModel.KIND_PLAYER, 42))
	assert_eq(clicks.resolve_at(Vector2(9000, 9000)), {})


func test_armed_ground_skill_swallows_clicks() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	_npc(-1, "Monster", Vector2(100, 100))

	hotbar.activate_slot(3)
	clicks.handle_click(MOUSE_BUTTON_RIGHT, Vector2(100, 100), false)   # right cancels, never attacks
	assert_false(hotbar.is_aiming())
	assert_eq(net.types(), [])

	hotbar.activate_slot(3)
	clicks.handle_click(MOUSE_BUTTON_LEFT, Vector2(100, 100), false)    # left confirms at that point, never selects
	assert_eq(net.last()["type"], "CastSkillStart")
	assert_eq(net.last()["payload"]["pos"], {"x": 100, "y": 100, "z": 0})
	assert_false(state.targeting.has_target())


# --- taps (the touch twin of a click) ------------------------------------------------------------------------------------

func test_tap_on_a_monster_selects_it_and_a_second_tap_attacks() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), Vector2(100, 100))
	assert_eq(state.targeting.target_id, -1)
	assert_eq(net.types(), [], "the first tap only selects")
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), Vector2(100, 100))
	assert_eq(net.last()["type"], "AttackStart")
	assert_eq(net.last()["payload"], {"targetId": -1, "force": false})
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), Vector2(100, 100))
	assert_eq(net.types(), ["AttackStart"], "tapping the monster being fought changes nothing")


func test_tap_on_another_monster_moves_the_selection_instead_of_attacking() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	_npc(-2, "Monster", Vector2(400, 100))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), null)
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), null)   # fighting -1
	net.sent.clear()
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -2), null)
	assert_eq(state.targeting.target_id, -2)
	assert_eq(net.types(), ["AttackStop"], "select_target stops the old swing, it does not start a new one")


func test_tap_on_a_peaceful_npc_selects_then_talks_through_the_server() -> void:
	_npc(-7, "Merchant", Vector2(100, 100))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -7), null)
	assert_eq(state.targeting.target_id, -7, "the target panel shows who it is")
	assert_eq(net.types(), [])
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -7), null)
	assert_eq(net.last()["type"], "InteractNpc")
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_NPC)
	assert_false(state.targeting.has_target(), "interacting drops the combat target")
	net.sent.clear()
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -7), null)
	assert_eq(net.types().back(), "InteractNpc", "the ringed NPC counts as 'already chosen': the tap acts again")
	assert_eq(net.types().filter(func(t): return t == "InteractNpc").size(), 1)


func test_tap_on_a_player_selects_then_attacks_without_force() -> void:
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(500, 500))
	clicks.handle_tap_on(_hit(WorldModel.KIND_PLAYER, 42), null)
	assert_eq(state.targeting.target_id, 42)
	assert_eq(net.types(), [])
	clicks.handle_tap_on(_hit(WorldModel.KIND_PLAYER, 42), null)
	assert_eq(net.last()["payload"], {"targetId": 42, "force": false}, "a finger has no Ctrl: the server only honours it for a flagged player")


func test_tap_on_loot_rings_it_then_picks_it_up() -> void:
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 9), null)
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_ITEM)
	assert_eq(state.targeting.interact_id, 9)
	assert_eq(net.types().filter(func(t): return t == "PickupItem"), [], "the first tap only rings it")
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 9), null)
	assert_eq(net.last()["type"], "PickupItem")
	assert_eq(net.last()["payload"], {"objectId": 9})


func test_tap_on_a_resource_node_rings_it_then_gathers() -> void:
	clicks.handle_tap_on(_hit(WorldModel.KIND_NODE, 5), null)
	assert_eq(state.targeting.interact_kind, TargetingState.INTERACT_RESOURCE)
	assert_eq(state.targeting.interact_id, 5)
	assert_false(net.types().has("GatherStart"))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NODE, 5), null)
	assert_eq(net.last()["type"], "GatherStart")
	assert_eq(net.last()["payload"], {"objectId": 5})


func test_tap_on_a_different_ringed_thing_moves_the_ring_without_acting() -> void:
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 9), null)
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 10), null)
	assert_eq(state.targeting.interact_id, 10)
	assert_false(net.types().has("PickupItem"))


func test_tap_on_loot_clears_a_selected_monster_like_a_left_click_on_it_does() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), null)
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 9), null)
	assert_false(state.targeting.has_target(), "combat and interaction targets are mutually exclusive")


func test_tap_on_ground_clears_the_target_and_never_walks() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), null)
	net.sent.clear()
	clicks.handle_tap_on({}, Vector2(900, 900))
	assert_false(state.targeting.has_target())
	assert_false(net.types().has("MoveRequest"), "a tap is never a walk command: the stick walks")
	clicks.handle_tap_on({}, Vector2(900, 900))
	clicks.handle_tap_on({}, null)   # the sky
	assert_false(net.types().has("MoveRequest"))


func test_tap_on_ground_clears_the_interact_ring_too() -> void:
	clicks.handle_tap_on(_hit(WorldModel.KIND_ITEM, 9), null)
	clicks.handle_tap_on({}, Vector2(900, 900))
	assert_false(state.targeting.has_interact(), "tapping nothing deselects everything, ring included")


func test_tap_while_aiming_confirms_the_cast_at_the_tapped_ground() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	_npc(-1, "Monster", Vector2(100, 100))
	hotbar.activate_slot(3)
	clicks.handle_tap_on(_hit(WorldModel.KIND_NPC, -1), Vector2(700, 800))
	assert_eq(net.last()["type"], "CastSkillStart")
	assert_eq(net.last()["payload"]["pos"], {"x": 700, "y": 800, "z": 0}, "the ground under the finger, not the monster")
	assert_false(state.targeting.has_target(), "and nothing is selected by the same tap")
	assert_false(hotbar.is_aiming())


func test_tap_while_aiming_over_the_sky_waits() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	hotbar.activate_slot(3)
	clicks.handle_tap_on({}, null)
	assert_true(hotbar.is_aiming())
	assert_eq(net.types(), [])


func test_ground_right_click_is_ignored_while_the_stick_drives() -> void:
	state.stick_driving = true
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, Vector2(321, 654), false)
	assert_eq(net.types(), [], "the stick is the steering wheel")
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_NPC, -1), null, false)
	assert_eq(net.last()["type"], "AttackStart", "but a right-click on a monster still acts (the later action wins)")
	net.sent.clear()
	state.stick_driving = false
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, Vector2(321, 654), false)
	assert_eq(net.types(), ["GatherStop", "MoveRequest"], "and once the stick lets go, the click walks again")


func test_a_ground_click_walk_forgets_the_attack_anchor() -> void:
	_npc(-1, "Monster", Vector2(100, 100))
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, _hit(WorldModel.KIND_NPC, -1), null, false)
	assert_true(state.targeting.is_attacking(-1))
	clicks.handle_click_on(MOUSE_BUTTON_RIGHT, {}, Vector2(321, 654), false)
	assert_false(state.targeting.is_attacking(-1), "the move cancels the swing server-side; the anchor must not claim otherwise")
	assert_eq(state.targeting.target_id, -1)
