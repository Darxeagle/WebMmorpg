extends TestCase
## How a Session wires the controls: stored preferences applied before anything binds, every change persisted, the stick
## and the auto modes connected to each other. Runs against a throwaway cfg file, never the player's own.

const TEST_CFG := "user://test_session_controls.cfg"

var session: Session
var _saved_path := ""
var _fake_net: FakeNet = null


func before_each() -> void:
	_saved_path = Config.cfg_path
	Config.cfg_path = TEST_CFG
	_remove_cfg()


func after_each() -> void:
	if session != null:
		session.queue_free()
		session = null
	_remove_cfg()
	Config.cfg_path = _saved_path
	await root.get_tree().process_frame
	if _fake_net != null:
		_fake_net.free()   # after the session (and its timer) is gone
		_fake_net = null


func _remove_cfg() -> void:
	DirAccess.remove_absolute(ProjectSettings.globalize_path(TEST_CFG))


func _make_session() -> Session:
	session = Session.new()
	root.add_child(session)   # runs _ready
	return session


func test_stored_preferences_are_applied_when_the_session_starts() -> void:
	Config.write_prefs("controls", {"scheme": "joystick", "auto_mode": "attack", "auto_skills": [2, 4]})
	_make_session()
	var c := session.state.controls
	assert_true(c.is_joystick(), "already in place before any view binds")
	assert_eq(c.auto_mode, ControlSettings.AutoMode.ATTACK)
	assert_eq(c.auto_skills, [2, 4])


func test_with_no_file_the_first_run_default_applies_and_nothing_is_written() -> void:
	_make_session()
	assert_eq(session.state.controls.scheme, Config.default_control_scheme())
	assert_false(FileAccess.file_exists(TEST_CFG), "applying the stored preferences is not a change to save")


func test_every_change_is_persisted_at_once() -> void:
	_make_session()
	var c := session.state.controls
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(Config.read_prefs("controls").get("scheme"), "joystick")
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(Config.read_prefs("controls").get("auto_mode"), "attack")
	c.set_auto_skill(3, true)
	assert_eq(Config.read_prefs("controls").get("auto_skills"), [3])
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(Config.read_prefs("controls").get("auto_mode"), "off", "Auto-battle is saved as off")
	c.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(Config.read_prefs("controls").get("scheme"), "mouse")


func test_saving_the_controls_keeps_the_rest_of_the_file() -> void:
	var cfg := ConfigFile.new()
	cfg.set_value("network", "server", "http://192.168.1.5:5000")
	cfg.set_value("world", "tokens", "ink")
	cfg.save(TEST_CFG)
	_make_session()
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(Config.read_prefs("network").get("server"), "http://192.168.1.5:5000")
	assert_eq(Config.read_prefs("world").get("tokens"), "ink")


func test_a_restarted_session_comes_back_the_way_it_was_left() -> void:
	_make_session()
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	session.state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	session.state.controls.set_auto_skill(2, true)
	session.queue_free()
	await root.get_tree().process_frame
	_make_session()   # App.reload_current_scene() builds a fresh Session
	assert_true(session.state.controls.is_joystick())
	assert_eq(session.state.controls.auto_mode, ControlSettings.AutoMode.ATTACK)
	assert_eq(session.state.controls.auto_skills, [2])


func test_entering_the_world_drops_auto_battle_and_saves_that() -> void:
	_make_session()
	var c := session.state.controls
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	session.state.begin_session(1)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF)
	assert_eq(Config.read_prefs("controls").get("auto_mode"), "off")


func test_switching_the_scheme_clears_whatever_the_stick_and_keys_were_holding() -> void:
	_make_session()
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	session.move_input.set_pad(Vector2(1, 0))
	session.state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(session.move_input.vector(), Vector2.ZERO)


func test_a_new_session_clears_the_held_input() -> void:
	_make_session()
	session.state.begin_session(1)
	session.move_input.set_pad(Vector2(0, 1))
	session.state.begin_session(2)
	assert_eq(session.move_input.vector(), Vector2.ZERO)
	session.move_input.set_keys(1, 0)
	session.state.end_session()
	assert_eq(session.move_input.vector(), Vector2.ZERO)


func test_losing_focus_drops_the_held_input_without_a_packet() -> void:
	_make_session()
	session.state.begin_session(1)
	session.move_input.set_pad(Vector2(1, 0))
	session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
	assert_true(session.stick.is_held())
	session.on_focus_lost()
	assert_eq(session.move_input.vector(), Vector2.ZERO)
	assert_false(session.stick.is_held())
	assert_false(session.state.stick_driving)


func test_every_focus_loss_notification_does_the_same() -> void:
	_make_session()
	session.state.begin_session(1)
	for what in [Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT, Node.NOTIFICATION_APPLICATION_FOCUS_OUT, Node.NOTIFICATION_APPLICATION_PAUSED]:
		session.move_input.set_keys(0, 1)
		session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
		assert_true(session.stick.is_held(), "held before (%d)" % what)
		session.notification(what)
		assert_false(session.stick.is_held(), "focus lost (%d)" % what)
		assert_eq(session.move_input.vector(), Vector2.ZERO)


# --- the onboarding hints: stored per character ----------------------------------------------------------------------------

func test_the_hints_of_a_character_are_loaded_by_its_id_and_every_change_is_saved() -> void:
	Config.write_prefs("hints_7", {"seen": ["first_move"], "off": true})
	_make_session()
	var hints := session.state.hints
	session.state.begin_session(7)
	session.load_hint_prefs(7)
	assert_true(hints.is_seen(&"first_move"))
	assert_false(hints.enabled)
	assert_eq(Config.read_prefs("hints_7"), {"seen": ["first_move"], "off": true}, "loading is not a change")

	hints.set_enabled(true)
	assert_eq(Config.read_prefs("hints_7"), {"seen": ["first_move"], "off": false})
	hints.mark_seen(&"monster_near")
	assert_eq(Config.read_prefs("hints_7").get("seen"), ["first_move", "monster_near"])
	hints.reset_seen()
	assert_eq(Config.read_prefs("hints_7"), {"seen": [], "off": false}, "Reset hints is saved too")


func test_each_character_keeps_its_own_hints() -> void:
	_make_session()
	var state := session.state
	state.begin_session(1)
	session.load_hint_prefs(1)
	state.hints.mark_seen(&"first_move")
	state.begin_session(2)
	session.load_hint_prefs(2)
	assert_false(state.hints.is_seen(&"first_move"), "a new character starts with nothing seen")
	assert_false(state.hints.has_record)
	assert_eq(Config.read_prefs("hints_2"), {}, "and a character nobody has judged yet has no record")
	state.hints.mark_seen(&"loot_near")
	assert_eq(Config.read_prefs("hints_1").get("seen"), ["first_move"])
	assert_eq(Config.read_prefs("hints_2").get("seen"), ["loot_near"])
	state.begin_session(1)
	session.load_hint_prefs(1)
	assert_true(state.hints.is_seen(&"first_move"), "back to the first one")
	assert_false(state.hints.is_seen(&"loot_near"))


func test_hints_are_not_saved_while_no_character_is_loaded() -> void:
	_make_session()
	var state := session.state
	state.begin_session(3)   # entered, but its record not loaded yet
	state.hints.mark_seen(&"a")
	assert_false(FileAccess.file_exists(TEST_CFG))
	session.load_hint_prefs(3)
	state.end_session()
	state.hints.mark_seen(&"b")   # back in the lobby: nobody to save for
	assert_eq(Config.read_prefs("hints_3"), {})


func test_a_veteran_is_judged_once_through_the_session_and_remembered() -> void:
	_make_session()
	var state := session.state
	state.begin_session(5)
	session.load_hint_prefs(5)
	state.self_player.level = 4
	var t0 := Clock.now_ms()
	session.hint_director.tick(t0)
	session.hint_director.tick(t0 + HintDirector.TUNING["settle_ms"])
	assert_eq(Config.read_prefs("hints_5").get("seen").size(), HintCatalog.ROWS.size(), "all marked seen and saved")
	assert_eq(state.hints.showing(), &"")

	state.begin_session(5)   # the next login: a record exists now, whatever the level
	session.load_hint_prefs(5)
	assert_true(state.hints.has_record)


func test_the_hint_director_ticks_from_the_same_five_hz_timer() -> void:
	_make_session()
	session.state.begin_session(1)
	session.state.self_player.stop_at(Vector2(100, 100))
	assert_true(float(session.hint_director.get("_started_ms")) < 0.0, "not started before the first tick")
	(session.get_node("AutopilotTimer") as Timer).timeout.emit()
	assert_true(float(session.hint_director.get("_started_ms")) > 0.0, "the timer's tick reached the director")


## An Auto-attack that only records the stick's edges.
class EdgeSpy:
	extends AutoAttackController

	var edges: Array = []

	func set_manual_input(active: bool, _now_ms: float = -1.0) -> void:
		edges.append(active)


func test_the_stick_pauses_and_resumes_auto_attack() -> void:
	_make_session()
	session.state.begin_session(1)
	var spy := EdgeSpy.new(session.state, session.commands, session.targeting)
	session.auto_attack = spy
	session.move_input.set_pad(Vector2(1, 0))
	session.stick.tick(Clock.now_ms(), Basis.IDENTITY)
	assert_eq(spy.edges, [true])
	session.move_input.clear()
	session.stick.tick(Clock.now_ms() + 20.0, Basis.IDENTITY)
	assert_eq(spy.edges, [true, false])


## Redirects every command of the session's controllers (they all hold the one GameCommands) into a FakeNet, keeping the
## real wiring - the controllers, the order they were built in, the handlers - so a test can drive the REAL packet handlers
## and read what the controllers send.
func _with_fake_net() -> FakeNet:
	_fake_net = FakeNet.new()
	session.commands._net = _fake_net
	return _fake_net


func _feed(type: String, payload: Variant) -> void:
	session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


## A character standing at (1000, 1000) on the stick scheme with a catalog and one wolf 50 px away.
func _world_with_a_wolf() -> void:
	var state := session.state
	state.begin_session(1)
	state.self_player.stop_at(Vector2(1000, 1000))
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	_feed("SkillCatalog", [{"templateId": 1, "name": "Attack", "class": "Combat"},
			{"templateId": 2, "name": "Bolt", "class": "Magic", "cooldownMs": 3000}])
	_feed("NpcSpawn", {"objectId": -1, "name": "Wolf", "hp": 50, "maxHp": 50, "kind": "Monster", "pos": {"x": 1050, "y": 1000}})


func test_the_server_churn_around_an_attack_never_makes_auto_attack_resend() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)

	var t0 := Clock.now_ms()
	var now := [t0]   # Auto-attack reads "now" for the packet hooks from here, so it matches the ticks below
	session.auto_attack.clock = func(): return now[0]
	session.auto_attack.tick(t0)
	assert_eq(net.types(), ["AttackStart"])
	for i in range(1, 60):
		now[0] = t0 + i * 200.0
		# What the real server does around a running attack: swings starting, the replaced swing's "cancelled" and the
		# queued repeat's "cooldown" - each of which makes the CLIENT forget its attack anchor.
		if i % 7 == 0:
			_feed("CastStarted", {"casterId": 1, "skillId": 1, "castStart": t0 + i * 200, "castEnd": t0 + i * 200 + 500})
		if i % 3 == 0:
			_feed("CastInterrupted", {"casterId": 1, "skillId": 1, "reason": "cooldown"})
		if i % 5 == 0:
			_feed("CastInterrupted", {"casterId": 1, "skillId": 1, "reason": "cancelled"})
		session.auto_attack.tick(t0 + i * 200.0)
	assert_eq(net.types().filter(func(t): return t == "AttackStart").size(), 1, "twelve seconds of churn, one AttackStart")
	assert_false(net.types().has("AttackStop"))


func test_a_skill_the_player_casts_by_hand_gets_the_attack_back_through_the_real_handlers() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	var t0 := Clock.now_ms()
	var now := [t0]
	session.auto_attack.clock = func(): return now[0]
	session.auto_attack.tick(t0)
	_feed("CastStarted", {"casterId": 1, "skillId": 1, "castStart": t0 + 50, "castEnd": t0 + 600})
	# The player presses Bolt (instant): the server drops the attack and starts the cast.
	now[0] = t0 + 1000.0
	_feed("CastStarted", {"casterId": 1, "skillId": 2, "castStart": t0 + 1000, "castEnd": t0 + 1000})
	var attack_starts := 1
	var swinging := false
	for i in range(6, 40):
		now[0] = t0 + i * 200.0
		session.auto_attack.tick(now[0])
		var count := net.types().filter(func(t): return t == "AttackStart").size()
		if count > attack_starts:
			attack_starts = count
			swinging = true   # the server took the new attack and swings from now on
		if swinging and i % 7 == 0:
			_feed("CastStarted", {"casterId": 1, "skillId": 1, "castStart": now[0], "castEnd": now[0] + 500})
	assert_eq(attack_starts, 2, "exactly one re-engage after the skill, none after that")


func test_the_auto_modes_tick_from_a_five_hz_timer() -> void:
	_make_session()
	var timer := session.get_node("AutopilotTimer") as Timer
	assert_not_null(timer)
	assert_almost(timer.wait_time, 0.2)
	assert_false(timer.is_stopped())
	assert_false(timer.one_shot)
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	session.state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	session.state.begin_session(1)
	timer.timeout.emit()   # a tick with the socket closed: quietly nothing
	assert_false(session.state.targeting.has_target())


func test_the_same_timer_gives_up_on_an_auto_battle_the_server_never_answers() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	session.auto_battle.clock = func(): return Clock.now_ms() - 10000.0   # the ON below counts as sent ten seconds ago
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_true(session.auto_battle.is_waiting())
	(session.get_node("AutopilotTimer") as Timer).timeout.emit()
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: no response")
	assert_eq(net.types(), ["SetAutoBattle", "SetAutoBattle"], "the ON, then the best-effort OFF")


# --- Auto-attack <-> Auto-battle: who sends what, in which order ---------------------------------------------------------

func test_switching_from_an_auto_attack_fight_to_auto_battle_sends_the_attack_stop_first() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	session.auto_attack.tick(Clock.now_ms())
	assert_eq(net.types(), ["AttackStart"])
	state.controls.toggle_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(net.types(), ["AttackStart", "AttackStop", "SetAutoBattle"],
			"the two controllers react to the same `changed` in the order they were built: Auto-attack ends its fight BEFORE the server hears about Auto-battle")
	assert_eq(net.last()["payload"], {"enabled": true, "skills": []})
	assert_eq(session.auto_attack.mode(), ControlSettings.AutoMode.OFF)


func test_switching_from_auto_battle_to_auto_attack_switches_the_server_off_at_once() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_feed("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "ack": 1})
	assert_true(session.auto_battle.is_on())
	net.sent.clear()
	state.controls.toggle_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(net.types(), ["SetAutoBattle"], "OFF goes out immediately, not on the next tick")
	assert_eq(net.last()["payload"], {"enabled": false, "skills": []})
	session.auto_attack.tick(Clock.now_ms())
	assert_eq(session.auto_attack.mode(), ControlSettings.AutoMode.ATTACK, "and Auto-attack is live")


func test_auto_battle_keeps_running_when_the_scheme_goes_back_to_the_mouse() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_feed("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "ack": 1})
	net.sent.clear()
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(net.types(), [], "the server is not told anything")
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.BATTLE)
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")


func test_logging_out_switching_character_and_reconnecting_say_nothing_about_auto_battle() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_feed("AutoBattleStatus", {"enabled": true, "status": "fighting", "reason": "", "ack": 1})
	net.sent.clear()
	session.close_connection()   # Log Out / Switch Character / the reconnect's own first step
	state.end_session()          # back in the lobby
	state.begin_session(2)       # and into the world again (the same or another character)
	assert_false(net.types().has("SetAutoBattle"), "the character is meant to keep fighting: not a word to the server")
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.OFF, "the local idea is forgotten; the next login's first status re-learns it")
	assert_false(session.auto_battle.is_on())


func test_the_status_in_the_burst_after_a_login_turns_the_mode_on_through_the_real_handlers() -> void:
	_make_session()
	var net := _with_fake_net()
	var state := session.state
	_world_with_a_wolf()
	_feed("AutoBattleStatus", {"enabled": true, "status": "seeking", "reason": "", "skills": [2]})
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.BATTLE, "a character that was left fighting")
	assert_eq(state.controls.auto_skills, [2])
	assert_eq(state.autopilot.text(), "Auto-battle: seeking")
	assert_eq(net.types(), [], "adopting the server's word sends nothing back")
