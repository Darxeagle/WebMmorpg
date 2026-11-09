class_name ChatPanelView
extends VBoxContainer
## Bottom-left proximity chat: scrolling log + input line. A persistent HUD element (not a modal): chat is something
## players want visible while playing, so it never dims the screen or excludes other windows.
## Enter focuses the input from anywhere; Enter in the input sends and hands the keyboard back to the game
## (so the hotbar number keys work again straight away).

signal message_submitted(text: String)

const MAX_LINES := 200   # caps the log widget too, not just ChatModel's own array

var _chat: ChatModel = null

@onready var _log: RichTextLabel = %Log
@onready var _input: LineEdit = %Input


func _ready() -> void:
	_log.clear()
	_input.text_submitted.connect(_on_submitted)


func bind(state: GameState) -> void:
	_chat = state.chat
	_chat.message_added.connect(_add_message)
	_chat.cleared.connect(_log.clear)
	_log.clear()
	for msg in _chat.messages:
		_add_message(msg)


func _add_message(msg: Dictionary) -> void:
	_log.push_color(Color("#d4b96a"))
	_log.push_bold()
	_log.add_text("%s: " % Wire.text(msg, "senderName"))
	_log.pop()
	_log.pop()
	# add_text never interprets BBCode, so player-typed "[b]" can't format (or break) the log.
	_log.add_text(Wire.text(msg, "text"))
	_log.newline()
	while _log.get_paragraph_count() > MAX_LINES:
		_log.remove_paragraph(0)


func _on_submitted(text: String) -> void:
	var trimmed := text.strip_edges()
	_input.clear()
	_input.release_focus()
	if trimmed != "":
		message_submitted.emit(trimmed)


func _unhandled_key_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo \
			and (event.keycode == KEY_ENTER or event.keycode == KEY_KP_ENTER) and not _input.has_focus():
		_input.grab_focus()
		get_viewport().set_input_as_handled()
