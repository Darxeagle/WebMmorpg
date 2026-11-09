extends TestCase
## TargetPicker (who may be fought) and AutoAttackController (Auto-attack), driven with a FakeNet and explicit times. Times
## are client ms measured from the real clock at the start of each test, because the controller's own timestamps for events
## that carry none (a hand-driven walk) come from Clock.now_ms(). Auto-battle is the server's: AutoBattleLink's tests are
## test_auto_battle_link.

var net: FakeNet
var cmd: GameCommands
var state: GameState
var targeting: TargetingController
var ap: AutoAttackController
var t0 := 0.0
var _served := 0
var _next_swing := 0.0


func before_each() -> void:
	net = FakeNet.new()
	_build(net)
	t0 = Clock.now_ms()


## (Re)builds the controller over `the_net`.
func _build(the_net: FakeNet) -> void:
	cmd = GameCommands.new(the_net)
	state = GameState.new()
	state.begin_session(1)
	state.self_player.stop_at(Vector2(1000, 1000))
	targeting = TargetingController.new(state, cmd)
	ap = AutoAttackController.new(state, cmd, targeting)
	state.hotbar.set_catalog([
		{"templateId": 1, "name": "Attack", "class": "Combat"},
		{"templateId": 2, "name": "Bolt", "class": "Magic", "requiresTarget": true, "manaCost": 10, "cooldownMs": 3000},
		{"templateId": 3, "name": "Nova", "class": "Magic", "manaCost": 20, "cooldownMs": 5000},
		{"templateId": 4, "name": "Rain", "class": "Magic", "isGroundTargeted": true, "radius": 60, "manaCost": 5, "cooldownMs": 4000},
	])
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	_served = 0


func after_each() -> void:
	net.free()


# --- helpers --------------------------------------------------------------------------------------------------------

func _mob(id: int, pos: Vector2, kind: String = "Monster", hp: float = 10.0) -> NpcModel:
	var npc := NpcModel.from_spawn({"objectId": id, "name": "N%d" % id, "hp": hp, "maxHp": 10, "kind": kind,
			"pos": {"x": pos.x, "y": pos.y}})
	state.world.add_npc(npc)
	return npc


func _count(type: String) -> int:
	return net.types().filter(func(t): return t == type).size()


func _attack_targets() -> Array:
	return net.sent.filter(func(p): return p["type"] == "AttackStart").map(func(p): return p["payload"]["targetId"])


func _casts() -> Array:
	return net.sent.filter(func(p): return p["type"] == "CastSkillStart")


## One auto-attack swing began (what the server sends while an attack runs): the attack is acknowledged.
func _swing(at: float) -> void:
	ap.on_own_cast_started(1, at, at + 600.0, at)


## A stand-in for the server: answers what Auto-attack sent since the last call. An AttackStart gets a swing (and the swings
## keep coming, see _run).
func _serve(at: float) -> void:
	while _served < net.sent.size():
		var packet: Dictionary = net.sent[_served]
		_served += 1
		if packet["type"] == "AttackStart":
			_swing(at + 50.0)
			_next_swing = at + 1500.0


## Ticks every 200 ms from `from` to `to` (inclusive) with the stand-in server answering and, while Auto-attack's attack is
## running, swinging every 1.5 s like a real one.
func _run(from: float, to: float) -> void:
	var t := from
	while t <= to:
		ap.tick(t)
		_serve(t)
		if ap.owns_attack() and t >= _next_swing:
			_swing(t)
			_next_swing = t + 1500.0
		t += 200.0


# --- TargetPicker ---------------------------------------------------------------------------------------------------

func _pick(origin: Vector2, opts: Dictionary = {}, now: float = 0.0) -> int:
	return TargetPicker.pick(state.world, origin, now, 0.0, opts)


func test_picker_only_fights_living_monsters() -> void:
	_mob(-1, Vector2(10, 0), "Civilian")
	_mob(-2, Vector2(10, 0), "Merchant")
	_mob(-3, Vector2(10, 0), "Guard")
	_mob(-5, Vector2(10, 0), "")
	_mob(-6, Vector2(10, 0), "Monster", 0.0)
	assert_eq(_pick(Vector2.ZERO), Wire.NO_ID, "nothing here is a living monster")
	_mob(-7, Vector2(200, 0))
	assert_eq(_pick(Vector2.ZERO), -7)


func test_picker_never_picks_players_even_flagged_or_pk() -> void:
	var bob := state.world.get_or_create_player(42, "Bob")
	bob.stop_at(Vector2(5, 0))
	bob.set_flags(true, true)
	assert_eq(_pick(Vector2.ZERO), Wire.NO_ID)
	assert_eq(_pick(Vector2.ZERO, {"selected": 42, "current": 42, "attackers": [42]}), Wire.NO_ID,
			"not even when selected, current or an attacker")


func test_picker_never_picks_loot_or_resource_nodes() -> void:
	state.world.add_ground_item(GroundItemModel.from_spawn({"objectId": 9, "name": "Log", "pos": {"x": 5, "y": 0}}))
	state.world.add_resource_node(ResourceNodeModel.from_spawn({"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 5, "y": 0}}))
	assert_eq(_pick(Vector2.ZERO, {"selected": 9, "current": 5}), Wire.NO_ID)


func test_picker_takes_the_nearest_by_interpolated_position() -> void:
	_mob(-1, Vector2(100, 0))
	var runner := _mob(-2, Vector2(500, 0))
	# Its last packet said 500, but it is well on its way to the origin: at half time it stands at 250... and later at 50.
	runner.set_move(Vector2(500, 0), Vector2(0, 0), 0.0, 1000.0)
	assert_eq(_pick(Vector2.ZERO, {}, 0.0), -1, "at the start of its walk it is still far")
	assert_eq(_pick(Vector2.ZERO, {}, 900.0), -2, "at 90% it stands at x=50: nearer than the one that never moved")


func test_picker_radius_edge() -> void:
	_mob(-1, Vector2(200, 0))
	assert_eq(_pick(Vector2.ZERO, {"radius": 200.0}), -1, "exactly on the radius is in")
	assert_eq(_pick(Vector2.ZERO, {"radius": 199.0}), Wire.NO_ID)
	assert_eq(_pick(Vector2(150, 0), {"radius": 100.0}), -1, "measured from the origin it is given")
	assert_eq(_pick(Vector2(-300, 0), {"radius": 100.0}), Wire.NO_ID)


func test_picker_blacklist_expires() -> void:
	_mob(-1, Vector2(50, 0))
	_mob(-2, Vector2(90, 0))
	assert_eq(_pick(Vector2.ZERO, {"blacklist": {-1: 5000.0}}, 1000.0), -2, "off limits until 5000")
	assert_eq(_pick(Vector2.ZERO, {"blacklist": {-1: 5000.0}}, 5000.0), -1, "...and back at 5000: ids are reused on respawn")


func test_picker_sticks_to_the_current_target_while_it_stays_valid() -> void:
	_mob(-1, Vector2(150, 0))
	_mob(-2, Vector2(40, 0))
	assert_eq(_pick(Vector2.ZERO, {"current": -1}), -1, "no flip-flopping to the nearer one")
	assert_eq(_pick(Vector2.ZERO, {"current": -1, "radius": 100.0, "current_radius": 200.0}), -1,
			"a fight may stray out to current_radius")
	assert_eq(_pick(Vector2.ZERO, {"current": -1, "radius": 100.0, "current_radius": 120.0}), -2, "past it, it is let go")
	state.world.npcs[-1].set_hp(0.0)
	assert_eq(_pick(Vector2.ZERO, {"current": -1}), -2, "dead: let go")
	state.world.npcs[-1].set_hp(10.0)
	assert_eq(_pick(Vector2.ZERO, {"current": -1, "blacklist": {-1: 99.0}}, 0.0), -2, "blacklisted: let go")


func test_picker_prefers_selected_then_attackers_then_nearest() -> void:
	_mob(-1, Vector2(30, 0))
	_mob(-2, Vector2(100, 0))
	_mob(-3, Vector2(160, 0))
	assert_eq(_pick(Vector2.ZERO), -1, "nearest")
	assert_eq(_pick(Vector2.ZERO, {"attackers": [-3, -2]}), -3, "whoever hit us, most recent first")
	assert_eq(_pick(Vector2.ZERO, {"attackers": [-3], "selected": -2}), -2, "the player's own selection beats that")
	assert_eq(_pick(Vector2.ZERO, {"selected": -3, "radius": 150.0}), -1, "a selection out of range is ignored")
	assert_eq(_pick(Vector2.ZERO, {"attackers": [-9, -3]}), -3, "an attacker that is gone is skipped")
	assert_eq(_pick(Vector2.ZERO, {"selected": -1, "current": -3}), -3, "the current target outranks the selection")


# --- Auto-attack: gating ---------------------------------------------------------------------------------------------

func test_off_sends_nothing() -> void:
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	_mob(-1, Vector2(1050, 1000))
	_run(t0, t0 + 3000.0)
	assert_eq(net.types(), [])
	assert_eq(state.autopilot.text(), "")


func test_the_mouse_scheme_sends_nothing_even_with_auto_attack_stored() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	_mob(-1, Vector2(1050, 1000))
	_run(t0, t0 + 3000.0)
	assert_eq(net.types(), [])


func test_a_held_stick_sends_nothing() -> void:
	_mob(-1, Vector2(1050, 1000))
	ap.set_manual_input(true, t0)
	_run(t0, t0 + 4000.0)
	assert_eq(net.types(), [])
	assert_eq(state.autopilot.status, AutopilotState.Status.PAUSED)
	assert_eq(state.autopilot.reason, "moving")


func test_release_plus_the_debounce_sends_exactly_one_attack_start() -> void:
	_mob(-1, Vector2(1050, 1000))
	ap.set_manual_input(true, t0)
	_run(t0, t0 + 1000.0)
	ap.set_manual_input(false, t0 + 1000.0)
	ap.tick(t0 + 1100.0)
	assert_eq(net.types(), [], "inside the 250 ms debounce")
	ap.tick(t0 + 1300.0)
	assert_eq(net.types(), ["AttackStart"])
	assert_eq(net.last()["payload"], {"targetId": -1, "force": false})
	_serve(t0 + 1300.0)
	_run(t0 + 1500.0, t0 + 9000.0)
	assert_eq(_count("AttackStart"), 1, "repeated ticks never re-send")
	assert_eq(state.autopilot.status, AutopilotState.Status.FIGHTING)


func test_it_engages_through_the_shared_selection() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	assert_eq(state.targeting.target_id, -1, "the target is THE selection: no second selection state")
	assert_true(state.targeting.is_attacking(-1))
	assert_true(ap.owns_attack())
	assert_eq(ap.target_id(), -1)


func test_engage_radius_edge() -> void:
	_mob(-1, Vector2(1201, 1000))
	ap.tick(t0)
	assert_eq(net.types(), [], "201 px is out of reach for Auto-attack")
	state.world.npcs[-1].stop_at(Vector2(1200, 1000))
	ap.tick(t0 + 300.0)
	assert_eq(_count("AttackStart"), 1, "200 px is in")


func test_it_picks_the_nearest_monster_and_ignores_everything_else() -> void:
	_mob(-1, Vector2(1020, 1000), "Civilian")
	_mob(-2, Vector2(1030, 1000), "Guard")
	state.world.get_or_create_player(42, "Bob").stop_at(Vector2(1040, 1000))
	_mob(-3, Vector2(1190, 1000))
	_mob(-4, Vector2(1100, 1000))
	ap.tick(t0)
	assert_eq(_attack_targets(), [-4])


func test_it_never_attacks_a_flagged_player() -> void:
	var bob := state.world.get_or_create_player(42, "Bob")
	bob.stop_at(Vector2(1040, 1000))
	bob.set_flags(true, true)
	_run(t0, t0 + 3000.0)
	assert_eq(net.types(), [])


func test_dead_monsters_are_not_engaged() -> void:
	_mob(-1, Vector2(1050, 1000), "Monster", 0.0)
	_run(t0, t0 + 2000.0)
	assert_eq(net.types(), [])


# --- Auto-attack: the ghost-spam trap --------------------------------------------------------------------------------

func test_own_cast_interrupted_churn_never_causes_a_resend() -> void:
	_mob(-1, Vector2(1050, 1000))
	ap.tick(t0)
	_serve(t0)
	var t := t0 + 200.0
	var i := 0
	while t < t0 + 12000.0:
		# What the real server does around every swing: the replaced swing's "cancelled", the queued repeat's "cooldown",
		# each of which clears the client's attack anchor.
		if i % 3 == 0:
			ap.on_own_cast_interrupted(1, t)
			targeting.on_own_cast_stopped()
			ap.on_own_cast_interrupted(1, t)
		if i % 7 == 0:
			_swing(t)
		ap.tick(t)
		t += 200.0
		i += 1
	assert_eq(_count("AttackStart"), 1, "one engage, no ghosts")
	assert_eq(_count("AttackStop"), 0)


func test_a_refused_skill_press_resends_the_attack_once_not_in_a_loop() -> void:
	_mob(-1, Vector2(1050, 1000))
	ap.tick(t0)
	_serve(t0)
	# The player pressed a skill that was on cooldown: the server cancelled the attack and answered "cooldown".
	ap.on_own_cast_interrupted(2, t0 + 1000.0)
	targeting.on_own_cast_stopped()
	_run(t0 + 1000.0, t0 + 9000.0)
	assert_eq(_count("AttackStart"), 2, "the one re-engage, then calm")


# --- Auto-attack: kills, retargeting, selection ------------------------------------------------------------------------

func test_a_kill_is_handled_on_the_next_tick_not_inside_the_hit() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1180, 1000))
	ap.tick(t0)
	_serve(t0)
	# What CombatHit(isDead) does: hp 0, the handler's clear_target(); then the autopilot is told.
	state.world.npcs[-1].set_hp(0.0)
	targeting.clear_target()
	var sent := net.sent.size()
	ap.on_hit(1, -1, t0 + 1000.0)
	assert_eq(net.sent.size(), sent, "nothing is sent from inside the hit")
	ap.tick(t0 + 1100.0)
	assert_eq(_attack_targets(), [-1, -2], "the next monster, one tick later")


func test_a_despawned_target_is_replaced() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1180, 1000))
	ap.tick(t0)
	_serve(t0)
	state.world.remove_npc(-1)
	targeting.clear_target()   # what NpcDespawn does
	ap.tick(t0 + 400.0)
	assert_eq(_attack_targets(), [-1, -2])


func test_the_watchdog_retries_once_then_blacklists_a_silently_refused_target() -> void:
	_mob(-1, Vector2(1050, 1000))
	ap.tick(t0)
	ap.tick(t0 + 2400.0)
	assert_eq(_count("AttackStart"), 1, "still inside the acknowledgement window")
	ap.tick(t0 + 2600.0)
	assert_eq(_count("AttackStart"), 2, "one retry")
	ap.tick(t0 + 5000.0)
	assert_eq(_count("AttackStart"), 2)
	ap.tick(t0 + 5200.0)
	assert_eq(_count("AttackStart"), 2, "no third try: the target is blacklisted")
	assert_eq(_count("AttackStop"), 1, "the dead intent is cleared")
	assert_false(state.targeting.has_target())
	assert_eq(ap.target_id(), Wire.NO_ID)
	var t := t0 + 5400.0
	while t < t0 + 10000.0:
		ap.tick(t)
		t += 200.0
	assert_eq(_count("AttackStart"), 2, "no endless loop while it is blacklisted")
	ap.tick(t0 + 10400.0)
	assert_eq(_count("AttackStart"), 3, "the blacklist expired (ids are reused when a monster respawns)")


func test_the_watchdog_waits_while_the_character_is_walking_up_to_the_target() -> void:
	_mob(-1, Vector2(1190, 1000))
	ap.tick(t0)
	var me := state.self_player
	me.set_move(Vector2(1000, 1000), Vector2(1100, 1000), t0, t0 + 20000.0)   # the server's pursuit
	for i in range(1, 40):
		ap.tick(t0 + i * 200.0)
	assert_eq(_count("AttackStart"), 1, "a walking character is not a rejected attack")


func test_a_failed_send_does_not_mark_the_target_engaged() -> void:
	var silent := FakeNet.new()
	silent.accept = false   # an open socket whose sends fail, until it is set again
	_build(silent)
	_mob(-1, Vector2(1050, 1000))
	ap.tick(t0)
	assert_eq(silent.attempts, ["AttackStart"])
	assert_eq(ap.target_id(), Wire.NO_ID)
	assert_false(ap.owns_attack())
	assert_false(state.targeting.is_attacking(-1), "the anchor must not claim an attack the server never got")
	silent.accept = true
	ap.tick(t0 + 300.0)
	assert_true(ap.owns_attack())
	assert_eq(silent.attempts, ["AttackStart", "AttackStart"], "retried, and this time it counts")
	silent.free()


func test_it_does_nothing_while_the_socket_is_closed() -> void:
	var closed := NetworkClient.new()
	var quiet_state := GameState.new()
	quiet_state.begin_session(1)
	var quiet_cmd := GameCommands.new(closed)
	var quiet_targeting := TargetingController.new(quiet_state, quiet_cmd)
	var quiet := AutoAttackController.new(quiet_state, quiet_cmd, quiet_targeting)
	quiet_state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	quiet_state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	quiet_state.world.add_npc(NpcModel.from_spawn({"objectId": -1, "hp": 5, "maxHp": 5, "kind": "Monster", "pos": {"x": 100, "y": 400}}))
	quiet.tick(t0)
	assert_false(quiet_state.targeting.has_target(), "no selection churn while offline")
	closed.free()


func test_selecting_another_monster_makes_it_the_target() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1190, 1000))
	ap.tick(t0)
	_serve(t0)
	targeting.select_target(-2)   # a tap on the farther one: sends AttackStop, selects only
	ap.tick(t0 + 400.0)
	assert_eq(_attack_targets(), [-1, -2], "the player's choice beats the nearest")
	assert_eq(state.targeting.target_id, -2)


func test_a_selected_monster_out_of_reach_is_ignored() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1500, 1000))
	targeting.select_target(-2)
	ap.tick(t0)
	assert_eq(_attack_targets(), [-1])


func test_a_monster_that_hit_us_is_preferred_over_a_nearer_one() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1180, 1000))
	ap.on_hit(-2, 1, t0)
	ap.tick(t0 + 100.0)
	assert_eq(_attack_targets(), [-2], "retaliation")


func test_attackers_are_forgotten_after_a_while() -> void:
	_mob(-1, Vector2(1050, 1000))
	_mob(-2, Vector2(1180, 1000))
	ap.on_hit(-2, 1, t0)
	ap.tick(t0 + 9000.0)
	assert_eq(_attack_targets(), [-1], "the grudge has expired")


func test_the_current_target_is_kept_over_a_nearer_newcomer() -> void:
	_mob(-1, Vector2(1150, 1000))
	ap.tick(t0)
	_serve(t0)
	_mob(-2, Vector2(1020, 1000))
	_run(t0 + 200.0, t0 + 6000.0)
	assert_eq(_attack_targets(), [-1], "no flip-flopping")


# --- Auto-attack: the stick and the hands ---------------------------------------------------------------------------

func test_a_stick_walk_mid_fight_resumes_with_the_same_target_after_the_debounce() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	ap.set_manual_input(true, t0 + 1000.0)
	_run(t0 + 1000.0, t0 + 3000.0)
	assert_eq(_count("AttackStop"), 0, "the stick's own MoveDir cancels the attack: nothing to send")
	ap.set_manual_input(false, t0 + 3000.0)
	ap.tick(t0 + 3200.0)
	assert_eq(_count("AttackStart"), 1, "inside the debounce")
	ap.tick(t0 + 3300.0)
	assert_eq(_attack_targets(), [-1, -1], "the same monster again")


func test_the_target_is_dropped_when_the_stick_walk_took_it_out_of_reach() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	ap.set_manual_input(true, t0 + 1000.0)
	state.self_player.stop_at(Vector2(1500, 1000))   # walked 400 px away
	ap.set_manual_input(false, t0 + 2000.0)
	_run(t0 + 2000.0, t0 + 4000.0)
	assert_eq(_count("AttackStart"), 1, "350 px is the limit for a fight carried over")


func test_it_cancels_beyond_350_px_and_stops_an_attack_it_owns() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	state.world.npcs[-1].stop_at(Vector2(1400, 1000))   # 400 px away now
	ap.tick(t0 + 400.0)
	assert_eq(net.types().back(), "AttackStop")
	assert_false(ap.owns_attack())
	assert_true(state.targeting.has_target(), "the selection stays")
	assert_eq(_count("AttackStart"), 1, "and it does not chase")


func test_a_fight_the_player_started_is_adopted_and_never_range_cancelled() -> void:
	_mob(-1, Vector2(1100, 1000))
	targeting.set_target(-1)   # a right-click
	net.sent.clear()
	ap.tick(t0)
	assert_eq(net.types(), [], "adopted, not re-sent")
	assert_false(ap.owns_attack())
	assert_eq(ap.target_id(), -1)
	state.world.npcs[-1].stop_at(Vector2(1500, 1000))
	_swing(t0 + 100.0)
	ap.tick(t0 + 400.0)
	assert_eq(net.types(), [], "400 px away, but the player's fight is the player's")


func test_switching_the_mode_off_stops_only_an_attack_the_autopilot_started() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(net.types(), ["AttackStart", "AttackStop"], "stopped at once, not on the next tick")
	assert_eq(state.autopilot.status, AutopilotState.Status.IDLE)

	# A fight the player started is left alone.
	var other := FakeNet.new()
	_build(other)
	_mob(-1, Vector2(1100, 1000))
	targeting.set_target(-1)
	ap.tick(t0)
	other.sent.clear()
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(other.types(), [], "no AttackStop for a manual fight")
	other.free()


func test_leaving_the_joystick_scheme_stops_an_owned_attack() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	assert_eq(net.types().back(), "AttackStop")
	assert_eq(ap.mode(), ControlSettings.AutoMode.OFF)
	assert_eq(state.controls.auto_mode, ControlSettings.AutoMode.ATTACK, "the stored choice is untouched")
	net.sent.clear()
	ap.tick(t0 + 500.0)
	assert_eq(net.types(), [])
	state.controls.set_scheme(ControlSettings.SCHEME_JOYSTICK)
	ap.tick(t0 + 900.0)
	assert_eq(net.types(), ["AttackStart"], "and back on the stick it fights again")


func test_a_ground_click_walk_cancels_the_fight_and_the_autopilot_waits_for_it() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	targeting.begin_manual_move()   # a ground right-click: the server cancels the attack with the move
	ap.tick(t0 + 300.0)
	assert_eq(_count("AttackStart"), 1, "the walk is under way (or about to be): hands off")
	assert_eq(state.autopilot.reason, "moving")
	ap.tick(t0 + 1500.0)
	assert_eq(_count("AttackStart"), 2, "the walk is over: the fight resumes")


func test_an_interaction_approach_pauses_it_until_the_character_stops() -> void:
	_mob(-1, Vector2(1100, 1000))
	var me := state.self_player
	targeting.set_interact(TargetingState.INTERACT_NPC, -9)
	me.set_move(Vector2(1000, 1000), Vector2(1000, 1500), t0, t0 + 5000.0)
	_run(t0, t0 + 2000.0)
	assert_eq(net.types(), [], "walking to a shopkeeper is not interrupted")
	assert_eq(state.autopilot.status, AutopilotState.Status.PAUSED)
	me.stop_at(Vector2(1000, 1500))
	state.world.npcs[-1].stop_at(Vector2(1000, 1600))
	ap.tick(t0 + 2200.0)
	assert_eq(_count("AttackStart"), 1, "arrived: the open dialogue does not matter, it fights")


func test_tapping_something_to_interact_with_holds_the_autopilot_back_until_the_walk_starts() -> void:
	_mob(-1, Vector2(1100, 1000))
	targeting.set_interact(TargetingState.INTERACT_ITEM, 9)   # the tap: the MoveStart is a round trip away
	ap.tick(t0 + 300.0)
	ap.tick(t0 + 700.0)
	assert_eq(net.types(), [], "an AttackStart now would cancel the pickup the player just asked for")
	ap.tick(t0 + 2600.0)
	assert_eq(_count("AttackStart"), 1, "the hold is short: standing next to the loot, the fight goes on")


func test_a_gather_channel_pauses_it() -> void:
	_mob(-1, Vector2(1100, 1000))
	var now_server := t0 + Clock.offset_ms
	state.self_player.set_channel(now_server, now_server + 3000.0)
	_run(t0, t0 + 2800.0)
	assert_eq(net.types(), [])
	assert_eq(state.autopilot.reason, "gathering")
	ap.tick(t0 + 3400.0)
	assert_eq(_count("AttackStart"), 1)


func test_a_gather_that_a_walk_cancelled_does_not_keep_it_paused() -> void:
	_mob(-1, Vector2(1100, 1000))
	var now_server := t0 + Clock.offset_ms
	state.self_player.set_channel(now_server, now_server + 20000.0)   # its end time lingers on the model
	targeting.begin_manual_move()
	ap.tick(t0 + 1500.0)
	assert_eq(_count("AttackStart"), 1)


func test_a_hand_cast_pauses_it_and_the_attack_comes_back_after_the_cast() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	# The player presses a 1.5 s skill: the server drops the attack, the cast runs t0+1000 .. t0+2500.
	ap.on_own_cast_started(2, t0 + 1000.0, t0 + 2500.0, t0 + 1000.0)
	_run(t0 + 1000.0, t0 + 2600.0)
	assert_eq(_count("AttackStart"), 1, "not while casting (and 150 ms after)")
	assert_eq(state.autopilot.reason, "casting")
	_run(t0 + 2800.0, t0 + 9000.0)
	assert_eq(_count("AttackStart"), 2, "re-engaged once, after cast_end + margin")


func test_an_instant_hand_cast_also_gets_the_attack_back() -> void:
	# BUGS.md:2396 - any skill ends the server-side auto-attack for good; the client works around it.
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	ap.on_own_cast_started(2, t0 + 1000.0, t0 + 1000.0, t0 + 1000.0)
	_run(t0 + 1000.0, t0 + 6000.0)
	assert_eq(_count("AttackStart"), 2)


func test_a_manual_attack_on_a_player_is_respected() -> void:
	var bob := state.world.get_or_create_player(42, "Bob")
	bob.stop_at(Vector2(1300, 1000))
	_mob(-1, Vector2(1100, 1000))
	targeting.set_target(42, true)   # PvP by hand
	net.sent.clear()
	_swing(t0)
	_run(t0, t0 + 3000.0)
	assert_eq(net.types(), [], "it never takes over a fight with a player")
	assert_eq(state.autopilot.reason, "manual attack")
	# A stale anchor (the server never swung) stops mattering after a while.
	_run(t0 + 8000.0, t0 + 9000.0)
	assert_true(_count("AttackStart") >= 1)




# --- Auto-battle is not its business ---------------------------------------------------------------------------------

func test_switching_to_auto_battle_ends_an_owned_fight_and_it_goes_quiet() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	assert_eq(net.types(), ["AttackStart", "AttackStop"], "stopped at once, before anything about Auto-battle goes out")
	assert_eq(ap.mode(), ControlSettings.AutoMode.OFF, "Auto-battle runs on the server: nothing to do here")
	net.sent.clear()
	_run(t0 + 500.0, t0 + 6000.0)
	assert_eq(net.types(), [], "with monsters in reach and the stick idle, it still sends nothing")
	assert_eq(state.autopilot.text(), "", "and says nothing: the badge belongs to Auto-battle's link now")


func test_auto_battle_in_the_mouse_scheme_is_not_its_business_either() -> void:
	state.controls.set_scheme(ControlSettings.SCHEME_MOUSE)
	state.controls.set_auto_mode(ControlSettings.AutoMode.BATTLE)
	_mob(-1, Vector2(1100, 1000))
	_run(t0, t0 + 3000.0)
	assert_eq(net.types(), [])
	assert_eq(ap.mode(), ControlSettings.AutoMode.OFF)


func test_it_clears_only_its_own_status() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	assert_eq(state.autopilot.mode, ControlSettings.AutoMode.ATTACK)
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "", "its own status goes with it")
	# Auto-battle's word survives Auto-attack going quiet.
	state.controls.set_auto_mode(ControlSettings.AutoMode.ATTACK)
	state.autopilot.set_status(ControlSettings.AutoMode.BATTLE, AutopilotState.Status.STOPPED, "died")
	state.controls.set_auto_mode(ControlSettings.AutoMode.OFF)
	assert_eq(state.autopilot.text(), "Auto-battle stopped: died")


# --- the events that need no hook of their own ------------------------------------------------------------------------
# (What the old session-event hooks - died / map changed / connection lost - were deleted for: the paths below already
# cover Auto-attack.)

func test_a_map_change_drops_the_fight_through_the_selection_and_engages_afresh() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	assert_true(ap.owns_attack())
	# What MapChanged does: the selection is cleared (the handler's AttackStop), the character stands somewhere else, and the
	# server's own despawn / spawn packets replace the old map's monsters with the new one's.
	targeting.clear_target()
	state.world.remove_npc(-1)
	state.self_player.stop_at(Vector2(5000, 5000))
	_mob(-2, Vector2(5050, 5000))
	ap.tick(t0 + 400.0)
	assert_eq(_attack_targets(), [-1, -2], "the new map's monster, one tick later")
	assert_eq(_count("AttackStop"), 1, "the only AttackStop is the handler's own clear_target")
	assert_eq(ap.target_id(), -2)


func test_dying_and_respawning_far_away_ends_the_fight_by_range() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	ap.on_hit(-1, 1, t0 + 500.0)   # the blow that kills us: all the client hears is a hit on itself
	state.self_player.stop_at(Vector2(3000, 3000))   # the free respawn
	ap.tick(t0 + 1000.0)
	assert_eq(net.types().back(), "AttackStop", "the server's attack survives a respawn: it is stopped, not left to chase")
	assert_false(ap.owns_attack())
	assert_eq(ap.target_id(), Wire.NO_ID)
	_mob(-2, Vector2(3100, 3000))
	ap.tick(t0 + 1300.0)
	assert_eq(_attack_targets(), [-1, -2], "and it fights again around the respawn point")


func test_a_closed_socket_stops_it_quietly_and_the_next_world_entry_wipes_it() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	_serve(t0)
	assert_true(ap.owns_attack())
	net.open = false
	net.sent.clear()
	var tried := net.attempts.size()
	_run(t0 + 500.0, t0 + 20000.0)
	assert_eq(net.attempts.size(), tried, "nothing is even tried while the socket is down")
	net.open = true
	state.begin_session(2)   # the reconnect enters the world again
	assert_eq(ap.target_id(), Wire.NO_ID, "the fight is gone")
	assert_false(ap.owns_attack())
	assert_eq(state.autopilot.text(), "", "and so is the badge")
	state.self_player.stop_at(Vector2(1000, 1000))
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0 + 21000.0)
	assert_eq(_attack_targets(), [-1], "a fresh engage, not held back by the old throttle")


func test_a_new_session_clears_the_fight_and_the_memory() -> void:
	_mob(-1, Vector2(1100, 1000))
	ap.tick(t0)
	state.begin_session(2)
	assert_eq(ap.target_id(), Wire.NO_ID)
	assert_false(ap.owns_attack())


# --- never casts -----------------------------------------------------------------------------------------------------

func test_auto_attack_never_casts_even_marked_skills() -> void:
	state.controls.set_auto_skill(2, true)
	_mob(-1, Vector2(1100, 1000))
	_run(t0, t0 + 8000.0)
	assert_eq(_casts().size(), 0)
	assert_eq(_count("AttackStart"), 1)

