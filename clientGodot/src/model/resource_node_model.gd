class_name ResourceNodeModel
extends RefCounted
## A gatherable world object (tree, ore vein...). `available` flips false while it is depleted/respawning.

signal changed

var id: int = 0
var template_id: int = 0
var name: String = ""
var available := true
var pos := Vector2.ZERO
## Same art-token layers as NpcModel; "" until generated (the view then draws a plain disc).
var image_link: String = ""
var blob_link: String = ""
var ring_link: String = ""
## ResourceNodeTemplate.EffectiveSize: sprite height and click-hit radius (server sends >= 72).
var size: float = 72.0


static func from_spawn(p: Dictionary) -> ResourceNodeModel:
	var m := ResourceNodeModel.new()
	m.id = Wire.id(p.get("objectId", 0))
	m.template_id = int(p.get("templateId", 0))
	m.name = String(p.get("name", ""))
	m.available = bool(p.get("available", true))
	m.pos = Wire.vec(p.get("pos"))
	m.image_link = String(p.get("imageLink", "") if p.get("imageLink") != null else "")
	m.blob_link = String(p.get("blobLink", "") if p.get("blobLink") != null else "")
	m.ring_link = String(p.get("ringLink", "") if p.get("ringLink") != null else "")
	var sz: Variant = p.get("size")
	m.size = float(sz) if sz != null and float(sz) > 0.0 else 72.0
	return m


func set_available(value: bool) -> void:
	available = value
	changed.emit()
