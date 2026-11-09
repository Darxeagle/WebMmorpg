class_name QuestDialogueModal
extends ModalWindow
## The WoW-style single-quest window: optional scene art, the quest name, its resolved objective, the spoken offer
## text, the plain "what to do" description, a progress bar for an accepted quest, the reward line and one primary
## action pinned at the bottom, plus Abandon for an active quest. Three views of the one quest:
##   * offer: the spoken offer, "Accept", and "Hand in to <NPC>" when the offer names a different finisher;
##   * in progress (accepted, not finished): objective, description, progress bar, a "Report to <NPC>" line when somebody
##     else finishes it, and a disabled "In progress" button;
##   * completion (accepted and `readyToTurnIn`): quest name, the finisher's `completionText` (no prose block when it is
##     absent/empty), the reward and a primary "Complete Quest" button that emits turn_in_requested.
##
## It only opens when there is exactly ONE quest (offerable + active combined) to show; with 2+ the window closes and
## re-clicking the NPC reaches the gossip menu. The window never closes itself on a click: a failed accept keeps it up,
## and the server's NpcDialogueClose (after a successful accept / turn-in) is what closes it (QuestModel.close_dialogue_of).

signal accept_requested(quest_id: int)
signal turn_in_requested(quest_id: int)
## Abandon was pressed; the HUD confirms before sending (abandoning discards all progress).
signal abandon_requested(quest_id: int, quest_name: String)

var _quest: QuestModel = null
var _quest_id: int = -1
var _is_active := false
var _quest_name := ""

@onready var _image: TextureRect = %Image
@onready var _quest_title: Label = %QuestName
@onready var _tag: Label = %Tag
@onready var _objective: Label = %Objective
@onready var _flavor: Label = %FlavorText
@onready var _desc: Label = %Desc
@onready var _progress: VBoxContainer = %Progress
@onready var _progress_label: Label = %ProgressLabel
@onready var _progress_bar: StatBar = %ProgressBar
@onready var _report_hint: Label = %ReportHint
@onready var _reward: Label = %Reward
@onready var _accept: Button = %AcceptButton
@onready var _abandon: Button = %AbandonButton

var _image_url := ""


func _ready() -> void:
	super._ready()
	_accept.pressed.connect(func():
		if _quest_id == -1:
			return
		if _is_active:
			turn_in_requested.emit(_quest_id)
		else:
			accept_requested.emit(_quest_id))
	_abandon.pressed.connect(func():
		if _quest_id != -1:
			abandon_requested.emit(_quest_id, _quest_name))
	Assets.texture_loaded.connect(_on_texture_loaded)


func bind(state: GameState) -> void:
	_quest = state.quest
	_quest.dialogue_changed.connect(_on_dialogue_changed)


func _on_dialogue_changed() -> void:
	if not _quest.has_dialogue():
		close_window()
		return
	title = _quest.npc_name if _quest.npc_name != "" else "NPC"
	var total := _quest.offerable.size() + _quest.active.size()
	if total != 1:
		close_window()
		return
	var is_active := _quest.active.size() == 1
	_render_hero(_quest.active[0] if is_active else _quest.offerable[0], is_active)
	open_window()


## q is either the offerable shape ({questId, name, description, text, imageLink, minLevel, meetsLevel, objective*,
## reward*}) or the active shape ({..., progress, target, readyToTurnIn, rewardExp, completionText, turnInNpcName}:
## no text/imageLink, and `description` is already the in-progress flavor). `text`/`imageLink` are usually empty even
## for an offer; the flavor block is then simply hidden rather than duplicating `description`, which always gets its
## own plain block. A quest with no objective (QuestObjectiveText.has_objective) has no objective line and no progress bar in any view.
func _render_hero(q: Dictionary, is_active: bool) -> void:
	_quest_id = int(q.get("questId", -1))
	_is_active = is_active
	_quest_name = Wire.text(q, "name")
	_quest_title.text = _quest_name
	var tag := QuestObjectiveText.repeatable_tag(q)   # "Повторяемое" on a bounty, in every view
	_tag.text = tag
	_tag.visible = tag != ""
	var completion := is_active and Wire.flag(q, "readyToTurnIn")

	var objective := "" if completion else QuestObjectiveText.objective_target_label(q)
	_objective.text = objective
	_objective.visible = objective != ""
	# The prose block: the finisher's completion text in the completion view, the spoken offer otherwise.
	var flavor := Wire.text(q, "completionText" if completion else "text")
	_flavor.text = flavor
	_flavor.visible = flavor != ""
	var desc := "" if completion else Wire.text(q, "description")
	_desc.text = desc
	_desc.visible = desc != ""
	var report := ""
	if not completion:
		report = QuestObjectiveText.report_hint(q, _quest.npc_name) if is_active else QuestObjectiveText.hand_in_hint(q, _quest.npc_name)
	_report_hint.text = report
	_report_hint.visible = report != ""
	var reward := QuestObjectiveText.reward_line(q)
	_reward.text = reward
	_reward.visible = reward != ""

	_set_image(Wire.text(q, "imageLink"))

	var ratio := -1.0 if completion else QuestObjectiveText.progress_ratio(q)
	_progress.visible = ratio >= 0.0
	if ratio >= 0.0:
		_progress_label.text = "%s/%s" % [Fmt.num(q.get("progress", 0)), Fmt.num(q.get("target", 0))]
		_progress_bar.set_ratio(ratio)

	_abandon.visible = is_active and not completion
	_accept.theme_type_variation = &"PrimaryButton" if completion else &""
	if is_active:
		_accept.disabled = not completion
		_accept.text = "Complete Quest" if completion else "In progress"
	else:
		var meets_level: bool = q.get("meetsLevel", true) != false
		_accept.disabled = not meets_level
		_accept.text = "Accept" if meets_level else "Requires level %s" % Fmt.num(q.get("minLevel", 1))


func _set_image(url: String) -> void:
	_image_url = url
	var tex := Assets.get_texture(url) if url != "" else null
	_image.texture = tex
	_image.visible = tex != null


func _on_texture_loaded(url: String) -> void:
	if url == _image_url and visible:
		_set_image(url)
