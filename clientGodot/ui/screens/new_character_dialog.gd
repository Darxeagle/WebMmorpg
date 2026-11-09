class_name NewCharacterDialog
extends DialogCard
## "New Character": one name field, Create / Cancel. Pure view like the screen around it - it emits the name the
## player typed and the character screen (via App) decides what the server said about it.

signal create_requested(character_name: String)

@onready var _new_name: LabeledField = %NewName
@onready var _error: Label = %CreateError
@onready var _btn_create: Button = %BtnCreate


func _ready() -> void:
	super._ready()
	_btn_create.pressed.connect(_emit_create)
	%BtnCancel.pressed.connect(close_dialog)
	_new_name.submitted.connect(func(_t: String): _emit_create())


func open_dialog(suggested_name: String = "") -> void:
	_new_name.clear()
	_new_name.text = suggested_name
	set_error("")
	show()
	_new_name.focus()


func close_dialog() -> void:
	hide()


func set_error(text: String) -> void:
	_error.text = text


func set_busy(busy: bool) -> void:
	_btn_create.disabled = busy


func _emit_create() -> void:
	create_requested.emit(_new_name.text.strip_edges())
