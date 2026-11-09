extends TestCase
## StickMoveController: the MoveDir / StopMove stream a held stick produces, driven with a FakeNet and explicit times.

const T0 := 1000.0

var net: FakeNet
var cmd: GameCommands
var state: GameState
var targeting: TargetingController
var input: MoveInput
var stick: StickMoveController
var engaged_log: Array = []
var released_log: Array = []


func before_each() -> void:
	net = FakeNet.new()
	cmd = GameCommands.new(net)
	state = GameState.new()
	state.begin_session(1)
	state.self_player.stop_at(Vector2(500, 500))
	targeting = TargetingController.new(state, cmd)
	input = MoveInput.new()
	stick = StickMoveController.new(state, cmd, targeting, input)
	engaged_log = []
	released_log = []
	var engaged := engaged_log   # the lambdas capture these locals, not self (a lambda holding the test would leak it)
	var released := released_log
	stick.engaged.connect(func(): engaged.append(true))
	stick.released.connect(func(): released.append(true))
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Attack", "class": "Combat"},
		{"templateId": 2, "name": "Bolt", "class": "Magic", "requiresTarget": true},
	])


func after_each() -> void:
	net.free()


## The straight-down camera's basis, turned by `turn` degrees about the vertical axis (the stick takes any camera basis every tick).
func _basis(turn: float = 0.0) -> Basis:
	return Basis(Vector3.UP, deg_to_rad(turn)) * WorldSpace.top_down_pose(Vector2.ZERO, 1000.0).basis


func _dirs() -> Array:
	return net.sent.filter(func(p): return p["type"] == "MoveDir").map(func(p): return p["payload"]["dir"])


func _count(type: String) -> int:
	return net.types().filter(func(t): return t == type).size()


## Presses the stick to the right (screen) and ticks once: one MoveDir 0.
func _press_right(at: float = T0) -> void:
	input.set_pad(Vector2(1, 0))
	stick.tick(at, _basis())


func test_press_prepares_the_walk_and_sends_one_move_dir_at_once() -> void:
	_press_right()
	assert_eq(net.types(), ["GatherStop", "MoveDir"], "begin_manual_move, then the immediate send")
	assert_eq(net.last()["payload"], {"dir": 0})
	assert_eq(JSON.stringify(net.last()["payload"]), "{\"dir\":0}", "an int on the wire")
	assert_true(state.stick_driving)
	assert_eq(engaged_log.size(), 1)


func test_screen_directions_become_compass_degrees() -> void:
	var expected := {Vector2(1, 0): 0, Vector2(0, 1): 90, Vector2(-1, 0): 180, Vector2(0, -1): 270}
	for v in expected:
		net.sent.clear()
		stick = StickMoveController.new(state, cmd, targeting, input)
		input.set_pad(v)
		stick.tick(T0, _basis())
		assert_eq(_dirs(), [expected[v]], "stick %s" % v)
		input.clear()
		stick.tick(T0 + 1.0, _basis())


func test_a_steady_thumb_is_resent_at_the_keepalive_rate_and_never_faster() -> void:
	_press_right()
	var t := T0
	while t < T0 + 2000.0:
		t += 16.0
		stick.tick(t, _basis())
	var n := _count("MoveDir")
	assert_true(n >= 5 and n <= 7, "2 s at 2.5 Hz is about 6 sends, got %d" % n)
	assert_eq(_dirs().filter(func(d): return d != 0).size(), 0, "always the same direction")
	assert_eq(_count("StopMove"), 0)


func test_jitter_under_six_degrees_sends_nothing_but_a_real_turn_does() -> void:
	_press_right()
	input.set_pad(Vector2.from_angle(deg_to_rad(4.0)))
	stick.tick(T0 + 150.0, _basis())
	assert_eq(_count("MoveDir"), 1, "4 degrees is jitter")
	input.set_pad(Vector2.from_angle(deg_to_rad(10.0)))
	stick.tick(T0 + 160.0, _basis())
	assert_eq(_count("MoveDir"), 2, "a 10 degree push is off the last SENT direction by more than 6: a turn")
	assert_eq(_dirs().back(), 10, "the thumb's own angle: nothing is foreshortened straight down")


func test_a_turn_inside_the_100_ms_gap_waits_for_the_gap() -> void:
	_press_right()
	input.set_pad(Vector2(0, 1))   # a quarter turn
	stick.tick(T0 + 99.0, _basis())
	assert_eq(_count("MoveDir"), 1, "the 10 Hz cap beats even a big turn")
	stick.tick(T0 + 100.0, _basis())
	assert_eq(_count("MoveDir"), 2)
	assert_eq(_dirs().back(), 90)


func test_release_sends_exactly_one_stop() -> void:
	_press_right()
	input.clear()
	stick.tick(T0 + 50.0, _basis())
	assert_eq(_count("StopMove"), 1)
	assert_false(net.last().has("payload"), "StopMove carries no payload")
	for i in 20:
		stick.tick(T0 + 100.0 + i * 16.0, _basis())
	assert_eq(_count("StopMove"), 1, "and no more")
	assert_eq(released_log.size(), 1)


func test_a_release_without_a_press_and_a_zero_vector_send_nothing() -> void:
	for i in 10:
		stick.tick(T0 + i * 16.0, _basis())
	input.set_pad(Vector2.ZERO)
	stick.tick(T0 + 200.0, _basis())
	assert_eq(net.types(), [])
	assert_eq(engaged_log.size(), 0)
	assert_eq(released_log.size(), 0)


func test_a_press_the_server_never_heard_has_nothing_to_stop() -> void:
	var refusing := FakeNet.new()
	refusing.accept = false   # a socket that is down: every send is refused, the attempts are recorded
	var dead_stick := StickMoveController.new(state, GameCommands.new(refusing), targeting, input)
	input.set_pad(Vector2(1, 0))
	dead_stick.tick(T0, _basis())
	dead_stick.tick(T0 + 16.0, _basis())
	assert_eq(refusing.attempts.filter(func(t): return t == "MoveDir").size(), 1, "retried at 10 Hz, not once per frame")
	dead_stick.tick(T0 + 120.0, _basis())
	assert_eq(refusing.attempts.filter(func(t): return t == "MoveDir").size(), 2)
	input.clear()
	dead_stick.tick(T0 + 200.0, _basis())
	assert_false(refusing.attempts.has("StopMove"), "nothing started, so there is nothing to stop")
	refusing.free()


func test_rooted_feared_and_charging_characters_send_nothing() -> void:
	for status in ["Root", "Fear", "Charging"]:
		net.sent.clear()
		state.buffs.clear()
		stick = StickMoveController.new(state, cmd, targeting, input)
		state.buffs.apply("b", 1, 0.0, 1.0e18, status)
		input.set_pad(Vector2(1, 0))
		stick.tick(T0, _basis())
		stick.tick(T0 + 500.0, _basis())
		assert_eq(net.types(), [], "%s: not even the begin_manual_move that would cancel the attack" % status)
		assert_true(stick.is_held(), "%s: still held" % status)
		input.clear()
		stick.tick(T0 + 600.0, _basis())
		assert_eq(net.types(), [], "%s: and the release has nothing to stop" % status)
		input.clear()


func test_a_status_that_ends_while_the_stick_is_held_lets_the_walk_begin() -> void:
	state.buffs.apply("rooted", 1, 0.0, 1.0e18, "Root")
	_press_right()
	assert_eq(net.types(), [])
	state.buffs.expire("rooted")
	stick.tick(T0 + 700.0, _basis())
	assert_eq(net.types(), ["GatherStop", "MoveDir"])


func test_a_status_that_starts_mid_walk_silences_the_release_too() -> void:
	_press_right()
	state.buffs.apply("rooted", 1, 0.0, 1.0e18, "Root")
	input.clear()
	stick.tick(T0 + 700.0, _basis())
	assert_eq(_count("StopMove"), 0, "a dash in flight must not be stranded by a stop")
	assert_eq(released_log.size(), 1)


func test_slow_does_not_silence_the_stick() -> void:
	state.buffs.apply("slow", 1, 0.0, 1.0e18, "Slow")
	_press_right()
	assert_eq(_count("MoveDir"), 1)


func test_a_hand_cast_skill_makes_the_stick_yield_until_it_is_pressed_again() -> void:
	_press_right()
	stick.on_own_cast_started(2)
	stick.tick(T0 + 500.0, _basis())
	assert_true(stick.has_yielded())
	assert_false(state.stick_driving, "a ground right-click may walk again")
	var sent := net.sent.size()
	for i in 10:
		stick.tick(T0 + 1000.0 + i * 100.0, _basis())
	assert_eq(net.sent.size(), sent, "not even a keepalive")
	input.clear()
	stick.tick(T0 + 3000.0, _basis())
	assert_eq(net.sent.size(), sent, "and no StopMove: the later action owns the movement now")
	assert_eq(released_log.size(), 1, "the release is still reported to the autopilot")
	_press_right(T0 + 3100.0)
	assert_eq(_count("MoveDir"), 2, "released and pressed again: the stick drives once more")
	assert_false(stick.has_yielded())


func test_an_auto_attack_swing_does_not_make_the_stick_yield() -> void:
	_press_right()
	stick.on_own_cast_started(1)   # a swing that began before the server saw our move
	stick.on_own_cast_started(999)   # a skill the catalog does not know
	stick.tick(T0 + 500.0, _basis())
	assert_false(stick.has_yielded())
	assert_eq(_count("MoveDir"), 2, "the keepalive still goes out")


func test_a_cast_before_the_press_does_not_count() -> void:
	stick.on_own_cast_started(2)   # nothing held yet
	_press_right()
	stick.tick(T0 + 500.0, _basis())
	assert_false(stick.has_yielded())


func test_starting_an_attack_makes_the_stick_yield() -> void:
	_press_right()
	targeting.set_target(-3)
	stick.tick(T0 + 500.0, _basis())
	assert_true(stick.has_yielded())
	assert_eq(_count("MoveDir"), 1)


func test_selecting_a_target_does_not_make_the_stick_yield() -> void:
	_press_right()
	targeting.select_target(-3)
	stick.tick(T0 + 500.0, _basis())
	assert_false(stick.has_yielded(), "a selection is not an action")


func test_starting_an_interaction_makes_the_stick_yield() -> void:
	_press_right()
	targeting.set_interact(TargetingState.INTERACT_NPC, -7)
	stick.tick(T0 + 500.0, _basis())
	assert_true(stick.has_yielded())


func test_starting_a_gather_channel_makes_the_stick_yield() -> void:
	_press_right()
	state.self_player.set_channel(Clock.server_now_ms(), Clock.server_now_ms() + 3000.0)
	stick.tick(T0 + 500.0, _basis())
	assert_true(stick.has_yielded())


func test_a_fight_in_progress_at_the_press_is_cancelled_not_mistaken_for_a_new_action() -> void:
	targeting.set_target(-3)   # the autopilot / the player was already fighting
	targeting.set_interact(TargetingState.INTERACT_NPC, -7)
	net.sent.clear()
	_press_right()
	stick.tick(T0 + 500.0, _basis())
	assert_false(stick.has_yielded(), "the press itself clears the old attack anchor and ring")
	assert_eq(_count("MoveDir"), 2)


func test_pressing_clears_the_interact_ring_and_keeps_the_selection() -> void:
	targeting.select_target(-3)
	targeting.set_interact(TargetingState.INTERACT_ITEM, 9)
	_press_right()
	assert_false(state.targeting.has_interact())
	assert_eq(state.targeting.target_id, -3, "walking away does not deselect")


func test_reset_forgets_the_throttle_and_sends_nothing() -> void:
	_press_right()
	var sent := net.sent.size()
	stick.reset()
	assert_eq(net.sent.size(), sent, "no StopMove: the server's leg ends by itself")
	assert_false(state.stick_driving)
	assert_false(stick.is_held())
	assert_eq(released_log.size(), 1, "whoever paused for the stick is told it is gone")
	# The pad is still deflected; the next tick is a fresh press, and its immediate send is not held back by the old one.
	stick.tick(T0 + 10.0, _basis())
	assert_eq(_count("MoveDir"), 2, "10 ms after the last send, yet sent: no stale gap")
	assert_eq(engaged_log.size(), 2)


func test_a_new_session_resets_the_stick() -> void:
	_press_right()
	state.begin_session(2)
	assert_false(stick.is_held())
	assert_false(state.stick_driving)
	assert_eq(released_log.size(), 1)


func test_no_character_no_packets() -> void:
	state.end_session()
	input.set_pad(Vector2(1, 0))
	stick.tick(T0, _basis())
	assert_eq(net.types(), [])


func test_the_direction_follows_the_camera_while_the_stick_is_held() -> void:
	_press_right()
	assert_eq(_dirs(), [0])
	stick.tick(T0 + 500.0, _basis(90.0))
	assert_eq(_dirs(), [0, 270], "turned 90: screen right is server -y")
	stick.tick(T0 + 1000.0, _basis(180.0))
	assert_eq(_dirs(), [0, 270, 180])
	stick.tick(T0 + 1100.0, _basis(-90.0))
	assert_eq(_dirs(), [0, 270, 180, 90])


func test_the_released_stick_keeps_driving_until_the_character_has_stopped() -> void:
	_press_right()
	state.self_player.set_move(Vector2(500, 500), Vector2(600, 500), 0.0, 1000.0)
	input.clear()
	stick.tick(T0 + 50.0, _basis())
	assert_true(state.stick_driving, "the MoveStop is still on its way: no move marker flash, no ground click")
	state.self_player.stop_at(Vector2(520, 500))
	stick.tick(T0 + 100.0, _basis())
	assert_false(state.stick_driving)


func test_the_settle_window_is_bounded() -> void:
	_press_right()
	state.self_player.set_move(Vector2(500, 500), Vector2(600, 500), 0.0, 1000.0)
	input.clear()
	stick.tick(T0 + 50.0, _basis())
	stick.tick(T0 + 50.0 + StickMoveController.SETTLE_MS, _basis())
	assert_false(state.stick_driving, "a lost MoveStop does not wedge the flag")


func test_keys_and_pad_drive_the_same_controller() -> void:
	input.set_keys(0, -1)
	stick.tick(T0, _basis())
	assert_eq(_dirs(), [270], "W walks north")
