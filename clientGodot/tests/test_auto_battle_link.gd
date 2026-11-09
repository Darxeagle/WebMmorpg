extends TestCase
## AutoBattleLink: the client's side of the server-side Auto-battle, driven with a FakeNet, a fake clock and hand-made
## AutoBattleStatus packets (exactly what the router would hand it: a JSON round trip, nulls stripped).

var net: FakeNet
var cmd: GameCommands
var state: GameState
var link: AutoBattleLink
## The link's clock, client ms.
var now := [1000.0]


func before_each() -> void:
	net = FakeNet.new()
	cmd = GameCommands.new(net)
	state = GameState.new()
	state.begin_session(1)
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Attack", "class": "Combat"},
		{"templateId": 2, "name": "Bolt", "class": "Magic"},
		{"templateId": 3, "name": "Nova", "class": "Magic"},
		{"templateId": 4, "name": "Rain", "class": "Magic"},
		{"templateId": 9, "name": "Howl", "class": "Monster"},
	])
	link = AutoBattleLink.new(state, cmd)
	now[0] = 1000.0
	var clock_box := now   # a local: a lambda that read the member would capture `self` and keep this test (and the link) alive
	link.clock = func(): return clock_box[0]


func after_each() -> void:
	net.free()


# --- helpers --------------------------------------------------------------------------------------------------------

func _on() -> void:
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)


func _off() -> void:
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)


## The server's AutoBattleStatus, as the handler passes it on.
func _say(p: Dictionary) -> void:
	var parsed: Dictionary = JSON.parse_string(JSON.stringify(p))
	Wire.strip_nulls(parsed)
	link.on_status(parsed)


## The answer to a toggle (`ack` set).
func _answer(enabled: bool, status: String = "seeking", reason: String = "", ack: int = 1, extra: Dictionary = {}) -> void:
	var p := {"enabled": enabled, "status": status, "reason": reason, "ack": ack}
	p.merge(extra)
	_say(p)


## Switched on and answered: the steady state of a running Auto-battle.
func _running(skills: Array = []) -> void:
	for id in skills:
		state.controls.set_auto_skill(id, true)
	_on()
	_answer(true, "seeking")
	net.sent.clear()


func _toggles() -> Array:
	return net.sent.filter(func(p): return p["type"] == "SetAutoBattle").map(func(p): return p["payload"])


func _mode() -> int:
	return state.controls.auto_mode


# --- switching it on -------------------------------------------------------------------------------------------------

func test_switching_it_on_sends_the_full_state_and_lights_the_button_and_badge_at_once() -> void:
	_on()
	assert_eq(_toggles(), [{"enabled": true, "skills": []}])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "optimistic: the button is lit before any answer")
	assert_eq(state.autopilot.text(), "Auto-battle: starting")
	assert_true(link.is_waiting())
	assert_true(link.is_on())


func test_a_tick_on_a_skill_not_learned_yet_is_still_sent_the_server_checks_it_at_every_cast() -> void:
	state.hotbar.set_learned([2])
	state.controls.set_auto_skill(2, true)
	state.controls.set_auto_skill(3, true)
	_on()
	assert_eq(_toggles(), [{"enabled": true, "skills": [2, 3]}], "Nova joins the rotation the moment it is learned, no resend needed")


func test_the_answer_moves_the_badge_from_starting_to_what_the_server_says() -> void:
	_on()
	_answer(true, "seeking")
	assert_false(link.is_waiting())
	assert_eq(state.autopilot.text(), "Auto-battle: seeking")
	_say({"enabled": true, "status": "fighting", "reason": "", "targetId": -3})
	assert_eq(state.autopilot.text(), "Auto-battle: fighting", "every change of what the driver is doing")
	_say({"enabled": true, "status": "paused", "reason": "moving"})
	assert_eq(state.autopilot.text(), "Auto-battle: paused (moving)")
	_say({"enabled": true, "status": "resting"})
	assert_eq(state.autopilot.text(), "Auto-battle: waiting", "a word of a later protocol reads as waiting, it does not raise")
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)


func test_it_works_whatever_the_scheme_and_a_scheme_switch_never_turns_it_off() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	_on()
	_answer(true, "fighting")
	net.sent.clear()
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(_toggles(), [], "not a word to the server: the intent did not change")
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	_off()
	assert_eq(_toggles(), [{"enabled": false, "skills": []}], "and it is stoppable from the mouse scheme")


func test_it_can_be_switched_on_from_the_mouse_scheme_too() -> void:
	_on()
	assert_eq(_toggles().size(), 1, "the link does not look at the scheme at all")


func test_switching_from_auto_attack_to_auto_battle_is_just_an_on() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(_toggles(), [], "Auto-attack is none of the server's business")
	state.controls.toggle_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(_toggles(), [{"enabled": true, "skills": []}])


# --- switching it off --------------------------------------------------------------------------------------------------

func test_switching_it_off_sends_an_off_at_once_and_clears_the_badge() -> void:
	_running()
	_off()
	assert_eq(_toggles(), [{"enabled": false, "skills": []}])
	assert_eq(state.autopilot.text(), "")
	assert_false(link.is_on())
	_answer(false, "stopped", "")
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "")
	assert_false(link.is_waiting())


func test_an_off_is_never_held_back_by_an_on_that_is_still_in_flight() -> void:
	_on()
	_off()
	assert_eq(_toggles(), [{"enabled": true, "skills": []}, {"enabled": false, "skills": []}], "no answer yet, and the OFF still went")


func test_switching_off_something_that_is_not_on_sends_nothing() -> void:
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	_off()
	assert_eq(_toggles(), [])


func test_an_off_into_a_closed_socket_is_quietly_lost_and_is_not_waited_for() -> void:
	_running()
	net.open = false
	_off()
	assert_false(link.is_waiting(), "a send that failed has no answer to wait for")
	now[0] += 60000.0
	link.tick(now[0])
	assert_eq(state.autopilot.text(), "", "and nothing to give up on")
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)


# --- the skills ----------------------------------------------------------------------------------------------------------

func test_the_ticked_skills_travel_with_the_toggle_filtered_and_ascending() -> void:
	state.controls.set_auto_skill(4, true)
	state.controls.set_auto_skill(2, true)
	state.controls.set_auto_skill(1, true)    # an auto-attack swing: not the player's to choose
	state.controls.set_auto_skill(9, true)    # a monster's skill
	state.controls.set_auto_skill(77, true)   # not in the catalog at all
	assert_eq(_toggles(), [], "ticking skills while it is off tells the server nothing")
	_on()
	assert_eq(_toggles(), [{"enabled": true, "skills": [2, 4]}])
	assert_eq(typeof(net.last()["payload"]["skills"][0]), TYPE_INT)


func test_changed_skills_are_re_sent_while_on_and_only_then() -> void:
	_running([2])
	state.controls.set_auto_skill(3, true)
	assert_eq(_toggles(), [{"enabled": true, "skills": [2, 3]}], "the whole list again, with enabled true")
	assert_false(state.autopilot.text() == "Auto-battle: starting", "it is running already: the badge does not go back to starting")
	_answer(true, "fighting", "", 2)
	state.controls.set_auto_skill(2, false)
	assert_eq(_toggles(), [{"enabled": true, "skills": [2, 3]}, {"enabled": true, "skills": [3]}])


func test_a_change_that_leaves_the_filtered_list_alone_sends_nothing() -> void:
	_running([2])
	state.controls.set_auto_skill(1, true)    # a swing
	state.controls.set_auto_skill(77, true)   # unknown
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_skill(1, false)
	assert_eq(_toggles(), [])


func test_changed_skills_wait_for_the_answer_in_flight_and_then_go_out_once() -> void:
	_on()
	state.controls.set_auto_skill(2, true)
	state.controls.set_auto_skill(3, true)
	assert_eq(_toggles(), [{"enabled": true, "skills": []}], "one ON in flight at a time: the newer ones are coalesced")
	_answer(true, "seeking")
	assert_eq(_toggles(), [{"enabled": true, "skills": []}, {"enabled": true, "skills": [2, 3]}], "...into ONE, the latest")
	_answer(true, "fighting", "", 2)
	assert_eq(_toggles().size(), 2)
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")


func test_the_skills_the_server_accepted_are_not_adopted_on_an_answer_and_cause_no_resend() -> void:
	state.controls.set_auto_skill(2, true)
	state.controls.set_auto_skill(3, true)
	_on()
	_answer(true, "seeking", "", 1, {"skills": [2]})   # the server dropped one of them
	assert_eq(state.controls.auto_skills, [2, 3], "the player's marks are the player's")
	assert_eq(_toggles().size(), 1, "and the difference does not start a loop of re-sends")
	_say({"enabled": true, "status": "fighting", "reason": "", "skills": [2]})
	assert_eq(_toggles().size(), 1)


func test_off_restates_the_list_the_server_already_has_not_a_possibly_empty_local_one() -> void:
	_running([2, 3])
	state.hotbar.clear()   # the catalog is gone (a reconnect): the local list cannot be filtered right now
	_off()
	assert_eq(_toggles(), [{"enabled": false, "skills": [2, 3]}], "never clobber the server's list with an empty one")


# --- a toggle in flight --------------------------------------------------------------------------------------------------

func test_a_newer_on_waits_for_the_older_toggles_and_their_answers_are_not_mistaken_for_a_refusal() -> void:
	_on()       # #1
	_off()      # #2: not held back
	_on()       # #3: has to wait
	assert_eq(_toggles(), [{"enabled": true, "skills": []}, {"enabled": false, "skills": []}])
	_answer(true, "seeking", "", 1)
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "the answer to #1 describes a state we have already left")
	assert_eq(_toggles().size(), 2, "still waiting for #2")
	_answer(false, "stopped", "", 2)
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "the OFF's answer is not a refusal of the ON that follows it")
	assert_eq(_toggles().size(), 3, "the newest ON goes out once the older ones are answered")
	assert_eq(_toggles()[2], {"enabled": true, "skills": []})
	assert_eq(state.autopilot.text(), "Auto-battle: starting")
	_answer(true, "seeking", "", 3)
	assert_eq(state.autopilot.text(), "Auto-battle: seeking")
	assert_false(link.is_waiting())


func test_a_status_change_that_beats_the_answer_to_the_on_is_shown_and_does_not_end_the_wait() -> void:
	_on()
	_say({"enabled": true, "status": "fighting", "reason": ""})   # no ack: a change, not the answer
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	assert_true(link.is_waiting())
	_answer(true, "fighting")
	assert_false(link.is_waiting())
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)


func test_an_unsolicited_on_status_while_the_player_is_switching_it_off_is_ignored() -> void:
	_running()
	_off()
	_say({"enabled": true, "status": "fighting", "reason": ""})   # the driver reporting before it saw the OFF
	assert_eq(_mode(), ControlSettings.AutoMode.OFF, "not adopted back: the OFF is on its way")
	assert_eq(state.autopilot.text(), "")
	_answer(false, "stopped", "", 2)
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)


# --- refusals and stops by the server -------------------------------------------------------------------------------------

func test_a_refusal_turns_the_mode_off_without_echoing_and_says_why() -> void:
	_on()
	_answer(false, "stopped", "dead")
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: dead")
	assert_eq(_toggles().size(), 1, "no OFF goes back: the server already said it is off")
	assert_false(link.is_on())
	assert_false(link.is_waiting())


func test_the_server_stopping_it_by_itself_turns_the_mode_off_without_echoing() -> void:
	for reason in ["died", "map changed", "timeout", "error"]:
		_running()
		_say({"enabled": false, "status": "stopped", "reason": reason})
		assert_eq(_mode(), ControlSettings.AutoMode.OFF, reason)
		assert_eq(state.autopilot.text(), "Auto-battle stopped: %s" % reason)
		assert_eq(_toggles(), [], "%s: nothing goes back" % reason)
		assert_false(link.is_on())


func test_a_stopped_message_stays_up_until_the_player_does_something_else() -> void:
	_on()
	_answer(false, "stopped", "dead")
	_say({"enabled": false, "status": "stopped", "reason": "dead"})   # a redundant status
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: dead")
	_on()
	assert_eq(state.autopilot.text(), "Auto-battle: starting", "pressing the button again starts afresh")


func test_after_a_stop_the_next_press_switches_it_on_again() -> void:
	_running()
	_say({"enabled": false, "status": "stopped", "reason": "died"})
	net.sent.clear()
	_on()
	assert_eq(_toggles(), [{"enabled": true, "skills": []}])


# --- no answer ------------------------------------------------------------------------------------------------------------

func test_no_answer_for_three_seconds_turns_it_off_and_tries_one_off() -> void:
	_on()
	now[0] = 1000.0 + AutoBattleLink.ANSWER_TIMEOUT_MS - 1.0
	link.tick(now[0])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "not yet")
	now[0] = 1000.0 + AutoBattleLink.ANSWER_TIMEOUT_MS
	link.tick(now[0])
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: no response")
	assert_eq(_toggles(), [{"enabled": true, "skills": []}, {"enabled": false, "skills": []}], "a best-effort OFF, in case the ON got through")
	assert_false(link.is_waiting())
	assert_false(link.is_on())
	now[0] += 60000.0
	link.tick(now[0])
	assert_eq(_toggles().size(), 2, "and it does not keep trying")


func test_an_on_into_a_refusing_socket_gives_up_the_same_way() -> void:
	net.accept = false
	_on()
	assert_eq(net.attempts, ["SetAutoBattle"])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "optimistic all the same")
	assert_eq(state.autopilot.text(), "Auto-battle: starting")
	link.tick(1000.0 + AutoBattleLink.ANSWER_TIMEOUT_MS)
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: no response")
	assert_eq(net.attempts, ["SetAutoBattle", "SetAutoBattle"])


func test_an_on_into_a_closed_socket_gives_up_the_same_way() -> void:
	net.open = false
	_on()
	assert_true(link.is_waiting())
	link.tick(1000.0 + AutoBattleLink.ANSWER_TIMEOUT_MS)
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: no response")


func test_an_answer_in_time_cancels_the_timeout() -> void:
	_on()
	now[0] = 3500.0
	_answer(true, "seeking")
	now[0] = 60000.0
	link.tick(now[0])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_eq(state.autopilot.text(), "Auto-battle: seeking")


func test_each_older_answer_restarts_the_wait_for_the_rest() -> void:
	_on()
	_off()
	now[0] = 3900.0
	_answer(true, "seeking", "", 1)   # one of two answers is in, 2.9 s after the start
	link.tick(5000.0)
	assert_eq(_mode(), ControlSettings.AutoMode.OFF, "it was switched off, and that is not undone by a timeout")
	assert_eq(state.autopilot.text(), "", "the timeout of an OFF is not worth a message")
	assert_true(link.is_waiting(), "the last answer is still owed, 1.1 s into its wait")
	link.tick(3900.0 + AutoBattleLink.ANSWER_TIMEOUT_MS)
	assert_false(link.is_waiting())


func test_a_running_one_is_not_timed_out() -> void:
	_running()
	now[0] += 600000.0
	link.tick(now[0])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "nothing is owed: a quiet server is a busy server")


# --- the server is the only truth on attach ---------------------------------------------------------------------------------

func test_a_status_that_says_it_runs_when_we_did_not_ask_turns_the_mode_on_and_adopts_the_skills() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	state.controls.set_auto_skill(4, true)   # a local mark the server does not know about
	_say({"enabled": true, "status": "fighting", "reason": "", "targetId": -3, "skills": [3, 2]})
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_eq(state.controls.auto_skills, [2, 3], "the server's list replaces the local one")
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	assert_true(link.is_on())
	assert_eq(net.sent.size(), 0, "no echo: adopting the server's word sends nothing")
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(net.sent.size(), 0, "and nothing later either")


func test_attaching_in_the_mouse_scheme_works_and_it_can_be_stopped_from_there() -> void:
	_say({"enabled": true, "status": "seeking", "reason": "", "skills": []})
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_false(state.controls.is_joystick())
	_off()
	assert_eq(_toggles(), [{"enabled": false, "skills": []}])


func test_a_status_with_no_skill_list_keeps_the_local_marks() -> void:
	state.controls.set_auto_skill(2, true)
	_say({"enabled": true, "status": "seeking", "reason": ""})
	assert_eq(state.controls.auto_skills, [2])
	assert_eq(net.sent.size(), 0)


func test_adopting_before_the_skill_catalog_arrives_never_clobbers_the_servers_list() -> void:
	state.hotbar.clear()   # the burst's status can beat the SkillCatalog
	_say({"enabled": true, "status": "seeking", "reason": "", "skills": [2, 3]})
	assert_eq(state.controls.auto_skills, [2, 3])
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)   # any change before the catalog is here
	assert_eq(_toggles(), [], "no ON with an empty list over the server's own")
	state.hotbar.set_catalog([{"templateId": 2, "name": "Bolt", "class": "Magic"}, {"templateId": 3, "name": "Nova", "class": "Magic"}])
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(_toggles(), [{"enabled": true, "skills": [2, 3]}], "with the catalog known, the list is restated once")


func test_an_off_status_on_a_fresh_entry_changes_nothing() -> void:
	_say({"enabled": false, "status": "stopped", "reason": ""})
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "")
	assert_eq(net.sent.size(), 0)


func test_an_attach_while_auto_attack_was_stored_switches_to_auto_battle() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	_say({"enabled": true, "status": "seeking", "reason": ""})
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE, "the radio group: the server's Auto-battle displaces the stored Auto-attack")


# --- connection and session boundaries ---------------------------------------------------------------------------------------

func test_a_lost_connection_keeps_the_intent_the_character_keeps_fighting() -> void:
	_running([2])
	net.open = false   # the socket drops; the link is not even told
	now[0] += 120000.0
	link.tick(now[0])
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_true(link.is_on())
	assert_eq(state.autopilot.text(), "Auto-battle: seeking", "no 'stopped: disconnected'")


func test_entering_and_leaving_the_world_forget_the_intent_without_a_word() -> void:
	_running([2])
	state.end_session()   # back in the lobby (Log Out, Switch Character, the reconnect's first step)
	assert_eq(_mode(), ControlSettings.AutoMode.OFF)
	assert_false(link.is_on())
	assert_eq(_toggles(), [], "Auto-battle is meant to keep going on the server: nothing says otherwise")
	assert_eq(state.autopilot.text(), "")
	state.begin_session(2)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(_toggles(), [])
	assert_false(link.is_waiting())


func test_a_world_entry_with_a_toggle_in_flight_forgets_it_too_and_never_times_out() -> void:
	_on()
	state.begin_session(2)
	assert_false(link.is_waiting())
	assert_eq(_toggles().size(), 1, "only the original ON")
	now[0] += 60000.0
	link.tick(now[0])
	assert_eq(state.autopilot.text(), "", "nothing to give up on")


func test_the_burst_after_a_login_re_learns_the_truth_after_a_boundary() -> void:
	_running([2])
	state.end_session()
	state.begin_session(1)
	_say({"enabled": true, "status": "fighting", "reason": "", "skills": [2]})
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	assert_eq(_toggles(), [])


func test_reset_done_clears_the_link_silently() -> void:
	_on()
	state.reset_done.emit()
	assert_false(link.is_on())
	assert_false(link.is_waiting())
	assert_eq(_toggles().size(), 1)
	link.tick(now[0] + 60000.0)
	assert_eq(_toggles().size(), 1)


func test_a_late_answer_after_the_world_was_re_entered_is_just_the_servers_word() -> void:
	_on()
	state.begin_session(2)
	_answer(true, "fighting")   # the old ON's answer, now unsolicited: the server really is fighting
	assert_eq(_mode(), ControlSettings.AutoMode.BATTLE)
	assert_eq(state.autopilot.text(), "Auto-battle: fighting")
	assert_eq(_toggles().size(), 1, "and no echo")
