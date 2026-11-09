class_name QuestTrackerView
extends VBoxContainer
## Always-visible right-hand list of the player's Active quests on faint scrims (no panel of its own, so empty space
## stays see-through). There is no map scoping in the quest data model, so "current" just means every Active quest;
## Completed ones are left to the quest log window.

const ENTRY_SCENE := preload("res://ui/components/quest_tracker_entry.tscn")

var _quest: QuestModel = null


func _ready() -> void:
	for child in get_children():   # editor placeholders
		child.queue_free()


func bind(state: GameState) -> void:
	_quest = state.quest
	_quest.log_changed.connect(_rebuild)
	_rebuild()


## Rebuilds the whole (short) list on every change instead of diffing entry by entry.
func _rebuild() -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()
	for q in _quest.active_quests():
		var entry: QuestTrackerEntry = ENTRY_SCENE.instantiate()
		add_child(entry)
		entry.setup(q)
