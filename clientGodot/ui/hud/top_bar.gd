class_name TopBarView
extends Control
## Top-right strip: gold counter, inventory / quest-log toggles and the ☰ menu (journal, settings, switch character, log out). Emits
## intents only; GameHud decides what they do.

signal inventory_toggled
signal quest_log_toggled
signal journal_requested
signal settings_requested
signal change_character_requested
signal logout_requested

@onready var _gold: Label = %Gold
@onready var _btn_menu: Button = %BtnMenu
@onready var _dropdown: PanelContainer = %MenuDropdown
@onready var _btn_logout: Button = %BtnLogout


func _ready() -> void:
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	_dropdown.hide()
	%BtnInventory.pressed.connect(func(): inventory_toggled.emit())
	%BtnQuests.pressed.connect(func(): quest_log_toggled.emit())
	_btn_menu.pressed.connect(func(): _dropdown.visible = not _dropdown.visible)
	%BtnJournal.pressed.connect(func():
		_dropdown.hide()
		journal_requested.emit())
	%BtnSettings.pressed.connect(func():
		_dropdown.hide()
		settings_requested.emit())
	%BtnChangeChar.pressed.connect(func():
		_dropdown.hide()
		change_character_requested.emit())
	_btn_logout.pressed.connect(func():
		_dropdown.hide()
		logout_requested.emit())


func bind(state: GameState) -> void:
	state.self_player_changed.connect(_on_self_player_changed)
	state.reset_done.connect(func():
		_dropdown.hide()
		if state.self_player != null:
			set_gold(state.self_player.gold))
	if state.self_player != null:
		_on_self_player_changed(state.self_player)


func _on_self_player_changed(player: PlayerModel) -> void:
	player.changed.connect(func(): set_gold(player.gold))
	set_gold(player.gold)


func set_gold(gold: int) -> void:
	_gold.text = "💰 %d" % gold


## A guest's only credential is the session itself, so logging out would destroy the account with no warning:
## the button is removed rather than guarded by a confirm dialog.
func set_guest_mode(is_guest: bool) -> void:
	_btn_logout.visible = not is_guest


func _input(event: InputEvent) -> void:
	if _dropdown.visible and event is InputEventMouseButton and event.pressed:
		var p := get_global_mouse_position()
		if not _dropdown.get_global_rect().has_point(p) and not _btn_menu.get_global_rect().has_point(p):
			_dropdown.hide()
