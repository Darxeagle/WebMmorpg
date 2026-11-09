class_name ResourceNodeView
extends TokenView
## A gatherable world object (tree, ore vein...): its art standing on the node's position while available, just a bare
## stump (ProcTextures.stump()) while gathered / awaiting respawn, so players see at a glance which ones are worth
## walking up to (and watch a woodcutter NPC's chop deplete one and it grow back). The art already contains the trunk,
## so nothing else is drawn under it. Nodes without art yet (Silver / Bog Iron veins) show the green fallback disc.

const OUTLINE_COLOR := Color("#2e7d32")
const FALLBACK_STROKE := Color("#1b5e20")
## Gap (px) between the feet and the name's baseline.
const NAME_GAP_PX := 2.0

var node: ResourceNodeModel = null


func bind(p_node: ResourceNodeModel, p_state: GameState) -> void:
	node = p_node
	state = p_state
	_update_position()


func _server_position() -> Vector2:
	return node.pos


func _sprite_texture() -> Texture2D:
	return Assets.get_texture(node.image_link)

func _blob_texture() -> Texture2D:
	return Assets.get_texture(node.blob_link)

func _stump_texture() -> Texture2D:
	return ProcTextures.stump()


func _layers_visible() -> bool:
	return node.available


func _outline_color() -> Color:
	return OUTLINE_COLOR


## A tree or a vein is scenery, not a unit: under the base-disc token style it gets the plain ink wash, no coloured ring.
func shadow_color() -> Color:
	return Color(0.0, 0.0, 0.0, 0.0)


# The ring marks OUR current interaction target, not "someone is gathering this" (that's the channel arc over whoever
# is actually gathering).
func _is_selected() -> bool:
	var t := state.targeting
	return t.interact_kind == TargetingState.INTERACT_RESOURCE and t.interact_id == node.id


func _fallback_radius() -> float:
	return 11.0

func _fallback_stroke() -> Color:
	return FALLBACK_STROKE


# The name sits just under the feet: the plate's origin is the body centre, plate_half_px() above them.
func draw_over(canvas: CanvasItem) -> void:
	if node.name != "":
		WorldFonts.draw_centered(canvas, node.name, 0.0, plate_half_px() + NAME_GAP_PX, 11, SELECTION_COLOR)
