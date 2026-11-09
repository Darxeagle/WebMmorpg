class_name CraftModel
extends StationModel
## The crafting window's data (CraftOpen). `opened` fires on every CraftOpen (the server re-sends it after each craft) so the
## view re-renders; the window shows itself once and stays where it is.

## Each: { recipeId, name, resultTemplateId, resultItemName, minLevel, meetsLevel, canCraft, ingredients: [{ templateId, name, need, have }] }
var recipes: Array = []


func _init() -> void:
	super(&"craft", "npcId")


func _read_payload(p: Dictionary) -> void:
	recipes = p.get("recipes", []) if p.get("recipes") is Array else []


func _clear_payload() -> void:
	recipes = []
