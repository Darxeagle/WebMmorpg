class_name SkillCheckRow
extends CheckBox
## One line of the Settings window's "Auto-battle skills" list: the skill's name and a checkbox saying whether
## Auto-battle may cast it. Emits intent only; the window writes ControlSettings.

signal marked_changed(template_id: int, marked: bool)

var template_id: int = 0


func _ready() -> void:
	toggled.connect(func(on: bool): marked_changed.emit(template_id, on))


## skill = a SkillCatalog entry. Setting the state here never emits (the row is mirroring the model).
func setup(skill: Dictionary, marked: bool) -> void:
	template_id = int(skill.get("templateId", 0))
	text = String(skill.get("name", ""))
	set_pressed_no_signal(marked)
