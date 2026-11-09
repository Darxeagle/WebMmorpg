class_name NpcModel
extends ActorModel
## One NPC as described by NpcSpawn. Negative ids are NPCs, positive are players (server convention).

## NpcSpawn `kind` of the only NPCs that can be fought (the rest are Civilian / Merchant / Guard).
const KIND_MONSTER := "Monster"

## 'Monster' | 'Civilian' | 'Merchant' | 'Guard' ("" if the server omitted it).
var kind: String = ""
## Only meaningful for 'Monster': aggressive monsters render red, neutral ones yellow.
var can_aggro := false
## Flavor text (NpcTemplate.InspectText), shown by the target panel's (i) icon.
var description: String = ""
## Art-token layers (sprite / tintable halo blob); "" until that NPC's art exists, in which case the actor view falls
## back to a plain disc. ring_link is what the server sends but nothing draws: the selection ring is a flat ground circle.
var image_link: String = ""
var blob_link: String = ""
var ring_link: String = ""
## The animated sprite set this NPC is drawn from (NpcSpawn `sprite.set`, a set id) and how it differs from the set as made (`sprite` numbers):
## "" / null when the server sends none (the static art stays, unless /sprites/index.json maps the imageLink to a set).
var sprite_set_id: String = ""
var sprite_look: SpriteLook = null
## NpcParams.EffectiveSize: target sprite height and this NPC's click-hit radius (server sends >= 72).
var size: float = 72.0
## One of the server's QuestIndicator enum strings ('GoldExclamation' | 'GrayExclamation' | 'GoldQuestion' |
## 'GrayQuestion') or "" for none. Purely server-decided; see QuestIndicatorGlyphs for the render lookup.
var quest_indicator: String = ""


func is_monster() -> bool:
	return kind == KIND_MONSTER


static func from_spawn(p: Dictionary) -> NpcModel:
	var npc := NpcModel.new()
	npc.id = Wire.id(p.get("objectId", 0))
	npc.name = String(p.get("name", ""))
	npc.hp = float(p.get("hp", 1))
	npc.max_hp = float(p.get("maxHp", 1))
	npc.level = int(p.get("level", 1))
	npc.kind = String(p.get("kind", "") if p.get("kind") != null else "")
	npc.can_aggro = bool(p.get("canAggro", false))
	npc.description = String(p.get("description", "") if p.get("description") != null else "")
	npc.image_link = String(p.get("imageLink", "") if p.get("imageLink") != null else "")
	npc.blob_link = String(p.get("blobLink", "") if p.get("blobLink") != null else "")
	npc.ring_link = String(p.get("ringLink", "") if p.get("ringLink") != null else "")
	var sprite: Variant = p.get("sprite")
	if sprite is Dictionary and sprite.get("set") is String and SpriteSetDef.is_valid_id(String(sprite["set"])):
		npc.sprite_set_id = String(sprite["set"])
		npc.sprite_look = SpriteLook.from_wire(sprite)
	var sz: Variant = p.get("size")
	npc.size = float(sz) if sz != null and float(sz) > 0.0 else 72.0
	var qi: Variant = p.get("questIndicator")
	npc.quest_indicator = String(qi) if qi != null else ""
	if p.get("isMoving", false):
		npc.pos = Wire.vec(p.get("start"))
		npc.set_move(Wire.vec(p.get("start")), Wire.vec(p.get("dest")), float(p.get("startTime", 0)),
				float(p.get("arrivalTime", 0)), Wire.opt_vec(p.get("finalDest")))
	else:
		npc.pos = Wire.vec(p.get("pos"))
	return npc
