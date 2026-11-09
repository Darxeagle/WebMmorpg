class_name AccountLinkDialog
extends DialogCard
## "Save your progress": the in-game way for a guest to attach an account. Replaces the itch.io OAuth button the web
## client's guest nag opened. Logging in / registering while holding a guest session sends the guest's tokens along
## as a claim (AuthClient.guest_claim_fields), and App decides how a merge/switch outcome is handled.

signal login_requested(email: String, password: String)
signal register_requested(email: String, password: String)

@onready var _email: LabeledField = %Email
@onready var _password: LabeledField = %Password
@onready var _error: Label = %Error
@onready var _btn_login: Button = %BtnLogin
@onready var _btn_register: Button = %BtnRegister


func _ready() -> void:
	super._ready()
	_btn_login.pressed.connect(_emit_login)
	_btn_register.pressed.connect(func(): register_requested.emit(_email.text.strip_edges(), _password.text))
	%BtnCancel.pressed.connect(close_dialog)
	_email.submitted.connect(func(_t: String): _password.focus())
	_password.submitted.connect(func(_t: String): _emit_login())
	%Scrim.gui_input.connect(func(e: InputEvent):
		if e is InputEventMouseButton and e.pressed:
			close_dialog())


func open_dialog() -> void:
	set_error("")
	_email.clear()
	_password.clear()
	show()
	_email.focus()


func close_dialog() -> void:
	hide()


func set_busy(busy: bool) -> void:
	_btn_login.disabled = busy
	_btn_register.disabled = busy


func set_error(text: String) -> void:
	_error.text = text


func _emit_login() -> void:
	login_requested.emit(_email.text.strip_edges(), _password.text)


func _unhandled_key_input(event: InputEvent) -> void:
	if visible and event is InputEventKey and event.pressed and event.keycode == KEY_ESCAPE:
		close_dialog()
		get_viewport().set_input_as_handled()
