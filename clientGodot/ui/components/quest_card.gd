class_name QuestCard
extends PanelContainer
## One quest-log entry: name + status, resolved objective, description, progress bar, Abandon button (active only).

signal abandon_pressed(quest_id: int, quest_name: String)

var quest_id: int = -1
var _quest_name: String = ""

@onready var _title: Label = %Name
@onready var _tag: Label = %Tag
@onready var _objective: Label = %Objective
@onready var _turn_in: Label = %TurnIn
@onready var _desc: Label = %Desc
@onready var _bar: StatBar = %Bar
@onready var _abandon: Button = %Abandon


func _ready() -> void:
	_abandon.pressed.connect(func(): abandon_pressed.emit(quest_id, _quest_name))


## q = a QuestLog entry ({ questId, name, description, state, objectiveKind, objectiveTargetName, progress, target,
## turnInNpcName, readyToTurnIn, repeatable, timesCompleted }; the last four are absent on an older server). A repeatable quest
## wears the "Повторяемое" tag; handed in, it reads "Выполнено сегодня" (and "Выполнено N раза" under it after the second time).
func setup(q: Dictionary) -> void:
	if not is_node_ready():
		await ready
	quest_id = int(q.get("questId", -1))
	_quest_name = String(q.get("name", ""))
	var completed := String(q.get("state", "")) == "Completed"
	var has_objective := QuestObjectiveText.has_objective(q)
	var status := QuestObjectiveText.completed_status(q) if completed else "%s/%s" % [Fmt.num(q.get("progress", 0)), Fmt.num(q.get("target", 0))]
	if not completed and not has_objective:
		status = "ready" if Wire.flag(q, "readyToTurnIn") else "active"   # never "0/0"
	_title.text = "%s — %s" % [_quest_name, status]
	var tag := QuestObjectiveText.repeatable_tag(q)
	_tag.text = tag
	_tag.visible = tag != ""

	var objective := QuestObjectiveText.objective_target_label(q)
	_objective.text = objective
	_objective.visible = objective != ""
	var turn_in := QuestObjectiveText.log_turn_in_hint(q)
	_turn_in.text = turn_in
	_turn_in.visible = turn_in != ""
	_desc.text = Wire.text(q, "description")
	_bar.visible = completed or has_objective
	_bar.set_ratio(1.0 if completed else maxf(0.0, QuestObjectiveText.progress_ratio(q)))
	_abandon.visible = not completed
