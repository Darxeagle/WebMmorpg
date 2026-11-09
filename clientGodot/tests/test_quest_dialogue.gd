extends TestCase
## The NPC quest window (QuestDialogueModal) in its three views (offer, in progress, completion), what its button sends,
## when it closes (only on the server's NpcDialogueClose, never on a click), and the quest log's hand-in line.
## Packets go through the real router, exactly as they arrive off the wire (JSON round trip, nulls stripped).

var _nodes: Array = []
var _session: Session = null
var _net: FakeNet = null
var _hud: GameHud = null
var _modal: QuestDialogueModal = null


func before_each() -> void:
	_session = Session.new()
	root.add_child(_session)
	_nodes.append(_session)
	_net = FakeNet.new()
	_session.commands = GameCommands.new(_net)   # the HUD wires the window's buttons to the session's commands
	_session.state.begin_session(1)
	_hud = (load("res://ui/hud/game_hud.tscn") as PackedScene).instantiate() as GameHud
	root.add_child(_hud)
	_nodes.append(_hud)
	_hud.bind(_session)
	_hud.set_active(true)
	_modal = _hud.quest_dialogue


func after_each() -> void:
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame


func _send(type: String, payload: Variant) -> void:
	_session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _dialogue(npc_id: int, npc_name: String, offerable: Array, active: Array) -> void:
	_send("NpcDialogue", {"npcId": npc_id, "npcName": npc_name, "isMerchant": false, "offerable": offerable, "active": active})


func _label(unique_name: String) -> Label:
	return _modal.get_node("%" + unique_name) as Label


func _button() -> Button:
	return _modal.get_node("%AcceptButton") as Button


func _ready_quest(extra: Dictionary = {}) -> Dictionary:
	var q := {"questId": 3, "name": "Blighted roots", "description": "Bring the roots to Edda.", "objectiveKind": "Collect",
			"objectiveTargetName": "Blighted Root", "progress": 5, "target": 5, "readyToTurnIn": true,
			"rewardGold": 20, "rewardExp": 150, "rewardItemName": "Linen", "rewardItemCount": 2,
			"completionText": "Thank you, these will save the garden.", "turnInNpcName": "Weaver Edda"}
	q.merge(extra, true)
	return q


# --- completion view ----------------------------------------------------------------------------------------------------

func test_a_ready_quest_shows_the_completion_view() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	assert_true(_modal.is_open())
	assert_eq(_modal.title, "Weaver Edda")
	assert_eq(_label("QuestName").text, "Blighted roots")
	assert_true(_label("FlavorText").visible)
	assert_eq(_label("FlavorText").text, "Thank you, these will save the garden.")
	assert_eq(_label("Reward").text, "Reward: 150 exp, 20 gold, Linen x2")
	assert_false(_label("Objective").visible, "no objective line once it is done")
	assert_false(_label("Desc").visible, "no in-progress nudge either")
	assert_false((_modal.get_node("%Progress") as Control).visible)
	assert_false((_modal.get_node("%AbandonButton") as Control).visible)
	assert_false(_label("ReportHint").visible)
	assert_eq(_button().text, "Complete Quest")
	assert_false(_button().disabled)
	assert_eq(_button().theme_type_variation, &"PrimaryButton")


func test_the_complete_button_sends_turn_in_quest_and_the_window_stays_up() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	_button().pressed.emit()
	assert_eq(_net.types(), ["TurnInQuest"])
	assert_eq(_net.last()["payload"], {"npcId": -7, "questId": 3})
	assert_true(_modal.is_open(), "only the server's NpcDialogueClose closes it")


func test_a_null_completion_text_leaves_just_the_reward_block() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest({"completionText": null})])
	assert_false(_label("FlavorText").visible)
	assert_eq(_label("Reward").text, "Reward: 150 exp, 20 gold, Linen x2")
	assert_eq(_button().text, "Complete Quest")
	_dialogue(-7, "Weaver Edda", [], [_ready_quest({"completionText": ""})])
	assert_false(_label("FlavorText").visible, "an empty text is no prose either")


func test_a_ready_quest_from_an_older_server_still_completes() -> void:
	var q := _ready_quest()
	q.erase("completionText")
	q.erase("turnInNpcName")
	q.erase("rewardExp")
	_dialogue(-7, "Weaver Edda", [], [q])
	assert_false(_label("FlavorText").visible)
	assert_eq(_label("Reward").text, "Reward: 20 gold, Linen x2")
	assert_eq(_button().text, "Complete Quest")


func test_the_completion_view_gives_way_to_the_offer_view_and_back() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	_dialogue(-7, "Weaver Edda", [{"questId": 4, "name": "Sequel", "description": "More.", "minLevel": 1, "meetsLevel": true}], [])
	assert_eq(_button().text, "Accept")
	assert_eq(_button().theme_type_variation, &"", "the primary look belongs to the completion view only")
	assert_true(_label("Desc").visible)


# --- in progress ---------------------------------------------------------------------------------------------------------

func test_an_unfinished_quest_tells_who_to_report_to() -> void:
	_dialogue(-2, "Farmer Aldric", [], [_ready_quest({"readyToTurnIn": false, "progress": 2, "completionText": null})])
	assert_true(_label("Objective").visible)
	assert_true(_label("Desc").visible)
	assert_true((_modal.get_node("%Progress") as Control).visible)
	assert_true(_label("ReportHint").visible)
	assert_eq(_label("ReportHint").text, "Report to Weaver Edda")
	assert_eq(_button().text, "In progress")
	assert_true(_button().disabled)
	assert_true((_modal.get_node("%AbandonButton") as Control).visible)


func test_no_report_line_at_the_finisher_itself_or_without_the_field() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest({"readyToTurnIn": false})])
	assert_false(_label("ReportHint").visible, "this NPC is the finisher")
	var q := _ready_quest({"readyToTurnIn": false})
	q.erase("turnInNpcName")
	_dialogue(-7, "Weaver Edda", [], [q])
	assert_false(_label("ReportHint").visible)
	assert_eq(_button().text, "In progress")


# --- a quest with no objective ------------------------------------------------------------------------------------------

func _none_quest(extra: Dictionary = {}) -> Dictionary:
	var q := _ready_quest({"name": "A parcel for Edda", "objectiveKind": "None", "objectiveTargetName": null, "progress": 0, "target": 0})
	q.merge(extra, true)
	return q


func test_a_quest_without_an_objective_completes_at_the_finisher_with_no_objective_or_bar() -> void:
	_dialogue(-7, "Weaver Edda", [], [_none_quest()])
	assert_true(_modal.is_open())
	assert_false(_label("Objective").visible)
	assert_false((_modal.get_node("%Progress") as Control).visible, "no 0/0 bar")
	assert_eq(_button().text, "Complete Quest")
	assert_false(_button().disabled)


func test_a_quest_without_an_objective_is_offered_with_its_finisher_and_no_objective() -> void:
	var offer := {"questId": 9, "name": "A parcel for Edda", "description": "Take this to Edda.", "minLevel": 1, "meetsLevel": true,
			"objectiveKind": "None", "objectiveTargetName": null, "rewardGold": 5, "turnInNpcName": "Weaver Edda"}
	_dialogue(-2, "Farmer Aldric", [offer], [])
	assert_false(_label("Objective").visible)
	assert_false((_modal.get_node("%Progress") as Control).visible)
	assert_eq(_label("Reward").text, "Reward: 5 gold")
	assert_true(_label("ReportHint").visible)
	assert_eq(_label("ReportHint").text, "Hand in to Weaver Edda")
	assert_eq(_button().text, "Accept")
	offer.erase("turnInNpcName")
	_dialogue(-2, "Farmer Aldric", [offer], [])
	assert_false(_label("ReportHint").visible, "no finisher in the offer, no line")


func test_a_stray_unfinished_quest_without_an_objective_shows_no_bar() -> void:
	_dialogue(-2, "Farmer Aldric", [], [_none_quest({"readyToTurnIn": false})])
	assert_false(_label("Objective").visible)
	assert_false((_modal.get_node("%Progress") as Control).visible)
	assert_eq(_label("ReportHint").text, "Report to Weaver Edda")


# --- closing -------------------------------------------------------------------------------------------------------------

func test_accept_does_not_close_the_window_by_itself() -> void:
	_dialogue(-2, "Farmer Aldric", [{"questId": 4, "name": "Pests", "description": "d", "minLevel": 1, "meetsLevel": true}], [])
	_button().pressed.emit()
	assert_eq(_net.types(), ["AcceptQuest"])
	assert_true(_modal.is_open(), "a failed accept keeps the window up")


func test_npc_dialogue_close_closes_the_window_of_that_npc() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	_send("NpcDialogueClose", {"npcId": -7})
	assert_false(_modal.is_open())
	assert_false(_session.state.quest.has_dialogue())


func test_npc_dialogue_close_for_another_npc_is_ignored() -> void:
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	_send("NpcDialogueClose", {"npcId": -2})
	assert_true(_modal.is_open())
	assert_eq(_session.state.quest.npc_id, -7)


func test_npc_dialogue_close_with_nothing_open_or_no_id_is_harmless() -> void:
	_send("NpcDialogueClose", {"npcId": -7})
	assert_false(_modal.is_open())
	_dialogue(-7, "Weaver Edda", [], [_ready_quest()])
	_send("NpcDialogueClose", {})
	assert_true(_modal.is_open())


# --- quest log -----------------------------------------------------------------------------------------------------------

func _card_hint(q: Dictionary) -> Label:
	var card := (load("res://ui/components/quest_card.tscn") as PackedScene).instantiate() as QuestCard
	root.add_child(card)
	_nodes.append(card)
	card.setup(q)
	return card.get_node("%TurnIn") as Label


func test_a_ready_log_entry_says_where_to_turn_in() -> void:
	var hint := _card_hint({"questId": 3, "name": "Blighted roots", "state": "Active", "progress": 5, "target": 5,
			"turnInNpcName": "Weaver Edda", "readyToTurnIn": true})
	assert_true(hint.visible)
	assert_eq(hint.text, "Turn in to Weaver Edda")


func test_an_unfinished_log_entry_says_where_to_report() -> void:
	var hint := _card_hint({"questId": 3, "name": "Blighted roots", "state": "Active", "progress": 2, "target": 5,
			"turnInNpcName": "Weaver Edda", "readyToTurnIn": false})
	assert_eq(hint.text, "Report to Weaver Edda")


func test_log_entries_without_the_new_fields_show_no_hint() -> void:
	assert_false(_card_hint({"questId": 3, "name": "Old", "state": "Active", "progress": 2, "target": 5}).visible)
	assert_false(_card_hint({"questId": 3, "name": "Done", "state": "Completed", "progress": 5, "target": 5,
			"turnInNpcName": "Weaver Edda", "readyToTurnIn": false}).visible, "a completed quest needs no hand-in")


func test_a_log_entry_without_an_objective_shows_only_the_hand_in_line() -> void:
	var card := (load("res://ui/components/quest_card.tscn") as PackedScene).instantiate() as QuestCard
	root.add_child(card)
	_nodes.append(card)
	card.setup({"questId": 9, "name": "A parcel for Edda", "state": "Active", "objectiveKind": "None", "objectiveTargetName": null,
			"progress": 0, "target": 0, "turnInNpcName": "Weaver Edda", "readyToTurnIn": true})
	assert_eq((card.get_node("%TurnIn") as Label).text, "Turn in to Weaver Edda")
	assert_false((card.get_node("%Objective") as Label).visible)
	assert_false((card.get_node("%Bar") as Control).visible, "no 0/0 bar")
	assert_false((card.get_node("%Name") as Label).text.contains("0/0"))


func _card(q: Dictionary) -> QuestCard:
	var card := (load("res://ui/components/quest_card.tscn") as PackedScene).instantiate() as QuestCard
	root.add_child(card)
	_nodes.append(card)
	card.setup(q)
	return card


func test_a_repeatable_log_entry_wears_the_tag_and_a_plain_one_does_not() -> void:
	var tag_of := func(q: Dictionary) -> Label: return _card(q).get_node("%Tag") as Label
	var rep: Label = tag_of.call({"questId": 5, "name": "Wolf bounty", "state": "Active", "repeatable": true, "progress": 1, "target": 4})
	assert_true(rep.visible)
	assert_eq(rep.text, "Повторяемое")
	assert_false((tag_of.call({"questId": 6, "name": "Old", "state": "Active", "progress": 1, "target": 4}) as Label).visible, "absent: no tag")
	assert_false((tag_of.call({"questId": 6, "name": "Old", "state": "Active", "repeatable": false}) as Label).visible)


func test_a_completed_repeatable_reads_done_today_and_a_one_off_still_reads_completed() -> void:
	var once := _card({"questId": 5, "name": "Wolf bounty", "state": "Completed", "repeatable": true, "timesCompleted": 1})
	assert_eq((once.get_node("%Name") as Label).text, "Wolf bounty — Выполнено сегодня")
	assert_true((once.get_node("%Tag") as Label).visible)
	assert_false((once.get_node("%TurnIn") as Label).visible, "once: no times line")
	assert_false((once.get_node("%Abandon") as Control).visible, "nothing to abandon")
	var many := _card({"questId": 5, "name": "Wolf bounty", "state": "Completed", "repeatable": true, "timesCompleted": 4})
	assert_eq((many.get_node("%Name") as Label).text, "Wolf bounty — Выполнено сегодня")
	assert_true((many.get_node("%TurnIn") as Label).visible)
	assert_eq((many.get_node("%TurnIn") as Label).text, "Выполнено 4 раза")
	var plain := _card({"questId": 7, "name": "Welcome", "state": "Completed", "timesCompleted": 4})
	assert_eq((plain.get_node("%Name") as Label).text, "Welcome — completed")
	assert_false((plain.get_node("%Tag") as Label).visible)
	assert_false((plain.get_node("%TurnIn") as Label).visible)


func test_the_tracker_tags_an_active_bounty_and_leaves_a_completed_one_out() -> void:
	_send("QuestLog", {"quests": [
			{"questId": 5, "name": "Wolf bounty", "state": "Active", "repeatable": true, "timesCompleted": 2, "objectiveKind": "Kill",
					"objectiveTargetName": "Wolf", "progress": 1, "target": 4},
			{"questId": 6, "name": "Rat bounty", "state": "Completed", "repeatable": true, "timesCompleted": 1, "objectiveKind": "Kill",
					"objectiveTargetName": "Rat", "progress": 3, "target": 3},
			{"questId": 1, "name": "Pests", "state": "Active", "objectiveKind": "Kill", "objectiveTargetName": "Rat", "progress": 1, "target": 3}]})
	var rows: Array = []
	for entry in _hud.quest_tracker.get_children():
		if entry is QuestTrackerEntry and not entry.is_queued_for_deletion():
			rows.append([(entry.get_node("%Name") as Label).text, (entry.get_node("%Tag") as Label).visible, (entry.get_node("%Tag") as Label).text])
	assert_eq(rows, [["Wolf bounty", true, "Повторяемое"], ["Pests", false, ""]], "the completed bounty is not tracked")


func test_the_dialogue_window_tags_a_repeatable_offer_and_a_plain_one_has_no_tag() -> void:
	_dialogue(-7, "Bounty board", [{"questId": 5, "name": "Wolf bounty", "description": "Cull wolves.", "repeatable": true,
			"objectiveKind": "Kill", "objectiveTargetName": "Wolf", "minLevel": 1, "meetsLevel": true}], [])
	assert_true(_label("Tag").visible)
	assert_eq(_label("Tag").text, "Повторяемое")
	_dialogue(-7, "Weaver Edda", [{"questId": 8, "name": "Linen", "description": "Bring linen.", "objectiveKind": "Kill",
			"objectiveTargetName": "Wolf", "minLevel": 1, "meetsLevel": true}], [])
	assert_false(_label("Tag").visible, "absent flag: no tag")
	_dialogue(-7, "Bounty board", [], [_ready_quest({"repeatable": true})])
	assert_true(_label("Tag").visible, "also on the accepted / completion view")


func test_the_hud_tracker_reads_turn_in_for_a_quest_without_an_objective() -> void:
	_send("QuestLog", {"quests": [{"questId": 9, "name": "A parcel for Edda", "state": "Active", "objectiveKind": "None",
			"objectiveTargetName": null, "progress": 0, "target": 0, "turnInNpcName": "Weaver Edda", "readyToTurnIn": true},
			{"questId": 1, "name": "Pests", "state": "Active", "objectiveKind": "Kill", "objectiveTargetName": "Rat", "progress": 1, "target": 3}]})
	var lines: Array = []
	for entry in _hud.quest_tracker.get_children():
		if entry is QuestTrackerEntry and not entry.is_queued_for_deletion():
			lines.append([(entry.get_node("%Name") as Label).text, (entry.get_node("%Objective") as Label).text])
	assert_eq(lines, [["A parcel for Edda", "Turn in to Weaver Edda"], ["Pests", "Kill: Rat (1/3)"]])


## One quest per new objective kind that has an "any" text, each with a counter, and a null target name reading "any" (EnterZone
## always names its zone).
const NEW_KINDS := [
	["Equip", "Equip: any item"], ["UseSkill", "Use: any skill"], ["Sell", "Sell: any item"],
	["Buy", "Buy: any item"], ["Craft", "Craft: any item"],
]


func _new_kind_quest(kind: String, target_name: Variant) -> Dictionary:
	return {"questId": 20, "name": "First steps", "description": "Do it.", "state": "Active", "objectiveKind": kind,
			"objectiveTargetName": target_name, "progress": 0, "target": 1, "turnInNpcName": "Hale", "readyToTurnIn": false}


func test_a_new_kind_without_a_target_name_has_an_objective_with_a_counter_and_a_bar_in_every_view() -> void:
	for pair in NEW_KINDS:
		var q := _new_kind_quest(pair[0], null)
		# The window: the in-progress view.
		_dialogue(-7, "Hale", [], [q])
		assert_eq(_label("Objective").text, pair[1], pair[0])
		assert_true(_label("Objective").visible, pair[0])
		assert_true((_modal.get_node("%Progress") as Control).visible, "%s: a progress bar" % pair[0])
		assert_eq((_modal.get_node("%ProgressLabel") as Label).text, "0/1")
		# The log card.
		var card := (load("res://ui/components/quest_card.tscn") as PackedScene).instantiate() as QuestCard
		root.add_child(card)
		_nodes.append(card)
		card.setup(Wire.strip_nulls(JSON.parse_string(JSON.stringify(q))))
		assert_eq((card.get_node("%Objective") as Label).text, pair[1], pair[0])
		assert_true((card.get_node("%Bar") as Control).visible, "%s: a bar" % pair[0])
		assert_eq((card.get_node("%Name") as Label).text, "First steps — 0/1", pair[0])
	# The HUD tracker.
	_send("QuestLog", {"quests": NEW_KINDS.map(func(pair): return _new_kind_quest(pair[0], null))})
	var lines: Array = []
	for entry in _hud.quest_tracker.get_children():
		if entry is QuestTrackerEntry and not entry.is_queued_for_deletion():
			lines.append((entry.get_node("%Objective") as Label).text)
	assert_eq(lines, NEW_KINDS.map(func(pair): return pair[1] + " (0/1)"))


func test_a_new_kind_with_a_target_name_reads_verb_and_name() -> void:
	_send("QuestLog", {"quests": [_new_kind_quest("Sell", "Wolf Pelt"), _new_kind_quest("EnterZone", "Old Mill")]})
	var lines: Array = []
	for entry in _hud.quest_tracker.get_children():
		if entry is QuestTrackerEntry and not entry.is_queued_for_deletion():
			lines.append((entry.get_node("%Objective") as Label).text)
	assert_eq(lines, ["Sell: Wolf Pelt (0/1)", "Reach: Old Mill (0/1)"])


func test_the_quest_log_window_renders_entries_from_the_packet() -> void:
	_send("QuestLog", {"quests": [{"questId": 3, "name": "Blighted roots", "state": "Active", "progress": 5, "target": 5,
			"turnInNpcName": "Weaver Edda", "readyToTurnIn": true}, {"questId": 1, "name": "Old", "state": "Active", "progress": 0, "target": 2}]})
	await root.get_tree().process_frame
	var hints: Array = []
	for card in _hud.quest_log.get_node("%List").get_children():
		if card is QuestCard and not card.is_queued_for_deletion():
			hints.append((card.get_node("%TurnIn") as Label).text if (card.get_node("%TurnIn") as Label).visible else "")
	assert_eq(hints, ["Turn in to Weaver Edda", ""])
