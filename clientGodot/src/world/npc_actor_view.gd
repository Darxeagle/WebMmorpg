class_name NpcActorView
extends ActorView
## An NPC token. Halo / fallback-disc color is hostility, not target state alone:
##   green  - friendly (any non-Monster: Civilian / Merchant / Guard). A Guard reads as an ordinary
##            townsperson; only force-attacking it reveals it fights back.
##   yellow - neutral Monster (won't aggro on its own); red - aggressive Monster.
## Each brightens when it is the current attack target. Quest givers float the server-decided "!" / "?" above the name.

var npc: NpcModel = null


func bind(p_model: ActorModel, p_state: GameState) -> void:
	npc = p_model as NpcModel
	super.bind(p_model, p_state)


func _sprite_texture() -> Texture2D:
	return Assets.get_texture(npc.image_link)

func _blob_texture() -> Texture2D:
	return Assets.get_texture(npc.blob_link)

## The animated set this NPC is drawn from, or null (the static art stays): the set the server named (NpcSpawn `sprite.set`), else the one
## published for its art (Assets' /sprites/index.json).
func _sprite_set() -> SpriteSetDef:
	if npc.sprite_set_id != "":
		return Assets.sprite_set_by_id(npc.sprite_set_id)
	return Assets.sprite_set_for(npc.image_link)

## How this NPC differs from the set it is drawn from (scale, brightness, contrast, hue), or null: the set as made.
func _sprite_look() -> SpriteLook:
	return npc.sprite_look


func _is_targeted() -> bool:
	return state.targeting.target_id == npc.id


func _is_selected() -> bool:
	var t := state.targeting
	return _is_targeted() or (t.interact_kind == TargetingState.INTERACT_NPC and t.interact_id == npc.id)


func _outline_color() -> Color:
	var targeted := _is_targeted()
	if npc.kind != "Monster":
		return Color("#3a9451")
	if not npc.can_aggro:
		return Color("#ffd23b") if targeted else Color("#b8960c")
	return Color("#ff3b3b") if targeted else Color("#aa3333")


# The disc fallback's radius scales with maxHp so a camp's tougher monsters read as bigger at a glance, with no
# new packet field (maxHp already ships).
func _fallback_radius() -> float:
	return minf(22.0, 8.0 + sqrt(npc.max_hp) / 2.0)


func _draw_after_nameplate(canvas: CanvasItem) -> void:
	var spec := QuestIndicatorGlyphs.lookup(npc.quest_indicator if npc.quest_indicator != "" else null)
	if spec.is_empty():
		return
	WorldFonts.draw_centered(canvas, String(spec["glyph"]), 0.0, -quest_indicator_offset(), 16,
			QuestIndicatorGlyphs.tier_color(String(spec["tier"])), WorldFonts.bold())
