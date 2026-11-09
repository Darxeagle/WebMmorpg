class_name GroundItemView
extends TokenView
## Loot lying on the ground: a small gold crate (ProcTextures.crate()) standing on the item's position like any other
## token billboard, with its name below it on the plate ("x3" for stacks), ringed in yellow while it is the player's
## current interact target. No halo. Pickable through the TokenView contract (the picker's minimum click size keeps a
## 12 px crate easy to hit). ground_item_view.tscn inherits token_view.tscn.

## The label's baseline below the crate's centre: 6 px half crate + 14 = the 20 px the 2D client used.
const LABEL_GAP_PX := 14.0

var item: GroundItemModel = null


func bind(p_item: GroundItemModel, p_state: GameState) -> void:
	item = p_item
	state = p_state
	_update_position()


## What the plate writes under the crate: the name, plus " xN" for a stack of more than one.
func label_text() -> String:
	if item == null:
		return ""
	return "%s x%d" % [item.name, item.count] if item.stackable and item.count > 1 else item.name


func _server_position() -> Vector2:
	return item.pos


## Loot has no hostility colour: under the base-disc token style it keeps the plain ink wash.
func shadow_color() -> Color:
	return Color(0.0, 0.0, 0.0, 0.0)


func _sprite_texture() -> Texture2D:
	return ProcTextures.crate()


func _is_selected() -> bool:
	var t := state.targeting
	return t.interact_kind == TargetingState.INTERACT_ITEM and t.interact_id == item.id


## The plate is anchored to the crate itself (its centre), not to the 72 px actor reference.
func _plate_height_px() -> float:
	return float(ProcTextures.CRATE_SIZE.y)


func draw_over(canvas: CanvasItem) -> void:
	if item.name != "":
		WorldFonts.draw_centered(canvas, label_text(), 0.0, plate_half_px() + LABEL_GAP_PX, 11, SELECTION_COLOR)
