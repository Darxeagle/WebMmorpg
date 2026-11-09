class_name ShopModel
extends StationModel
## The merchant window's data (ShopOpen; the NPC id arrives as `merchantId`). `opened` fires on every ShopOpen so the view
## (re)renders and shows itself.

var npc_description: String = ""
var gold: int = 0
## Each: { templateId, name, price, count }
var items: Array = []


func _init() -> void:
	super(&"shop", "merchantId")


func _read_payload(p: Dictionary) -> void:
	npc_description = String(p.get("npcDescription", "") if p.get("npcDescription") != null else "")
	gold = int(p.get("gold", 0))
	items = p.get("items", []) if p.get("items") is Array else []


func _clear_payload() -> void:
	npc_description = ""
	gold = 0
	items = []
