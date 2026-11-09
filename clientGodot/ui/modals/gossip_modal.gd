class_name GossipModal
extends ModalWindow
## An NPC's gossip menu: a greeting and one row per thing you can do with them (take a quest, shop, craft), each
## with its quest-indicator glyph. There is deliberately no "back to the list" affordance: picking a row opens the
## matching window, and re-clicking the NPC reopens the menu (or goes straight to the single option).

signal quest_selected(quest_id: int)
## A non-quest option: its wire `kind` ("Merchant", "Craft"); the HUD maps it to the command that opens that NPC's window.
signal option_selected(kind: String)

const ROW_SCENE := preload("res://ui/components/list_row.tscn")

var _gossip: GossipModel = null

@onready var _greeting: Label = %Greeting
@onready var _list: VBoxContainer = %List


func _ready() -> void:
	super._ready()
	for child in _list.get_children():   # editor placeholders
		child.queue_free()


func bind(state: GameState) -> void:
	_gossip = state.gossip
	_gossip.opened.connect(_on_opened)
	_gossip.closed.connect(close_window)


func _on_opened() -> void:
	title = _gossip.npc_name if _gossip.npc_name != "" else "NPC"
	_greeting.text = _gossip.greeting_text
	_greeting.visible = _gossip.greeting_text != ""

	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()

	if _gossip.options.is_empty():
		_list.add_child(NoteLabel.make("They have nothing to say to you"))
	for opt in _gossip.options:
		var row: ListRow = ROW_SCENE.instantiate()
		_list.add_child(row)
		row.setup(Wire.text(opt, "name"), "Select", false, QuestIndicatorGlyphs.lookup(opt.get("indicator")))
		row.action_pressed.connect(func(): _select(opt))
	open_window()


func _select(opt: Dictionary) -> void:
	var kind := Wire.text(opt, "kind")
	if kind == "Quest":
		quest_selected.emit(int(opt.get("questId", 0)))
	elif kind != "":
		option_selected.emit(kind)
