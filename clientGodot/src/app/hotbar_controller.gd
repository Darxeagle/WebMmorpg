class_name HotbarController
extends RefCounted
## Skill activation: hotbar clicks / number keys, plus the two-step aim flow for ground-targeted skills.
## Dispatches by each skill's own RequiresTarget / IsGroundTargeted flags from the SkillCatalog:
##   - a targeted skill reuses whatever is selected (the same target auto-attack uses) or flashes "No target";
##   - a plain self / around-self skill casts immediately;
##   - a ground-targeted skill arms an aiming reticle instead (see confirm_aim / cancel_aim);
##   - a skill the character has not learned sends nothing: a locked slot flashes the level it opens at.

## The armed ground skill or the reticle preview changed (the world view redraws the reticle).
signal aim_changed

## Hotbar keybinds: the key -> the slot it presses, counted among the DISPLAYED skills (HotbarModel.displayed_skills; a
## hidden skill takes no key, a locked slot keeps its own): '1'-'9' then '0' for the 10th.
const KEY_TO_SLOT := {
	KEY_1: 0, KEY_2: 1, KEY_3: 2, KEY_4: 3, KEY_5: 4,
	KEY_6: 5, KEY_7: 6, KEY_8: 7, KEY_9: 8, KEY_0: 9,
	# The numpad digits mean the same thing (a browser reports both as e.key "1".."0").
	KEY_KP_1: 0, KEY_KP_2: 1, KEY_KP_3: 2, KEY_KP_4: 3, KEY_KP_5: 4,
	KEY_KP_6: 5, KEY_KP_7: 6, KEY_KP_8: 7, KEY_KP_9: 8, KEY_KP_0: 9,
}
## The label of each key, by slot index.
const KEY_LABELS := ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]

## The SkillCatalog entry itself (not just its id): the aiming preview needs its radius every mouse move.
var pending_skill: Dictionary = {}
## { x, y, radius } of the aiming reticle in world space, {} while not aiming.
var preview: Dictionary = {}

var _state: GameState
var _commands: GameCommands


func _init(state: GameState, commands: GameCommands) -> void:
	_state = state
	_commands = commands


func is_aiming() -> bool:
	return not pending_skill.is_empty()


## The templateId of the slot a key presses; 0 when the key isn't a hotbar key or its slot is empty.
func template_for_key(keycode: int) -> int:
	var index: int = KEY_TO_SLOT.get(keycode, -1)
	var shown := _state.hotbar.displayed_skills()
	if index < 0 or index >= shown.size():
		return 0
	return int(shown[index].get("templateId", 0))


## The label ("1".."0") of the key of slot `index` (0-based); "" past the tenth.
static func key_label_at(index: int) -> String:
	return KEY_LABELS[index] if index >= 0 and index < KEY_LABELS.size() else ""


## The label of the key that casts a skill; "" when the skill has no slot or its slot has no key.
func key_label_for(template_id: int) -> String:
	return key_label_at(_state.hotbar.slot_index(template_id))


## `force`: true if Ctrl or Shift was held at the moment of THIS activation. OR'd with the target's own remembered
## force flag so either gesture works: pre-selecting with Ctrl/Shift+right-click, or holding a modifier while
## pressing the hotbar key / clicking the slot.
##
## In the joystick scheme pressing the slot of the ground skill that is already armed CANCELS the aim instead of arming
## it again (a touch player has no right-click or Escape; decision 25). The mouse scheme keeps re-arming.
func activate_slot(template_id: int, force: bool = false) -> void:
	var skill := _state.hotbar.get_skill(template_id)
	if skill.is_empty():
		return
	if not _state.hotbar.is_learned(template_id):
		var level := _state.hotbar.locked_level(template_id)
		if level > 0:
			_state.hotbar.flash(HotbarModel.unlock_text(level))
		return
	var retap := _state.controls.is_joystick() and is_aiming() and int(pending_skill.get("templateId", 0)) == template_id
	cancel_aim()
	if retap:
		return

	if bool(skill.get("requiresTarget", false)):
		var t := _state.targeting
		if not t.has_target():
			_state.hotbar.flash("No target")
			return
		_commands.cast_skill_start(template_id, t.target_id, null, t.target_force or force)
		return

	if bool(skill.get("isGroundTargeted", false)):
		pending_skill = skill
		if _state.controls.is_joystick() and _state.self_player != null:
			# A touch has no hovering cursor to place the reticle: it starts at the player's feet, so "armed" is visible.
			update_aim(_state.self_player.position_at(Clock.now_ms(), Clock.offset_ms))
		else:
			aim_changed.emit()
		return

	_commands.cast_skill_start(template_id)


## Follows the cursor while a ground skill is armed; no-op the rest of the time.
func update_aim(world_pos: Vector2) -> void:
	if not is_aiming():
		return
	preview = SkillUiMath.compute_ground_target_preview(pending_skill, world_pos)
	aim_changed.emit()


## Confirms the armed ground skill at a world point (sent as CastSkillStart.pos, no targetId). Clears the aim
## optimistically: no waiting on a server round-trip to update local UI.
func confirm_aim(world_pos: Vector2) -> void:
	if not is_aiming():
		return
	var skill := pending_skill
	_clear_aim()
	_commands.cast_skill_start(int(skill.get("templateId", 0)), null, world_pos)


## Escape / right-click while aiming: cancels without ever sending a cast.
func cancel_aim() -> void:
	if not is_aiming() and preview.is_empty():
		return
	_clear_aim()


func _clear_aim() -> void:
	pending_skill = {}
	preview = {}
	aim_changed.emit()
