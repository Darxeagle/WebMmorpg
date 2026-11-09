extends TestCase
## The UI of the joystick scheme: the on-screen stick, the Auto-attack / Auto-battle buttons, the status badge, the
## Settings window, the hotbar's "auto" mark, and how they sit together in the HUD.
##
## Pointers are sent through the engine's own pipeline (Input.parse_input_event), so a touch arrives exactly as on a
## phone: its emulated mouse twin first (device DEVICE_ID_EMULATION, first finger only), then the real touch event.
## What this does NOT prove is real hardware: a phone's multi-touch, palm rejection, the web export's touch handling.

const SCREEN := Vector2i(1600, 900)
## A Session saves every control change to Config.cfg_path: keep these tests' joystick scheme out of the run's shared file
## (a later test's Session would start in it).
const TEST_CFG := "user://test_controls_ui.cfg"

var _nodes: Array = []
var _saved_cfg_path := ""
var _saved_size := Vector2i.ZERO
var _vectors: Array = []
var _casts: Array = []
var _panel_controls: ControlSettings = null


func before_each() -> void:
	_saved_cfg_path = Config.cfg_path
	Config.cfg_path = TEST_CFG
	DirAccess.remove_absolute(ProjectSettings.globalize_path(TEST_CFG))
	_saved_size = root.size
	root.size = SCREEN
	await root.get_tree().process_frame


func after_each() -> void:
	_release_everything()
	for n in _nodes:
		n.queue_free()
	_nodes.clear()
	await root.get_tree().process_frame
	root.size = _saved_size
	DirAccess.remove_absolute(ProjectSettings.globalize_path(TEST_CFG))
	Config.cfg_path = _saved_cfg_path


# --- helpers --------------------------------------------------------------------------------------------------------

func _spawn(path: String) -> Node:
	var node: Node = (load(path) as PackedScene).instantiate()
	root.add_child(node)
	_nodes.append(node)
	return node


func _frames(n: int = 2) -> void:
	for i in n:
		await root.get_tree().process_frame


func _send(event: InputEvent) -> void:
	Input.parse_input_event(event)
	Input.flush_buffered_events()


func _touch(index: int, pos: Vector2, pressed: bool) -> void:
	var e := InputEventScreenTouch.new()
	e.index = index
	e.position = pos
	e.pressed = pressed
	_send(e)


func _drag(index: int, pos: Vector2, relative: Vector2 = Vector2.ZERO) -> void:
	var e := InputEventScreenDrag.new()
	e.index = index
	e.position = pos
	e.relative = relative
	_send(e)


func _tap(pos: Vector2, index: int = 0) -> void:
	_touch(index, pos, true)
	_touch(index, pos, false)


func _mouse_button(pos: Vector2, pressed: bool, button: int = MOUSE_BUTTON_LEFT, ctrl: bool = false) -> void:
	var e := InputEventMouseButton.new()
	e.button_index = button
	e.pressed = pressed
	e.position = pos
	e.ctrl_pressed = ctrl
	e.button_mask = MOUSE_BUTTON_MASK_LEFT if (pressed and button == MOUSE_BUTTON_LEFT) else 0
	_send(e)


func _mouse_move(pos: Vector2, left_down: bool) -> void:
	var e := InputEventMouseMotion.new()
	e.position = pos
	e.button_mask = MOUSE_BUTTON_MASK_LEFT if left_down else 0
	_send(e)


func _click(pos: Vector2) -> void:
	_mouse_button(pos, true)
	_mouse_button(pos, false)


## Lets go of every pointer a test may have left down, so the engine's touch emulation and mouse state start clean.
func _release_everything() -> void:
	for i in 3:
		_touch(i, Vector2.ZERO, false)
	_mouse_button(Vector2.ZERO, false)


func _center(control: Control) -> Vector2:
	return control.get_global_rect().get_center()


func _stick() -> OnScreenStick:
	_vectors.clear()
	var stick := _spawn("res://ui/components/joystick/on_screen_stick.tscn") as OnScreenStick
	stick.vector_changed.connect(func(v: Vector2): _vectors.append(v))
	return stick


## Output of a press this far (px) from the stick's centre, straight along an axis: (px / 56 - 0.15) / 0.85.
func _deflection(px: float) -> float:
	return (px / 56.0 - 0.15) / 0.85


## Records whatever reaches _unhandled_input: what is left for WorldInput after the UI had its turn.
class UnhandledProbe:
	extends Node
	var events: Array = []

	func _unhandled_input(event: InputEvent) -> void:
		if event is InputEventMouseButton or event is InputEventScreenTouch:
			events.append(event)


# --- the stick: mouse -----------------------------------------------------------------------------------------------

func test_the_stick_is_a_pointer_catching_theme_driven_control() -> void:
	var stick := _stick()
	assert_eq(stick.mouse_filter, Control.MOUSE_FILTER_STOP)
	assert_eq(stick.focus_mode, Control.FOCUS_NONE)
	assert_true(stick.get_theme_stylebox(&"base", OnScreenStick.THEME_TYPE) is StyleBoxFlat, "the disc comes from the theme")
	assert_true(stick.get_theme_stylebox(&"knob", OnScreenStick.THEME_TYPE) is StyleBoxFlat, "and so does the knob")
	assert_eq(stick.get_global_rect(), Rect2(12, 484, 200, 200), "bottom-left of the 1600x900 layout, clear above the chat")
	assert_almost(stick.self_modulate.a, stick.idle_alpha, 1e-6, "low opacity until touched")
	assert_eq(stick.vector(), Vector2.ZERO)


func test_a_mouse_drag_steers_the_stick_and_letting_go_zeroes_it() -> void:
	var stick := _stick()
	var c := _center(stick)
	_mouse_button(c + Vector2(50, 0), true)
	assert_true(stick.is_held())
	assert_eq(_vectors.size(), 1)
	assert_vec_almost(_vectors[0], Vector2(_deflection(50.0), 0.0), 1e-3)
	assert_almost(stick.self_modulate.a, stick.active_alpha, 1e-6, "brighter while held")
	# Far outside the base the thumb still steers: a full deflection, straight up (+y is DOWN on screen).
	_mouse_move(c + Vector2(0, -400), true)
	assert_vec_almost(stick.vector(), Vector2(0, -1), 1e-4)
	_mouse_button(c + Vector2(0, -400), false)
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)
	assert_eq(_vectors.back(), Vector2.ZERO, "the release is announced")
	assert_almost(stick.self_modulate.a, stick.idle_alpha, 1e-6)


func test_a_press_inside_the_dead_zone_announces_nothing_until_it_leaves() -> void:
	var stick := _stick()
	var c := _center(stick)
	_mouse_button(c + Vector2(4, 0), true)
	assert_true(stick.is_held())
	assert_eq(_vectors, [], "8.4 px is the dead zone")
	_mouse_move(c + Vector2(0, 30), true)
	assert_eq(_vectors.size(), 1)
	assert_true(_vectors[0].y > 0.0)


func test_a_right_click_does_not_take_the_stick() -> void:
	var stick := _stick()
	_mouse_button(_center(stick) + Vector2(50, 0), true, MOUSE_BUTTON_RIGHT)
	assert_false(stick.is_held())
	assert_eq(_vectors, [])


func test_a_mouse_release_that_nobody_saw_lets_go_too() -> void:
	var stick := _stick()
	var c := _center(stick)
	_mouse_button(c + Vector2(50, 0), true)
	_mouse_move(c + Vector2(55, 0), false)   # the button went up outside the window: the motion says nothing is held
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)


func test_pressing_the_stick_hands_the_keyboard_back_from_the_chat_box() -> void:
	var stick := _stick()
	var line := LineEdit.new()
	line.position = Vector2(900, 100)
	root.add_child(line)
	_nodes.append(line)
	line.grab_focus()
	assert_eq(root.gui_get_focus_owner(), line, "the test's own premise")
	_mouse_button(_center(stick) + Vector2(50, 0), true)
	assert_null(root.gui_get_focus_owner(), "or WASD would go to the text field")


# --- the stick: touch and the second finger -------------------------------------------------------------------------

func test_a_finger_steers_the_stick_and_its_mouse_twin_never_reaches_the_world() -> void:
	var stick := _stick()
	var probe := UnhandledProbe.new()
	root.add_child(probe)
	_nodes.append(probe)
	var c := _center(stick)
	_touch(0, c + Vector2(0, 50), true)
	assert_true(stick.is_held())
	assert_eq(_vectors.size(), 1, "one press, one claim (the emulated mouse press is ignored, not a second claim)")
	assert_vec_almost(_vectors[0], Vector2(0.0, _deflection(50.0)), 1e-3)
	_drag(0, c + Vector2(50, 0), Vector2(50, -50))
	assert_vec_almost(stick.vector(), Vector2(_deflection(50.0), 0.0), 1e-3)
	_touch(0, c + Vector2(50, 0), false)
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)
	assert_eq(probe.events.size(), 0, "no press, emulated or real, was left over for a world click")


func test_a_finger_is_followed_correctly_in_a_stretched_window() -> void:
	# A 1200x900 window shows the 1600x900 base grown to 1600x1200 at scale 0.75: window pixels are not canvas px. The
	# press arrives already local (the engine converts it); the drag is converted by the stick itself.
	root.size = Vector2i(1200, 900)
	await _frames()
	var stick := _stick()
	var c := _center(stick)
	_touch(0, (c + Vector2(0, 50)) * 0.75, true)
	assert_vec_almost(_vectors.back(), Vector2(0.0, _deflection(50.0)), 1e-3, "press")
	_drag(0, (c + Vector2(50, 0)) * 0.75, Vector2(37.5, -37.5))
	assert_vec_almost(stick.vector(), Vector2(_deflection(50.0), 0.0), 1e-3, "drag: 50 canvas px, not 37.5")
	_touch(0, (c + Vector2(50, 0)) * 0.75, false)
	assert_false(stick.is_held())


func test_a_second_finger_is_refused_and_cannot_end_the_first_ones_gesture() -> void:
	var stick := _stick()
	var c := _center(stick)
	_touch(0, c + Vector2(50, 0), true)
	var announced := _vectors.size()
	_touch(1, c + Vector2(-50, 0), true)
	assert_eq(_vectors.size(), announced, "the stick belongs to the first finger")
	_drag(1, c + Vector2(0, 50), Vector2(50, 50))
	assert_eq(_vectors.size(), announced, "the other finger's motion is none of its business")
	_touch(1, c, false)
	assert_true(stick.is_held(), "and its lifting does not let go of the stick")
	assert_vec_almost(stick.vector(), Vector2(_deflection(50.0), 0.0), 1e-3)
	_touch(0, c, false)
	assert_false(stick.is_held())


func test_the_stick_works_for_a_finger_that_is_not_the_first_one_down() -> void:
	# Finger 0 is somewhere else (so it is the one the engine turns into a mouse); finger 1 has only touch events.
	var stick := _stick()
	var c := _center(stick)
	_touch(0, Vector2(900, 300), true)
	_touch(1, c + Vector2(0, -50), true)
	assert_true(stick.is_held())
	assert_vec_almost(_vectors.back(), Vector2(0.0, -_deflection(50.0)), 1e-3)
	_drag(1, c + Vector2(-50, 0), Vector2(-50, 50))
	assert_vec_almost(stick.vector(), Vector2(-_deflection(50.0), 0.0), 1e-3, "a touch drag is followed wherever it goes")
	_touch(1, c, false)
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)


func test_a_touch_emulated_mouse_event_is_ignored_and_accepted() -> void:
	var stick := _stick()
	var e := InputEventMouseButton.new()
	e.button_index = MOUSE_BUTTON_LEFT
	e.pressed = true
	e.device = InputEvent.DEVICE_ID_EMULATION
	e.position = stick.size / 2.0 + Vector2(50, 0)
	stick._gui_input(e)
	assert_false(stick.is_held(), "the same finger arrives as a real touch, which is the one that counts")
	assert_eq(_vectors, [])


# --- the stick: letting go ------------------------------------------------------------------------------------------

func test_hiding_the_stick_zeroes_the_output() -> void:
	var stick := _stick()
	_mouse_button(_center(stick) + Vector2(50, 0), true)
	assert_true(stick.is_held())
	stick.hide()
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)
	assert_eq(_vectors.back(), Vector2.ZERO)


func test_hiding_the_parent_zeroes_the_output_too() -> void:
	var holder := Control.new()
	root.add_child(holder)
	_nodes.append(holder)
	var stick := (load("res://ui/components/joystick/on_screen_stick.tscn") as PackedScene).instantiate() as OnScreenStick
	holder.add_child(stick)
	stick.vector_changed.connect(func(v: Vector2): _vectors.append(v))
	_vectors.clear()
	_mouse_button(_center(stick) + Vector2(50, 0), true)
	holder.hide()
	assert_false(stick.is_held())
	assert_eq(stick.vector(), Vector2.ZERO)


func test_cancel_and_losing_focus_zero_the_output() -> void:
	var stick := _stick()
	var c := _center(stick)
	_mouse_button(c + Vector2(50, 0), true)
	stick.cancel()
	assert_false(stick.is_held())
	assert_eq(_vectors.back(), Vector2.ZERO)
	_mouse_button(c, false)
	for what in [Node.NOTIFICATION_APPLICATION_FOCUS_OUT, Node.NOTIFICATION_WM_WINDOW_FOCUS_OUT, Node.NOTIFICATION_APPLICATION_PAUSED]:
		_mouse_button(c + Vector2(0, 50), true)
		assert_true(stick.is_held())
		stick.notification(what)
		assert_false(stick.is_held(), "focus lost (%d)" % what)
		assert_eq(stick.vector(), Vector2.ZERO)
		_mouse_button(c, false)


func test_cancelling_an_idle_stick_says_nothing() -> void:
	var stick := _stick()
	stick.cancel()
	assert_eq(_vectors, [])


func test_binding_shows_the_stick_only_in_the_joystick_scheme() -> void:
	var stick := _stick()
	var controls := ControlSettings.new()
	stick.bind(controls)
	assert_false(stick.visible, "mouse scheme: no stick")
	controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(stick.visible)
	_mouse_button(_center(stick) + Vector2(50, 0), true)
	controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_false(stick.visible)
	assert_false(stick.is_held(), "switching away lets go of a held stick")


func test_a_preview_shows_a_deflection_without_announcing_anything() -> void:
	var stick := _stick()
	stick.preview(Vector2(1, 0))
	assert_eq(_vectors, [])
	assert_almost(stick.self_modulate.a, stick.active_alpha, 1e-6)
	stick.cancel()
	assert_almost(stick.self_modulate.a, stick.idle_alpha, 1e-6)


# --- the hotbar slot ------------------------------------------------------------------------------------------------

func _slot() -> HotbarSlot:
	_casts.clear()
	var slot := _spawn("res://ui/components/hotbar_slot.tscn") as HotbarSlot
	slot.position = Vector2(700, 100)
	slot.setup({"templateId": 7, "name": "Fireball"}, "1")
	slot.cast_requested.connect(func(id: int, force: bool): _casts.append([id, force]))
	return slot


func test_a_real_click_casts_once_and_ctrl_forces_it() -> void:
	var slot := _slot()
	_click(_center(slot))
	assert_eq(_casts, [[7, false]])
	_mouse_button(_center(slot), true, MOUSE_BUTTON_LEFT, true)
	_mouse_button(_center(slot), false)
	assert_eq(_casts, [[7, false], [7, true]])


func test_a_right_click_on_a_slot_casts_nothing() -> void:
	var slot := _slot()
	_mouse_button(_center(slot), true, MOUSE_BUTTON_RIGHT)
	_mouse_button(_center(slot), false, MOUSE_BUTTON_RIGHT)
	assert_eq(_casts, [])


func test_a_tap_casts_exactly_once_not_once_per_event_of_the_same_finger() -> void:
	var slot := _slot()
	_tap(_center(slot))   # the engine sends the mouse twin AND the touch for finger 0
	assert_eq(_casts, [[7, false]])


func test_a_second_finger_casts_while_the_first_is_elsewhere() -> void:
	var slot := _slot()
	_touch(0, Vector2(900, 300), true)   # finger 0: the one the engine emulates a mouse for
	_tap(_center(slot), 1)               # finger 1: touch events only, no mouse twin at all
	assert_eq(_casts, [[7, false]], "a mouse-only handler would never have seen it")
	_touch(0, Vector2(900, 300), false)


func test_a_touch_emulated_mouse_press_alone_casts_nothing() -> void:
	var slot := _slot()
	var e := InputEventMouseButton.new()
	e.button_index = MOUSE_BUTTON_LEFT
	e.pressed = true
	e.device = InputEvent.DEVICE_ID_EMULATION
	slot._gui_input(e)
	assert_eq(_casts, [])


func test_the_auto_mark_is_hidden_until_set() -> void:
	var slot := _slot()
	var mark := slot.get_node("%AutoMark") as Label
	assert_false(mark.visible)
	assert_eq(mark.text, "auto")
	assert_eq(mark.theme_type_variation, &"HotbarAutoMark")
	assert_eq(mark.mouse_filter, Control.MOUSE_FILTER_IGNORE)
	slot.set_auto_marked(true)
	assert_true(mark.visible)
	assert_true(slot.is_auto_marked())
	slot.set_auto_marked(false)
	assert_false(mark.visible)


func test_a_mark_set_before_the_slot_is_in_the_tree_shows_up_once_it_is() -> void:
	var slot := (load("res://ui/components/hotbar_slot.tscn") as PackedScene).instantiate() as HotbarSlot
	slot.set_auto_marked(true)
	root.add_child(slot)
	_nodes.append(slot)
	assert_true((slot.get_node("%AutoMark") as Label).visible)


# --- the hotbar view's marks ----------------------------------------------------------------------------------------

func _hotbar_state() -> GameState:
	var state := GameState.new()
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Slash", "class": "Warrior"},
		{"templateId": 2, "name": "Fireball", "class": "Mage"},
		{"templateId": 3, "name": "Heal", "class": "Mage"},
		{"templateId": 4, "name": "Blink", "class": "Mage"},
	])
	return state


func _marked_slots(hotbar: HotbarView) -> Array:
	var ids: Array = []
	for slot in hotbar.get_node("%Slots").get_children():
		if slot is HotbarSlot and not slot.is_queued_for_deletion() and (slot as HotbarSlot).is_auto_marked():
			ids.append((slot as HotbarSlot).template_id)
	return ids


func test_marked_skills_wear_the_auto_mark_wherever_auto_battle_is_on_screen() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _hotbar_state()
	state.controls.set_auto_skill(2, true)
	state.controls.set_auto_skill(4, true)
	hotbar.bind(state)
	await _frames()
	assert_eq(_marked_slots(hotbar), [], "mouse scheme, nothing running: there is no Auto-battle to mark skills for")
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_eq(_marked_slots(hotbar), [2, 4])
	state.controls.set_auto_skill(3, true)
	assert_eq(_marked_slots(hotbar), [2, 3, 4])
	state.controls.set_auto_skill(2, false)
	assert_eq(_marked_slots(hotbar), [3, 4])
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(_marked_slots(hotbar), [])
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(_marked_slots(hotbar), [3, 4], "...but a running Auto-battle casts them, whatever the scheme")
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(_marked_slots(hotbar), [])
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_eq(_marked_slots(hotbar), [], "Auto-attack never casts them")


func test_a_rebuilt_hotbar_keeps_its_marks() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _hotbar_state()
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_skill(3, true)
	hotbar.bind(state)
	await _frames()
	state.hotbar.set_catalog(state.hotbar.skills.duplicate())   # a reconnect re-sends the catalog
	await _frames()
	assert_eq(_marked_slots(hotbar), [3])


# --- locked slots and the skill ceremony ----------------------------------------------------------------------------

func _skill_book_state() -> GameState:
	var state := GameState.new()
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Heroic Strike", "class": "Warrior", "unlockLevel": 2, "manaCost": 10, "cooldownMs": 3000},
		{"templateId": 2, "name": "Charge", "class": "Warrior", "unlockLevel": 3},
		{"templateId": 6, "name": "Fireball", "class": "Mage", "unlockLevel": -1},
		{"templateId": 20, "name": "Auto Attack", "class": "Combat", "unlockLevel": 0},
	])
	state.hotbar.set_learned([])
	return state


func _slot_of(hotbar: HotbarView, template_id: int) -> HotbarSlot:
	for slot in hotbar.get_node("%Slots").get_children():
		if slot is HotbarSlot and not slot.is_queued_for_deletion() and (slot as HotbarSlot).template_id == template_id:
			return slot
	return null


func test_a_locked_slot_is_dimmed_shows_its_level_and_unlocks() -> void:
	var slot := _slot()
	var level := slot.get_node("%LockLevel") as Label
	assert_false(slot.is_locked())
	assert_false(level.visible)
	slot.set_locked(5)
	assert_true(slot.is_locked())
	assert_eq(slot.locked_level(), 5)
	assert_true(level.visible and slot.get_node("%LockMark").visible)
	assert_eq(level.text, "Ур. 5")
	assert_true(slot.modulate.r < 1.0, "dimmed")
	assert_false(slot.get_node("%Mana").visible, "the level takes the mana line's place")
	slot.set_locked(0)
	assert_false(slot.is_locked() or level.visible or slot.get_node("%LockMark").visible)
	assert_eq(slot.modulate, Color.WHITE)
	assert_true(slot.get_node("%Mana").visible)


func test_a_locked_slot_set_before_it_is_in_the_tree_shows_up_once_it_is() -> void:
	var slot := (load("res://ui/components/hotbar_slot.tscn") as PackedScene).instantiate() as HotbarSlot
	slot.set_locked(4)
	root.add_child(slot)
	_nodes.append(slot)
	assert_true((slot.get_node("%LockLevel") as Label).visible)
	assert_eq((slot.get_node("%LockLevel") as Label).text, "Ур. 4")


func test_the_bar_draws_learned_and_locked_slots_only_with_the_keys_of_the_displayed_ones() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _skill_book_state()
	hotbar.bind(state)
	await _frames()
	assert_eq(hotbar.slot_count(), 2, "Heroic Strike and Charge, locked; Fireball (grant only) and the swing are not on the bar")
	assert_eq([_slot_of(hotbar, 1).locked_level(), _slot_of(hotbar, 2).locked_level()], [2, 3])
	assert_eq(_slot_of(hotbar, 2).get_node("%Key").text, "2")
	state.hotbar.set_learned([1])
	await _frames()
	assert_false(_slot_of(hotbar, 1).is_locked())
	assert_true(_slot_of(hotbar, 2).is_locked())
	state.hotbar.set_learned([1, 2, 6])
	await _frames()
	assert_eq(hotbar.slot_count(), 3, "a granted skill takes its place on the bar")
	assert_eq(_slot_of(hotbar, 6).get_node("%Key").text, "3")


func test_a_locked_slot_wears_no_auto_mark() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _skill_book_state()
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_skill(1, true)
	state.controls.set_auto_skill(2, true)
	state.hotbar.set_learned([2])
	hotbar.bind(state)
	await _frames()
	assert_eq(_marked_slots(hotbar), [2], "ticked but not learned: no mark")


func test_a_learned_skill_gets_a_toast_with_its_key_and_a_pulse() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _skill_book_state()
	hotbar.bind(state)
	await _frames()
	var toast := hotbar.get_node("%SkillToast") as ToastLine
	assert_false(toast.visible)
	state.hotbar.note_learned({"skillId": 1, "name": "Heroic Strike", "source": "level", "level": 2})
	assert_true(toast.visible)
	assert_eq(toast.text(), "Новый навык: Heroic Strike! Клавиша 1")
	var slot := _slot_of(hotbar, 1)
	assert_false(slot.is_locked())
	assert_true(slot.has_theme_stylebox_override("normal"), "the pulse is running on the slot")
	assert_eq(slot.z_index, 1)
	state.hotbar.set_learned([1])   # the LearnedSkills that follows does not rebuild the bar: the pulse survives
	assert_true(_slot_of(hotbar, 1) == slot)
	assert_true(slot.has_theme_stylebox_override("normal"))
	await root.get_tree().create_timer(GlowPulse.DEFAULT_SECONDS + 0.3).timeout
	assert_false(slot.has_theme_stylebox_override("normal"), "the glow clears itself")
	assert_eq(slot.z_index, 0)


func test_the_skill_toast_names_no_key_where_there_are_no_number_keys() -> void:
	var hotbar := _spawn("res://ui/hud/hotbar.tscn") as HotbarView
	var state := _skill_book_state()
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	hotbar.bind(state)
	await _frames()
	state.hotbar.note_learned({"skillId": 2, "name": "Charge", "source": "quest", "level": 1})
	assert_eq((hotbar.get_node("%SkillToast") as ToastLine).text(), "Новый навык: Charge!")
	assert_eq(HotbarView.skill_toast_text("Charge", "2"), "Новый навык: Charge! Клавиша 2")


func test_a_level_up_glow_and_a_slot_pulse_are_the_same_helper_and_restart() -> void:
	var panel := _spawn("res://ui/hud/player_status.tscn") as PlayerStatusView
	panel.flash_level_up()
	assert_true(panel.has_theme_stylebox_override("panel"))
	panel.flash_level_up()   # a rapid second one restarts instead of stacking
	assert_true(panel.has_theme_stylebox_override("panel"))
	await root.get_tree().create_timer(GlowPulse.DEFAULT_SECONDS + 0.3).timeout
	assert_false(panel.has_theme_stylebox_override("panel"))


# --- the Auto-attack / Auto-battle buttons --------------------------------------------------------------------------

## (A coroutine: the buttons sit in a container, which lays them out at the end of the frame.)
func _panel(controls: ControlSettings = null) -> ControlsPanelView:
	var panel := _spawn("res://ui/hud/controls_panel.tscn") as ControlsPanelView
	var c := controls if controls != null else ControlSettings.new()
	if controls == null:
		c.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	panel.bind(c)
	_panel_controls = c
	await _frames()
	return panel


func _attack(panel: ControlsPanelView) -> Button:
	return panel.get_node("%AttackButton") as Button


func _battle(panel: ControlsPanelView) -> Button:
	return panel.get_node("%BattleButton") as Button


func test_the_controls_panel_is_two_thumb_sized_toggles_that_catch_the_pointer_themselves() -> void:
	var panel := await _panel()
	assert_eq(panel.mouse_filter, Control.MOUSE_FILTER_IGNORE, "the row itself never blocks the world")
	for button in [_attack(panel), _battle(panel)]:
		assert_eq(button.mouse_filter, Control.MOUSE_FILTER_STOP)
		assert_eq(button.focus_mode, Control.FOCUS_NONE, "arrow keys steer: a focused button would eat them")
		assert_true(button.toggle_mode)
		assert_true(button.custom_minimum_size.x >= 56.0 and button.custom_minimum_size.y >= 56.0)
		assert_true(button.get_node_or_null("Fx") is ButtonFx, "built from the shared menu toggle button")
	assert_eq(_attack(panel).text, "Auto-attack")
	assert_eq(_battle(panel).text, "Auto-battle")


func test_the_panel_shows_both_buttons_in_the_joystick_scheme_and_hides_in_the_mouse_scheme() -> void:
	var controls := ControlSettings.new()
	var panel := await _panel(controls)
	assert_false(panel.visible, "mouse scheme, nothing running")
	controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(panel.visible)
	assert_true(_attack(panel).visible)
	assert_true(_battle(panel).visible)
	controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_false(panel.visible)


func test_in_the_mouse_scheme_a_running_auto_battle_shows_alone_and_can_be_stopped() -> void:
	var controls := ControlSettings.new()
	var panel := await _panel(controls)
	controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)   # a login that attached to a character left fighting
	assert_true(panel.visible, "a mouse client must see it...")
	assert_true(_battle(panel).visible)
	assert_true(_battle(panel).button_pressed)
	assert_false(_attack(panel).visible, "Auto-attack stays joystick-only")
	await _frames()
	_click(_center(_battle(panel)))
	assert_eq(controls.auto_mode, ControlSettings.AutoMode.OFF, "...and be able to stop it")
	assert_false(panel.visible, "and with it off there is nothing to show again")
	controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_false(panel.visible, "a stored Auto-attack in the mouse scheme shows no button")
	controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(_attack(panel).button_pressed)
	controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_false(panel.visible, "switching away from a running Auto-battle in the mouse scheme hides the row again")


func test_the_buttons_are_a_radio_over_the_auto_mode() -> void:
	var panel := await _panel()
	var c := _panel_controls
	_click(_center(_attack(panel)))
	assert_eq(c.auto_mode, ControlSettings.AutoMode.ATTACK)
	assert_true(_attack(panel).button_pressed)
	assert_false(_battle(panel).button_pressed)
	_click(_center(_battle(panel)))
	assert_eq(c.auto_mode, ControlSettings.AutoMode.BATTLE, "pressing the other one switches")
	assert_false(_attack(panel).button_pressed)
	assert_true(_battle(panel).button_pressed)
	_click(_center(_battle(panel)))
	assert_eq(c.auto_mode, ControlSettings.AutoMode.OFF, "pressing the lit one switches it off")
	assert_false(_battle(panel).button_pressed)


func test_a_tap_toggles_once_not_once_per_event_of_the_same_finger() -> void:
	var panel := await _panel()
	_tap(_center(_attack(panel)))
	assert_eq(_panel_controls.auto_mode, ControlSettings.AutoMode.ATTACK, "mouse twin + touch must be ONE toggle")
	assert_true(_attack(panel).button_pressed, "and the button must not flip back when the mouse twin is released")
	_tap(_center(_attack(panel)))
	assert_eq(_panel_controls.auto_mode, ControlSettings.AutoMode.OFF)
	assert_false(_attack(panel).button_pressed)


func test_a_second_finger_presses_the_buttons_while_the_first_holds_the_stick() -> void:
	var panel := await _panel()
	_touch(0, Vector2(100, 600), true)   # finger 0 is down (on the stick, in the real HUD)
	_tap(_center(_battle(panel)), 1)
	assert_eq(_panel_controls.auto_mode, ControlSettings.AutoMode.BATTLE)
	assert_true(_battle(panel).button_pressed)
	_touch(0, Vector2(100, 600), false)


func test_the_buttons_follow_the_model() -> void:
	var panel := await _panel()
	_panel_controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_true(_battle(panel).button_pressed)
	_panel_controls.apply_dict({"scheme": "joystick", "auto_mode": "attack"})   # a loaded preference
	assert_true(_attack(panel).button_pressed)
	assert_false(_battle(panel).button_pressed)


# --- the status badge -----------------------------------------------------------------------------------------------

func test_the_badge_shows_the_autopilots_status_in_the_joystick_scheme() -> void:
	var badge := _spawn("res://ui/hud/autopilot_badge.tscn") as AutopilotBadgeView
	var state := GameState.new()
	badge.bind(state)
	assert_false(badge.visible, "nothing to say")
	assert_eq(badge.mouse_filter, Control.MOUSE_FILTER_IGNORE)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.FIGHTING)
	assert_true(badge.visible)
	assert_eq((badge.get_node("%Text") as Label).text, "Auto-battle: fighting")
	state.autopilot.set_status(ControlSettings.AutoMode.ATTACK, AutopilotState.Status.PAUSED, "moving")
	assert_eq((badge.get_node("%Text") as Label).text, "Auto-attack: paused (moving)")
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STOPPED, "died")
	assert_eq((badge.get_node("%Text") as Label).text, "Auto-battle stopped: died")
	assert_true(badge.visible, "a stop reason stays up")
	state.autopilot.reset()
	assert_false(badge.visible)


func test_auto_battles_badge_shows_in_any_scheme_and_says_starting_and_stopped() -> void:
	var badge := _spawn("res://ui/hud/autopilot_badge.tscn") as AutopilotBadgeView
	var state := GameState.new()
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.SEEKING)
	badge.bind(state)
	assert_true(badge.visible, "mouse scheme, but Auto-battle runs on the server")
	assert_eq((badge.get_node("%Text") as Label).text, "Auto-battle: seeking")
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STARTING)
	assert_eq((badge.get_node("%Text") as Label).text, "Auto-battle: starting")
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(badge.visible)
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_true(badge.visible, "switching the scheme does not stop it, so it does not hide its status")
	state.autopilot.clear_if(ControlSettings.AutoMode.BATTLE)
	assert_false(badge.visible)


# --- the Settings window --------------------------------------------------------------------------------------------

func _settings(skills: Array = []) -> Array:
	var modal := _spawn("res://ui/modals/settings_modal.tscn") as SettingsModal
	var state := GameState.new()
	state.hotbar.set_catalog(skills)
	modal.bind(state)
	return [modal, state]


func _rows(modal: SettingsModal) -> Array:
	return modal.get_node("%SkillList").get_children().filter(func(n: Node): return n is SkillCheckRow and not n.is_queued_for_deletion())


func _row_ids(modal: SettingsModal) -> Array:
	return _rows(modal).map(func(r: SkillCheckRow): return r.template_id)


const CATALOG := [
	{"templateId": 2, "name": "Fireball", "class": "Mage"},
	{"templateId": 3, "name": "Slash", "class": "Warrior"},
	{"templateId": 20, "name": "Auto Attack", "class": "Combat"},
	{"templateId": 21, "name": "Auto Shot", "class": "Combat"},
	{"templateId": 101, "name": "Bite", "class": "Monster"},
]


func test_the_settings_window_is_a_titled_modal_window() -> void:
	var made := _settings()
	var modal: SettingsModal = made[0]
	assert_true(modal is ModalWindow)
	assert_eq((modal.get_node("%Title") as Label).text, "Settings")
	assert_false(modal.visible)
	modal.toggle()
	assert_true(modal.is_open())
	modal.toggle()
	assert_false(modal.is_open())


func test_the_skill_list_has_only_skills_the_player_can_mark() -> void:
	var made := _settings(CATALOG)
	assert_eq(_row_ids(made[0]), [2, 3], "no auto-attack swings (Combat), no monster skills")
	assert_eq(((_rows(made[0])[0]) as SkillCheckRow).text, "Fireball")


func test_the_skill_list_has_learned_skills_only_and_follows_what_is_learned() -> void:
	var made := _settings(CATALOG)
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	assert_eq(_row_ids(modal), [2, 3], "no learned list from the server (older one): every skill, as before")
	state.hotbar.set_learned([3])
	assert_eq(_row_ids(modal), [3], "Fireball is not learned")
	state.controls.set_auto_skill(3, true)
	state.hotbar.set_learned([2, 3])
	assert_eq(_row_ids(modal), [2, 3], "a newly learned skill is listed, and unticked: nothing adds it to the rotation by itself")
	assert_eq(state.controls.auto_skills, [3])
	state.hotbar.set_learned([])
	assert_eq(_row_ids(modal), [])
	assert_eq(modal.get_node("%SkillList").get_children().filter(func(n: Node): return n is NoteLabel and not n.is_queued_for_deletion()).size(), 1)


func test_with_no_skills_the_list_says_so() -> void:
	var made := _settings([])
	var modal: SettingsModal = made[0]
	assert_eq(_rows(modal).size(), 0)
	var notes := modal.get_node("%SkillList").get_children().filter(func(n: Node): return n is NoteLabel)
	assert_eq(notes.size(), 1)
	assert_eq((notes[0] as NoteLabel).text, "No skills yet")
	var state: GameState = made[1]
	state.hotbar.set_catalog(CATALOG)   # the catalog arrives after the window was bound
	assert_eq(_row_ids(modal), [2, 3])
	assert_eq(modal.get_node("%SkillList").get_children().filter(func(n: Node): return n is NoteLabel and not n.is_queued_for_deletion()).size(), 0)


func test_ticking_a_skill_writes_the_model_and_unticking_removes_it() -> void:
	var made := _settings(CATALOG)
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	var rows := _rows(modal)
	(rows[1] as SkillCheckRow).button_pressed = true
	assert_eq(state.controls.auto_skills, [3])
	(rows[0] as SkillCheckRow).button_pressed = true
	assert_eq(state.controls.auto_skills, [2, 3])
	(rows[1] as SkillCheckRow).button_pressed = false
	assert_eq(state.controls.auto_skills, [2])


func test_the_rows_follow_the_model_without_being_rebuilt() -> void:
	var made := _settings(CATALOG)
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	var rows_before := _rows(modal)
	state.controls.set_auto_skill(3, true)   # e.g. a stored preference applied after the window was built
	assert_false((rows_before[0] as SkillCheckRow).button_pressed)
	assert_true((rows_before[1] as SkillCheckRow).button_pressed)
	assert_eq(_rows(modal), rows_before, "the same rows: the one being ticked is not torn down under the finger")
	state.controls.set_auto_skill(3, false)
	assert_false((rows_before[1] as SkillCheckRow).button_pressed)


func test_rows_start_in_the_state_the_model_is_in() -> void:
	var modal := _spawn("res://ui/modals/settings_modal.tscn") as SettingsModal
	var state := GameState.new()
	state.controls.set_auto_skill(2, true)
	state.hotbar.set_catalog(CATALOG)
	modal.bind(state)
	var rows := _rows(modal)
	assert_true((rows[0] as SkillCheckRow).button_pressed)
	assert_false((rows[1] as SkillCheckRow).button_pressed)


func test_the_show_hints_check_writes_the_switch_and_follows_it() -> void:
	var made := _settings()
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	var check := modal.get_node("%ShowHintsRow") as CheckBox
	assert_eq(check.text, "Показывать подсказки")
	assert_true(check.button_pressed, "hints are on by default")
	assert_eq(check.scene_file_path, "res://ui/components/skill_check_row.tscn", "the same check-row prefab as the skill list")
	check.button_pressed = false
	assert_false(state.hints.enabled)
	state.hints.set_enabled(true)   # a stored record was loaded, or the model changed otherwise: the tick follows
	assert_true(check.button_pressed)
	state.hints.apply_dict({"seen": [], "off": true})
	assert_false(check.button_pressed)


func test_reset_hints_makes_every_hint_unseen_again() -> void:
	var made := _settings()
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	var button := modal.get_node("%BtnResetHints") as Button
	assert_eq(button.text, "Сбросить подсказки")
	state.hints.mark_seen(&"first_move")
	state.hints.show_hint(&"loot_near", "x")
	button.pressed.emit()
	assert_eq(state.hints.seen_ids(), [])
	assert_eq(state.hints.showing(), &"", "a hint on screen goes too")
	assert_true(state.hints.enabled, "Reset does not touch the switch")


func test_the_scheme_buttons_set_the_scheme_and_mirror_it() -> void:
	var made := _settings()
	var modal: SettingsModal = made[0]
	var state: GameState = made[1]
	var mouse := modal.get_node("%BtnMouse") as Button
	var joystick := modal.get_node("%BtnJoystick") as Button
	assert_eq(mouse.text, "Mouse")
	assert_eq(joystick.text, "Joystick")
	assert_true(mouse.button_pressed)
	assert_false(joystick.button_pressed)
	joystick.pressed.emit()
	assert_true(state.controls.is_joystick())
	assert_true(joystick.button_pressed)
	assert_false(mouse.button_pressed)
	mouse.pressed.emit()
	assert_false(state.controls.is_joystick())
	assert_true(mouse.button_pressed)
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)   # changed elsewhere
	assert_true(joystick.button_pressed)
	assert_false(mouse.button_pressed)


func test_pressing_the_lit_scheme_button_again_leaves_it_lit() -> void:
	var made := _settings()
	var modal: SettingsModal = made[0]
	var mouse := modal.get_node("%BtnMouse") as Button
	mouse.button_pressed = false   # what a click on a lit toggle button does on its own
	mouse.pressed.emit()
	assert_true(mouse.button_pressed, "a radio choice cannot be switched off")


# --- the top bar's Settings row -------------------------------------------------------------------------------------

func test_the_menu_has_a_settings_row_that_asks_for_the_window_and_closes_the_menu() -> void:
	var bar := _spawn("res://ui/hud/top_bar.tscn") as TopBarView
	var asked: Array = []
	bar.settings_requested.connect(func(): asked.append(true))
	var row := bar.get_node("%BtnSettings") as Button
	assert_eq(row.text, "Settings")
	assert_eq(row.theme_type_variation, &"MenuRowButton", "the same row prefab as Switch Character / Log Out")
	var dropdown := bar.get_node("%MenuDropdown") as Control
	(bar.get_node("%BtnMenu") as Button).pressed.emit()
	assert_true(dropdown.visible)
	row.pressed.emit()
	assert_eq(asked, [true])
	assert_false(dropdown.visible, "the menu hides on use")


# --- the modal manager's signal -------------------------------------------------------------------------------------

func _hud() -> Array:
	var session := Session.new()
	root.add_child(session)
	_nodes.append(session)
	var hud := _spawn("res://ui/hud/game_hud.tscn") as GameHud
	hud.bind(session)
	hud.set_active(true)
	return [hud, session]


func test_the_modal_manager_announces_the_first_open_and_the_last_close_only() -> void:
	var hud: GameHud = _hud()[0]
	var changes: Array = []
	hud.modals.open_changed.connect(func(open: bool): changes.append(open))
	hud.inventory_modal.open_window()
	hud.settings_modal.open_window()   # switching from one window to another: still open
	assert_true(hud.settings_modal.is_open())
	assert_false(hud.inventory_modal.is_open(), "exclusive, as for every window")
	assert_eq(changes, [true])
	hud.modals.close_all()
	assert_eq(changes, [true, false])


# --- the HUD --------------------------------------------------------------------------------------------------------

func test_the_hud_shows_the_stick_the_buttons_and_the_badge_in_the_joystick_scheme_only() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	var controls := session.state.controls
	controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	await _frames()
	assert_false(hud.stick.visible)
	assert_false(hud.controls_panel.visible)
	assert_false(hud.autopilot_badge.visible)
	controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	assert_true(hud.stick.visible)
	assert_true(hud.controls_panel.visible)
	assert_false(hud.autopilot_badge.visible, "nothing to say yet")
	controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	assert_true(hud.autopilot_badge.visible, "the autopilot reports as soon as a mode is on")


func test_a_running_auto_battle_is_on_the_hud_in_the_mouse_scheme_too() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	var controls := session.state.controls
	controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	# A login that attached to a character left fighting: the server's first status turns the mode on.
	session.router.dispatch({"type": "AutoBattleStatus", "payload": {"enabled": true, "status": "fighting", "reason": "", "skills": []}})
	await _frames()
	assert_eq(controls.auto_mode, ControlSettings.AutoMode.BATTLE)
	assert_false(hud.stick.visible, "no stick in this scheme")
	assert_true(hud.controls_panel.visible, "but a running Auto-battle must be seen...")
	assert_true((hud.controls_panel.get_node("%BattleButton") as Button).visible)
	assert_true((hud.controls_panel.get_node("%BattleButton") as Button).button_pressed)
	assert_false((hud.controls_panel.get_node("%AttackButton") as Button).visible, "Auto-attack stays joystick-only")
	assert_true(hud.autopilot_badge.visible)
	assert_eq((hud.autopilot_badge.get_node("%Text") as Label).text, "Auto-battle: fighting")
	# ...and stopped: the button is the way (it tells the server).
	_click(_center(hud.controls_panel.get_node("%BattleButton") as Control))
	assert_eq(controls.auto_mode, ControlSettings.AutoMode.OFF)
	assert_false(hud.controls_panel.visible)
	assert_false(hud.autopilot_badge.visible, "the badge goes with it")


func test_the_stick_is_the_lowest_widget_so_the_hud_wins_every_hit_test() -> void:
	var hud: GameHud = _hud()[0]
	assert_eq(hud.get_child(0), hud.stick)
	assert_eq(hud.stick.get_index(), 0)
	assert_true(hud.stick.get_index() < hud.chat_panel.get_index())
	assert_true(hud.stick.get_index() < hud.hotbar.get_index())


func test_the_stick_drives_the_sessions_move_input() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	await _frames()
	var c := _center(hud.stick)
	_mouse_button(c + Vector2(0, 50), true)
	assert_vec_almost(session.move_input.vector(), Vector2(0.0, _deflection(50.0)), 1e-3)
	_mouse_button(c, false)
	assert_eq(session.move_input.vector(), Vector2.ZERO)


func test_opening_a_window_lets_go_of_a_held_stick() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	await _frames()
	_mouse_button(_center(hud.stick) + Vector2(50, 0), true)
	assert_true(session.move_input.is_active())
	hud.top_bar.settings_requested.emit()   # the ☰ menu's Settings row
	assert_true(hud.settings_modal.is_open())
	assert_false(hud.stick.is_held())
	assert_false(session.move_input.is_active())


func test_a_tap_on_the_backdrop_over_the_stick_closes_the_window_and_does_not_steer() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	await _frames()
	hud.settings_modal.open_window()
	await _frames()
	var vectors: Array = []
	hud.stick.vector_changed.connect(func(v: Vector2): vectors.append(v))
	_tap(_center(hud.stick) + Vector2(60, 0))   # its mouse twin closes the window, then the real touch lands on what was under it
	assert_false(hud.settings_modal.is_open(), "the backdrop took the tap")
	assert_false(hud.stick.is_held(), "and the stick did not")
	assert_eq(vectors, [])
	await _frames()
	_tap(_center(hud.stick) + Vector2(60, 0))   # an ordinary tap on the stick right afterwards is not refused
	assert_eq(vectors.size(), 2, "pressed and released")
	assert_true(vectors[0].x > 0.0)


func test_every_window_toggles_and_closes_when_the_session_closes_the_windows() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	for window in [hud.inventory_modal, hud.quest_log, hud.settings_modal, hud.shop_modal, hud.craft_modal, hud.gossip_modal, hud.quest_dialogue]:
		window.toggle()
		assert_true(window.is_open(), "%s opens" % window.name)
		window.toggle()
		assert_false(window.is_open(), "%s closes" % window.name)
		window.open_window()
		session.state.close_windows()
		assert_false(window.is_open(), "%s closes with the others" % window.name)


func test_closing_the_hud_lets_go_of_a_held_stick() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	await _frames()
	_mouse_button(_center(hud.stick) + Vector2(50, 0), true)
	hud.set_active(false)
	assert_false(hud.stick.is_held())
	assert_false(session.move_input.is_active())


func test_the_stick_the_buttons_and_the_badge_keep_clear_of_every_other_hud_piece() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	var skills: Array = []
	for i in 10:
		skills.append({"templateId": i + 1, "name": "Skill %d" % (i + 1), "class": "Mage"})
	session.state.hotbar.set_catalog(skills)
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	session.state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	hud.guest_nag.render(true)
	var mine := {"stick": hud.stick, "badge": hud.autopilot_badge, "controls": hud.controls_panel}
	var others := {
		"chat": hud.chat_panel, "hotbar": hud.hotbar.get_node("%Slots"), "guest nag": hud.guest_nag,
		"player status": hud.player_status, "target panel": hud.target_panel, "quest tracker": hud.quest_tracker,
		"top bar buttons": hud.top_bar.get_node("Buttons"),
	}
	# The reference window, a 4:3 tablet (the 1600x900 base grows taller) and a 21:9 monitor (it grows wider).
	for window in [Vector2i(1600, 900), Vector2i(1200, 900), Vector2i(2100, 900)]:
		root.size = window
		await _frames(3)
		var screen: Rect2 = (root as Window).get_visible_rect()
		for a in mine:
			var rect: Rect2 = (mine[a] as Control).get_global_rect()
			assert_true(rect.has_area(), "%s has a rect" % a)
			assert_true(screen.encloses(rect), "%s is on screen %s: %s" % [a, screen, rect])
			for b in others:
				assert_false(rect.intersects((others[b] as Control).get_global_rect()),
						"%s %s overlaps %s %s in a %s window" % [a, rect, b, (others[b] as Control).get_global_rect(), window])
			for b in mine:
				if b != a:
					assert_false(rect.intersects((mine[b] as Control).get_global_rect()), "%s overlaps %s in a %s window" % [a, b, window])


func test_a_finger_on_the_stick_does_not_stop_a_second_finger_casting() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.begin_session(1)
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	session.state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 50, "class": "Mage"}])
	await _frames(3)
	var slot := hud.hotbar.get_node("%Slots").get_child(0) as HotbarSlot
	_touch(0, _center(hud.stick) + Vector2(50, 0), true)
	assert_true(hud.stick.is_held())
	_tap(_center(slot), 1)
	assert_true(session.hotbar_controller.is_aiming(), "armed once: a double fire would have armed and cancelled it again")
	_tap(_center(slot), 1)
	assert_false(session.hotbar_controller.is_aiming(), "the second tap on the armed slot cancels the aim (joystick scheme)")
	assert_true(hud.stick.is_held(), "and the thumb never left the stick")
	_touch(0, _center(hud.stick), false)
	assert_false(hud.stick.is_held())


func test_a_second_finger_presses_auto_battle_while_the_first_holds_the_stick() -> void:
	var made := _hud()
	var hud: GameHud = made[0]
	var session: Session = made[1]
	session.state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	await _frames()
	_touch(0, _center(hud.stick) + Vector2(0, -50), true)
	_tap(_center(hud.controls_panel.get_node("%BattleButton") as Control), 1)
	assert_eq(session.state.controls.auto_mode, ControlSettings.AutoMode.BATTLE)
	assert_true(hud.stick.is_held())
	_touch(0, _center(hud.stick), false)
