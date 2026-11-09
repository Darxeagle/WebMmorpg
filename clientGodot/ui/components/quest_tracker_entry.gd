class_name QuestTrackerEntry
extends PanelContainer
## One line pair of the always-visible quest tracker: quest name over "Kill: Keltir (0/3)", or "Turn in to <NPC>" for a quest
## with no objective.

@onready var _name: Label = %Name
@onready var _tag: Label = %Tag
@onready var _objective: Label = %Objective


func setup(q: Dictionary) -> void:
	if not is_node_ready():
		await ready
	_name.text = String(q.get("name", ""))
	var tag := QuestObjectiveText.repeatable_tag(q)
	_tag.text = tag
	_tag.visible = tag != ""
	var line := QuestObjectiveText.tracker_text(q)
	_objective.text = line
	_objective.visible = line != ""
