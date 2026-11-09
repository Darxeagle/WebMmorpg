extends TestCase
## ActorAnimator: the pure state machine that picks an animated actor's cell. Driven by hand: every time is in the input
## (server-clock ms) or the delta, so nothing here depends on a clock. Sets come from ProcSpriteSet (columns idle 0, step_a 1,
## step_b 2, windup 3, strike 4, hit 5; rows S SE E NE N, the other three mirrored).

const IDLE := 0
const STEP_A := 1
const STEP_B := 2
const WINDUP := 3
const STRIKE := 4
const HIT := 5
const T0 := 100000.0
const NO_BOB := {"idle_bob_px": 0.0, "idle_bob_hz": 0.7, "walk_bob_px": 0.0}

var def: SpriteSetDef
var anim: ActorAnimator
var input: ActorAnimator.AnimInput


func before_each() -> void:
	def = ProcSpriteSet.build({"motion": NO_BOB})["def"]
	anim = ActorAnimator.new()
	input = ActorAnimator.AnimInput.new()
	input.now_ms = T0


## A set with `clips` instead of the defaults (poses may be extended).
func _make_set(clips: Dictionary, poses: Array = ProcSpriteSet.DEFAULT_POSES, motion: Dictionary = NO_BOB) -> SpriteSetDef:
	return ProcSpriteSet.build({"clips": clips, "poses": poses, "motion": motion})["def"]


func _clip(frames: Array, fps: float, looped: bool, extra: Dictionary = {}) -> Dictionary:
	var c := {"frames": frames, "fps": fps, "loop": looped}
	c.merge(extra)
	return c


## idle + walk + attack + hit + gather (gather needs no extra pose: it uses the step poses).
func _full_set(motion: Dictionary = NO_BOB) -> SpriteSetDef:
	return _make_set({
		"idle": _clip(["idle"], 1, true),
		"walk": _clip(["step_a", "idle", "step_b", "idle"], 8, true, {"ref_speed": 55}),
		"run": _clip(["step_b", "step_a"], 12, true, {"ref_speed": 140}),
		"attack": _clip(["windup", "strike"], 10, false, {"strike": 1}),
		"hit": _clip(["hit"], 6, false),
		"gather": _clip(["step_a", "step_b"], 4, true),
	}, ProcSpriteSet.DEFAULT_POSES, motion)


func _step(d: SpriteSetDef, delta: float = 0.0) -> bool:
	return anim.update(d, input, delta)


func _advance(ms: float) -> void:
	input.now_ms += ms


func _walk(speed: float = 55.0) -> void:
	input.is_moving = true
	input.move_dest = Vector2(1000, 0)
	input.move_final_dest = Vector2(1000, 0)
	input.move_arrival_ms = input.now_ms + 600000.0
	input.speed_px_s = speed


func _cast(progress: float, end_in_ms: float) -> void:
	input.cast_progress = progress
	input.cast_end_ms = input.now_ms + end_in_ms


# --- idle ---------------------------------------------------------------------------------------------------------------

func test_a_standing_actor_idles_facing_the_viewer() -> void:
	assert_true(_step(def), "the first update is a change (no clip before)")
	assert_eq(anim.state, ActorAnimator.State.IDLE)
	assert_eq(anim.clip, &"idle")
	assert_eq([anim.frame, anim.sheet, anim.column, anim.row, anim.sector, anim.mirrored], [0, 0, IDLE, 0, 0, false], "no heading: S, the first row")
	assert_eq(anim.bob_px, 0.0, "this set has no motion")
	assert_false(_step(def, 0.016), "nothing changed")
	assert_false(_step(def, 0.016))


func test_the_facing_comes_from_the_heading_against_the_camera() -> void:
	input.heading = Vector2(1, 0)
	_step(def)
	assert_eq([anim.sector, anim.row, anim.mirrored], [2, 2, false], "east is the east row")
	input.heading = Vector2(-1, 0)
	assert_true(_step(def), "turning is a change")
	assert_eq([anim.sector, anim.row, anim.mirrored], [6, 2, true], "west is the east row flipped")
	input.heading = Vector2(0, -1)
	_step(def)
	assert_eq([anim.sector, anim.row, anim.mirrored], [4, 4, false], "away from the viewer: the north row")
	input.heading = Vector2.ZERO
	_step(def)
	assert_eq(anim.sector, 4, "a zero heading keeps the facing")
	input.heading = Vector2(1, 0)
	input.cam_right = Vector2(0, -1)   # a camera turned 90 degrees: east now points at the viewer
	_step(def)
	assert_eq(anim.sector, 0)


func test_the_facing_has_hysteresis() -> void:
	input.heading = Vector2(sin(deg_to_rad(10.0)), cos(deg_to_rad(10.0)))
	_step(def)
	assert_eq(anim.sector, 0)
	var flips := 0
	for deg in [24.0, 21.0, 25.0, 22.0, 26.0]:
		input.heading = Vector2(sin(deg_to_rad(deg)), cos(deg_to_rad(deg)))
		flips += 1 if _step(def) else 0
	assert_eq(flips, 0, "wobbling around the S/SE boundary does not flicker")
	assert_eq(anim.sector, 0)


# --- a one-row set (frames + mirror) -------------------------------------------------------------------------------------

func _one_row_set() -> SpriteSetDef:
	return ProcSpriteSet.build({"stored": ["E"], "motion": NO_BOB})["def"]


## A heading `deg` degrees off the vertical screen axis, to the right (positive) or left (negative); down = toward the viewer.
func _off_vertical(deg: float, up: bool = false) -> Vector2:
	return Vector2(sin(deg_to_rad(deg)), -cos(deg_to_rad(deg)) if up else cos(deg_to_rad(deg)))


func test_a_one_row_set_is_flipped_by_the_horizontal_heading_not_the_sector_table() -> void:
	var one := _one_row_set()
	assert_true(one.is_one_row())
	assert_false(def.is_one_row(), "the 5-row proc set is not one")
	assert_true(_step(one), "the first update is a change")
	assert_eq([anim.row, anim.sector, anim.mirrored], [0, -1, false], "no heading: the drawn (right-facing) row, no sector")
	input.heading = Vector2(1, 0)
	_step(one)
	assert_eq([anim.row, anim.mirrored], [0, false], "screen right")
	input.heading = Vector2(-1, 0)
	assert_true(_step(one), "turning left is a change")
	assert_eq([anim.row, anim.sector, anim.mirrored], [0, -1, true], "screen left: the same row flipped")
	input.heading = Vector2(-1, -1)
	_step(one)
	assert_true(anim.mirrored, "up-left is left")
	input.heading = Vector2(1, 1)
	_step(one)
	assert_false(anim.mirrored, "down-right is right (the 8-sector table would say SE, not E)")


func test_a_one_row_set_keeps_its_facing_within_one_degree_of_straight_up_or_down() -> void:
	var one := _one_row_set()
	input.heading = Vector2(-1, 0)
	_step(one)
	assert_true(anim.mirrored)
	input.heading = Vector2(0, 1)
	assert_false(_step(one), "straight down keeps the previous facing")
	assert_true(anim.mirrored)
	input.heading = Vector2(0, -1)
	assert_false(_step(one), "straight up keeps it too")
	input.heading = _off_vertical(0.5)
	assert_false(_step(one), "0.5 degree to the right still keeps it")
	assert_true(anim.mirrored)
	input.heading = _off_vertical(1.5)
	assert_true(_step(one), "1.5 degrees to the right switches")
	assert_false(anim.mirrored)
	input.heading = _off_vertical(-0.5, true)
	_step(one)
	assert_false(anim.mirrored, "0.5 degree to the left of straight up keeps right")
	input.heading = _off_vertical(-1.5, true)
	_step(one)
	assert_true(anim.mirrored, "1.5 degrees to the left of straight up switches")
	input.heading = Vector2.ZERO
	assert_false(_step(one), "no heading keeps the facing")
	assert_true(anim.mirrored)


func test_a_multi_row_set_still_follows_the_sector_table() -> void:
	input.heading = _off_vertical(-1.5)
	_step(def)
	assert_eq([anim.sector, anim.row, anim.mirrored], [0, 0, false], "1.5 degrees off straight down is still S")
	input.heading = Vector2(-1, 0)
	_step(def)
	assert_eq([anim.sector, anim.mirrored], [6, true])


func test_a_one_row_set_keeps_the_clips_and_reset_forgets_the_mirror() -> void:
	var one := _one_row_set()
	input.heading = Vector2(-1, 0)
	_walk()
	_step(one, 0.1)
	assert_eq([anim.clip, anim.row, anim.mirrored], [&"walk", 0, true])
	anim.reset()
	assert_false(anim.mirrored)


# --- priority -----------------------------------------------------------------------------------------------------------

func test_the_priority_is_cast_then_gather_then_hit_then_walk_then_idle() -> void:
	var d := _full_set()
	_walk()
	input.channel_progress = 0.5
	input.last_hit_ms = input.now_ms - 20.0
	_cast(0.4, 300.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.CAST)
	assert_eq(anim.clip, &"attack")
	input.cast_progress = -1.0
	input.cast_end_ms = -1.0   # interrupted
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.GATHER, "a channel beats a flinch and a walk")
	assert_eq(anim.clip, &"gather")
	input.channel_progress = -1.0
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.HIT, "a fresh hit beats walking")
	assert_eq(anim.clip, &"hit")
	_advance(400.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.LOCOMOTION)
	assert_eq(anim.clip, &"walk")
	input.is_moving = false
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.IDLE)
	assert_eq(anim.clip, &"idle")


func test_a_missing_clip_skips_its_state() -> void:
	var minimal := _make_set({"idle": _clip(["idle"], 1, true)})   # only the required clip
	_walk()
	input.channel_progress = 0.5
	input.last_hit_ms = input.now_ms - 20.0
	_cast(0.4, 300.0)
	_step(minimal)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "no attack, gather, hit or walk clip: everything falls through to idle")
	assert_eq(anim.clip, &"idle")
	# Only some missing: the default test set has no gather clip, so a channel is skipped for the next state.
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.CAST, "the cast is there")
	input.cast_progress = -1.0
	input.cast_end_ms = -1.0
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.HIT, "no gather clip: the channel is skipped, the flinch plays")


func test_a_cast_whose_clip_the_set_does_not_have_is_skipped() -> void:
	var d: SpriteSetDef = ProcSpriteSet.build({"motion": NO_BOB, "skills": {"default": "attack", "class": {"Magic": "cast"}, "skill": {}}})["def"]
	input.cast_class = "Magic"
	_cast(0.5, 400.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "Magic maps to a cast clip this set lacks")
	input.cast_class = "Combat"
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.CAST, "an unmapped class plays the default clip")
	assert_eq(anim.clip, &"attack")


# --- attacking ----------------------------------------------------------------------------------------------------------

func _attack_set() -> SpriteSetDef:
	var poses := ["idle", "w0", "w1", "w2", "strike", "follow"]
	return _make_set({
		"idle": _clip(["idle"], 1, true),
		"attack": _clip(["w0", "w1", "w2", "strike", "follow"], 10, false, {"strike": 3}),
	}, poses)


func test_the_windup_frames_are_spread_over_the_cast_timer() -> void:
	var d := _attack_set()
	var got: Array = []
	for progress in [0.0, 0.2, 0.34, 0.6, 0.67, 0.99]:
		_cast(progress, 400.0)
		_step(d)
		got.append(anim.frame)
	assert_eq(got, [0, 0, 1, 1, 2, 2], "three wind-up frames before the strike frame, each a third of the timer")
	assert_eq(anim.clip, &"attack")
	assert_eq(anim.state, ActorAnimator.State.CAST)


func test_the_pilot_attack_holds_the_windup_pose_while_the_timer_runs() -> void:
	for progress in [0.0, 0.5, 0.999]:
		_cast(progress, 400.0)
		_step(def)
		assert_eq([anim.clip, anim.frame, anim.column], [&"attack", 0, WINDUP], "windup at progress %s" % progress)


func test_the_strike_frame_is_on_cast_end_and_the_rest_plays_after_it() -> void:
	var d := _attack_set()
	_cast(0.99, 4.0)
	_step(d)
	assert_eq(anim.frame, 2, "still winding up")
	input.cast_progress = -1.0   # the timer ran out: SwingMath says so exactly at castEnd
	_advance(4.0)
	_step(d)
	assert_eq([anim.clip, anim.frame, anim.state], [&"attack", 3, ActorAnimator.State.CAST], "the strike frame at castEnd")
	_advance(60.0)
	_step(d)
	assert_eq(anim.frame, 3, "10 fps: still the strike frame 60 ms later")
	_advance(60.0)
	_step(d)
	assert_eq(anim.frame, 4, "then the follow-through at its own fps")
	_advance(100.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.CAST, "220 ms after castEnd: held to the end of the clip (the strike is held at least 250 ms)")
	assert_eq(anim.frame, 4)
	_advance(100.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "320 ms: then idle")


func test_the_pilot_strike_is_held_a_quarter_second_then_idle() -> void:
	_cast(0.5, 0.0)
	input.cast_progress = -1.0   # ended just now
	_step(def)
	assert_eq([anim.frame, anim.column], [1, STRIKE], "the strike pose at castEnd")
	_advance(240.0)
	_step(def)
	assert_eq(anim.column, STRIKE, "a 10 fps clip with one strike frame is still held at 240 ms")
	_advance(20.0)
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE)


func test_a_cast_that_arrives_late_joins_the_windup_where_it_is() -> void:
	var d := _attack_set()
	_cast(0.7, 120.0)   # the first time we see it, it is already 70% through
	_step(d)
	assert_eq([anim.state, anim.frame], [ActorAnimator.State.CAST, 2], "no catching up from frame 0")


func test_an_instant_cast_is_just_the_release() -> void:
	input.cast_progress = -1.0   # castEnd == castStart: SwingMath gives no progress
	input.cast_end_ms = input.now_ms - 10.0
	_step(def)
	assert_eq([anim.state, anim.column], [ActorAnimator.State.CAST, STRIKE])


func test_an_interrupted_cast_stops_at_once() -> void:
	_cast(0.5, 400.0)
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.CAST)
	input.cast_progress = -1.0
	input.cast_end_ms = -1.0   # CastInterrupted clears the model's cast
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "no strike for a swing that never landed")


func test_an_old_cast_does_not_replay() -> void:
	input.cast_progress = -1.0
	input.cast_end_ms = input.now_ms - 30000.0
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "cast_end stays on the model until the next cast")


func test_the_clip_is_chosen_per_skill_with_the_sets_mapping() -> void:
	var d: SpriteSetDef = ProcSpriteSet.build({"motion": NO_BOB, "poses": ["idle", "step_a", "windup", "strike", "hit"], "clips": {
			"idle": _clip(["idle"], 1, true),
			"attack": _clip(["windup", "strike"], 10, false, {"strike": 1}),
			"cast": _clip(["step_a", "strike"], 10, false, {"strike": 1})},
			"skills": {"default": "attack", "class": {"Magic": "cast"}, "skill": {"auto_attack_melee": "attack"}}})["def"]
	input.cast_class = "Magic"
	_cast(0.3, 500.0)
	_step(d)
	assert_eq(anim.clip, &"cast")
	input.cast_skill_id = "auto_attack_melee"
	_step(d)
	assert_eq(anim.clip, &"attack", "the skill id beats its class")


# --- hit ------------------------------------------------------------------------------------------------------------------

func test_a_hit_flinches_briefly() -> void:
	input.last_hit_ms = input.now_ms - 10.0
	_step(def)
	assert_eq([anim.state, anim.clip, anim.column], [ActorAnimator.State.HIT, &"hit", HIT])
	_advance(200.0)
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.HIT, "a 1-frame clip is shown for 250 ms")
	_advance(100.0)
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE)


func test_flinches_are_at_least_700_ms_apart() -> void:
	input.last_hit_ms = input.now_ms
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.HIT)
	_advance(300.0)
	input.last_hit_ms = input.now_ms   # hit again just after the flinch ended
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "300 ms after the last flinch started: ignored")
	_advance(300.0)
	input.last_hit_ms = input.now_ms   # 600 ms
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "600 ms: still ignored")
	_advance(150.0)
	input.last_hit_ms = input.now_ms   # 750 ms
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.HIT, "700 ms or more: the next flinch")


func test_a_cast_beats_a_hit_and_the_hit_is_not_replayed_afterwards() -> void:
	_cast(0.5, 400.0)
	input.last_hit_ms = input.now_ms - 5.0
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.CAST, "the hit lands while winding up: not shown")
	input.cast_progress = -1.0
	input.cast_end_ms = -1.0
	_advance(600.0)
	_step(def)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "and not flinched at 600 ms later either")


# --- gather ---------------------------------------------------------------------------------------------------------------

func test_a_channel_loops_the_gather_clip_at_its_fps() -> void:
	var d := _full_set()
	input.channel_progress = 0.3
	_step(d)
	assert_eq([anim.state, anim.clip, anim.column], [ActorAnimator.State.GATHER, &"gather", STEP_A])
	_step(d, 0.25)
	assert_eq(anim.column, STEP_B, "4 fps: the second frame after a quarter second")
	_step(d, 0.25)
	assert_eq(anim.column, STEP_A, "and round again")


# --- walking --------------------------------------------------------------------------------------------------------------

func test_walking_while_the_path_has_legs_left_never_flashes_idle() -> void:
	assert_true(ActorAnimator.is_walking(true, Vector2(100, 0), Vector2(500, 0), 5000.0, 6000.0), "past a corner's arrival, the next leg is on its way")
	assert_false(ActorAnimator.is_walking(true, Vector2(500, 0), Vector2(500, 0), 5000.0, 4999.0 + 1.0), "the final leg arrived: stop now, not at MoveStop")
	assert_true(ActorAnimator.is_walking(true, Vector2(500, 0), Vector2(500, 0), 5000.0, 4999.0), "before the final arrival: walking")
	assert_false(ActorAnimator.is_walking(false, Vector2(100, 0), Vector2(500, 0), 5000.0, 1.0), "MoveStop: standing")
	# Through the animator.
	var d := _full_set()
	input.is_moving = true
	input.move_dest = Vector2(100, 0)
	input.move_final_dest = Vector2(500, 0)
	input.move_arrival_ms = T0 + 500.0
	input.speed_px_s = 55.0
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.LOCOMOTION)
	_advance(800.0)   # the corner leg is over, the next MoveStart has not arrived
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.LOCOMOTION, "no idle between legs")
	input.move_dest = Vector2(500, 0)
	input.move_arrival_ms = T0 + 2000.0
	_advance(100.0)
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.LOCOMOTION)
	_advance(1200.0)   # past the final leg's arrival
	_step(d)
	assert_eq(anim.state, ActorAnimator.State.IDLE, "the final leg ends the walk at its predicted arrival")


func test_the_cycle_rate_follows_the_speed_within_bounds() -> void:
	assert_almost(ActorAnimator.cycle_rate(55.0, 55.0), 1.0)
	assert_almost(ActorAnimator.cycle_rate(110.0, 55.0), 2.0)
	assert_almost(ActorAnimator.cycle_rate(1000.0, 55.0), 2.0, 1e-6, "clamped at 2")
	assert_almost(ActorAnimator.cycle_rate(27.5, 55.0), 0.5)
	assert_almost(ActorAnimator.cycle_rate(1.0, 55.0), 0.5, 1e-6, "clamped at 0.5")
	assert_almost(ActorAnimator.cycle_rate(0.0, 55.0), 0.5)
	assert_almost(ActorAnimator.cycle_rate(300.0, 0.0), 1.0, 1e-6, "a clip without ref_speed never scales")


func test_the_walk_cycle_runs_at_the_scaled_rate() -> void:
	var d := _full_set()
	_walk(55.0)
	_step(d)
	assert_eq([anim.clip, anim.column], [&"walk", STEP_A], "the cycle starts on its first frame")
	var seen: Array = []
	for i in 4:
		_step(d, 0.125)   # 8 fps at rate 1: one frame per step
		seen.append(anim.column)
	assert_eq(seen, [IDLE, STEP_B, IDLE, STEP_A], "step_a, idle, step_b, idle, round again")
	# Twice the speed: two frames per step.
	anim.reset()
	_walk(88.0)   # a rate of 1.6; just under the run threshold
	_step(d)
	_step(d, 0.125)
	assert_eq(anim.frame, 1, "1.6 x 8 fps x 0.125 s = 1.6 frames in")
	# Half speed.
	anim.reset()
	_walk(5.0)
	_step(d)
	_step(d, 0.25)
	assert_eq(anim.frame, 1, "rate 0.5: 8 x 0.5 x 0.25 = 1 frame")


func test_a_fast_leg_runs_when_the_set_has_a_run_clip() -> void:
	var d := _full_set()
	_walk(80.0)
	_step(d)
	assert_eq(anim.clip, &"walk", "80 px/s is under 1.6 x the walk's 55")
	_walk(120.0)
	_step(d)
	assert_eq(anim.clip, &"run")
	var no_run: SpriteSetDef = ProcSpriteSet.build({"motion": NO_BOB})["def"]
	anim.reset()
	_walk(300.0)
	_step(no_run)
	assert_eq(anim.clip, &"walk", "no run clip: the walk plays, faster (capped)")


func test_the_clip_clock_restarts_on_a_new_clip_and_is_kept_within_one() -> void:
	var d := _full_set()
	_walk(55.0)
	_step(d)
	_step(d, 0.25)
	assert_eq(anim.frame, 2)
	_step(d, 0.0)
	assert_eq(anim.frame, 2, "no time, no progress")
	input.is_moving = false
	_step(d)
	assert_eq(anim.clip, &"idle")
	_walk(55.0)
	_step(d)
	assert_eq(anim.frame, 0, "a new walk starts at its first step")


# --- idle phase and bob ---------------------------------------------------------------------------------------------------

func test_idle_phases_differ_by_actor_id_and_never_change() -> void:
	var seen := {}
	for id in range(-8, 9):
		var o := ActorAnimator.idle_phase_offset(id)
		assert_true(o >= 0.0 and o < 1.0, "in [0, 1): %s" % o)
		assert_eq(ActorAnimator.idle_phase_offset(id), o, "repeatable")
		seen[snappedf(o, 0.001)] = true
	assert_eq(seen.size(), 17, "17 ids, 17 different offsets: a crowd does not breathe in unison")
	assert_eq(ActorAnimator.idle_phase_offset(0), 0.0)


func test_two_idling_actors_bob_out_of_step() -> void:
	var bobbing := _make_set({"idle": _clip(["idle"], 1, true)}, ProcSpriteSet.DEFAULT_POSES, {"idle_bob_px": 2.0, "idle_bob_hz": 1.0, "walk_bob_px": 0.0})
	var a := ActorAnimator.new()
	var b := ActorAnimator.new()
	var in_a := ActorAnimator.AnimInput.new()
	var in_b := ActorAnimator.AnimInput.new()
	in_a.actor_id = 3
	in_b.actor_id = 4
	var differ := 0
	var values := {}
	for step in 40:
		a.update(bobbing, in_a, 0.05)
		b.update(bobbing, in_b, 0.05)
		differ += 1 if a.bob_px != b.bob_px else 0
		values[a.bob_px] = true
		assert_true(a.bob_px >= 0.0 and a.bob_px <= 2.0)
	assert_true(differ > 10, "different phases give different heights (%d of 40 steps)" % differ)
	assert_true(values.size() >= 4, "and it really bobs: %s" % [values.keys()])


func test_the_walk_bob_is_locked_to_the_cycle_two_hops_per_cycle() -> void:
	var d := _full_set({"idle_bob_px": 0.0, "idle_bob_hz": 0.7, "walk_bob_px": 4.0})
	_walk(55.0)
	_step(d)
	assert_eq(anim.bob_px, 0.0, "the cycle starts on a step: the lowest point")
	var bobs: Array = []
	for i in 4:
		_step(d, 0.0625)   # half a frame per step: 8 fps, rate 1
		bobs.append(anim.bob_px)
	# Cycle = 4 frames (0.5 s); two hops: the peak half-way through each step (every 2 frames), the floor on each step's frame.
	assert_eq(bobs, [2.0, 4.0, 2.0, 0.0], "up, peak between steps, down, floor on step_b")
	assert_eq(ActorAnimator.bob_at(4.0, 0.0), 0.0)
	assert_eq(ActorAnimator.bob_at(4.0, 0.5), 4.0)
	assert_eq(ActorAnimator.bob_at(3.0, 0.25), 1.5, "snapped to half pixels")
	assert_eq(ActorAnimator.bob_at(1.0, 0.1), 0.0, "0.095 px snaps to 0")


func test_the_walk_rocks_once_per_cycle_and_only_while_walking() -> void:
	var d := _full_set({"idle_bob_px": 0.0, "idle_bob_hz": 0.7, "walk_bob_px": 0.0, "walk_sway_deg": 6.0})
	var amplitude := deg_to_rad(6.0)
	_walk(55.0)
	_step(d)
	assert_eq(anim.sway_rad, 0.0, "the cycle starts upright")
	var swings: Array = []
	for i in 8:
		_step(d, 0.0625)   # 8 fps, rate 1: the 4-frame cycle is 0.5 s = 8 of these steps
		swings.append(anim.sway_rad)
	assert_almost(float(swings[1]), amplitude, 0.003, "a quarter of the way: the full lean one way")
	assert_almost(float(swings[5]), -amplitude, 0.003, "three quarters: the full lean the other way")
	assert_almost(float(swings[3]), 0.0, 0.003, "half-way: upright again")
	assert_almost(ActorAnimator.sway_at(0.1, 0.25), 0.1, 0.002)
	assert_eq(ActorAnimator.sway_at(0.1, 0.0), 0.0)
	_cast(0.5, 400.0)
	_step(d, 0.07)
	assert_eq(anim.sway_rad, 0.0, "no rock while casting")


func test_there_is_no_bob_while_attacking_flinching_or_gathering() -> void:
	var d := _full_set({"idle_bob_px": 2.0, "idle_bob_hz": 1.0, "walk_bob_px": 4.0})
	input.actor_id = 1
	for t in 6:
		_step(d, 0.07)
	_cast(0.5, 400.0)
	_step(d, 0.07)
	assert_eq(anim.bob_px, 0.0, "casting")
	input.cast_progress = -1.0
	input.cast_end_ms = -1.0
	input.channel_progress = 0.5
	_step(d, 0.07)
	assert_eq(anim.bob_px, 0.0, "gathering")


# --- determinism ----------------------------------------------------------------------------------------------------------

func test_the_same_inputs_give_the_same_cells() -> void:
	var d := _full_set({"idle_bob_px": 1.0, "idle_bob_hz": 0.7, "walk_bob_px": 3.0})
	var one := ActorAnimator.new()
	var two := ActorAnimator.new()
	var in_one := ActorAnimator.AnimInput.new()
	var in_two := ActorAnimator.AnimInput.new()
	var log_one: Array = []
	var log_two: Array = []
	for step in 120:
		for pair in [[one, in_one, log_one], [two, in_two, log_two]]:
			var inp: ActorAnimator.AnimInput = pair[1]
			inp.actor_id = 7
			inp.now_ms = T0 + step * 33.0
			inp.heading = Vector2(cos(step * 0.1), sin(step * 0.1))
			inp.is_moving = step % 50 < 30
			inp.move_dest = Vector2(900, 0)
			inp.move_final_dest = Vector2(900, 0)
			inp.move_arrival_ms = T0 + 90000.0
			inp.speed_px_s = 40.0 + step
			inp.cast_progress = 0.3 if step % 37 < 8 else -1.0
			inp.cast_end_ms = inp.now_ms + 100.0 if inp.cast_progress >= 0.0 else -1.0
			inp.last_hit_ms = T0 + 20.0 * 33.0 if step > 20 else -1.0
			(pair[0] as ActorAnimator).update(d, inp, 0.033)
			(pair[2] as Array).append([(pair[0] as ActorAnimator).clip, (pair[0] as ActorAnimator).frame, (pair[0] as ActorAnimator).sector, (pair[0] as ActorAnimator).bob_px])
	assert_eq(log_one, log_two)


func test_reset_forgets_everything() -> void:
	input.heading = Vector2(-1, 0)
	_walk()
	_step(def)
	_step(def, 0.3)
	anim.reset()
	assert_eq([anim.sector, anim.clip, anim.frame, anim.state], [-1, &"", 0, ActorAnimator.State.IDLE])
	input.is_moving = false
	input.heading = Vector2.ZERO
	_step(def)
	assert_eq(anim.sector, 0, "the facing starts over too")
