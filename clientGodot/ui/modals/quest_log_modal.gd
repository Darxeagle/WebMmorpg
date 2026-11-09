class_name QuestLogModal
extends ModalWindow
## The player's whole quest log (active and completed), toggled by the 📜 button. Independent of whether a quest
## dialogue is open. Abandoning goes through the HUD's confirm prompt.

signal abandon_requested(quest_id: int, quest_name: String)

const CARD_SCENE := preload("res://ui/components/quest_card.tscn")

var _quest: QuestModel = null

@onready var _list: VBoxContainer = %List


func _ready() -> void:
	super._ready()
	for child in _list.get_children():   # editor placeholders
		child.queue_free()


func bind(state: GameState) -> void:
	_quest = state.quest
	_quest.log_changed.connect(_render)
	_render()


func _render() -> void:
	for child in _list.get_children():
		_list.remove_child(child)
		child.queue_free()
	if _quest.log.is_empty():
		_list.add_child(NoteLabel.make("No quests"))
		return
	for q in _quest.log:
		var card: QuestCard = CARD_SCENE.instantiate()
		_list.add_child(card)
		card.setup(q)
		card.abandon_pressed.connect(func(id: int, quest_name: String): abandon_requested.emit(id, quest_name))
