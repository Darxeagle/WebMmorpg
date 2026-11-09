class_name ConfirmDialog
extends DialogCard
## Yes/No prompt over everything else (the web client's window.confirm). Not part of the ModalManager group on
## purpose: it opens FROM a window (abandoning a quest) and must not close it.
##
##   if await confirm.ask("Abandon quest \"X\"? Progress will be lost.", "Abandon"):
##       ...

signal _answered(accepted: bool)

var _asking := false

@onready var _message: Label = %Message
@onready var _ok: Button = %Ok
@onready var _cancel: Button = %Cancel


func _ready() -> void:
	super._ready()
	_ok.pressed.connect(func(): _answer(true))
	_cancel.pressed.connect(func(): _answer(false))
	%Scrim.gui_input.connect(func(e: InputEvent):
		if e is InputEventMouseButton and e.pressed:
			_answer(false))


## Shows the prompt and resolves true on the confirm button, false on Cancel / Escape / clicking outside.
func ask(message: String, ok_text: String = "Yes") -> bool:
	if _asking:
		return false
	_asking = true
	_message.text = message
	_ok.text = ok_text
	show()
	_ok.grab_focus()
	var accepted: bool = await _answered
	return accepted


func _answer(accepted: bool) -> void:
	if not _asking:
		return
	_asking = false
	hide()
	_answered.emit(accepted)


func _unhandled_key_input(event: InputEvent) -> void:
	if _asking and event is InputEventKey and event.pressed and event.keycode == KEY_ESCAPE:
		_answer(false)
		get_viewport().set_input_as_handled()
