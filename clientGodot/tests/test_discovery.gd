extends TestCase
## The journal: DiscoveryLog / AchievementLog / DiscoveryUnlocked / AchievementUnlocked through the real router into DiscoveryModel,
## the window (two sections, counts, dimmed cards, the empty state), the top bar's "Журнал" row, and the ceremony toasts.

var _nodes: Array = []
var _session: Session = null
var _net: FakeNet = null
var _hud: GameHud = null
var _modal: DiscoveryModal = null

const DISCOVERIES := {"total": 3, "discovered": 2, "entries": [
	{"id": 1, "name": "Quiet Pond", "xp": 25, "discovered": true},
	{"id": 2, "name": "Old Mill", "xp": 40, "discovered": true},
	{"id": 3, "name": "Wolf Den", "xp": 60, "discovered": false}]}
const ACHIEVEMENTS := {"entries": [
	{"id": 1, "name": "First Steps", "description": "Take a walk.", "unlocked": true, "title": "Wanderer"},
	{"id": 2, "name": "Collector", "description": "Find everything.", "unlocked": false, "title": "Curator"},
	{"id": 3, "name": "Nobody", "description": "Be nobody.", "unlocked": false, "title": null}]}


func before_each() -> void:
	_session = Session.new()
	root.add_child(_session)
	_nodes.append(_session)
	_net = FakeNet.new()
	_session.commands = GameCommands.new(_net)
	_session.state.begin_session(1)
	_hud = (load("res://ui/hud/game_hud.tscn") as PackedScene).instantiate() as GameHud
	root.add_child(_hud)
	_nodes.append(_hud)
	_hud.bind(_session)
	_hud.set_active(true)
	_modal = _hud.discovery_modal


func after_each() -> void:
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame
	_net.free()


## Through JSON, so numbers arrive as floats and a null stays a null until the router strips it, exactly as off the wire.
func _send(type: String, payload: Variant) -> void:
	_session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _cards() -> Array:
	return (_modal.get_node("%List") as Container).get_children().filter(func(c: Node): return not c.is_queued_for_deletion())


func _name_of(card: Node) -> String:
	return (card.get_node("%Name") as Label).text


func _state_of(card: Node) -> String:
	return (card.get_node("%State") as Label).text


func _progress_text() -> String:
	return ((_modal.get_node("%Progress") as StatRow).value_label).text


# --- packets -> model -----------------------------------------------------------------------------------------------

func test_discovery_log_fills_the_model_with_the_servers_counts() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	var model := _session.state.discovery
	assert_eq(model.total, 3)
	assert_eq(model.discovered, 2)
	assert_eq(model.discoveries.size(), 3)
	assert_eq(Wire.text(model.discoveries[2], "name"), "Wolf Den")
	assert_false(Wire.flag(model.discoveries[2], "discovered"))


func test_the_counts_fall_back_to_the_entries_when_the_packet_has_none() -> void:
	_send("DiscoveryLog", {"entries": DISCOVERIES["entries"]})
	assert_eq(_session.state.discovery.total, 3)
	assert_eq(_session.state.discovery.discovered, 2)


func test_a_new_log_replaces_the_old_one_and_a_malformed_entry_is_skipped() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	_send("DiscoveryLog", {"total": 1, "discovered": 0, "entries": [{"id": 9, "name": "Only", "xp": 5, "discovered": false}, 7, null]})
	var model := _session.state.discovery
	assert_eq(model.discoveries.size(), 1)
	assert_eq(model.total, 1)
	assert_eq(model.discovered, 0)
	_send("DiscoveryLog", {})
	assert_eq(model.discoveries.size(), 0, "no entries field is an empty log, not a script error")


func test_achievement_log_fills_the_model_and_a_null_title_is_none() -> void:
	_send("AchievementLog", ACHIEVEMENTS)
	var model := _session.state.discovery
	assert_eq(model.achievements.size(), 3)
	assert_eq(model.unlocked_achievements(), 1)
	assert_eq(Wire.text(model.achievements[0], "title"), "Wanderer")
	assert_false(model.achievements[2].has("title"), "the router strips the null")
	assert_eq(DiscoveryText.title_line(model.achievements[2]), "")


func test_the_one_shot_packets_announce_and_leave_the_lists_alone() -> void:
	var model := _session.state.discovery
	var seen: Array = []
	model.discovery_unlocked.connect(func(e: Dictionary): seen.append(["d", e]))
	model.achievement_unlocked.connect(func(e: Dictionary): seen.append(["a", e]))
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 60})
	_send("AchievementUnlocked", {"id": 2, "name": "Collector", "title": null})
	assert_eq(seen.size(), 2)
	assert_eq(seen[0][0], "d")
	assert_eq(Wire.text(seen[0][1], "name"), "Wolf Den")
	assert_eq(Wire.id(seen[0][1]["id"]), 3)
	assert_eq(seen[1][0], "a")
	assert_eq(model.discoveries.size(), 0, "the fresh log that follows does the updating")
	assert_eq(model.achievements.size(), 0)


func test_a_new_session_wipes_the_journal() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	_send("AchievementLog", ACHIEVEMENTS)
	_session.state.begin_session(2)
	assert_eq(_session.state.discovery.discoveries.size(), 0)
	assert_eq(_session.state.discovery.achievements.size(), 0)
	assert_eq(_session.state.discovery.total, 0)


# --- the window -----------------------------------------------------------------------------------------------------

func test_the_discoveries_section_lists_every_entry_with_the_count_on_top() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	_modal.open_window()
	await root.get_tree().process_frame
	assert_eq(_modal.section(), DiscoveryModal.Section.DISCOVERIES)
	assert_eq(_progress_text(), "2/3")
	var cards := _cards()
	assert_eq(cards.size(), 3, "the editor placeholder is gone")
	assert_eq(_name_of(cards[0]), "Quiet Pond")
	assert_eq(_state_of(cards[0]), "Открыто · +25 XP")
	assert_eq(_state_of(cards[2]), "Не открыто · +60 XP")
	assert_eq(cards[0].modulate.a, 1.0)
	assert_eq(_name_of(cards[2]), "Wolf Den", "an undiscovered entry keeps its name, dimmed")
	assert_true(cards[2].modulate.a < 1.0)


func test_the_progress_bar_follows_the_ratio() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	await root.get_tree().process_frame
	await root.get_tree().create_timer(0.4).timeout   # the bar eases to its ratio
	assert_almost((_modal.get_node("%Progress") as StatRow).bar.value, 2.0 / 3.0, 0.01)


func test_the_strip_switches_to_the_achievements_with_their_own_count() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	_send("AchievementLog", ACHIEVEMENTS)
	_modal.open_window()
	var tab := _modal.get_node("%BtnAchievements") as Button
	assert_eq(tab.text, "Достижения")
	assert_eq((_modal.get_node("%BtnDiscoveries") as Button).text, "Открытия")
	tab.pressed.emit()
	await root.get_tree().process_frame
	assert_eq(_modal.section(), DiscoveryModal.Section.ACHIEVEMENTS)
	assert_true(tab.button_pressed)
	assert_false((_modal.get_node("%BtnDiscoveries") as Button).button_pressed)
	assert_eq(_progress_text(), "1/3")
	var cards := _cards()
	assert_eq(cards.size(), 3)
	assert_eq(_name_of(cards[0]), "First Steps")
	assert_eq(_state_of(cards[0]), "Получено")
	assert_eq((cards[0].get_node("%Desc") as Label).text, "Take a walk.")
	assert_eq((cards[0].get_node("%Extra") as Label).text, "Титул: Wanderer")
	assert_eq(cards[0].modulate.a, 1.0)
	assert_eq(_state_of(cards[1]), "Не получено")
	assert_true(cards[1].modulate.a < 1.0, "not earned: dimmed")
	assert_eq((cards[1].get_node("%Extra") as Label).text, "Титул: Curator", "the title it will grant shows before it is earned")
	assert_false((cards[2].get_node("%Extra") as Label).visible, "no title, no line")
	(_modal.get_node("%BtnDiscoveries") as Button).pressed.emit()
	assert_eq(_modal.section(), DiscoveryModal.Section.DISCOVERIES)
	assert_eq(_cards().size(), 3)
	assert_eq(_progress_text(), "2/3")


func test_a_fresh_log_re_renders_the_open_window_in_place() -> void:
	_send("DiscoveryLog", DISCOVERIES)
	_modal.open_window()
	await root.get_tree().process_frame
	var again := DISCOVERIES.duplicate(true)
	again["discovered"] = 3
	again["entries"][2]["discovered"] = true
	_send("DiscoveryLog", again)
	await root.get_tree().process_frame
	assert_true(_modal.is_open(), "still open")
	assert_eq(_progress_text(), "3/3")
	assert_eq(_cards()[2].modulate.a, 1.0)
	assert_eq(_state_of(_cards()[2]), "Открыто · +60 XP")


func test_the_empty_states_show_a_note_and_hide_the_bar() -> void:
	_modal.open_window()
	await root.get_tree().process_frame
	var cards := _cards()
	assert_eq(cards.size(), 1)
	assert_true(cards[0] is NoteLabel)
	assert_eq((cards[0] as Label).text, DiscoveryText.EMPTY_DISCOVERIES)
	assert_false((_modal.get_node("%Progress") as Control).visible)
	(_modal.get_node("%BtnAchievements") as Button).pressed.emit()
	await root.get_tree().process_frame
	assert_eq((_cards()[0] as Label).text, DiscoveryText.EMPTY_ACHIEVEMENTS)
	assert_false((_modal.get_node("%Progress") as Control).visible)
	_send("DiscoveryLog", DISCOVERIES)
	await root.get_tree().process_frame
	assert_true(_cards()[0] is NoteLabel, "the achievements are still empty")
	(_modal.get_node("%BtnDiscoveries") as Button).pressed.emit()
	assert_true((_modal.get_node("%Progress") as Control).visible)


func test_the_window_is_exclusive_and_closes_with_the_others() -> void:
	_hud.settings_modal.open_window()
	_modal.open_window()
	assert_true(_modal.is_open())
	assert_false(_hud.settings_modal.is_open(), "windows are exclusive")
	_session.state.close_windows()
	assert_false(_modal.is_open())


# --- the entry point ------------------------------------------------------------------------------------------------

func test_the_menu_has_a_journal_row_that_toggles_the_window_and_closes_the_menu() -> void:
	var bar: TopBarView = _hud.top_bar
	var row := bar.get_node("%BtnJournal") as Button
	assert_eq(row.text, "Журнал")
	assert_eq(row.theme_type_variation, &"MenuRowButton", "the same row prefab as Settings / Switch Character")
	var dropdown := bar.get_node("%MenuDropdown") as Control
	(bar.get_node("%BtnMenu") as Button).pressed.emit()
	assert_true(dropdown.visible)
	row.pressed.emit()
	assert_false(dropdown.visible)
	assert_true(_modal.is_open())
	row.pressed.emit()
	assert_false(_modal.is_open(), "the row toggles")


# --- the ceremony toasts --------------------------------------------------------------------------------------------

func _toast() -> ToastLine:
	return _hud.hotbar.get_node("%SkillToast") as ToastLine


func test_a_discovery_toasts_its_name_and_xp() -> void:
	assert_false(_toast().visible)
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 60})
	assert_true(_toast().visible)
	assert_eq(_toast().text(), "Открыто: Wolf Den (+60 XP)")


func test_a_discovery_that_paid_no_xp_toasts_the_name_only() -> void:
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 0})
	assert_eq(_toast().text(), "Открыто: Wolf Den", "the packet's xp is what was paid: 0 at the cap")


func test_the_discovery_toast_follows_the_packet_xp_not_the_level_state() -> void:
	# At the cap with a positive xp (a future bonus rule) the part still shows; below the cap with xp 0 it does not.
	_send("ExpUpdate", {"level": 15, "exp": 0, "expToNext": 300, "maxLevel": 15})
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 60})
	assert_eq(_toast().text(), "Открыто: Wolf Den (+60 XP)")
	_toast().clear()
	_send("ExpUpdate", {"level": 3, "exp": 0, "expToNext": 300, "maxLevel": 15})
	_send("DiscoveryUnlocked", {"id": 4, "name": "Old Mill", "xp": 0})
	assert_eq(_toast().text(), "Открыто: Old Mill")


func test_an_achievement_toasts_its_name_and_the_title_when_it_grants_one() -> void:
	_send("AchievementUnlocked", {"id": 1, "name": "First Steps", "title": "Wanderer"})
	assert_eq(_toast().text(), "Достижение: First Steps (титул: Wanderer)")
	_toast().clear()
	_send("AchievementUnlocked", {"id": 3, "name": "Nobody", "title": null})
	assert_eq(_toast().text(), "Достижение: Nobody")


func test_toasts_that_land_together_stack_instead_of_replacing_each_other() -> void:
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 60})
	_send("AchievementUnlocked", {"id": 2, "name": "Collector", "title": null})
	assert_eq(_toast().text(), "Открыто: Wolf Den (+60 XP)\nДостижение: Collector")
	_session.state.hotbar.set_catalog([{"templateId": 1, "name": "Heroic Strike", "unlockLevel": 2}])
	_session.state.hotbar.set_learned([])
	_send("SkillLearned", {"skillId": 1, "name": "Heroic Strike", "source": "level", "level": 2})
	assert_eq(_toast().text().split("\n").size(), 3, "a skill ceremony joins the same line")
	_send("DiscoveryUnlocked", {"id": 4, "name": "Fourth", "xp": 1})
	var lines := _toast().text().split("\n")
	assert_eq(lines.size(), HotbarView.TOAST_MAX_LINES, "the oldest drops off")
	assert_eq(lines[lines.size() - 1], "Открыто: Fourth (+1 XP)")
	assert_eq(lines[0], "Достижение: Collector")


func test_a_toast_after_the_line_went_away_starts_afresh() -> void:
	_send("DiscoveryUnlocked", {"id": 3, "name": "Wolf Den", "xp": 60})
	_toast().clear()
	_send("DiscoveryUnlocked", {"id": 4, "name": "Old Mill", "xp": 40})
	assert_eq(_toast().text(), "Открыто: Old Mill (+40 XP)")


# --- the shared strip ------------------------------------------------------------------------------------------------

func test_the_toggle_strip_lights_one_button_and_keeps_it_lit_when_pressed_again() -> void:
	var strip := (load("res://ui/components/toggle_strip.tscn") as PackedScene).instantiate() as ToggleStrip
	var buttons: Array[Button] = []
	for i in 3:
		var button := (load("res://ui/components/buttons/secondary_toggle_button.tscn") as PackedScene).instantiate() as Button
		strip.add_child(button)
		buttons.append(button)
	root.add_child(strip)
	_nodes.append(strip)
	var chosen: Array = []
	strip.chosen.connect(func(i: int): chosen.append(i))
	assert_true(buttons[0].button_pressed, "the first one starts lit")
	assert_false(buttons[1].button_pressed)
	buttons[2].pressed.emit()
	assert_eq(chosen, [2])
	assert_eq(strip.selected(), 2)
	assert_true(buttons[2].button_pressed)
	assert_false(buttons[0].button_pressed)
	buttons[2].button_pressed = false   # what a click on a lit toggle button does on its own
	buttons[2].pressed.emit()
	assert_true(buttons[2].button_pressed, "a radio choice cannot be switched off")
	assert_eq(chosen, [2, 2])
	strip.select(1)
	assert_eq(chosen, [2, 2], "select() is silent")
	assert_true(buttons[1].button_pressed)
	assert_false(buttons[2].button_pressed)


func test_the_texts_are_built_from_the_entries() -> void:
	assert_eq(DiscoveryText.discovery_state({"xp": 25, "discovered": true}), "Открыто · +25 XP")
	assert_eq(DiscoveryText.discovery_state({"xp": 25}), "Не открыто · +25 XP")
	assert_eq(DiscoveryText.achievement_state({"unlocked": true}), "Получено")
	assert_eq(DiscoveryText.achievement_state({}), "Не получено")
	assert_eq(DiscoveryText.title_line({"title": "Wanderer"}), "Титул: Wanderer")
	assert_eq(DiscoveryText.discovery_toast({"name": "Wolf Den", "xp": 60.0}), "Открыто: Wolf Den (+60 XP)")
	assert_eq(DiscoveryText.discovery_toast({"name": "Wolf Den", "xp": 0}), "Открыто: Wolf Den")
	assert_eq(DiscoveryText.discovery_toast({"name": "Wolf Den"}), "Открыто: Wolf Den", "no xp key: nothing paid")
