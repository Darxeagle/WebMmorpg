extends TestCase
## The joystick scheme's building blocks that need no scene and no network: the stick's pointer state machine, the merged
## input vector, the touch/mouse press shim, the MoveDir math, the control settings and the autopilot's status.


# --- StickGesture ---------------------------------------------------------------------------------------------------

func test_stick_value_is_zero_until_a_pointer_presses() -> void:
	var g := StickGesture.new(80.0, 0.15)
	assert_false(g.is_active())
	assert_eq(g.value(), Vector2.ZERO)
	assert_eq(g.owner(), StickGesture.NO_POINTER)


func test_stick_press_drag_release_follows_the_owner() -> void:
	var g := StickGesture.new(80.0, 0.15)
	assert_true(g.press(0, Vector2(0, -80)))
	assert_true(g.is_active())
	assert_vec_almost(g.value(), Vector2(0, -1), 1e-5, "full deflection straight up (screen y is down)")
	assert_true(g.drag(0, Vector2(80, 0)))
	assert_vec_almost(g.value(), Vector2(1, 0), 1e-5)
	assert_true(g.release(0))
	assert_false(g.is_active())
	assert_eq(g.value(), Vector2.ZERO)


func test_stick_ring_clamps_the_offset() -> void:
	var g := StickGesture.new(80.0, 0.15)
	g.press(0, Vector2(300, 0))
	assert_vec_almost(g.knob_offset(), Vector2(80, 0), 1e-4, "the knob never leaves the ring")
	assert_almost(g.value().length(), 1.0, 1e-5, "past the ring is still just full deflection")
	g.drag(0, Vector2(-1000, 1000))
	assert_almost(g.knob_offset().length(), 80.0, 1e-3)
	assert_almost(g.value().length(), 1.0, 1e-5)


func test_stick_dead_zone_is_cut_out_and_the_rest_rescaled() -> void:
	var g := StickGesture.new(100.0, 0.2)
	g.press(0, Vector2(15, 0))
	assert_eq(g.value(), Vector2.ZERO, "inside the dead zone")
	g.drag(0, Vector2(19, 0))
	assert_eq(g.value(), Vector2.ZERO, "just inside the edge is still dead")
	g.drag(0, Vector2(60, 0))
	assert_almost(g.value().length(), (0.6 - 0.2) / 0.8, 1e-5, "(len - dz) / (1 - dz)")
	assert_vec_almost(g.value().normalized(), Vector2.RIGHT, 1e-5, "the direction survives the rescale")
	g.drag(0, Vector2(100, 0))
	assert_almost(g.value().length(), 1.0, 1e-5)


func test_stick_has_a_single_owner() -> void:
	var g := StickGesture.new()
	assert_true(g.press(2, Vector2(50, 0)))
	assert_false(g.press(3, Vector2(0, 50)), "a second finger is refused")
	assert_false(g.press(2, Vector2(0, 50)), "so is the owner pressing again")
	assert_eq(g.owner(), 2)
	assert_false(g.drag(3, Vector2(0, -80)), "another pointer's motion is none of its business")
	assert_vec_almost(g.knob_offset(), Vector2(50, 0), 1e-5, "...and does not move the knob")


func test_stick_ignores_a_release_from_a_pointer_that_does_not_own_it() -> void:
	var g := StickGesture.new()
	g.press(StickGesture.MOUSE_POINTER, Vector2(60, 0))
	assert_false(g.release(0), "a finger lifting must not end the mouse's drag")
	assert_true(g.is_active())
	assert_true(g.release(StickGesture.MOUSE_POINTER))
	assert_false(g.release(StickGesture.MOUSE_POINTER), "already released")


func test_stick_cancel_drops_the_gesture_whoever_owns_it() -> void:
	var g := StickGesture.new()
	g.press(1, Vector2(70, 0))
	g.cancel()
	assert_false(g.is_active())
	assert_eq(g.value(), Vector2.ZERO)
	assert_true(g.press(4, Vector2(0, 70)), "free for the next pointer")


# --- MoveInput ------------------------------------------------------------------------------------------------------

func test_move_input_starts_idle() -> void:
	var m := MoveInput.new()
	assert_eq(m.vector(), Vector2.ZERO)
	assert_false(m.is_active())


func test_move_input_keys_give_a_unit_axis_and_a_normalised_diagonal() -> void:
	var m := MoveInput.new()
	m.set_keys(1, 0)
	assert_eq(m.vector(), Vector2(1, 0))
	m.set_keys(0, -1)
	assert_eq(m.vector(), Vector2(0, -1), "up is screen -y")
	m.set_keys(1, 1)
	assert_almost(m.vector().length(), 1.0, 1e-5, "a diagonal is not faster than a straight line")
	assert_almost(m.vector().x, m.vector().y, 1e-5)
	assert_true(m.is_active())


func test_move_input_opposing_keys_cancel() -> void:
	assert_eq(MoveInput.keys_axis(true, true), 0)
	assert_eq(MoveInput.keys_axis(true, false), -1)
	assert_eq(MoveInput.keys_axis(false, true), 1)
	assert_eq(MoveInput.keys_axis(false, false), 0)
	var m := MoveInput.new()
	m.set_keys(MoveInput.keys_axis(true, true), MoveInput.keys_axis(false, true))
	assert_eq(m.vector(), Vector2(0, 1), "left+right cancel, down stays")


func test_move_input_pad_wins_over_keys_while_it_is_deflected() -> void:
	var m := MoveInput.new()
	m.set_keys(1, 0)
	m.set_pad(Vector2(0, -0.5))
	assert_eq(m.vector(), Vector2(0, -0.5))
	m.set_pad(Vector2.ZERO)
	assert_eq(m.vector(), Vector2(1, 0), "released pad hands the steering back to the keys")


func test_move_input_clamps_the_pad_to_unit_length() -> void:
	var m := MoveInput.new()
	m.set_pad(Vector2(3, 4))
	assert_almost(m.vector().length(), 1.0, 1e-5)


func test_move_input_changed_fires_only_when_the_effective_vector_changes() -> void:
	var m := MoveInput.new()
	var seen: Array = []
	m.changed.connect(func(v): seen.append(v))
	m.set_keys(1, 0)
	assert_eq(seen.size(), 1)
	m.set_keys(1, 0)
	assert_eq(seen.size(), 1, "same keys again is not a change")
	m.set_pad(Vector2(0, 1))
	assert_eq(seen.size(), 2, "the pad took over")
	m.set_keys(-1, 0)
	assert_eq(seen.size(), 2, "keys under a deflected pad change nothing the stick controller can see")
	m.set_pad(Vector2.ZERO)
	assert_eq(seen.size(), 3)
	assert_eq(seen[2], Vector2(-1, 0), "...and the keys that were set meanwhile are what comes back")


func test_move_input_clear_forgets_every_source() -> void:
	var m := MoveInput.new()
	var seen: Array = []
	m.changed.connect(func(v): seen.append(v))
	m.set_keys(1, 0)
	m.set_pad(Vector2(0, 1))
	m.clear()
	assert_eq(m.vector(), Vector2.ZERO)
	assert_eq(seen.back(), Vector2.ZERO)
	var count := seen.size()
	m.clear()
	assert_eq(seen.size(), count, "clearing an idle input is silent")
	m.set_pad(Vector2.ZERO)
	m.set_keys(0, 0)
	assert_eq(seen.size(), count, "so is setting zero again")


# --- PointerInput ---------------------------------------------------------------------------------------------------

func _mouse(button: int, pressed: bool, device: int = 0) -> InputEventMouseButton:
	var e := InputEventMouseButton.new()
	e.button_index = button
	e.pressed = pressed
	e.device = device
	return e


func _touch(index: int, pressed: bool) -> InputEventScreenTouch:
	var e := InputEventScreenTouch.new()
	e.index = index
	e.pressed = pressed
	return e


func test_a_real_left_mouse_press_is_a_primary_press() -> void:
	assert_true(PointerInput.is_primary_press(_mouse(MOUSE_BUTTON_LEFT, true)))
	assert_false(PointerInput.is_primary_press(_mouse(MOUSE_BUTTON_LEFT, false)), "a release is not a press")
	assert_false(PointerInput.is_primary_press(_mouse(MOUSE_BUTTON_RIGHT, true)), "only the left button drags a stick")


func test_a_touch_press_is_a_primary_press() -> void:
	assert_true(PointerInput.is_primary_press(_touch(0, true)))
	assert_true(PointerInput.is_primary_press(_touch(3, true)), "any finger")
	assert_false(PointerInput.is_primary_press(_touch(0, false)))


func test_a_touch_emulated_mouse_press_is_not_a_primary_press() -> void:
	var emulated := _mouse(MOUSE_BUTTON_LEFT, true, InputEvent.DEVICE_ID_EMULATION)
	assert_false(PointerInput.is_primary_press(emulated), "the same finger already arrived as a touch event")
	assert_true(PointerInput.is_emulated_mouse(emulated))
	var motion := InputEventMouseMotion.new()
	motion.device = InputEvent.DEVICE_ID_EMULATION
	assert_true(PointerInput.is_emulated_mouse(motion), "motion is emulated too")
	assert_false(PointerInput.is_emulated_mouse(_mouse(MOUSE_BUTTON_LEFT, true)))
	assert_false(PointerInput.is_emulated_mouse(_touch(0, true)))


func test_other_events_are_not_presses() -> void:
	var key := InputEventKey.new()
	key.pressed = true
	assert_false(PointerInput.is_primary_press(key))
	assert_false(PointerInput.is_primary_press(InputEventMouseMotion.new()))


func test_pointer_ids_match_the_stick_gestures_id_space() -> void:
	assert_eq(PointerInput.pointer_id(_touch(2, true)), 2)
	var drag := InputEventScreenDrag.new()
	drag.index = 5
	assert_eq(PointerInput.pointer_id(drag), 5)
	assert_eq(PointerInput.pointer_id(_mouse(MOUSE_BUTTON_LEFT, true)), StickGesture.MOUSE_POINTER)
	assert_eq(PointerInput.pointer_id(InputEventMouseMotion.new()), StickGesture.MOUSE_POINTER)
	assert_eq(PointerInput.pointer_id(_mouse(MOUSE_BUTTON_LEFT, true, InputEvent.DEVICE_ID_EMULATION)), StickGesture.NO_POINTER)
	assert_eq(PointerInput.pointer_id(InputEventKey.new()), StickGesture.NO_POINTER)


## Records the pointer events that reach the window, to check what PointerInput's premise really is.
class EventSniffer:
	extends Node

	var seen: Array = []

	func _input(event: InputEvent) -> void:
		if event is InputEventScreenTouch or event is InputEventMouseButton:
			seen.append(event)


func test_the_engine_emulates_a_mouse_press_for_the_first_finger_only() -> void:
	# The premise PointerInput rests on (engine 4.7.2, synthetic events through Input.parse_input_event; real hardware
	# goes through the same Input path): with emulate_mouse_from_touch on, the first finger down also arrives as a mouse
	# button with DEVICE_ID_EMULATION, and a second finger down meanwhile does not.
	var saved := Input.emulate_mouse_from_touch
	Input.emulate_mouse_from_touch = true
	var sniffer := EventSniffer.new()
	root.add_child(sniffer)

	for step in [[0, true], [1, true], [1, false], [0, false]]:
		var e := InputEventScreenTouch.new()
		e.index = step[0]
		e.pressed = step[1]
		e.position = Vector2(10, 10)
		Input.parse_input_event(e)
		Input.flush_buffered_events()

	var touches := sniffer.seen.filter(func(e): return e is InputEventScreenTouch)
	var mice := sniffer.seen.filter(func(e): return e is InputEventMouseButton)
	assert_eq(touches.size(), 4, "every real touch arrives")
	assert_eq(mice.size(), 2, "but only the first finger's press and release also arrive as a mouse button")
	for m in mice:
		assert_true(PointerInput.is_emulated_mouse(m), "...flagged as emulated")
		assert_false(PointerInput.is_primary_press(m), "...so they are never a primary press")
	assert_eq(touches.filter(func(e): return PointerInput.is_primary_press(e)).size(), 2, "both fingers' presses count")

	sniffer.queue_free()
	Input.emulate_mouse_from_touch = saved


# --- StickMath ------------------------------------------------------------------------------------------------------

func test_server_degrees_follow_the_servers_compass() -> void:
	assert_eq(StickMath.server_degrees(Vector2(1, 0)), 0, "0 = +x (east)")
	assert_eq(StickMath.server_degrees(Vector2(0, 1)), 90, "90 = +y (south, toward the bottom of the screen)")
	assert_eq(StickMath.server_degrees(Vector2(-1, 0)), 180)
	assert_eq(StickMath.server_degrees(Vector2(0, -1)), 270)
	assert_eq(StickMath.server_degrees(Vector2(1, -1)), 315)
	assert_eq(StickMath.server_degrees(Vector2(1, 1)), 45)


func test_server_degrees_round_and_wrap_into_0_359() -> void:
	assert_eq(StickMath.server_degrees(Vector2.from_angle(deg_to_rad(10.4))), 10)
	assert_eq(StickMath.server_degrees(Vector2.from_angle(deg_to_rad(10.6))), 11)
	assert_eq(StickMath.server_degrees(Vector2.from_angle(deg_to_rad(359.6))), 0, "rounds up to 360, which is 0")
	assert_eq(typeof(StickMath.server_degrees(Vector2(0, 1))), TYPE_INT, "the wire value is a real int")
	for deg in range(0, 360, 7):
		var wire := StickMath.server_degrees(Vector2.from_angle(deg_to_rad(float(deg))))
		assert_true(wire >= 0 and wire <= 359, "%d -> %d" % [deg, wire])


func test_angle_between_takes_the_short_way_round() -> void:
	assert_almost(StickMath.angle_between_deg(350.0, 10.0), 20.0)
	assert_almost(StickMath.angle_between_deg(10.0, 350.0), 20.0)
	assert_almost(StickMath.angle_between_deg(0.0, 180.0), 180.0)
	assert_almost(StickMath.angle_between_deg(90.0, 90.0), 0.0)
	assert_almost(StickMath.angle_between_deg(-90.0, 270.0), 0.0)


func test_should_send_rules() -> void:
	var gap := StickMath.MIN_GAP_MS
	assert_false(StickMath.should_send(0.0, 90.0, 1000.0, 1000.0 + gap - 1.0), "never faster than 10 Hz, even for a big turn")
	assert_true(StickMath.should_send(0.0, 90.0, 1000.0, 1000.0 + gap), "a real turn goes out as soon as the gap allows")
	assert_false(StickMath.should_send(0.0, 5.0, 1000.0, 1200.0), "jitter under 6 degrees sends nothing")
	assert_true(StickMath.should_send(0.0, 6.0, 1000.0, 1200.0), "6 degrees is a turn")
	assert_false(StickMath.should_send(359.0, 3.0, 1000.0, 1200.0), "a 4 degree wiggle across north is still jitter")
	assert_false(StickMath.should_send(10.0, 10.0, 1000.0, 1000.0 + StickMath.KEEPALIVE_MS - 1.0), "steady: nothing yet")
	assert_true(StickMath.should_send(10.0, 10.0, 1000.0, 1000.0 + StickMath.KEEPALIVE_MS), "steady: the keepalive")
	assert_true(StickMath.should_send(0.0, 0.0, -INF, 5.0), "nothing sent yet: always")


# --- ControlSettings ------------------------------------------------------------------------------------------------

func _count_signals(c: ControlSettings) -> Dictionary:
	var counts := {"changed": 0, "scheme": [], "mode": [], "skills": 0}
	c.changed.connect(func(): counts["changed"] += 1)
	c.scheme_changed.connect(func(s): counts["scheme"].append(s))
	c.auto_mode_changed.connect(func(m): counts["mode"].append(m))
	c.auto_skills_changed.connect(func(): counts["skills"] += 1)
	return counts


func test_controls_default_to_mouse_and_off() -> void:
	var c := ControlSettings.new()
	assert_eq(c.scheme, ControlSettings.SCHEME_MOUSE)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF)
	assert_eq(c.auto_skills, [])
	assert_false(c.is_joystick())


func test_set_scheme_fires_each_signal_once_and_only_on_a_change() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(n["scheme"], [ControlSettings.SCHEME_JOYSTICK])
	assert_eq(n["changed"], 1)
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(n["changed"], 1, "same scheme again")
	c.set_scheme(&"gamepad")
	assert_eq(n["changed"], 1, "an unknown scheme is ignored")
	assert_true(c.is_joystick())
	c.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(n["scheme"].size(), 2)


func test_auto_mode_buttons_are_a_radio_group() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.toggle_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.ATTACK)
	c.toggle_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.BATTLE, "pressing the other one switches to it")
	c.toggle_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF, "pressing the active one turns it off")
	assert_eq(n["mode"], [ControlSettings.AutoMode.ATTACK, ControlSettings.AutoMode.BATTLE, ControlSettings.AutoMode.OFF])
	assert_eq(n["changed"], 3, "one `changed` per switch, not two")


func test_set_auto_mode_rejects_garbage_and_repeats() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.set_auto_mode(7)
	c.set_auto_mode(-1)
	c.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(n["changed"], 0)
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF)


func test_auto_skills_are_a_sorted_set() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.set_auto_skill(5, true)
	c.set_auto_skill(3, true)
	assert_eq(c.auto_skills, [3, 5])
	c.set_auto_skill(3, true)
	assert_eq(n["skills"], 2, "marking a marked skill again is not a change")
	assert_true(c.is_auto_skill(5))
	assert_false(c.is_auto_skill(4))
	c.set_auto_skill(5, false)
	c.set_auto_skill(5, false)
	assert_eq(c.auto_skills, [3])
	assert_eq(n["skills"], 3)
	assert_eq(n["changed"], 3)


func test_auto_attack_is_dormant_in_the_mouse_scheme_but_auto_battle_is_not() -> void:
	var c := ControlSettings.new()
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(c.effective_auto_mode(), ControlSettings.AutoMode.OFF, "the stored mode stays dormant without a stick")
	assert_eq(c.auto_mode, ControlSettings.AutoMode.ATTACK)
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(c.effective_auto_mode(), ControlSettings.AutoMode.ATTACK)
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(c.effective_auto_mode(), ControlSettings.AutoMode.BATTLE)
	c.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(c.effective_auto_mode(), ControlSettings.AutoMode.BATTLE, "the server runs Auto-battle whatever the scheme")
	c.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(c.effective_auto_mode(), ControlSettings.AutoMode.OFF)


func test_a_mode_button_shows_in_the_joystick_scheme_and_a_server_side_mode_also_while_it_runs() -> void:
	var c := ControlSettings.new()
	var attack := ControlSettings.AutoMode.ATTACK
	var battle := ControlSettings.AutoMode.BATTLE
	assert_false(c.shows_mode(attack), "mouse scheme: nothing to show")
	assert_false(c.shows_mode(battle))
	c.set_auto_mode(battle)
	assert_true(c.shows_mode(battle), "Auto-battle runs on the server: it must be visible (and stoppable) in any scheme")
	assert_false(c.shows_mode(attack), "Auto-attack needs the stick")
	c.set_auto_mode(attack)
	assert_false(c.shows_mode(attack), "even when it is the stored mode")
	assert_false(c.shows_mode(battle), "a mouse player cannot START Auto-battle: its button only shows while it runs")
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(c.shows_mode(attack))
	assert_true(c.shows_mode(battle))
	assert_false(c.shows_mode(99), "an unknown mode never shows")


func test_the_marked_list_can_be_replaced_as_a_whole() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.set_auto_skills([4.0, 2, 4, -1, "x"])
	assert_eq(c.auto_skills, [2, 4], "the same cleaning a stored list gets")
	assert_eq(n["skills"], 1)
	assert_eq(n["changed"], 1)
	c.set_auto_skills([2, 4])
	assert_eq(n["changed"], 1, "the same list again is silent")
	c.set_auto_skills("garbage")
	assert_eq(c.auto_skills, [], "anything that is not a list is no list")
	assert_eq(n["skills"], 2)


func test_controls_round_trip_through_a_dictionary() -> void:
	var c := ControlSettings.new()
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	c.set_auto_skill(4, true)
	c.set_auto_skill(2, true)
	var restored := ControlSettings.new()
	restored.apply_dict(c.to_dict())
	assert_eq(restored.scheme, ControlSettings.SCHEME_JOYSTICK)
	assert_eq(restored.auto_mode, ControlSettings.AutoMode.ATTACK)
	assert_eq(restored.auto_skills, [2, 4])
	assert_eq(restored.to_dict(), c.to_dict())


func test_the_stored_dictionary_survives_a_json_trip() -> void:
	# What a cfg file would give back after a text round trip: numbers as floats.
	var c := ControlSettings.new()
	c.set_auto_skill(7, true)
	var restored := ControlSettings.new()
	restored.apply_dict(JSON.parse_string(JSON.stringify(c.to_dict())))
	assert_eq(restored.auto_skills, [7])


func test_auto_battle_is_persisted_as_off() -> void:
	var c := ControlSettings.new()
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(c.to_dict()["auto_mode"], "off", "Auto-battle never comes back switched on by itself")
	var restored := ControlSettings.new()
	restored.apply_dict(c.to_dict())
	assert_eq(restored.auto_mode, ControlSettings.AutoMode.OFF)
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(c.to_dict()["auto_mode"], "attack", "Auto-attack is saved")


func test_garbage_falls_back_to_the_defaults() -> void:
	for garbage in ["nonsense", 42, null, [1, 2], {"scheme": 5, "auto_mode": 9, "auto_skills": "x"},
			{"scheme": "gamepad", "auto_mode": "battle", "auto_skills": {"a": 1}}]:
		var c := ControlSettings.new()
		c.set_scheme(ControlSettings.SCHEME_JOYSTICK)   # prove the fallback overwrites what was there
		c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
		c.apply_dict(garbage)
		assert_eq(c.scheme, ControlSettings.SCHEME_MOUSE, "scheme for %s" % var_to_str(garbage))
		assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF, "mode for %s" % var_to_str(garbage))
		assert_eq(c.auto_skills, [], "skills for %s" % var_to_str(garbage))


func test_the_default_scheme_is_the_callers_choice() -> void:
	var c := ControlSettings.new()
	c.apply_dict({}, ControlSettings.SCHEME_JOYSTICK)
	assert_true(c.is_joystick(), "a first run on a phone starts on the stick")
	var d := ControlSettings.new()
	d.apply_dict({"scheme": "mouse"}, ControlSettings.SCHEME_JOYSTICK)
	assert_false(d.is_joystick(), "...but a stored choice wins")


func test_skill_ids_from_a_file_are_cleaned_up() -> void:
	var c := ControlSettings.new()
	c.apply_dict({"auto_skills": [3.0, 1, 3, -2, 0, "x", 2]})
	assert_eq(c.auto_skills, [1, 2, 3], "floats become ints, duplicates / non-positive / non-numbers go, sorted")


func test_apply_dict_fires_the_signals_for_what_changed() -> void:
	var c := ControlSettings.new()
	var n := _count_signals(c)
	c.apply_dict({"scheme": "joystick", "auto_mode": "attack", "auto_skills": [1]})
	assert_eq(n["scheme"], [ControlSettings.SCHEME_JOYSTICK])
	assert_eq(n["mode"], [ControlSettings.AutoMode.ATTACK])
	assert_eq(n["skills"], 1)
	var before := int(n["changed"])
	c.apply_dict({"scheme": "joystick", "auto_mode": "attack", "auto_skills": [1]})
	assert_eq(n["changed"], before, "re-applying the same values is silent")


func test_drop_battle_announces_itself_before_it_switches_the_mode_off() -> void:
	var c := ControlSettings.new()
	var seen: Array = []
	var on_dropping := func(mode: int): seen.append(["dropping", mode, c.auto_mode])
	var on_changed := func(): seen.append(["changed", c.auto_mode])
	c.per_session_mode_dropping.connect(on_dropping)
	c.changed.connect(on_changed)
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	c.drop_battle()
	assert_eq(seen, [["changed", ControlSettings.AutoMode.ATTACK]], "Auto-attack is not per-session: nothing dropped, nothing announced")
	seen.clear()
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	c.drop_battle()
	assert_eq(seen, [
		["changed", ControlSettings.AutoMode.BATTLE],
		["dropping", ControlSettings.AutoMode.BATTLE, ControlSettings.AutoMode.BATTLE],
		["changed", ControlSettings.AutoMode.OFF],
	], "announced while the mode is still on, so the owner of the real thing can forget it before `changed` tells it to stop")
	c.per_session_mode_dropping.disconnect(on_dropping)   # the lambdas read `c`: let the test's own cycle go
	c.changed.disconnect(on_changed)


func test_drop_battle_leaves_everything_else_alone() -> void:
	var c := ControlSettings.new()
	c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	c.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	c.set_auto_skill(2, true)
	var n := _count_signals(c)
	c.drop_battle()
	assert_eq(n["changed"], 0, "Auto-attack stays")
	c.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	c.drop_battle()
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF)
	assert_eq(c.scheme, ControlSettings.SCHEME_JOYSTICK)
	assert_eq(c.auto_skills, [2])


func test_entering_and_leaving_the_world_drops_auto_battle_but_keeps_the_rest() -> void:
	var state := GameState.new()
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_skill(3, true)
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	state.begin_session(1)
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.OFF, "begin_session drops Auto-battle")
	assert_true(state.controls.is_joystick(), "...but not the scheme")
	assert_eq(state.controls.auto_skills, [3], "...nor the marked skills")
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	state.end_session()
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.OFF, "end_session too")
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	state.begin_session(2)
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.ATTACK, "Auto-attack survives")


func test_a_new_session_clears_the_stick_flag_and_the_badge() -> void:
	var state := GameState.new()
	state.stick_driving = true
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.FIGHTING)
	state.begin_session(1)
	assert_false(state.stick_driving)
	assert_eq(state.autopilot.status, AutopilotState.Status.IDLE)
	assert_eq(state.autopilot.mode, ControlSettings.AutoMode.OFF)


# --- AutopilotState -------------------------------------------------------------------------------------------------

func test_autopilot_status_emits_only_on_a_change() -> void:
	var s := AutopilotState.new()
	var seen: Array = []
	s.status_changed.connect(func(status, reason): seen.append([status, reason]))
	s.set_status(ControlSettings.AutoMode.ATTACK, AutopilotState.Status.FIGHTING)
	s.set_status(ControlSettings.AutoMode.ATTACK, AutopilotState.Status.FIGHTING)
	assert_eq(seen, [[AutopilotState.Status.FIGHTING, ""]])
	s.set_status(ControlSettings.AutoMode.ATTACK, AutopilotState.Status.PAUSED, "moving")
	assert_eq(seen.back(), [AutopilotState.Status.PAUSED, "moving"])
	s.reset()
	assert_eq(s.status, AutopilotState.Status.IDLE)
	assert_eq(s.reason, "")
	assert_eq(s.mode, ControlSettings.AutoMode.OFF)


func test_the_servers_status_words_map_to_statuses_and_anything_else_is_waiting() -> void:
	assert_eq(AutopilotState.status_from_wire("seeking"), AutopilotState.Status.SEEKING)
	assert_eq(AutopilotState.status_from_wire("fighting"), AutopilotState.Status.FIGHTING)
	assert_eq(AutopilotState.status_from_wire("paused"), AutopilotState.Status.PAUSED)
	assert_eq(AutopilotState.status_from_wire("stopped"), AutopilotState.Status.STOPPED)
	for unknown in ["", "resting", "Fighting", "starting"]:
		assert_eq(AutopilotState.status_from_wire(unknown), AutopilotState.Status.IDLE, "'%s' is not a word of the protocol" % unknown)
	assert_eq(AutopilotState.describe(ControlSettings.AutoMode.BATTLE, AutopilotState.status_from_wire("whatever")), "Auto-battle: waiting")


func test_a_writer_clears_only_its_own_status() -> void:
	var attack := ControlSettings.AutoMode.ATTACK
	var battle := ControlSettings.AutoMode.BATTLE
	var s := AutopilotState.new()
	var seen: Array = []
	s.status_changed.connect(func(status, reason): seen.append([status, reason]))
	s.set_status(battle, AutopilotState.Status.STOPPED, "died")
	s.clear_if(attack)
	assert_eq(s.text(), "Auto-battle stopped: died", "Auto-attack going off must not wipe Auto-battle's word")
	s.clear_if(battle)
	assert_eq(s.text(), "")
	assert_eq(s.mode, ControlSettings.AutoMode.OFF)
	s.set_status(attack, AutopilotState.Status.FIGHTING)
	s.clear_if(battle)
	assert_eq(s.text(), "Auto-attack: fighting", "...nor the other way round")
	var before := seen.size()
	s.reset()
	s.clear_if(attack)
	assert_eq(seen.size(), before + 1, "clearing what is already clear says nothing")


func test_autopilot_badge_text_is_plain_english() -> void:
	var attack := ControlSettings.AutoMode.ATTACK
	var battle := ControlSettings.AutoMode.BATTLE
	assert_eq(AutopilotState.describe(battle, AutopilotState.Status.SEEKING), "Auto-battle: seeking")
	assert_eq(AutopilotState.describe(attack, AutopilotState.Status.FIGHTING), "Auto-attack: fighting")
	assert_eq(AutopilotState.describe(attack, AutopilotState.Status.PAUSED, "moving"), "Auto-attack: paused (moving)")
	assert_eq(AutopilotState.describe(battle, AutopilotState.Status.STOPPED, "died"), "Auto-battle stopped: died")
	assert_eq(AutopilotState.describe(attack, AutopilotState.Status.IDLE), "Auto-attack: waiting")
	assert_eq(AutopilotState.describe(battle, AutopilotState.Status.STARTING), "Auto-battle: starting")
	assert_eq(AutopilotState.describe(ControlSettings.AutoMode.OFF, AutopilotState.Status.IDLE), "", "nothing to show")
	var s := AutopilotState.new()
	s.set_status(battle, AutopilotState.Status.STOPPED, "map changed")
	assert_eq(s.text(), "Auto-battle stopped: map changed", "still readable after the mode itself went back to off")


func test_every_auto_mode_is_in_the_table_and_off_has_no_name() -> void:
	for mode in ControlSettings.AutoMode.values():
		assert_true(ControlSettings.MODES.has(mode), "mode %d" % mode)
	assert_eq(ControlSettings.label_of(ControlSettings.AutoMode.OFF), "")
	assert_eq(ControlSettings.label_of(ControlSettings.AutoMode.ATTACK), "Auto-attack")
	assert_eq(ControlSettings.label_of(ControlSettings.AutoMode.BATTLE), "Auto-battle")
	assert_eq(ControlSettings.label_of(99), "", "an unknown mode has no name")
	for mode in ControlSettings.MODES:
		var entry: Dictionary = ControlSettings.MODES[mode]
		assert_eq(entry["joystick_only"], mode == ControlSettings.AutoMode.ATTACK, "only Auto-attack runs on this client and needs the stick")


func test_the_table_decides_what_is_stored_and_what_a_world_visit_drops() -> void:
	for mode in ControlSettings.MODES:
		var c := ControlSettings.new()
		c.set_auto_mode(mode)
		var entry: Dictionary = ControlSettings.MODES[mode]
		var restored := ControlSettings.new()
		restored.apply_dict(c.to_dict())
		var label := "mode %d" % mode
		# A per-session mode is both dropped by a world visit and never stored: one column says both.
		assert_eq(restored.auto_mode, ControlSettings.AutoMode.OFF if entry["per_session"] else mode, "stored: %s" % label)
		c.drop_battle()
		assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF if entry["per_session"] else mode, "per session: %s" % label)
		assert_eq(entry.has("key"), not entry["per_session"], "only a stored mode has a cfg key: %s" % label)
	var fresh := ControlSettings.new()
	fresh.apply_dict({"auto_mode": "battle"})
	assert_eq(fresh.auto_mode, ControlSettings.AutoMode.OFF, "a stored per-visit mode never comes back")


func test_every_focus_loss_notification_is_recognised() -> void:
	for what in [Node.NOTIFICATION_APPLICATION_FOCUS_OUT, Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT, Node.NOTIFICATION_APPLICATION_PAUSED]:
		assert_true(PointerInput.is_focus_loss(what), "notification %d" % what)
	for what in [Node.NOTIFICATION_APPLICATION_FOCUS_IN, Node.NOTIFICATION_WM_WINDOW_FOCUS_IN, Node.NOTIFICATION_APPLICATION_RESUMED,
			Node.NOTIFICATION_READY]:
		assert_false(PointerInput.is_focus_loss(what), "notification %d" % what)
