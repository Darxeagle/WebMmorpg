extends TestCase
## WorldInput driven with synthetic events: the joystick scheme's touch taps, the ignored emulated mouse,
## WASD / arrows into the stick, and the stick still being ticked while a text field has the keyboard.
## (Real multi-touch hardware and the engine's own touch -> mouse emulation are not exercised here.)

const FOCUS := Vector2(1000, 1000)

var viewport: SubViewport
var rig: CameraRig
var views: Dictionary
var picker: WorldPicker
var session: Session
var state: GameState
var net: FakeNet
var world_input: WorldInput


class FakeView:
	extends Node3D
	var pos := Vector2.ZERO
	var rect := Rect2(-15, 0, 30, 72)

	func ground_position() -> Vector2:
		return pos

	func pick_rect_px() -> Rect2:
		return rect


func before_each() -> void:
	viewport = SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	rig = load("res://src/world/camera_rig.tscn").instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	rig.follow(FOCUS)
	views = {}
	picker = WorldPicker.new(rig.camera, views)

	session = Session.new()
	root.add_child(session)
	state = session.state
	state.begin_session(1)
	state.self_player.stop_at(FOCUS)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	# Commands that land in a FakeNet instead of a closed socket.
	net = FakeNet.new()
	var cmd := GameCommands.new(net)
	session.commands = cmd
	session.targeting = TargetingController.new(state, cmd)
	session.hotbar_controller = HotbarController.new(state, cmd)
	session.item_use = ItemUseController.new(state, cmd)
	session.stick = StickMoveController.new(state, cmd, session.targeting, session.move_input)

	world_input = WorldInput.new()
	viewport.add_child(world_input)
	world_input.setup(picker, rig, session)


func after_each() -> void:
	_release_keys()
	viewport.queue_free()
	session.queue_free()
	await root.get_tree().process_frame
	net.free()


# --- helpers --------------------------------------------------------------------------------------------------------

func _monster(id: int, pos: Vector2, kind: String = "Monster") -> void:
	state.world.add_npc(NpcModel.from_spawn({"objectId": id, "name": "N%d" % id, "hp": 10, "maxHp": 10, "kind": kind,
			"pos": {"x": pos.x, "y": pos.y}}))
	var v := FakeView.new()
	v.pos = pos
	viewport.add_child(v)
	(views.get_or_add(WorldModel.KIND_NPC, {}) as Dictionary)[id] = v


## Screen point on the body of a billboard standing at `pos`.
func _body(pos: Vector2) -> Vector2:
	var frame := WorldSpace.billboard_frame(rig.camera.global_basis)
	return rig.camera.unproject_position(WorldSpace.billboard_point(pos, frame, 40.0))


func _touch(index: int, pos: Vector2, pressed: bool) -> void:
	var e := InputEventScreenTouch.new()
	e.index = index
	e.position = pos
	e.pressed = pressed
	world_input._unhandled_input(e)


func _drag(index: int, pos: Vector2, relative: Vector2) -> void:
	var e := InputEventScreenDrag.new()
	e.index = index
	e.position = pos
	e.relative = relative
	world_input._unhandled_input(e)


func _tap(pos: Vector2, index: int = 0) -> void:
	_touch(index, pos, true)
	_touch(index, pos, false)


func _mouse_press(pos: Vector2, button: int = MOUSE_BUTTON_LEFT, device: int = 0) -> void:
	var e := InputEventMouseButton.new()
	e.button_index = button
	e.pressed = true
	e.position = pos
	e.device = device
	world_input._unhandled_input(e)


func _key(keycode: int, pressed: bool) -> void:
	var e := InputEventKey.new()
	e.keycode = keycode
	e.physical_keycode = keycode
	e.pressed = pressed
	Input.parse_input_event(e)
	Input.flush_buffered_events()   # the engine buffers input until the frame loop flushes it; the test is not in one


func _release_keys() -> void:
	for keycode in [KEY_W, KEY_A, KEY_S, KEY_D, KEY_UP, KEY_DOWN, KEY_LEFT, KEY_RIGHT]:
		_key(keycode, false)


# --- taps and clicks ------------------------------------------------------------------------------------------------

func test_a_real_mouse_click_still_works_in_the_joystick_scheme() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	_mouse_press(_body(FOCUS + Vector2(200, 0)))
	assert_eq(state.targeting.target_id, -1, "left-click selects, as today")
	_mouse_press(_body(FOCUS + Vector2(200, 0)), MOUSE_BUTTON_RIGHT)
	assert_eq(net.last()["type"], "AttackStart", "right-click acts")


func test_a_right_click_on_ground_walks_in_the_joystick_scheme_but_not_while_the_stick_drives() -> void:
	var ground := rig.camera.unproject_position(WorldSpace.to_3d(FOCUS + Vector2(300, 100)))
	_mouse_press(ground, MOUSE_BUTTON_RIGHT)
	assert_true(net.types().has("MoveRequest"))
	net.sent.clear()
	state.stick_driving = true
	_mouse_press(ground, MOUSE_BUTTON_RIGHT)
	assert_false(net.types().has("MoveRequest"))


func test_touch_emulated_mouse_presses_are_ignored_in_the_joystick_scheme() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	_mouse_press(_body(FOCUS + Vector2(200, 0)), MOUSE_BUTTON_LEFT, InputEvent.DEVICE_ID_EMULATION)
	assert_false(state.targeting.has_target(), "the same finger arrives as a touch too: acting on both would fire twice")
	_mouse_press(_body(FOCUS + Vector2(200, 0)), MOUSE_BUTTON_RIGHT, InputEvent.DEVICE_ID_EMULATION)
	assert_eq(net.types(), [])


func test_touch_emulated_mouse_presses_still_work_in_the_mouse_scheme() -> void:
	# A touch laptop on the mouse scheme: the emulated mouse IS its pointer.
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	_monster(-1, FOCUS + Vector2(200, 0))
	_mouse_press(_body(FOCUS + Vector2(200, 0)), MOUSE_BUTTON_LEFT, InputEvent.DEVICE_ID_EMULATION)
	assert_eq(state.targeting.target_id, -1)


func test_real_touches_are_left_to_the_emulated_mouse_in_the_mouse_scheme() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	_monster(-1, FOCUS + Vector2(200, 0))
	_tap(_body(FOCUS + Vector2(200, 0)))
	assert_false(state.targeting.has_target(), "no double handling")


func test_a_tap_selects_then_a_second_tap_acts() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_tap(at)
	assert_eq(state.targeting.target_id, -1)
	assert_eq(net.types(), [], "the first tap only selects")
	_tap(at)
	assert_eq(net.last()["type"], "AttackStart")
	assert_eq(net.last()["payload"], {"targetId": -1, "force": false})


func test_a_tap_on_empty_ground_clears_the_target_and_never_walks() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	_tap(_body(FOCUS + Vector2(200, 0)))
	_tap(rig.camera.unproject_position(WorldSpace.to_3d(FOCUS + Vector2(-300, 200))))
	assert_false(state.targeting.has_target())
	assert_false(net.types().has("MoveRequest"))


func test_a_finger_that_barely_moves_is_still_a_tap() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_touch(0, at, true)
	_drag(0, at + Vector2(6, 3), Vector2(6, 3))
	_touch(0, at + Vector2(6, 3), false)
	assert_eq(state.targeting.target_id, -1)


func test_a_swiping_finger_is_still_a_tap_where_the_finger_lifts() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_touch(0, at, true)
	_drag(0, at + Vector2(-30, 0), Vector2(-30, 0))   # far from where it went down: there is no swipe to read this as
	_drag(0, at + Vector2(-70, 0), Vector2(-40, 0))
	_drag(0, at, Vector2(70, 0))
	_touch(0, at, false)
	assert_eq(state.targeting.target_id, -1, "the lift fired a tap on the unit under the finger")
	_touch(0, at, true)
	_drag(0, at + Vector2(-90, 0), Vector2(-90, 0))
	_touch(0, at + Vector2(-90, 0), false)
	assert_false(net.types().has("MoveRequest"), "a tap on empty ground never walks")


func test_only_the_followed_finger_counts() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_touch(0, at, true)
	_drag(1, Vector2(900, 450), Vector2(80, 0))   # some other finger moves
	_touch(1, Vector2(900, 450), false)           # ...and lifts
	_touch(0, at, false)
	assert_eq(state.targeting.target_id, -1, "finger 0 still tapped")


func test_a_release_of_a_finger_that_never_went_down_here_is_ignored() -> void:
	_monster(-1, FOCUS + Vector2(200, 0))
	_touch(3, _body(FOCUS + Vector2(200, 0)), false)
	assert_false(state.targeting.has_target())


func test_a_tap_confirms_an_armed_ground_skill_where_the_finger_lifted() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50}])
	session.hotbar_controller.activate_slot(3)
	var target := FOCUS + Vector2(120, 80)
	var at := rig.camera.unproject_position(WorldSpace.to_3d(target))
	_touch(0, at, true)
	assert_false(session.hotbar_controller.preview.is_empty(), "the reticle jumps under the finger on touch-down")
	assert_vec_almost(Vector2(session.hotbar_controller.preview["x"], session.hotbar_controller.preview["y"]), target, 1.0)
	_touch(0, at, false)
	assert_eq(net.last()["type"], "CastSkillStart")
	assert_eq(net.last()["payload"]["pos"], {"x": int(roundf(target.x)), "y": int(roundf(target.y)), "z": 0})


# --- keys and the stick tick ------------------------------------------------------------------------------------------

func test_wasd_steers_in_the_joystick_scheme() -> void:
	_key(KEY_D, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2(1, 0))
	_key(KEY_W, true)
	world_input._process(0.016)
	assert_almost(session.move_input.vector().length(), 1.0, 1e-5)
	assert_true(session.move_input.vector().y < 0.0, "W is screen-up")
	_key(KEY_D, false)
	_key(KEY_W, false)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2.ZERO)


func test_arrow_keys_steer_too_and_opposing_keys_cancel() -> void:
	_key(KEY_LEFT, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2(-1, 0))
	_key(KEY_A, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2(-1, 0), "A and Left are the same direction")
	_key(KEY_RIGHT, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2.ZERO, "left and right cancel")


func test_keys_do_nothing_in_the_mouse_scheme() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	_key(KEY_D, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2.ZERO)


func test_switching_to_the_mouse_scheme_lets_go_of_a_held_key() -> void:
	_key(KEY_D, true)
	world_input._process(0.016)
	assert_true(session.move_input.is_active())
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	world_input._process(0.016)
	assert_false(session.move_input.is_active())


func test_a_focused_text_field_swallows_the_keys() -> void:
	var line := LineEdit.new()
	viewport.add_child(line)
	line.grab_focus()
	assert_true(viewport.gui_get_focus_owner() is LineEdit, "the test's own premise")
	_key(KEY_D, true)
	world_input._process(0.016)
	assert_eq(session.move_input.vector(), Vector2.ZERO, "typing a 'd' in the chat must not walk")
	line.free()


func test_the_stick_is_ticked_every_frame_so_a_release_during_typing_is_delivered() -> void:
	_key(KEY_D, true)
	world_input._process(0.016)
	assert_true(session.stick.is_held())
	var line := LineEdit.new()
	viewport.add_child(line)
	line.grab_focus()
	world_input._process(0.016)   # the player clicked the chat box with D still down
	assert_false(session.stick.is_held())
	assert_true(net.types().has("StopMove"), "the walk is stopped, not left running")
	line.free()


func test_the_stick_sends_a_move_dir_from_the_frame_loop() -> void:
	_key(KEY_S, true)
	world_input._process(0.016)
	assert_eq(net.types().filter(func(t): return t == "MoveDir").size(), 1)
	assert_eq(net.sent.filter(func(p): return p["type"] == "MoveDir")[0]["payload"]["dir"], 90, "S = down = server +y")


# --- the mouse wheel zoom -----------------------------------------------------------------------------

func _wheel(button: int, factor: float = 1.0) -> void:
	var e := InputEventMouseButton.new()
	e.button_index = button
	e.pressed = true
	e.factor = factor
	e.position = Vector2(300, 300)
	world_input._unhandled_input(e)


func test_the_wheel_zooms_in_and_out() -> void:
	rig.set_look(MapLook.PARCHMENT)
	_wheel(MOUSE_BUTTON_WHEEL_UP)
	assert_almost(rig.user_zoom, WorldSpace.ZOOM_STEP, 1e-6, "wheel up = closer")
	_wheel(MOUSE_BUTTON_WHEEL_DOWN)
	assert_almost(rig.user_zoom, 1.0, 1e-6, "wheel down = farther")
	_wheel(MOUSE_BUTTON_WHEEL_DOWN)
	assert_almost(rig.user_zoom, 1.0 / WorldSpace.ZOOM_STEP, 1e-6)
	assert_eq(net.types(), [], "a wheel turn is never a world click")


func test_a_smooth_wheel_scales_the_step_by_its_factor() -> void:
	rig.set_look(MapLook.PARCHMENT)
	_wheel(MOUSE_BUTTON_WHEEL_UP, 0.5)
	assert_almost(rig.user_zoom, sqrt(WorldSpace.ZOOM_STEP), 1e-6)


func test_a_middle_click_and_home_reset_the_zoom() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.zoom_by_steps(4.0)
	_mouse_press(Vector2(300, 300), MOUSE_BUTTON_MIDDLE)
	assert_almost(rig.user_zoom, 1.0, 1e-9, "middle click")
	rig.zoom_by_steps(-3.0)
	var home := InputEventKey.new()
	home.keycode = KEY_HOME
	home.pressed = true
	world_input._unhandled_input(home)
	assert_almost(rig.user_zoom, 1.0, 1e-9, "Home")


func test_a_number_key_presses_the_displayed_slot_and_a_locked_one_only_flashes() -> void:
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Slash", "unlockLevel": 0},
		{"templateId": 2, "name": "Heal", "unlockLevel": 3},
		{"templateId": 6, "name": "Fireball", "unlockLevel": -1},
		{"templateId": 7, "name": "Rush", "unlockLevel": 0},
	])
	state.hotbar.set_learned([1, 7])
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	for keycode in [KEY_1, KEY_3, KEY_2, KEY_4]:   # Slash, Rush (Fireball is hidden: no key), Heal (locked), nothing
		var press := InputEventKey.new()
		press.keycode = keycode
		press.pressed = true
		world_input._unhandled_input(press)
	assert_eq(net.sent.map(func(m): return int(m["payload"]["skillId"])), [1, 7], "the learned slots cast, the locked and the empty one do not")
	assert_eq(flashes, ["Откроется на уровне 3"])


func _press_key_event(keycode: int) -> void:
	var press := InputEventKey.new()
	press.keycode = keycode
	press.pressed = true
	world_input._unhandled_input(press)


func test_q_uses_the_first_usable_bag_item_in_both_schemes() -> void:
	state.inventory.set_all([
		{"objectId": 3, "name": "Log", "count": 2},
		{"objectId": 7, "name": "Health Potion", "count": 3, "use": {"healHp": 50, "cooldownMs": 15000, "cooldownGroup": "potion"}},
	], {})
	for scheme in [ControlSettings.SCHEME_JOYSTICK, ControlSettings.SCHEME_MOUSE]:
		state.controls.set_scheme(scheme)
		net.sent.clear()
		_press_key_event(KEY_Q)
		assert_eq(net.types(), ["UseItem"], str(scheme))
		assert_eq(net.last()["payload"], {"objectId": 7})


func test_q_with_nothing_usable_only_flashes_and_the_number_keys_still_work() -> void:
	state.hotbar.set_catalog([{"templateId": 1, "name": "Slash", "unlockLevel": 0}])
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	_press_key_event(KEY_Q)
	assert_true(net.sent.is_empty())
	assert_eq(flashes, ["Нечего использовать"])
	_press_key_event(KEY_1)
	assert_eq(net.types(), ["CastSkillStart"], "Q took nothing from the hotbar keys")


func test_q_is_ignored_on_the_phone_layout() -> void:
	state.inventory.set_all([{"objectId": 7, "name": "Health Potion", "count": 3, "use": {"healHp": 50}}], {})
	Config.phone_layout = true
	_press_key_event(KEY_Q)
	Config.phone_layout = false
	assert_true(net.sent.is_empty())


func test_the_wheel_does_not_zoom_over_a_control() -> void:
	# A plain stop-filter panel (a window, the hotbar, the chat, a modal's backdrop) swallows a click but NOT a wheel turn: the event still reaches
	# _unhandled_input, so WorldInput itself drops the wheel while a Control is under the cursor. Real events through the viewport.
	rig.set_look(MapLook.PARCHMENT)
	var panel := Panel.new()
	panel.position = Vector2(200, 200)
	panel.size = Vector2(300, 300)
	panel.mouse_filter = Control.MOUSE_FILTER_STOP
	viewport.add_child(panel)
	var over := InputEventMouseButton.new()
	over.button_index = MOUSE_BUTTON_WHEEL_UP
	over.pressed = true
	over.position = Vector2(300, 300)
	viewport.push_input(over, true)
	assert_almost(rig.user_zoom, 1.0, 0.0, "over the panel: no zoom")
	var move := InputEventMouseMotion.new()
	move.position = Vector2(900, 700)
	viewport.push_input(move, true)   # the hover follows motion
	var beside := InputEventMouseButton.new()
	beside.button_index = MOUSE_BUTTON_WHEEL_UP
	beside.pressed = true
	beside.position = Vector2(900, 700)
	viewport.push_input(beside, true)
	assert_almost(rig.user_zoom, WorldSpace.ZOOM_STEP, 1e-6, "beside it: the world gets the wheel")
	panel.free()


# --- the two-finger pinch -------------------------------------------------------------------------------

const PINCH_A := Vector2(600, 450)
const PINCH_B := Vector2(1000, 450)   # 400 px apart


func _pinch_start() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.follow(FOCUS)
	_touch(0, PINCH_A, true)
	_touch(1, PINCH_B, true)


func test_spreading_two_fingers_zooms_in_continuously_and_pinching_zooms_out() -> void:
	_pinch_start()
	_drag(1, PINCH_B + Vector2(100, 0), Vector2(100, 0))   # 500 px
	assert_almost(rig.user_zoom, 500.0 / 400.0, 1e-6, "the zoom follows the finger distance")
	assert_almost(rig.effective_zoom(), 0.4 * 500.0 / 400.0, 1e-6, "and is drawn at once, no glide")
	_drag(1, PINCH_B + Vector2(200, 0), Vector2(100, 0))   # 600 px
	assert_almost(rig.user_zoom, 1.5, 1e-6, "applied to the zoom at the start, not stacked")
	_drag(1, PINCH_B - Vector2(200, 0), Vector2(-400, 0))   # 200 px
	assert_almost(rig.user_zoom, 0.5, 1e-6, "pinching in zooms out")
	_touch(1, PINCH_B, false)
	_touch(0, PINCH_A, false)
	assert_almost(rig.user_zoom, 0.5, 1e-6, "lifting keeps the zoom")


func test_a_second_pinch_starts_from_the_zoom_the_first_left() -> void:
	_pinch_start()
	_drag(1, PINCH_B + Vector2(400, 0), Vector2(400, 0))   # x2
	_touch(1, PINCH_B, false)
	_touch(0, PINCH_A, false)
	_touch(0, PINCH_A, true)
	_touch(1, PINCH_B, true)
	_drag(1, PINCH_B + Vector2(400, 0), Vector2(400, 0))   # x2 again
	assert_almost(rig.user_zoom, 4.0, 1e-6, "x2 of the zoom the first pinch left (x2): x4, still inside the range (up to zoom 2.0 = x5)")


func test_the_pinch_is_clamped_like_the_wheel() -> void:
	_pinch_start()
	_drag(1, PINCH_B + Vector2(4000, 0), Vector2(4000, 0))
	assert_almost(rig.effective_zoom(), WorldSpace.ZOOM_MAX, 1e-6)
	_drag(1, PINCH_A + Vector2(20, 0), Vector2(-4000, 0))   # nearly together
	assert_almost(rig.effective_zoom(), WorldSpace.ZOOM_MIN, 1e-6)


func test_jitter_of_two_resting_fingers_does_not_zoom() -> void:
	_pinch_start()
	_drag(1, PINCH_B + Vector2(PinchTracker.JITTER_PX - 2.0, 0), Vector2(PinchTracker.JITTER_PX - 2.0, 0))
	assert_almost(rig.user_zoom, 1.0, 0.0)


func test_the_second_finger_cancels_the_first_ones_tap_and_nothing_fires_at_the_lifts() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.follow(FOCUS)
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_touch(0, at, true)
	_touch(1, at + Vector2(300, 0), true)
	_drag(1, at + Vector2(350, 0), Vector2(50, 0))
	_touch(1, at + Vector2(350, 0), false)
	_touch(0, at, false)
	assert_false(state.targeting.has_target(), "no tap at the lift of the first finger")
	assert_eq(net.types(), [], "and no walk or attack")
	_tap(at)   # a fresh single finger afterwards works as before
	assert_eq(state.targeting.target_id, -1, "(a tap on the monster selects it)")


func test_the_finger_left_after_a_pinch_neither_taps_nor_drags() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.follow(FOCUS)
	_monster(-1, FOCUS + Vector2(200, 0))
	var at := _body(FOCUS + Vector2(200, 0))
	_touch(0, at, true)
	_touch(1, at + Vector2(300, 0), true)
	_touch(1, at + Vector2(300, 0), false)   # one lifts: the pinch is over
	var zoom := rig.user_zoom
	_drag(0, at + Vector2(100, 0), Vector2(100, 0))
	_touch(0, at, false)
	assert_false(state.targeting.has_target(), "the remaining finger's lift is not a tap")
	assert_almost(rig.user_zoom, zoom, 0.0, "and its drag is not a zoom")


func test_a_third_finger_is_ignored() -> void:
	_pinch_start()
	_touch(2, Vector2(300, 300), true)
	_drag(2, Vector2(100, 100), Vector2(-200, -200))
	_touch(2, Vector2(100, 100), false)
	assert_almost(rig.user_zoom, 1.0, 0.0, "it never zooms")
	_drag(1, PINCH_B + Vector2(100, 0), Vector2(100, 0))
	assert_almost(rig.user_zoom, 1.25, 1e-6, "the pair still does")
	assert_eq(net.types(), [])


func test_a_single_finger_still_taps_and_never_zooms() -> void:
	rig.set_look(MapLook.PARCHMENT)
	rig.follow(FOCUS)
	_monster(-1, FOCUS + Vector2(200, 0))
	_tap(_body(FOCUS + Vector2(200, 0)))
	assert_eq(state.targeting.target_id, -1, "one finger: tap selects")
	_tap(_body(FOCUS + Vector2(200, 0)))
	assert_almost(rig.user_zoom, 1.0, 0.0)


func test_the_pinch_is_for_the_joystick_scheme_only() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	_pinch_start()
	_drag(1, PINCH_B + Vector2(100, 0), Vector2(100, 0))
	assert_almost(rig.user_zoom, 1.0, 0.0, "in the mouse scheme the touches are the emulated mouse's")


func test_a_touch_on_a_control_never_reaches_the_world_so_it_cannot_pinch() -> void:
	# The GUI consumes a touch press over a Control (the stick, the hotbar, a window): WorldInput sees only fingers on the open world, so one
	# finger held on a control plus one on the world is a single world finger, not a pinch. Real events through the viewport.
	rig.set_look(MapLook.PARCHMENT)
	var panel := Panel.new()
	panel.position = Vector2(0, 0)
	panel.size = Vector2(300, 300)
	panel.mouse_filter = Control.MOUSE_FILTER_STOP
	viewport.add_child(panel)
	var on_ui := InputEventScreenTouch.new()
	on_ui.index = 0
	on_ui.pressed = true
	on_ui.position = Vector2(100, 100)
	viewport.push_input(on_ui, true)
	var on_world := InputEventScreenTouch.new()
	on_world.index = 1
	on_world.pressed = true
	on_world.position = Vector2(1000, 450)
	viewport.push_input(on_world, true)
	var drag := InputEventScreenDrag.new()
	drag.index = 1
	drag.position = Vector2(1300, 450)
	drag.relative = Vector2(300, 0)
	viewport.push_input(drag, true)
	assert_almost(rig.user_zoom, 1.0, 0.0, "a finger on a control and one on the world do not pinch")
	panel.free()


func test_nothing_happens_without_a_character() -> void:
	state.end_session()
	_key(KEY_D, true)
	world_input._process(0.016)
	world_input._unhandled_input(InputEventScreenTouch.new())
	assert_eq(net.types(), [])
