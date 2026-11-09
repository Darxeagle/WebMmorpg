class_name GroundItemModel
extends RefCounted
## Stationary loot lying on the ground (LootSpawn/LootDespawn). Items never move, so no interpolation.

var id: int = 0
var template_id: int = 0
var name: String = ""
var stackable := false
var count: int = 1
var pos := Vector2.ZERO


static func from_spawn(p: Dictionary) -> GroundItemModel:
	var m := GroundItemModel.new()
	m.id = Wire.id(p.get("objectId", 0))
	m.template_id = int(p.get("templateId", 0))
	m.name = String(p.get("name", ""))
	m.stackable = bool(p.get("stackable", false))
	m.count = int(p.get("count", 1))
	m.pos = Wire.vec(p.get("pos"))
	return m
