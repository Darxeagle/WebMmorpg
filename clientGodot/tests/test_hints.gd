extends TestCase
## The onboarding hints: the catalog table, HintStore (plain data), and HintDirector driven on a fake clock against an
## in-memory GameState: which hint shows when, never twice, the quiet gap, dismiss events, the veteran rule, the off switch.

const START := Vector2(1000, 1000)
const SETTLE_MS := 3000.0
const GAP_MS := 20000.0

var state: GameState
var director: HintDirector
## The fake client clock (ms): the director's own `clock` reads it, tick() is given it.
var t := 100000.0
var _t0 := 0.0
var _saves := 0


func before_each() -> void:
	Clock.offset_ms = 0.0
	t = 100000.0
	_saves = 0
	state = GameState.new()
	director = HintDirector.new(state)
	director.clock = func(): return t
	state.begin_session(1)
	state.self_player.stop_at(START)
	state.hints.changed.connect(func(): _saves += 1)


## The fake clock and the save counter are lambdas over this test: dropping the director and the state breaks that cycle.
func after_each() -> void:
	director = null
	state = null


# --- helpers ------------------------------------------------------------------------------------------------------------

## The first tick of the visit (the director's start) and the one after the burst's settle time: the first free moment.
func _settle() -> void:
	director.tick(t)
	_t0 = t
	t += SETTLE_MS
	director.tick(t)


func _at(ms_after_settle: float) -> void:
	t = _t0 + SETTLE_MS + ms_after_settle
	director.tick(t)


func _shown() -> StringName:
	return state.hints.showing()


func _monster(id: int, at: Vector2) -> NpcModel:
	var npc := NpcModel.from_spawn({"objectId": id, "name": "Wolf", "hp": 50, "maxHp": 50, "kind": "Monster",
			"pos": {"x": at.x, "y": at.y}})
	state.world.add_npc(npc)
	return npc


func _giver(id: int, at: Vector2, indicator: String = "GoldExclamation") -> NpcModel:
	var npc := NpcModel.from_spawn({"objectId": id, "name": "Hale", "hp": 10, "maxHp": 10, "kind": "Civilian",
			"pos": {"x": at.x, "y": at.y}, "questIndicator": indicator})
	state.world.add_npc(npc)
	return npc


func _loot(id: int, at: Vector2) -> void:
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": id, "templateId": 3, "name": "Pelt",
			"pos": {"x": at.x, "y": at.y}}))


## first_move done: the walk was seen (dismissed or learned), and the gap after it is over when `_at` says so.
func _after_first_move() -> void:
	state.hints.mark_seen(&"first_move")
	state.hints.settle()


# --- the catalog ------------------------------------------------------------------------------------------------------------

func test_every_catalog_row_is_well_formed() -> void:
	var ids := {}
	for row: Dictionary in HintCatalog.ROWS:
		var id: StringName = row["id"]
		assert_false(ids.has(id), "%s is unique" % id)
		ids[id] = true
		assert_true(director.knows_condition(row["when"]), "%s: `when` %s is a known condition" % [id, row["when"]])
		for event in row.get("dismiss", []):
			assert_true(HintDirector.EVENTS.has(event), "%s: dismiss event %s is known" % [id, event])
		assert_true(HintCatalog.ttl_of(row) > 0.0, "%s has a ttl" % id)
	for row: Dictionary in HintCatalog.ROWS:
		for after in row.get("after", []):
			assert_true(ids.has(after), "%s: after %s exists" % [row["id"], after])
	for method in HintDirector.CONDITIONS.values():
		assert_true(director.has_method(method), "%s exists" % method)


func test_every_text_is_one_short_russian_line_and_both_schemes_have_one() -> void:
	for row: Dictionary in HintCatalog.ROWS:
		for scheme in [ControlSettings.SCHEME_MOUSE, ControlSettings.SCHEME_JOYSTICK]:
			var text := HintCatalog.text_for(row, scheme)
			assert_true(text.length() > 10 and text.length() <= 90, "%s/%s is one short line (%d chars)" % [row["id"], scheme, text.length()])
			assert_false(text.contains("\n"), "%s/%s has no line break" % [row["id"], scheme])
			assert_true(_has_cyrillic(text), "%s/%s is Russian" % [row["id"], scheme])


func _has_cyrillic(text: String) -> bool:
	for i in text.length():
		var code := text.unicode_at(i)
		if code >= 0x0410 and code <= 0x044F:
			return true
	return false


func test_the_movement_hints_do_not_name_keys_the_client_lacks() -> void:
	# Mouse: the right button walks. Joystick: the stick or WASD. Nothing else is claimed.
	var move := _row(&"first_move")
	assert_true(HintCatalog.text_for(move, ControlSettings.SCHEME_MOUSE).contains("правой кнопкой"))
	var stick := HintCatalog.text_for(move, ControlSettings.SCHEME_JOYSTICK)
	assert_true(stick.contains("джойстик") and stick.contains("WASD"))
	assert_ne(HintCatalog.text_for(move, ControlSettings.SCHEME_MOUSE), stick)


func _row(id: StringName) -> Dictionary:
	for row: Dictionary in HintCatalog.ROWS:
		if row["id"] == id:
			return row
	return {}


# --- the store -------------------------------------------------------------------------------------------------------------

func test_the_store_round_trips_through_a_dict_and_loading_is_not_a_change() -> void:
	var store := HintStore.new()
	var changes := [0]
	store.changed.connect(func(): changes[0] += 1)
	store.mark_seen(&"b")
	store.mark_seen(&"a")
	store.mark_seen(&"a")
	store.set_enabled(false)
	assert_eq(changes[0], 3, "two new ids and the switch; a repeat is not a change")
	assert_eq(store.to_dict(), {"seen": ["a", "b"], "off": true})

	var loaded := HintStore.new()
	loaded.changed.connect(func(): changes[0] += 1)
	loaded.apply_dict(store.to_dict())
	assert_eq(changes[0], 3, "applying a stored record saves nothing")
	assert_true(loaded.is_seen(&"a") and loaded.is_seen(&"b"))
	assert_false(loaded.enabled)
	assert_true(loaded.has_record)


func test_no_stored_record_is_a_store_without_a_record() -> void:
	var store := HintStore.new()
	store.apply_dict({})
	assert_false(store.has_record)
	assert_true(store.enabled)
	store.apply_dict("garbage")
	assert_false(store.has_record)
	store.apply_dict({"seen": ["x", 5, ""], "off": false})
	assert_eq(store.seen_ids(), ["x"], "anything that is not an id string is dropped")


func test_showing_a_hint_counts_it_as_seen_and_ending_it_is_announced() -> void:
	var events: Array = []
	state.hints.hint_shown.connect(func(id: StringName, text: String): events.append(["shown", id, text]))
	state.hints.hint_ended.connect(func(): events.append("ended"))
	state.hints.show_hint(&"x", "text")
	assert_true(state.hints.is_seen(&"x"))
	assert_eq(state.hints.showing(), &"x")
	state.hints.end_hint()
	state.hints.end_hint()
	assert_eq(events, [["shown", &"x", "text"], "ended"], "a second end is silent")


func test_a_new_session_wipes_the_store() -> void:
	state.hints.mark_seen(&"x")
	state.hints.set_enabled(false)
	state.begin_session(2)
	assert_false(state.hints.is_seen(&"x"))
	assert_true(state.hints.enabled)
	assert_false(state.hints.has_record)


# --- order, never twice, the gap, ttl ----------------------------------------------------------------------------------------

func test_nothing_shows_before_the_spawn_burst_has_settled() -> void:
	director.tick(t)
	t += SETTLE_MS - 100.0
	director.tick(t)
	assert_eq(_shown(), &"")
	t += 100.0
	director.tick(t)
	assert_eq(_shown(), &"first_move")
	assert_eq(state.hints.showing_text(), HintCatalog.text_for(_row(&"first_move"), ControlSettings.SCHEME_MOUSE))


func test_the_text_follows_the_control_scheme() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	_settle()
	assert_eq(state.hints.showing_text(), HintCatalog.text_for(_row(&"first_move"), ControlSettings.SCHEME_JOYSTICK))


func test_a_hint_stays_until_its_ttl_then_the_line_is_clear() -> void:
	_settle()
	var ttl_ms := HintCatalog.ttl_of(_row(&"first_move")) * 1000.0
	_at(ttl_ms - 200.0)
	assert_eq(_shown(), &"first_move", "still up")
	_at(ttl_ms)
	assert_eq(_shown(), &"")


func test_a_hint_is_never_shown_twice() -> void:
	_settle()
	_at(HintCatalog.ttl_of(_row(&"first_move")) * 1000.0)
	for i in range(1, 80):
		_at(20000.0 * i)
		assert_ne(_shown(), &"first_move", "the walk hint came back at step %d" % i)


func test_one_at_a_time_with_the_gap_between_and_the_best_first() -> void:
	_after_first_move()
	_monster(-1, START + Vector2(100, 0))
	_loot(5, START + Vector2(0, 100))
	_settle()
	assert_eq(_shown(), &"monster_near", "monster (60) before loot (50)")
	t += 100.0
	director.note_event(&"target_selected", t)   # the player learns it: this hint ends
	var ended := t
	assert_eq(_shown(), &"")
	director.tick(ended + GAP_MS - 200.0)
	assert_eq(_shown(), &"", "the quiet gap is still running")
	director.tick(ended + GAP_MS)
	assert_eq(_shown(), &"loot_near", "then the next one")


func test_a_waiting_hint_whose_moment_passed_is_dropped() -> void:
	_after_first_move()
	state.self_player.level_up.emit()
	_settle()
	assert_eq(_shown(), &"level_up")
	var wolf := _monster(-1, START + Vector2(100, 0))   # comes into view while the level-up line is up: it has to wait
	var ended := t + HintCatalog.ttl_of(_row(&"level_up")) * 1000.0
	director.tick(ended)
	assert_eq(_shown(), &"")
	director.tick(ended + GAP_MS - 1000.0)
	assert_eq(_shown(), &"", "waiting out the gap")
	state.world.remove_npc(wolf.id)   # gone before the gap is over
	director.tick(ended + GAP_MS)
	assert_eq(_shown(), &"", "nothing to point at: dropped")
	assert_false(state.hints.is_seen(&"monster_near"))
	_monster(-2, START + Vector2(100, 0))
	director.tick(ended + GAP_MS + 200.0)
	assert_eq(_shown(), &"monster_near", "a monster back in reach: it was never spent")


func test_after_waits_for_the_hints_it_names() -> void:
	var rows := [
		{"id": &"a", "when": &"loot_near", "priority": 10, "text": "а-а-а-а-а-а-а-а-а-а-а"},
		{"id": &"b", "when": &"loot_near", "priority": 99, "after": [&"a"], "text": "б-б-б-б-б-б-б-б-б-б-б"},
	]
	director = HintDirector.new(state, rows)
	director.clock = func(): return t
	state.begin_session(1)
	state.self_player.stop_at(START)
	_loot(5, START)
	_settle()
	assert_eq(_shown(), &"a", "b has the higher priority but comes after a")
	_at(10000.0)
	assert_eq(_shown(), &"")
	_at(10000.0 + GAP_MS)
	assert_eq(_shown(), &"b")


func test_adding_a_row_is_all_it_takes() -> void:
	var rows := [{"id": &"only", "when": &"hp_low", "priority": 1, "ttl": 5.0, "text": "н-н-н-н-н-н-н-н-н-н"}]
	director = HintDirector.new(state, rows)
	director.clock = func(): return t
	state.begin_session(1)
	state.self_player.stop_at(START)
	state.self_player.hp = 10.0
	_settle()
	assert_eq(_shown(), &"only")


# --- dismiss and learned ------------------------------------------------------------------------------------------------------

func test_walking_ends_the_walk_hint_at_once() -> void:
	_settle()
	assert_eq(_shown(), &"first_move")
	state.self_player.set_move(START, START + Vector2(300, 0), t, t + 2000.0)
	_at(200.0)
	assert_eq(_shown(), &"")
	assert_true(state.hints.is_seen(&"first_move"))


func test_having_walked_before_the_hint_came_up_counts_as_learned() -> void:
	director.tick(t)
	state.self_player.set_move(START, START + Vector2(300, 0), t, t + 2000.0)
	t += 500.0
	director.tick(t)
	state.self_player.stop_at(START + Vector2(300, 0))
	t += SETTLE_MS
	director.tick(t)
	assert_eq(_shown(), &"", "no walk hint for somebody who is already walking")
	assert_true(state.hints.is_seen(&"first_move"), "and it will not come at the next login either")


func test_a_position_that_jumps_while_the_burst_lands_is_not_a_walk() -> void:
	director.tick(t)
	state.self_player.stop_at(START + Vector2(800, 500))   # the real spawn point replacing the placeholder
	t += 1000.0
	director.tick(t)
	t += SETTLE_MS
	director.tick(t)
	assert_eq(_shown(), &"first_move")


func test_selecting_a_monster_ends_its_hint_and_makes_the_attack_hint_next() -> void:
	_after_first_move()
	var wolf := _monster(-1, START + Vector2(100, 0))
	_settle()
	assert_eq(_shown(), &"monster_near")
	state.targeting.set_target(wolf.id, false, false)
	assert_eq(_shown(), &"", "the selection dismissed it")
	director.tick(t + GAP_MS)
	assert_eq(_shown(), &"hostile_selected")
	state.targeting.set_target(wolf.id, true, false)
	assert_eq(_shown(), &"", "attacking dismissed that one")


func test_loot_hint_ends_when_something_is_picked_up() -> void:
	_after_first_move()
	_loot(5, START + Vector2(50, 0))
	state.inventory.set_all([], {})
	_settle()
	assert_eq(_shown(), &"loot_near")
	state.inventory.set_all([{"objectId": 9, "templateId": 3, "name": "Pelt", "count": 1}], {})
	assert_eq(_shown(), &"")


func test_a_pickup_before_the_burst_settled_does_not_count() -> void:
	_after_first_move()
	director.tick(t)
	state.inventory.set_all([{"objectId": 9, "templateId": 3, "name": "Pelt", "count": 1}], {})   # the inventory arrives with the burst
	_loot(5, START)
	t += SETTLE_MS
	director.tick(t)
	assert_eq(_shown(), &"loot_near")


# --- the happenings ---------------------------------------------------------------------------------------------------------

func test_a_level_up_shows_its_hint_while_it_is_recent_only() -> void:
	_after_first_move()
	_settle()
	state.self_player.level_up.emit()
	_at(100.0)
	assert_eq(_shown(), &"level_up")

	state.begin_session(1)   # a fresh visit: the same event, but too old by the time the line is free
	state.self_player.stop_at(START)
	_after_first_move()
	_settle()
	state.self_player.level_up.emit()
	_at(HintDirector.TUNING["event_window_ms"] + 1000.0)
	assert_eq(_shown(), &"", "dropped: its moment passed")


func test_a_learned_skill_shows_its_hint_first_and_only_once() -> void:
	_after_first_move()
	_settle()
	state.self_player.level_up.emit()   # a level that opens a skill raises both events
	state.hotbar.skill_learned.emit({"templateId": 1, "name": "Heroic Strike", "source": "level", "level": 2})
	_at(100.0)
	assert_eq(_shown(), &"skill_learned", "the skill is what the player can act on: it goes before the level-up line")
	assert_true(state.hints.showing_text().contains("Навык открыт"))
	assert_true(state.hints.showing_text().contains("клавишу"), "the mouse scheme names the number key")
	_at(100.0 + HintCatalog.ttl_of(_row(&"skill_learned")) * 1000.0 + 100.0)
	assert_eq(_shown(), &"", "it ran out its ttl")
	state.hotbar.skill_learned.emit({"templateId": 3, "name": "Charge", "source": "level", "level": 3})
	_at(100.0 + 10100.0 + GAP_MS + 500.0)   # the quiet gap is over and the second event is still recent
	assert_eq(_shown(), &"", "never twice: the second skill gets the toast only")


func test_the_skill_hint_in_the_joystick_scheme_names_no_key() -> void:
	var text := HintCatalog.text_for(_row(&"skill_learned"), ControlSettings.SCHEME_JOYSTICK)
	assert_true(text.contains("Навык открыт") and not text.contains("клавиш"))


func test_a_new_quest_in_the_log_shows_the_accepted_hint_but_the_first_log_does_not() -> void:
	_after_first_move()
	state.quest.set_log({"quests": [{"questId": 1, "name": "A", "state": "Active"}]})   # the burst's log
	_settle()
	assert_eq(_shown(), &"", "the quests the character already had are no news")
	state.quest.set_log({"quests": [{"questId": 1, "name": "A", "state": "Active"}, {"questId": 2, "name": "B", "state": "Active"}]})
	_at(200.0)
	assert_eq(_shown(), &"quest_accepted")


func test_a_finished_quest_asks_to_be_handed_in_and_opening_the_dialogue_ends_it() -> void:
	_after_first_move()
	state.quest.set_log({"quests": [{"questId": 1, "name": "A", "state": "Active", "readyToTurnIn": true}]})
	_settle()
	assert_eq(_shown(), &"quest_ready")
	state.quest.set_dialogue({"npcId": -3, "npcName": "Hale", "offerable": [], "active": []})
	assert_eq(_shown(), &"")


func test_a_quest_giver_with_the_gold_mark_in_reach_and_only_in_reach() -> void:
	_after_first_move()
	var far := _giver(-2, START + Vector2(700, 0))
	_settle()
	assert_eq(_shown(), &"", "too far")
	state.world.remove_npc(far.id)
	_giver(-3, START + Vector2(400, 0), "GoldQuestion")
	_at(200.0)
	assert_eq(_shown(), &"", "a gold ? is a hand-in, not a quest to take")
	_giver(-4, START + Vector2(400, 0))
	_at(400.0)
	assert_eq(_shown(), &"quest_giver_near")


func test_the_shop_hint_lives_while_the_shop_is_open() -> void:
	_after_first_move()
	_settle()
	state.shop.set_data({"merchantId": -7, "npcName": "Trader", "gold": 5, "items": []})
	_at(200.0)
	assert_eq(_shown(), &"shop_opened")
	state.shop.clear()
	assert_eq(_shown(), &"")


func test_a_shop_that_was_never_open_closing_teaches_nothing() -> void:
	_settle()
	state.shop.clear()   # what begin_session / close_windows do
	assert_false(state.hints.is_seen(&"shop_opened"))


func test_the_craft_hint_lives_while_the_craft_window_is_open() -> void:
	_after_first_move()
	_settle()
	state.craft.set_data({"npcId": -7, "npcName": "Smith", "recipes": []})
	_at(200.0)
	assert_eq(_shown(), &"craft_opened")
	state.craft.clear()
	assert_eq(_shown(), &"")


func test_a_craft_window_that_was_never_open_closing_teaches_nothing() -> void:
	_settle()
	state.craft.clear()
	assert_false(state.hints.is_seen(&"craft_opened"))


## Every station window (GameState.stations()) drives the hint director the same way: its open shows the `<kind>_opened` hint,
## its close dismisses it, and a close of a window that was never open teaches nothing. One test per station (a fresh visit each).
func test_every_station_window_has_a_test_here() -> void:
	assert_eq(state.stations().map(func(s: StationModel): return s.kind), [&"shop", &"craft"], "a new station needs its own line below")


func test_the_shop_station_drives_its_hint_open_and_close() -> void:
	_check_station_hint(state.shop)


func test_the_craft_station_drives_its_hint_open_and_close() -> void:
	_check_station_hint(state.craft)


func _check_station_hint(station: StationModel) -> void:
	var hint := StringName("%s_opened" % station.kind)
	assert_true(HintCatalog.ids().has(hint), "%s has a catalog row" % hint)
	_after_first_move()
	_settle()
	station.clear()
	assert_false(state.hints.is_seen(hint), "%s: a close that was never an open teaches nothing" % station.kind)
	station.set_data({"merchantId": -7, "npcId": -7, "npcName": "Npc"})
	_at(200.0)
	assert_eq(_shown(), hint, "%s: opening shows its hint" % station.kind)
	station.clear()
	assert_eq(_shown(), &"", "%s: closing dismisses it" % station.kind)
	assert_true(state.hints.is_seen(hint), "%s: and counts it as learned" % station.kind)


func test_gear_in_the_bag_shows_the_equip_hint_until_it_is_worn() -> void:
	_after_first_move()
	var sword := {"objectId": 4, "templateId": 5, "name": "Sword", "equipSlot": "Weapon", "slot": "", "count": 1}
	state.inventory.set_all([sword], {})
	_settle()
	assert_eq(_shown(), &"equipable_in_bag")
	var worn: Dictionary = sword.duplicate()
	worn["slot"] = "Weapon"
	state.inventory.set_all([worn], {})
	assert_eq(_shown(), &"")


const POTION := {"objectId": 9, "templateId": 1, "name": "Health Potion", "stackable": true, "count": 2, "slot": "",
		"use": {"healHp": 50, "healPct": 0.0, "cooldownMs": 15000, "cooldownGroup": "potion"}}


func test_a_usable_item_in_the_bag_shows_the_use_hint_until_it_is_used() -> void:
	_after_first_move()
	state.inventory.set_all([POTION], {})
	_settle()
	assert_eq(_shown(), &"usable_in_bag")
	state.inventory.note_used("Health Potion", "potion", 15000.0, 0.0)   # ItemUsed
	assert_eq(_shown(), &"", "the player did it")
	assert_true(state.hints.is_seen(&"usable_in_bag"))


func test_using_an_item_before_the_hint_comes_up_counts_as_learned() -> void:
	_after_first_move()
	_settle()
	state.inventory.note_used("Health Potion", "potion", 15000.0, 0.0)
	state.inventory.set_all([POTION], {})
	_at(200.0)
	assert_eq(_shown(), &"", "never shown")
	assert_true(state.hints.is_seen(&"usable_in_bag"))


func test_an_item_without_a_use_dict_or_an_equipped_one_shows_no_use_hint() -> void:
	_after_first_move()
	var worn: Dictionary = POTION.duplicate()
	worn["slot"] = "Weapon"
	state.inventory.set_all([{"objectId": 3, "name": "Log", "count": 1, "slot": ""}, worn], {})
	_settle()
	assert_eq(_shown(), &"")


func test_the_use_hint_names_q_on_the_mouse_scheme_only() -> void:
	var row := _row(&"usable_in_bag")
	var mouse := HintCatalog.text_for(row, ControlSettings.SCHEME_MOUSE)
	var stick := HintCatalog.text_for(row, ControlSettings.SCHEME_JOYSTICK)
	assert_true(mouse.contains("Q") and mouse.contains("«Использовать»"))
	assert_false(stick.contains("Q"), "the touch layout has no Q")
	assert_true(stick.contains("«Использовать»"))


func test_low_health_comes_first_and_only_while_alive() -> void:
	state.self_player.hp = 20.0
	state.self_player.max_hp = 100.0
	_settle()
	assert_eq(_shown(), &"hp_low", "ahead of the walk hint")

	state.begin_session(1)
	state.self_player.stop_at(START)
	state.self_player.hp = 0.0
	_settle()
	assert_eq(_shown(), &"first_move", "dead is not low")


# --- the veteran rule and the switch ----------------------------------------------------------------------------------------

func test_a_character_past_the_tutorial_with_no_record_sees_nothing() -> void:
	state.self_player.level = 3
	_settle()
	assert_eq(_shown(), &"")
	assert_eq(state.hints.seen_ids().size(), HintCatalog.ROWS.size(), "everything marked seen")
	assert_true(state.hints.has_record)
	assert_true(_saves > 0, "and saved, so the judging happens once")
	_at(HintCatalog.ttl_of(_row(&"first_move")) * 1000.0 + 5.0 * GAP_MS)
	assert_eq(_shown(), &"")


func test_a_completed_quest_makes_a_veteran_too() -> void:
	state.quest.set_log({"quests": [{"questId": 1, "name": "A", "state": "Completed"}]})
	_settle()
	assert_eq(_shown(), &"")
	assert_true(state.hints.is_seen(&"first_move"))


func test_a_new_level_one_character_gets_a_record_and_the_hints() -> void:
	assert_false(state.hints.has_record)
	_settle()
	assert_true(state.hints.has_record)
	assert_eq(_shown(), &"first_move")


func test_a_character_with_a_record_is_never_judged_a_veteran() -> void:
	state.hints.apply_dict({"seen": [], "off": false})
	state.self_player.level = 9
	_settle()
	assert_eq(_shown(), &"first_move")


func test_a_veteran_who_walks_in_the_first_seconds_is_still_judged_a_veteran() -> void:
	state.self_player.level = 5
	director.tick(t)
	state.self_player.set_move(START, START + Vector2(300, 0), t, t + 2000.0)
	t += 500.0
	director.tick(t)   # the walk is learned, which makes a record - but only after the judging
	t += SETTLE_MS
	director.tick(t)
	assert_eq(state.hints.seen_ids().size(), HintCatalog.ROWS.size())


func test_hints_switched_off_never_show() -> void:
	state.hints.apply_dict({"seen": [], "off": true})
	_settle()
	assert_eq(_shown(), &"")
	_at(60000.0)
	assert_eq(_shown(), &"")


func test_switching_hints_off_clears_the_line_and_on_lets_them_come_back() -> void:
	_settle()
	assert_eq(_shown(), &"first_move")
	state.hints.set_enabled(false)
	assert_eq(_shown(), &"")
	_at(1000.0)
	assert_eq(_shown(), &"")
	state.hints.set_enabled(true)
	state.hints.reset_seen()
	_at(2000.0)
	assert_eq(_shown(), &"first_move", "reset: the same hint is allowed again")


func test_entering_the_world_again_starts_the_wait_over() -> void:
	_settle()
	assert_eq(_shown(), &"first_move")
	state.begin_session(2)
	assert_eq(_shown(), &"")
	state.self_player.stop_at(START)
	director.tick(t)
	assert_eq(_shown(), &"", "settling again")
	t += SETTLE_MS
	director.tick(t)
	assert_eq(_shown(), &"first_move")
