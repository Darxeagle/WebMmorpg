class_name CharacterSelectScreen
extends Control
## Character lobby: up to 7 character cards plus a "+ Create" card, Enter World / Log Out, and a modal for naming a
## new character. Pure view: it emits intents; App talks to the server.

signal enter_world_requested(character_id: int)
signal create_requested(character_name: String)
signal logout_requested

const SLOT_SCENE := preload("res://ui/components/character_slot.tscn")
const MAX_SLOTS := 7

var _characters: Array = []
var _selected_id: int = Wire.NO_ID

@onready var _slots: HFlowContainer = %Slots
@onready var _error: Label = %Error
@onready var _btn_enter: Button = %BtnEnterWorld
@onready var _btn_logout: Button = %BtnLogout
@onready var _new_dialog: NewCharacterDialog = %NewCharacterDialog


func _ready() -> void:
	for child in _slots.get_children():   # editor placeholders
		child.queue_free()
	_btn_enter.pressed.connect(func():
		if _selected_id != Wire.NO_ID:
			enter_world_requested.emit(_selected_id))
	_btn_logout.pressed.connect(func(): logout_requested.emit())
	_new_dialog.create_requested.connect(func(character_name: String): create_requested.emit(character_name))
	set_error("")
	hide()


func open_screen() -> void:
	show()


func set_characters(characters: Array) -> void:
	_characters = characters
	_selected_id = Wire.NO_ID
	_render()


func set_error(text: String) -> void:
	_error.text = text


## A guest's logout would destroy their only credential with zero warning, so the button is removed entirely
## instead of being guarded by a confirm dialog.
func set_guest_mode(is_guest: bool) -> void:
	_btn_logout.visible = not is_guest


func open_create_modal(suggested_name: String = "") -> void:
	_new_dialog.open_dialog(suggested_name)


func close_create_modal() -> void:
	_new_dialog.close_dialog()


func set_create_error(text: String) -> void:
	_new_dialog.set_error(text)


func set_create_busy(busy: bool) -> void:
	_new_dialog.set_busy(busy)


func _render() -> void:
	for child in _slots.get_children():
		_slots.remove_child(child)
		child.queue_free()

	for c in _characters:
		var slot: CharacterSlot = SLOT_SCENE.instantiate()
		_slots.add_child(slot)
		slot.setup_character(c)
		var id := Wire.id(c.get("id", 0))
		slot.set_pressed_no_signal(id == _selected_id)
		slot.pressed.connect(func(): _select(id))

	if _characters.size() < MAX_SLOTS:
		var empty: CharacterSlot = SLOT_SCENE.instantiate()
		_slots.add_child(empty)
		empty.setup_empty()
		empty.pressed.connect(open_create_modal)

	_btn_enter.disabled = _selected_id == Wire.NO_ID


func _select(id: int) -> void:
	_selected_id = id
	for slot in _slots.get_children():
		if slot is CharacterSlot and not slot.is_empty_slot:
			slot.set_pressed_no_signal(slot.character_id == _selected_id)
	_btn_enter.disabled = false
