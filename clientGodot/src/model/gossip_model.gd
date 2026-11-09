class_name GossipModel
extends RefCounted
## An NPC's gossip menu (NpcGossip): a greeting plus the list of things you can do with them.

signal opened
## Fired by clear(): the window must close.
signal closed

var npc_id: int = Wire.NO_ID
var npc_name: String = ""
var greeting_text: String = ""
## Each: { kind: 'Quest'|'Merchant', name, questId, indicator }
var options: Array = []


func set_data(p: Dictionary) -> void:
	npc_id = Wire.id(p.get("npcId", Wire.NO_ID))
	npc_name = String(p.get("npcName", "") if p.get("npcName") != null else "")
	greeting_text = String(p.get("greetingText", "") if p.get("greetingText") != null else "")
	options = p.get("options", []) if p.get("options") is Array else []
	opened.emit()


func clear() -> void:
	npc_id = Wire.NO_ID
	npc_name = ""
	greeting_text = ""
	options = []
	closed.emit()
