class_name LabeledField
extends VBoxContainer
## A small caption above a text input (the login / create-character form fields).

signal submitted(text: String)
signal text_edited(text: String)

@export var label_text: String = "Field":
	set(value):
		label_text = value
		if is_node_ready():
			%Label.text = value
@export var placeholder: String = "":
	set(value):
		placeholder = value
		if is_node_ready():
			%Edit.placeholder_text = value
## Hide the typed characters (passwords).
@export var secret: bool = false:
	set(value):
		secret = value
		if is_node_ready():
			%Edit.secret = value
@export var max_length: int = 0:
	set(value):
		max_length = value
		if is_node_ready():
			%Edit.max_length = value

var text: String:
	get:
		return %Edit.text if is_node_ready() else ""
	set(value):
		if is_node_ready():
			%Edit.text = value


func _ready() -> void:
	%Label.text = label_text
	%Edit.placeholder_text = placeholder
	%Edit.secret = secret
	%Edit.max_length = max_length
	%Edit.text_submitted.connect(func(t: String): submitted.emit(t))
	%Edit.text_changed.connect(func(t: String): text_edited.emit(t))


func focus() -> void:
	%Edit.grab_focus()


func clear() -> void:
	%Edit.clear()
