class_name HotbarSlot
extends Button
## One skill slot: key hint, skill name, mana cost and a bottom-up cooldown shade with a seconds readout. A skill the character
## has not learned yet is a locked slot (set_locked): dimmed, a lock mark and the level it opens at instead of the mana cost.
## Clicking casts; Ctrl or Shift held on the click force-casts (the one gesture a browser can't hijack, and the
## same modifier convention as force-attacking by right-click).

signal cast_requested(template_id: int, force: bool)

## The styleboxes a pulse lights (the ones a button draws in its states).
const PULSE_STYLES := ["normal", "hover", "pressed", "hover_pressed"]
const LOCKED_TINT := Color(0.55, 0.55, 0.55, 1.0)

var template_id: int = 0
var _tooltip_content: Dictionary = {}
var _meta_text := ""
var _auto_marked := false
var _locked_level := 0

@onready var _key: Label = %Key
@onready var _name: Label = %Name
@onready var _mana: Label = %Mana
@onready var _cooldown: ColorRect = %Cooldown
@onready var _cooldown_text: Label = %CooldownText
@onready var _auto_mark: Label = %AutoMark
@onready var _lock_mark: Label = %LockMark
@onready var _lock_level: Label = %LockLevel


func _ready() -> void:
	_auto_mark.visible = _auto_marked
	_show_lock()


## skill = a SkillCatalog entry; `key_label` = "1".."0".
func setup(skill: Dictionary, key_label: String) -> void:
	if not is_node_ready():
		await ready
	template_id = int(skill.get("templateId", 0))
	_key.text = key_label
	_name.text = String(skill.get("name", ""))
	var mana_cost := float(skill.get("manaCost", 0))
	_mana.text = "%s MP" % Fmt.num(mana_cost) if mana_cost > 0.0 else ""

	var meta_parts: Array = []
	if mana_cost > 0.0:
		meta_parts.append("%s mana" % Fmt.num(mana_cost))
	if float(skill.get("cooldownMs", 0)) > 0.0:
		meta_parts.append("cooldown %ss" % Fmt.seconds(float(skill["cooldownMs"])))
	if float(skill.get("range", 0)) > 0.0:
		meta_parts.append("range %s" % Fmt.num(skill["range"]))
	_meta_text = " · ".join(meta_parts)
	_tooltip_content = {
		"name": _name.text,
		"meta": _meta_text,
		# tooltipLines arrives pre-composed from the server (SkillTooltipFormatter over the skill's own effect tree).
		"lines": skill.get("tooltipLines", []),
	}
	tooltip_text = _name.text
	set_cooldown({})
	_show_lock()


## Locks the slot until character level `level` (a skill not learned yet), or unlocks it with 0. A locked slot still takes
## clicks: the controller answers them with "Откроется на уровне N" and sends no cast.
func set_locked(level: int) -> void:
	_locked_level = maxi(level, 0)
	_show_lock()


func is_locked() -> bool:
	return _locked_level > 0


## The level a locked slot opens at; 0 when it is not locked.
func locked_level() -> int:
	return _locked_level


func _show_lock() -> void:
	if not is_node_ready():
		return
	var locked := is_locked()
	modulate = LOCKED_TINT if locked else Color.WHITE
	_lock_mark.visible = locked
	_lock_level.visible = locked
	_lock_level.text = HotbarModel.unlock_label(_locked_level) if locked else ""
	_mana.visible = not locked
	if _tooltip_content.is_empty():
		return
	var unlock_text := HotbarModel.unlock_text(_locked_level)
	var meta := _meta_text if not locked else unlock_text if _meta_text == "" else "%s · %s" % [unlock_text, _meta_text]
	_tooltip_content["meta"] = meta


## A short gold glow around the slot: the skill in it was just learned. Lifted above its neighbours while it lasts, since the
## glow spreads over them.
func pulse() -> void:
	z_index = 1
	GlowPulse.play(self, PULSE_STYLES).finished.connect(func(): z_index = 0)


## The small "auto" corner mark: Auto-battle may cast this skill (the view decides, from ControlSettings).
func set_auto_marked(marked: bool) -> void:
	_auto_marked = marked
	if is_node_ready():
		_auto_mark.visible = marked


func is_auto_marked() -> bool:
	return _auto_marked


## `cooldown` = SkillUiMath.compute_cooldown_remaining(...) or {} when the slot is ready.
func set_cooldown(cooldown: Dictionary) -> void:
	if not is_node_ready():
		return
	if cooldown.is_empty():
		_cooldown.anchor_top = 1.0
		_cooldown_text.text = ""
	else:
		_cooldown.anchor_top = 1.0 - float(cooldown["ratio"])
		_cooldown_text.text = Fmt.seconds(float(cooldown["remaining_ms"]))


## A real left press or a real touch casts, once: PointerInput.claim_press ignores the mouse event the engine emulates from
## a touch, so a first finger (touch + its mouse twin) does not cast twice, and a second finger (touch only, while the
## first one holds the stick) casts at all. A touch carries no modifier keys.
func _gui_input(event: InputEvent) -> void:
	if PointerInput.claim_press(self, event):
		var force: bool = event is InputEventWithModifiers and (event.ctrl_pressed or event.shift_pressed)
		cast_requested.emit(template_id, force)


func _make_custom_tooltip(_for_text: String) -> Object:
	return TooltipBox.make(_tooltip_content) if not _tooltip_content.is_empty() else null
