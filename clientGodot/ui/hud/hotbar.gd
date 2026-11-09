class_name HotbarView
extends VBoxContainer
## Bottom-center skill bar: one HotbarSlot per DISPLAYED skill (HotbarModel.displayed_skills: the learned ones and the ones
## still locked until a level), in TemplateId order, which is also the order the number keys 1-9, 0 press. Above it the fading
## feedback line ("No target", "Not enough mana") and the ceremony toast (a freshly learned skill, a discovery, an achievement).
## Slots are rebuilt only when the catalog or the learned set changes; cooldown shading is recomputed every frame from timestamps.

signal cast_requested(template_id: int, force: bool)
## The slots were rebuilt (the phone layout re-stacks the HUD above the wrapped rows).
signal slots_changed

const SLOT_SCENE := preload("res://ui/components/hotbar_slot.tscn")
const FLASH_SECONDS := 1.5
## How long the ceremony toast ("Новый навык: ...", "Открыто: ...", "Достижение: ...") stays up.
const SKILL_TOAST_SECONDS := 3.0
## Ceremonies that land while the toast is still up are added as lines under it, the oldest dropping off past this many.
const TOAST_MAX_LINES := 3
## The phone layout keeps the hint line this much narrower than the wrapped slot rows (its panel's margins and a little air).
const HINT_LINE_MARGIN := 40.0

var _hotbar: HotbarModel = null
var _controls: ControlSettings = null
var _slots: Dictionary = {}   # templateId -> HotbarSlot

@onready var _flash: ToastLine = %Flash
@onready var _skill_toast: ToastLine = %SkillToast
@onready var _hint_line: HintLineView = %HintLine
@onready var _slot_row: Container = %Slots


func _ready() -> void:
	for child in _slot_row.get_children():   # editor placeholders
		child.queue_free()
	if Config.phone_layout:
		_use_wrapping_row()


## The phone layout (PhoneHud): the slots wrap into rows of PhoneHud.SLOT_PX squares across `wrap_width` instead of one 1050 px row.
func _use_wrapping_row() -> void:
	var flow := HFlowContainer.new()
	flow.alignment = FlowContainer.ALIGNMENT_CENTER
	flow.mouse_filter = Control.MOUSE_FILTER_IGNORE
	flow.add_theme_constant_override("h_separation", int(PhoneHud.SLOT_GAP))
	flow.add_theme_constant_override("v_separation", int(PhoneHud.SLOT_GAP))
	var index := _slot_row.get_index()
	remove_child(_slot_row)
	_slot_row.queue_free()
	add_child(flow)
	move_child(flow, index)
	_slot_row = flow


## The width the wrapping row of the phone layout may use (it is the bar's minimum width, the bar grows from the middle); no effect on the desktop row.
func set_wrap_width(width: float) -> void:
	if _slot_row is FlowContainer:
		custom_minimum_size.x = width
		_hint_line.max_width = width - HINT_LINE_MARGIN
		_skill_toast.max_width = width - HINT_LINE_MARGIN


func slot_count() -> int:
	return _slots.size()


func bind(state: GameState) -> void:
	_hotbar = state.hotbar
	_controls = state.controls
	_hotbar.changed.connect(_rebuild)
	_hotbar.flash_requested.connect(flash)
	_hotbar.skill_learned.connect(_on_skill_learned)
	state.discovery.discovery_unlocked.connect(func(entry: Dictionary): _show_ceremony(DiscoveryText.discovery_toast(entry)))
	state.discovery.achievement_unlocked.connect(func(entry: Dictionary): _show_ceremony(DiscoveryText.achievement_toast(entry)))
	_controls.changed.connect(_refresh_auto_marks)
	_hint_line.bind(state.hints)
	_rebuild()


func _rebuild() -> void:
	for child in _slot_row.get_children():
		_slot_row.remove_child(child)
		child.queue_free()
	_slots.clear()
	var shown := _hotbar.displayed_skills()
	for i in shown.size():
		var skill: Dictionary = shown[i]
		var slot: HotbarSlot = SLOT_SCENE.instantiate()
		_slot_row.add_child(slot)
		if _slot_row is FlowContainer:
			slot.custom_minimum_size = Vector2.ONE * PhoneHud.SLOT_PX
		slot.setup(skill, HotbarController.key_label_at(i))
		slot.set_locked(_hotbar.locked_level(int(skill["templateId"])))
		slot.cast_requested.connect(func(id: int, force: bool): cast_requested.emit(id, force))
		_slots[int(skill["templateId"])] = slot
	_refresh_auto_marks()
	slots_changed.emit()


## The "auto" corner mark shows on the skills Auto-battle may cast, wherever Auto-battle is on screen: in the joystick
## scheme, or in any scheme while it is running (the server casts them whatever the scheme).
func _refresh_auto_marks() -> void:
	var show_marks := _controls.shows_mode(ControlSettings.AutoMode.BATTLE)
	for template_id in _slots:
		var slot := _slots[template_id] as HotbarSlot
		slot.set_auto_marked(show_marks and not slot.is_locked() and _controls.is_auto_skill(template_id))


func _process(_delta: float) -> void:
	if _slots.is_empty():
		return
	var now := Clock.server_now_ms()
	for template_id in _slots:
		var cd: Dictionary = _hotbar.cooldown_start.get(template_id, {})
		var remaining := {} if cd.is_empty() else SkillUiMath.compute_cooldown_remaining(
				float(cd["castStart"]), float(cd["cooldownMs"]), now)
		(_slots[template_id] as HotbarSlot).set_cooldown(remaining)


## Brief ephemeral feedback for an action that had nothing else to show for itself: a fading line (a ToastLine).
func flash(text: String) -> void:
	_flash.show_text(text, FLASH_SECONDS)


## The skill ceremony: a toast naming the new skill and the key that casts it (just the name where there are no number keys:
## the phone layout and the joystick scheme), and a pulse of its slot.
func _on_skill_learned(skill: Dictionary) -> void:
	var template_id := int(skill.get("templateId", 0))
	var has_keys := not Config.phone_layout and not _controls.is_joystick()
	var key := HotbarController.key_label_at(_hotbar.slot_index(template_id)) if has_keys else ""
	_show_ceremony(skill_toast_text(String(skill.get("name", "")), key))
	if _slots.has(template_id):
		(_slots[template_id] as HotbarSlot).pulse()


## The ceremony toast (the skill_toast.tscn line: a new skill, a discovery, an achievement). One that lands while another is still up
## stacks under it instead of replacing it (a level-up often unlocks a skill and a discovery together).
func _show_ceremony(text: String) -> void:
	var lines: PackedStringArray = _skill_toast.text().split("\n") if _skill_toast.visible else PackedStringArray()
	lines.append(text)
	while lines.size() > TOAST_MAX_LINES:
		lines.remove_at(0)
	_skill_toast.show_text("\n".join(lines), SKILL_TOAST_SECONDS)


## "Новый навык: <name>! Клавиша N", or just "Новый навык: <name>!" when `key` is empty.
static func skill_toast_text(skill_name: String, key: String) -> String:
	var text := "Новый навык: %s!" % skill_name
	return text if key == "" else "%s Клавиша %s" % [text, key]
