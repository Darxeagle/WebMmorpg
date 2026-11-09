class_name SettingsModal
extends ModalWindow
## The Settings window (☰ menu -> Settings): the control scheme (Mouse / Joystick) and the list of skills Auto-battle may
## cast. It only reads and writes ControlSettings, which the Session persists; nothing here talks to the server.

const ROW_SCENE := preload("res://ui/components/skill_check_row.tscn")
## Mouse, Joystick: ControlSettings.SCHEME_* in the scheme strip's button order.
const SCHEMES: Array[StringName] = [ControlSettings.SCHEME_MOUSE, ControlSettings.SCHEME_JOYSTICK]

var _state: GameState = null

@onready var _scheme_strip: ToggleStrip = %SchemeRow
@onready var _list: VBoxContainer = %SkillList
@onready var _show_hints: CheckBox = %ShowHintsRow
@onready var _btn_reset_hints: Button = %BtnResetHints


func _ready() -> void:
	super._ready()
	for child in _list.get_children():   # editor placeholders
		child.queue_free()
	_scheme_strip.chosen.connect(func(index: int): _state.controls.set_scheme(SCHEMES[index]))
	_show_hints.toggled.connect(func(on: bool): _state.hints.set_enabled(on))
	_btn_reset_hints.pressed.connect(func(): _state.hints.reset_seen())


func bind(state: GameState) -> void:
	_state = state
	state.controls.scheme_changed.connect(func(_scheme: StringName): _sync_scheme())
	state.controls.auto_skills_changed.connect(_sync_marks)
	state.hotbar.changed.connect(_render_skills)
	state.hints.enabled_changed.connect(func(_on: bool): _sync_hints())
	_sync_scheme()
	_sync_hints()
	_render_skills()


## The "Show hints" tick follows the character's switch (it is loaded after the window was built, and per character).
func _sync_hints() -> void:
	_show_hints.set_pressed_no_signal(_state.hints.enabled)


## The skills the player may mark: the LEARNED hotbar skills (everything when the server sends no learned list), not the
## auto-attack swings (Combat) or monster skills. A ticked skill the character has not learned yet is not listed; the
## server skips it at cast time (AutoBattleLink keeps sending the stored ticks), so it starts working the moment it is learned.
func listed_skills() -> Array:
	return _state.hotbar.usable_skills()


func _sync_scheme() -> void:
	_scheme_strip.select(SCHEMES.find(ControlSettings.SCHEME_JOYSTICK if _state.controls.is_joystick() else ControlSettings.SCHEME_MOUSE))


## Rebuilt when the catalog changes (a new character, a reconnect).
func _render_skills() -> void:
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	var skills := listed_skills()
	if skills.is_empty():
		_list.add_child(NoteLabel.make("No skills yet"))
	for skill in skills:
		var row: SkillCheckRow = ROW_SCENE.instantiate()
		_list.add_child(row)
		row.setup(skill, _state.controls.is_auto_skill(int(skill["templateId"])))
		row.marked_changed.connect(func(template_id: int, marked: bool): _state.controls.set_auto_skill(template_id, marked))


## The marks changed (ticked here, or loaded from the stored preferences): the rows follow in place, so the one being
## ticked is not torn down under the finger.
func _sync_marks() -> void:
	for row in _list.get_children():
		if row is SkillCheckRow:
			row.set_pressed_no_signal(_state.controls.is_auto_skill(row.template_id))
