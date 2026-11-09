class_name LoginScreen
extends DialogCard
## Email/password login + register, plus "Play as guest" (the web client only auto-started a guest inside the itch.io
## embed; a native client has no embed, so it is an explicit button). Pure view: it emits what the player asked for.

signal login_requested(email: String, password: String)
signal register_requested(email: String, password: String)
signal guest_requested

@onready var _email: LabeledField = %Email
@onready var _password: LabeledField = %Password
@onready var _error: Label = %Error
@onready var _status: Label = %Status
@onready var _actions: Control = %Actions
@onready var _btn_login: Button = %BtnLogin
@onready var _btn_register: Button = %BtnRegister
@onready var _btn_guest: Button = %BtnGuest


func _ready() -> void:
	super._ready()
	_btn_login.pressed.connect(_emit_login)
	_btn_register.pressed.connect(func(): register_requested.emit(_email.text.strip_edges(), _password.text))
	_btn_guest.pressed.connect(func(): guest_requested.emit())
	_email.submitted.connect(func(_t: String): _password.focus())
	_password.submitted.connect(func(_t: String): _emit_login())
	set_error("")
	hide()


func open_screen() -> void:
	_set_form_visible(true)
	set_error("")
	show()
	_email.focus()


## Shows the card with only a status line (no form): "Telegram login..." while the automatic login runs. `open_screen` brings the form back.
func open_status(text: String) -> void:
	_set_form_visible(false)
	_status.text = text
	set_error("")
	show()


func _set_form_visible(form_visible: bool) -> void:
	for node in [_email, _password, _actions, _btn_guest]:
		(node as Control).visible = form_visible
	_status.visible = not form_visible
	if form_visible:
		_status.text = ""


func set_busy(busy: bool) -> void:
	_btn_login.disabled = busy
	_btn_register.disabled = busy
	_btn_guest.disabled = busy


func set_error(text: String) -> void:
	_error.text = text


func _emit_login() -> void:
	login_requested.emit(_email.text.strip_edges(), _password.text)
