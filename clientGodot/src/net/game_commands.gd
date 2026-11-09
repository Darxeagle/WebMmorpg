class_name GameCommands
extends RefCounted
## Everything the player can ask the server to do: one method per outgoing packet (InputController.js).
## This is the player's whole command vocabulary; nothing here decides anything, it only shapes the JSON.
##
## Integer fields (ids, coordinates, counts) must be sent as real ints: the server reads them with GetInt32().
## Every method returns false when the socket is not open (a no-op, never an error).

var _net: NetworkClient


func _init(net: NetworkClient) -> void:
	_net = net


## Whether the socket is open right now (every command is a silent no-op returning false otherwise).
func is_open() -> bool:
	return _net.is_open()


func _send(type: String, payload: Variant = null) -> bool:
	var packet := {"type": type, "clientTime": int(Clock.now_ms())}
	if payload != null:
		packet["payload"] = payload
	return _net.send(packet)


func move_to(dest: Vector2) -> bool:
	return _send("MoveRequest", {"dest": Wire.point(dest), "targetId": null})


## Walk in a compass direction (0 = +x, 90 = +y, clockwise on screen: the server's Displace convention) for about a
## second, no pathfinding; the joystick keeps re-sending it while held. Sent as a real int 0..359.
func move_dir(deg: int) -> bool:
	return _send("MoveDir", {"dir": posmod(deg, 360)})


## The joystick was released: stop exactly where the character is. No payload.
func stop_move() -> bool:
	return _send("StopMove")


func attack_start(target_id: int, force: bool = false) -> bool:
	return _send("AttackStart", {"targetId": target_id, "force": force})


func attack_stop() -> bool:
	return _send("AttackStop")


func gather_start(object_id: int) -> bool:
	return _send("GatherStart", {"objectId": object_id})


func gather_stop() -> bool:
	return _send("GatherStop")


func equip_item(item_instance_id: int) -> bool:
	return _send("EquipItem", {"objectId": item_instance_id})


func unequip_item(slot: String) -> bool:
	return _send("UnequipItem", {"slot": slot})


## Uses one unit of a bag item (a potion). The answer is ItemUsed (+ ActorHealed + Inventory) or ItemUseRejected; an unknown id gets none.
func use_item(object_id: int) -> bool:
	return _send("UseItem", {"objectId": object_id})


func pickup_item(object_id: int) -> bool:
	return _send("PickupItem", {"objectId": object_id})


func open_shop(merchant_id: int) -> bool:
	return _send("OpenShop", {"merchantId": merchant_id})


## Asks a crafting NPC for its recipe list (the gossip menu's Craft row). The answer is CraftOpen. NOT confirmed against the server yet: see docs/PROTOCOL.md.
func open_craft(npc_id: int) -> bool:
	return _send("OpenCraft", {"npcId": npc_id})


## Makes one unit of `recipe_id` at `npc_id`. The answer is a fresh CraftOpen (and the usual Inventory), or an error line.
func craft_item(npc_id: int, recipe_id: int) -> bool:
	return _send("CraftItem", {"npcId": npc_id, "recipeId": recipe_id})


func buy_item(merchant_id: int, template_id: int, count: int) -> bool:
	return _send("BuyItem", {"merchantId": merchant_id, "templateId": template_id, "count": count})


func sell_item(merchant_id: int, object_id: int, count: int) -> bool:
	return _send("SellItem", {"merchantId": merchant_id, "objectId": object_id, "count": count})


## quest_id null = the plain talk packet (no specific quest).
func talk_to_npc(npc_id: int, quest_id: Variant = null) -> bool:
	var payload := {"npcId": npc_id}
	if quest_id != null:
		payload["questId"] = int(quest_id)
	return _send("TalkToNpc", payload)


func interact_npc(npc_id: int) -> bool:
	return _send("InteractNpc", {"npcId": npc_id})


func accept_quest(npc_id: int, quest_id: int) -> bool:
	return _send("AcceptQuest", {"npcId": npc_id, "questId": quest_id})


func turn_in_quest(npc_id: int, quest_id: int) -> bool:
	return _send("TurnInQuest", {"npcId": npc_id, "questId": quest_id})


func cancel_quest(quest_id: int) -> bool:
	return _send("CancelQuest", {"questId": quest_id})


## target_id null = no target; `pos` a Vector2 for ground-targeted skills, else null.
func cast_skill_start(skill_id: int, target_id: Variant = null, pos: Variant = null, force: bool = false) -> bool:
	return _send("CastSkillStart", {
		"skillId": skill_id,
		"targetId": int(target_id) if target_id != null else null,
		"pos": Wire.point(pos) if pos is Vector2 else null,
		"force": force,
	})


func cast_skill_stop() -> bool:
	return _send("CastSkillStop")


## Switches the SERVER-side Auto-battle driver on or off (idempotent). `skills` is the ordered rotation priority - hotbar
## skill template ids, sent as real ints - re-sent with `enabled` true to change it while the driver runs. The answer is
## an AutoBattleStatus (AutoBattleLink reads it).
func set_auto_battle(enabled: bool, skills: Array = []) -> bool:
	var ids: Array = []
	for skill_id in skills:
		ids.append(int(skill_id))
	return _send("SetAutoBattle", {"enabled": enabled, "skills": ids})


func send_chat_message(text: String) -> bool:
	return _send("ChatMessage", {"text": text})


func spawned() -> bool:
	return _net.send({"type": "Spawned"})
