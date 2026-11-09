class_name DialogHandlers
extends RefCounted
## Packets that open or refresh a window: shop, crafting, NPC quest dialogue, gossip menu, quest log, plus chat.

var _s: Session


func _init(session: Session) -> void:
	_s = session


func register(router: MessageRouter) -> void:
	router.on("ShopOpen", _on_shop_open)
	router.on("CraftOpen", _on_craft_open)
	router.on("NpcDialogue", _on_npc_dialogue)
	router.on("NpcDialogueClose", _on_npc_dialogue_close)
	router.on("NpcGossip", _on_npc_gossip)
	router.on("QuestLog", _on_quest_log)
	router.on("ChatReceived", _on_chat_received)


func _on_shop_open(msg: Dictionary) -> void:
	_s.state.shop.set_data(msg.get("payload", {}))


## Owner-only; sent on open and again after every craft (the stock and the have counts changed), like ShopOpen after a purchase.
func _on_craft_open(msg: Dictionary) -> void:
	_s.state.craft.set_data(msg.get("payload", {}))


func _on_npc_dialogue(msg: Dictionary) -> void:
	_s.state.quest.set_dialogue(msg.get("payload", {}))


## Sent only after a SUCCESSFUL AcceptQuest / TurnInQuest: the window closes on this packet alone (a failed accept keeps it up).
func _on_npc_dialogue_close(msg: Dictionary) -> void:
	var p: Dictionary = msg.get("payload", {})
	if p.has("npcId"):
		_s.state.quest.close_dialogue_of(Wire.id(p["npcId"]))


func _on_npc_gossip(msg: Dictionary) -> void:
	_s.state.gossip.set_data(msg.get("payload", {}))


func _on_quest_log(msg: Dictionary) -> void:
	_s.state.quest.set_log(msg.get("payload", {}))


func _on_chat_received(msg: Dictionary) -> void:
	_s.state.chat.add_message(msg.get("payload", {}))
