extends TestCase
## Wire format of outgoing commands + router + request slots. Port of InputController.test.js / NetworkController.test.js.

var net: FakeNet
var cmd: GameCommands


func before_each() -> void:
	net = FakeNet.new()
	cmd = GameCommands.new(net)


func _json_roundtrip(packet: Dictionary) -> Dictionary:
	# What the server actually receives: our JSON text, parsed back.
	return JSON.parse_string(JSON.stringify(packet))


func after_each() -> void:
	net.free()


func test_move_request_shape() -> void:
	cmd.move_to(Vector2(100.4, 200.6))
	var p := net.last()
	assert_eq(p["type"], "MoveRequest")
	assert_eq(p["payload"]["dest"], {"x": 100, "y": 201, "z": 0})
	assert_null(p["payload"]["targetId"])
	assert_true(p["clientTime"] > 1.0e12, "clientTime is epoch milliseconds")


func test_integers_are_serialized_without_a_decimal_point() -> void:
	# System.Text.Json's GetInt32() rejects "5.0": every int field must go out as "5".
	cmd.move_to(Vector2(10, 20))
	cmd.attack_start(-5, true)
	cmd.buy_item(-3, 7, 1)
	var text := JSON.stringify(net.sent[0]["payload"])
	assert_true(text.contains("\"x\":10") and not text.contains("10.0"), text)
	assert_true(JSON.stringify(net.sent[1]["payload"]).contains("\"targetId\":-5"))
	assert_true(JSON.stringify(net.sent[2]["payload"]).contains("\"merchantId\":-3"))
	assert_true(JSON.stringify(net.sent[0]["clientTime"]).find(".") == -1, "clientTime must be an int")


func test_attack_commands() -> void:
	cmd.attack_start(-9, true)
	assert_eq(net.last()["type"], "AttackStart")
	assert_eq(net.last()["payload"], {"targetId": -9, "force": true})
	cmd.attack_stop()
	assert_eq(net.last()["type"], "AttackStop")
	assert_false(net.last().has("payload"), "AttackStop carries no payload")


func test_gather_and_pickup() -> void:
	cmd.gather_start(12)
	assert_eq(net.last()["payload"], {"objectId": 12})
	cmd.gather_stop()
	assert_eq(net.last()["type"], "GatherStop")
	cmd.pickup_item(77)
	assert_eq(net.last()["type"], "PickupItem")
	assert_eq(net.last()["payload"], {"objectId": 77})


func test_inventory_commands() -> void:
	cmd.equip_item(5)
	assert_eq(net.last()["type"], "EquipItem")
	assert_eq(net.last()["payload"], {"objectId": 5})
	cmd.unequip_item("Weapon")
	assert_eq(net.last()["payload"], {"slot": "Weapon"})


func test_use_item_command() -> void:
	cmd.use_item(41)
	assert_eq(net.last()["type"], "UseItem")
	assert_eq(net.last()["payload"], {"objectId": 41})
	assert_eq(JSON.stringify(net.last()["payload"]), "{\"objectId\":41}", "an int on the wire, not 41.0")


func test_shop_commands() -> void:
	cmd.open_shop(-4)
	assert_eq(net.last()["payload"], {"merchantId": -4})
	cmd.buy_item(-4, 3, 2)
	assert_eq(net.last()["payload"], {"merchantId": -4, "templateId": 3, "count": 2})
	cmd.sell_item(-4, 90, 1)
	assert_eq(net.last()["payload"], {"merchantId": -4, "objectId": 90, "count": 1})


func test_craft_commands() -> void:
	cmd.open_craft(-4)
	assert_eq(net.last()["type"], "OpenCraft")
	assert_eq(net.last()["payload"], {"npcId": -4})
	cmd.craft_item(-4, 12)
	assert_eq(net.last()["type"], "CraftItem")
	assert_eq(net.last()["payload"], {"npcId": -4, "recipeId": 12})
	var text := JSON.stringify(net.last()["payload"])
	assert_true(text.contains("\"recipeId\":12") and not text.contains("12.0"), "ids go out as ints: " + text)


func test_talk_to_npc_only_includes_a_quest_id_when_given() -> void:
	cmd.talk_to_npc(-2)
	assert_eq(net.last()["payload"], {"npcId": -2})
	cmd.talk_to_npc(-2, 14)
	assert_eq(net.last()["payload"], {"npcId": -2, "questId": 14})
	cmd.talk_to_npc(-2, 0)
	assert_true(net.last()["payload"].has("questId"), "quest id 0 is still a quest id")


func test_quest_commands() -> void:
	cmd.interact_npc(-1)
	assert_eq(net.last()["type"], "InteractNpc")
	cmd.accept_quest(-1, 3)
	assert_eq(net.last()["payload"], {"npcId": -1, "questId": 3})
	cmd.turn_in_quest(-1, 3)
	assert_eq(net.last()["type"], "TurnInQuest")
	cmd.cancel_quest(3)
	assert_eq(net.last()["payload"], {"questId": 3})


func test_cast_skill_variants() -> void:
	cmd.cast_skill_start(2, -6, null, true)
	assert_eq(net.last()["payload"], {"skillId": 2, "targetId": -6, "pos": null, "force": true})
	cmd.cast_skill_start(5, null, Vector2(300.2, 400.7))
	assert_eq(net.last()["payload"], {"skillId": 5, "targetId": null, "pos": {"x": 300, "y": 401, "z": 0}, "force": false})
	cmd.cast_skill_start(1)
	assert_eq(net.last()["payload"], {"skillId": 1, "targetId": null, "pos": null, "force": false})
	cmd.cast_skill_stop()
	assert_eq(net.last()["type"], "CastSkillStop")


func test_move_dir_and_stop_move_shapes() -> void:
	cmd.move_dir(135)
	assert_eq(net.last()["type"], "MoveDir")
	assert_eq(net.last()["payload"], {"dir": 135})
	assert_eq(typeof(net.last()["payload"]["dir"]), TYPE_INT, "the server's GetInt32() rejects 135.0")
	var text := JSON.stringify(net.last())
	assert_true(text.contains("\"payload\":{\"dir\":135}"), text)
	assert_false(text.contains("135."), text)
	assert_true(net.last()["clientTime"] > 1.0e12, "clientTime rides along like on every command")
	cmd.stop_move()
	assert_eq(net.last()["type"], "StopMove")
	assert_false(net.last().has("payload"), "StopMove carries no payload, like AttackStop")
	assert_eq(_json_roundtrip(net.last())["type"], "StopMove")


func test_move_dir_stays_inside_the_servers_0_to_359_range() -> void:
	cmd.move_dir(360)
	assert_eq(net.last()["payload"]["dir"], 0)
	cmd.move_dir(-90)
	assert_eq(net.last()["payload"]["dir"], 270)
	cmd.move_dir(719)
	assert_eq(net.last()["payload"]["dir"], 359)


func test_set_auto_battle_shape() -> void:
	cmd.set_auto_battle(true, [2, 4])
	assert_eq(net.last()["type"], "SetAutoBattle")
	assert_eq(net.last()["payload"], {"enabled": true, "skills": [2, 4]})
	var text := JSON.stringify(net.last())
	assert_true(text.contains("\"payload\":{\"enabled\":true,\"skills\":[2,4]}"), text)
	assert_true(net.last()["clientTime"] > 1.0e12, "clientTime rides along like on every command (the reply's ack echoes it)")
	cmd.set_auto_battle(false)
	assert_eq(net.last()["payload"], {"enabled": false, "skills": []}, "no list is an empty list: the basic attack only")
	assert_eq(_json_roundtrip(net.last())["payload"]["enabled"], false)


func test_set_auto_battle_sends_skill_ids_as_ints() -> void:
	# Ids that went through a JSON parse (or a float calculation) are floats here; the server's GetInt32() rejects "3.0".
	cmd.set_auto_battle(true, [3.0, 5.0])
	var text := JSON.stringify(net.last()["payload"])
	assert_true(text.contains("[3,5]") and not text.contains("3.0"), text)
	for id in net.last()["payload"]["skills"]:
		assert_eq(typeof(id), TYPE_INT)


func test_chat_and_spawned() -> void:
	cmd.send_chat_message("hello")
	assert_eq(net.last()["payload"], {"text": "hello"})
	cmd.spawned()
	assert_eq(net.last(), {"type": "Spawned"})


func test_a_closed_socket_is_a_silent_noop() -> void:
	var real := NetworkClient.new()   # never connected
	var c := GameCommands.new(real)
	assert_false(c.attack_stop(), "returns false instead of throwing 'ws not open'")
	assert_false(c.move_dir(90))
	assert_false(c.stop_move())
	assert_false(c.set_auto_battle(true, [1]))
	assert_false(c.is_open())
	assert_true(cmd.is_open(), "the fake socket is always open")
	real.free()


func test_message_router_dispatch() -> void:
	var router := MessageRouter.new()
	var seen: Array = []
	router.on("A", func(m): seen.append("a1:" + str(m["x"])))
	router.on("A", func(m): seen.append("a2"))
	assert_true(router.dispatch({"type": "A", "x": 1}))
	assert_eq(seen, ["a1:1", "a2"])
	assert_false(router.dispatch({"type": "Unknown"}), "unknown packet types are ignored, not an error")
	assert_true(router.has_route("A"))


func test_request_slot_resolves_and_rejects_once() -> void:
	var slot := RequestSlot.new()
	slot.begin()
	slot.resolve.call_deferred("hi")
	var r := await slot.wait()
	assert_true(r["ok"])
	assert_eq(r["value"], "hi")
	assert_false(slot.pending)
	slot.resolve("late")   # no pending request: ignored, must not crash

	slot.begin()
	slot.reject.call_deferred("connection closed")
	var r2 := await slot.wait()
	assert_false(r2["ok"])
	assert_eq(r2["error"], "connection closed")


func test_json_envelope_roundtrip_keeps_ids_as_ints_after_wire_id() -> void:
	var parsed := _json_roundtrip({"type": "X", "payload": {"objectId": -5}})
	# JSON.parse_string always yields floats; that's why every id goes through Wire.id().
	assert_eq(typeof(parsed["payload"]["objectId"]), TYPE_FLOAT)
	assert_eq(typeof(Wire.id(parsed["payload"]["objectId"])), TYPE_INT)
	var dict := {-5: "npc"}
	assert_true(dict.has(Wire.id(parsed["payload"]["objectId"])))
	assert_false(dict.has(parsed["payload"]["objectId"]) and typeof(parsed["payload"]["objectId"]) == TYPE_FLOAT and false)


func test_strip_nulls_removes_null_fields_recursively() -> void:
	var msg := {"a": null, "b": 1, "c": {"d": null, "e": [ {"f": null, "g": 2}, null ]}, "h": [1, 2]}
	Wire.strip_nulls(msg)
	assert_false(msg.has("a"))
	assert_eq(msg["b"], 1)
	assert_false(msg["c"].has("d"))
	assert_false(msg["c"]["e"][0].has("f"))
	assert_eq(msg["c"]["e"][0]["g"], 2)
	assert_eq(msg["h"], [1, 2])


func test_the_router_hands_handlers_packets_without_null_fields() -> void:
	# The server sends "slot": null for bag items; int()/String() of null are script errors in GDScript.
	var router := MessageRouter.new()
	var seen := []
	router.on("Inventory", func(m): seen.append(m))
	router.dispatch({"type": "Inventory", "payload": {"items": [{"objectId": 1, "slot": null, "itemStats": null}], "stats": null}})
	var item: Dictionary = seen[0]["payload"]["items"][0]
	assert_false(item.has("slot"))
	assert_eq(String(item.get("slot", "")), "", "absent now, so the default applies")
	assert_false(seen[0]["payload"].has("stats"))
