extends TestCase
## Targeting + hotbar controllers: what a click/keypress does to the state and which packets it sends.

var net: FakeNet
var cmd: GameCommands
var state: GameState
var targeting: TargetingController
var hotbar: HotbarController


func before_each() -> void:
	net = FakeNet.new()
	cmd = GameCommands.new(net)
	state = GameState.new()
	state.begin_session(1)
	targeting = TargetingController.new(state, cmd)
	hotbar = HotbarController.new(state, cmd)
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Slash", "requiresTarget": true},
		{"templateId": 2, "name": "Heal"},
		{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 80},
	])


func after_each() -> void:
	net.free()


func test_right_click_target_sends_attack_start_once() -> void:
	targeting.set_target(-3)
	assert_eq(net.types(), ["AttackStart"])
	assert_true(state.targeting.is_attacking(-3))
	targeting.set_target(-3)
	assert_eq(net.types(), ["AttackStart"], "re-clicking the same attacked target is a no-op")


func test_right_click_force_is_remembered_even_when_deduped() -> void:
	targeting.set_target(-3, false)
	targeting.set_target(-3, true)
	assert_true(state.targeting.target_force, "a later hotbar cast must see the new force value")
	assert_eq(net.types().size(), 1)


func test_switching_target_sends_a_fresh_attack_start() -> void:
	targeting.set_target(-3)
	targeting.set_target(-4, true)
	assert_eq(net.types(), ["AttackStart", "AttackStart"])
	assert_eq(net.last()["payload"], {"targetId": -4, "force": true})
	assert_eq(state.targeting.target_id, -4)


func test_left_click_selects_without_attacking() -> void:
	targeting.select_target(-3)
	assert_eq(state.targeting.target_id, -3)
	assert_false(state.targeting.is_attacking(-3))
	assert_eq(net.types(), [], "selecting never starts an auto-attack")
	targeting.select_target(-3)
	assert_eq(net.types(), [])


func test_selecting_a_new_target_stops_the_running_attack() -> void:
	targeting.set_target(-3)
	net.sent.clear()
	targeting.select_target(-4)
	assert_eq(net.types(), ["AttackStop"])
	assert_eq(state.targeting.target_id, -4)
	assert_false(state.targeting.is_attacking(-4))


func test_re_right_click_after_selecting_still_attacks() -> void:
	targeting.select_target(-3)
	targeting.set_target(-3)
	assert_eq(net.types(), ["AttackStart"], "select-only must not trip the attack dedup")


func test_clear_target_stops_attack_and_gather() -> void:
	targeting.set_target(-3)
	net.sent.clear()
	targeting.clear_target()
	assert_eq(net.types(), ["AttackStop", "GatherStop"])
	assert_false(state.targeting.has_target())
	targeting.clear_target()
	assert_eq(net.types(), ["AttackStop", "GatherStop", "GatherStop"], "no target -> only the defensive gather stop")


func test_combat_and_interaction_targets_are_mutually_exclusive() -> void:
	targeting.set_interact(TargetingState.INTERACT_NPC, -7)
	assert_true(state.targeting.has_interact())
	targeting.set_target(-3)
	assert_false(state.targeting.has_interact())
	targeting.set_interact(TargetingState.INTERACT_ITEM, 9)
	targeting.select_target(-4)
	assert_false(state.targeting.has_interact())


func test_own_cast_stopped_allows_the_attack_to_restart() -> void:
	targeting.set_target(-3)
	targeting.on_own_cast_stopped()
	assert_true(state.targeting.has_target())
	targeting.set_target(-3)
	assert_eq(net.types(), ["AttackStart", "AttackStart"])


func test_hotbar_target_skill_needs_a_target() -> void:
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	hotbar.activate_slot(1)
	assert_eq(flashes, ["No target"])
	assert_eq(net.types(), [])


func test_hotbar_target_skill_uses_the_selection_and_its_force() -> void:
	targeting.set_target(-3, true)
	net.sent.clear()
	hotbar.activate_slot(1)
	assert_eq(net.last()["payload"], {"skillId": 1, "targetId": -3, "pos": null, "force": true})
	targeting.select_target(-4)    # left-click select resets force
	net.sent.clear()
	hotbar.activate_slot(1, true)  # ...but a modifier held on the hotbar press still forces
	assert_eq(net.last()["payload"]["force"], true)
	hotbar.activate_slot(1, false)
	assert_eq(net.last()["payload"]["force"], false)


func test_hotbar_self_skill_casts_immediately() -> void:
	hotbar.activate_slot(2)
	assert_eq(net.last()["payload"], {"skillId": 2, "targetId": null, "pos": null, "force": false})


func test_hotbar_unknown_slot_is_ignored() -> void:
	hotbar.activate_slot(9)
	assert_eq(net.types(), [])


func test_ground_skill_arms_then_confirms_at_the_world_point() -> void:
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming())
	assert_eq(net.types(), [], "arming sends nothing")
	hotbar.update_aim(Vector2(200, 300))
	assert_eq(hotbar.preview, {"x": 200.0, "y": 300.0, "radius": 80.0})
	hotbar.confirm_aim(Vector2(210.2, 310.8))
	assert_false(hotbar.is_aiming())
	assert_true(hotbar.preview.is_empty())
	assert_eq(net.last()["payload"], {"skillId": 3, "targetId": null, "pos": {"x": 210, "y": 311, "z": 0}, "force": false})


func test_ground_skill_aim_can_be_cancelled_without_sending() -> void:
	hotbar.activate_slot(3)
	hotbar.cancel_aim()
	assert_false(hotbar.is_aiming())
	hotbar.confirm_aim(Vector2(1, 1))
	assert_eq(net.types(), [])


func test_activating_another_slot_cancels_a_pending_aim() -> void:
	hotbar.activate_slot(3)
	hotbar.activate_slot(2)
	assert_false(hotbar.is_aiming())
	assert_eq(net.types(), ["CastSkillStart"])


# --- joystick scheme: aiming a ground skill with a finger (decision 25) ------------------------------------------

func _joystick_at(feet: Vector2) -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.self_player.stop_at(feet)


func test_in_the_joystick_scheme_arming_a_ground_skill_puts_the_reticle_at_the_players_feet() -> void:
	_joystick_at(Vector2(500, 600))
	var changes := [0]
	hotbar.aim_changed.connect(func(): changes[0] += 1)
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming())
	assert_eq(hotbar.preview, {"x": 500.0, "y": 600.0, "radius": 80.0}, "a touch has no hovering cursor: armed must be visible at once")
	assert_eq(changes[0], 1, "one redraw, not two")
	assert_eq(net.types(), [], "arming sends nothing")


func test_in_the_mouse_scheme_arming_leaves_the_reticle_to_the_cursor() -> void:
	state.self_player.stop_at(Vector2(500, 600))
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming())
	assert_true(hotbar.preview.is_empty(), "as before: nothing until the cursor moves")


func test_in_the_joystick_scheme_pressing_the_armed_slot_again_cancels_the_aim() -> void:
	_joystick_at(Vector2(500, 600))
	hotbar.activate_slot(3)
	hotbar.activate_slot(3)
	assert_false(hotbar.is_aiming())
	assert_true(hotbar.preview.is_empty())
	assert_eq(net.types(), [], "cancelling casts nothing")
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming(), "and a third press arms it again")


func test_in_the_mouse_scheme_pressing_the_armed_slot_again_re_arms_it() -> void:
	hotbar.activate_slot(3)
	hotbar.update_aim(Vector2(10, 10))
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming(), "the mouse scheme is unchanged: Esc or right-click cancels")
	assert_true(hotbar.preview.is_empty(), "re-armed from scratch")


func test_in_the_joystick_scheme_another_slot_still_replaces_the_armed_one() -> void:
	_joystick_at(Vector2(500, 600))
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Slash", "requiresTarget": true},
		{"templateId": 2, "name": "Heal"},
		{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 80},
		{"templateId": 4, "name": "Nova", "isGroundTargeted": true, "radius": 120},
	])
	hotbar.activate_slot(3)
	hotbar.activate_slot(4)
	assert_true(hotbar.is_aiming())
	assert_eq(int(hotbar.pending_skill["templateId"]), 4)
	assert_eq(hotbar.preview["radius"], 120.0)
	hotbar.activate_slot(2)
	assert_false(hotbar.is_aiming(), "a self skill casts and ends the aim, as always")
	assert_eq(net.types(), ["CastSkillStart"])


func test_in_the_joystick_scheme_targeted_and_self_skills_behave_as_before() -> void:
	_joystick_at(Vector2(500, 600))
	hotbar.activate_slot(1)
	assert_eq(net.types(), [], "no target: nothing sent")
	targeting.set_target(-3)
	net.sent.clear()
	hotbar.activate_slot(1)
	hotbar.activate_slot(1)   # re-pressing is not a toggle for these: each press is a cast
	assert_eq(net.types(), ["CastSkillStart", "CastSkillStart"])


func test_set_target_reports_whether_the_attack_could_be_sent() -> void:
	assert_true(targeting.set_target(-3))
	assert_true(targeting.set_target(-3), "deduped, but the attack is on")
	assert_eq(net.types(), ["AttackStart"])

	var dead := NetworkClient.new()
	var offline := TargetingController.new(state, GameCommands.new(dead))
	state.targeting.clear_target()
	assert_false(offline.set_target(-5), "socket down: nothing was sent")
	assert_true(state.targeting.has_target(), "the monster is still selected")
	assert_false(state.targeting.is_attacking(-5), "...but no attack is claimed")
	dead.free()


func test_resend_skips_the_dedup() -> void:
	targeting.set_target(-3)
	targeting.set_target(-3, false, true)
	assert_eq(net.types(), ["AttackStart", "AttackStart"], "a caller that knows the server dropped the attack can say so")
	assert_true(state.targeting.is_attacking(-3))


func test_stop_attack_keeps_the_selection_and_forgets_the_anchor() -> void:
	targeting.set_target(-3)
	net.sent.clear()
	assert_true(targeting.stop_attack())
	assert_eq(net.types(), ["AttackStop"], "no GatherStop, no deselect")
	assert_eq(state.targeting.target_id, -3)
	assert_false(state.targeting.is_attacking(-3))
	targeting.set_target(-3)
	assert_eq(net.types(), ["AttackStop", "AttackStart"], "the next set_target on it attacks again")


func test_begin_manual_move_is_the_shared_pre_move_cleanup() -> void:
	targeting.select_target(-3)
	targeting.set_interact(TargetingState.INTERACT_ITEM, 9)
	state.targeting.attack_target_id = -3
	var fired := [0]
	targeting.manual_move_started.connect(func(): fired[0] += 1)
	targeting.begin_manual_move()
	assert_eq(net.types(), ["GatherStop"], "defensive, like the server's own cancels")
	assert_false(state.targeting.has_interact())
	assert_eq(state.targeting.attack_target_id, TargetingState.NO_ID, "the move cancels the attack: no stale anchor")
	assert_eq(state.targeting.target_id, -3, "walking away does not deselect")
	assert_eq(fired[0], 1)


func test_hotbar_key_mapping() -> void:
	# The fallback (no learned list): the three catalog skills fill slots 1-3, the other keys press nothing.
	assert_eq(hotbar.template_for_key(KEY_1), 1)
	assert_eq(hotbar.template_for_key(KEY_2), 2)
	assert_eq(hotbar.template_for_key(KEY_3), 3)
	assert_eq(hotbar.template_for_key(KEY_4), 0, "an empty slot")
	assert_eq(hotbar.template_for_key(KEY_9), 0)
	assert_eq(hotbar.template_for_key(KEY_0), 0)
	assert_eq(hotbar.template_for_key(KEY_A), 0)
	assert_eq(hotbar.template_for_key(KEY_KP_2), 2, "the numpad digits mean the same")


## The real shape: the key is the DISPLAYED slot's, so a hidden skill takes none and a locked slot keeps its own.
func _book_with_a_hidden_and_a_locked_skill() -> void:
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Slash", "requiresTarget": true, "unlockLevel": 0},
		{"templateId": 2, "name": "Heal", "unlockLevel": 3},
		{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 80, "unlockLevel": -1},
		{"templateId": 7, "name": "Rush", "unlockLevel": 5},
	])
	state.hotbar.set_learned([1])


func test_hotbar_keys_count_the_displayed_slots_not_the_template_ids() -> void:
	_book_with_a_hidden_and_a_locked_skill()
	assert_eq(hotbar.template_for_key(KEY_1), 1)
	assert_eq(hotbar.template_for_key(KEY_2), 2, "the locked slot keeps its key")
	assert_eq(hotbar.template_for_key(KEY_3), 7, "skill 3 is hidden (grant only): it takes no key, Rush is the third slot")
	assert_eq(hotbar.template_for_key(KEY_4), 0)
	assert_eq([hotbar.key_label_for(1), hotbar.key_label_for(2), hotbar.key_label_for(7), hotbar.key_label_for(3)], ["1", "2", "3", ""])
	state.hotbar.set_learned([1, 3])   # the grant arrives: Blink appears in its place by template id
	assert_eq([hotbar.template_for_key(KEY_3), hotbar.template_for_key(KEY_4)], [3, 7])


func test_a_locked_slot_sends_nothing_and_says_when_it_opens() -> void:
	_book_with_a_hidden_and_a_locked_skill()
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	hotbar.activate_slot(2)
	hotbar.activate_slot(7, true)
	assert_eq(net.types(), [], "no cast for a skill that is not learned")
	assert_eq(flashes, ["Откроется на уровне 3", "Откроется на уровне 5"])


func test_a_hidden_skill_is_ignored_silently_and_a_learned_one_casts() -> void:
	_book_with_a_hidden_and_a_locked_skill()
	var flashes: Array = []
	state.hotbar.flash_requested.connect(func(t): flashes.append(t))
	hotbar.activate_slot(3)
	assert_eq([net.types(), flashes], [[], []], "grant only and not granted: no cast and nothing to say")
	state.hotbar.set_learned([2])
	hotbar.activate_slot(2)
	assert_eq(net.last()["payload"]["skillId"], 2)
	assert_eq(flashes, [])


func test_a_locked_ground_skill_does_not_arm_the_aim() -> void:
	state.hotbar.set_catalog([{"templateId": 3, "name": "Blink", "isGroundTargeted": true, "radius": 80, "unlockLevel": 4}])
	state.hotbar.set_learned([])
	hotbar.activate_slot(3)
	assert_false(hotbar.is_aiming())
	state.hotbar.set_learned([3])
	hotbar.activate_slot(3)
	assert_true(hotbar.is_aiming())
