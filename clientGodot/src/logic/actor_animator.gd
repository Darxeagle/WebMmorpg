class_name ActorAnimator
extends RefCounted
## Which cell of its sprite set an actor shows right now: the pure state machine behind an animated token. One instance per
## animated view, fed every frame through one reusable AnimInput (no allocation per frame), answering with plain fields. No
## clock, no nodes, no models: every time it needs is in the input (server-clock ms) or the delta, so tests drive it by hand.
##
## Priority, highest first (the first state whose condition holds AND whose clip the set has; a missing clip means that state
## is skipped, only `idle` is required):
##   CAST        a cast timer is running (wind-up), or it ended less than the strike hold ago (release)
##   GATHER      a channel is running
##   HIT         the actor was hit within the flinch (a flinch never starts within HIT_MIN_INTERVAL_MS of the previous one,
##               and a hit that lands during a cast is not shown: CAST beats HIT)
##   LOCOMOTION  walking (or running) along a path
##   IDLE
## There is no DEAD state: a dead actor is removed from the world at once.
##
## Attack timing. The server resolves the hit at castEnd, so the cast progress 0..1 IS the wind-up of the attack: while the
## timer runs the clip's frames 0..strike-1 are spread over it (with the pilot clip [windup, strike] that is the windup pose
## held), the `strike` frame appears exactly at castEnd and the rest of the clip plays at its own fps from there, the strike
## pose held at least MIN_STRIKE_HOLD_MS. A CastStarted that arrives late joins mid wind-up (the frame is a function of the
## progress, nothing to catch up), an instant cast (castEnd == castStart) is just the release, a CastInterrupted clears the
## model's cast and the very next frame falls through to the next state.
##
## Locomotion. `walk` (or `run` when the leg is much faster than the walk's ref_speed and the set has one) loops, its rate
## scaled by the leg's speed over the clip's ref_speed, clamped RATE_MIN..RATE_MAX. An actor keeps walking between the legs of a
## pathfound route (no idle flash at a corner) and stops at the PREDICTED arrival of the final leg instead of waiting for the
## MoveStop packet (is_walking).
##
## Direction: for a set with several stored rows, WorldSpace.facing_sector of the heading against the camera, with hysteresis
## kept here; SpriteSetDef.dir_entry turns the sector into (stored row, mirrored). A heading of zero faces the viewer. A ONE-ROW
## set (SpriteSetDef.is_one_row: the art faces right, the client mirrors it) is not turned by the sector table: it is flipped by
## WorldSpace.facing_left, the owner's 1-degree rule (straight up / down keeps the previous facing), and `sector` stays -1.
##
## Bob: a procedural vertical offset in world px from the set's `motion` (a slow breathing bob while idle, a hop locked to the
## walk cycle, two per cycle), snapped to BOB_STEP_PX so a still bob pushes few material writes. BillboardBody.set_bob moves
## the picture only; pick, ring and shadow stay on the ground.

enum State { IDLE, LOCOMOTION, HIT, GATHER, CAST }

## A flinch never starts sooner than this after the previous flinch started.
const HIT_MIN_INTERVAL_MS := 700.0
## A flinch / strike is shown at least this long even if its clip is shorter (a 100 ms pose is not readable).
const MIN_ONE_SHOT_MS := 250.0
const MIN_STRIKE_HOLD_MS := 250.0
## No release of a cast clip lasts longer than this after castEnd (a cheap test before the clip is looked up).
const MAX_RELEASE_MS := 5000.0
## Walk / run cycle rate scaling bounds.
const RATE_MIN := 0.5
const RATE_MAX := 2.0
## A leg faster than the walk clip's ref_speed times this runs (when the set has a run clip).
const RUN_SPEED_FACTOR := 1.6
const BOB_STEP_PX := 0.5
## The sway is snapped to this many radians (0.1 degree) so a still rock pushes few material writes.
const SWAY_STEP_RAD := 0.002

const CLIP_IDLE := &"idle"
const CLIP_WALK := &"walk"
const CLIP_RUN := &"run"
const CLIP_HIT := &"hit"
const CLIP_GATHER := &"gather"


## What the view tells the animator each frame. Refill every field; the animator keeps no reference to it.
class AnimInput:
	extends RefCounted
	## The actor's id: only seeds the idle phase offset so a crowd does not breathe in unison.
	var actor_id := 0
	## Server-clock ms, the clock of every timestamp below.
	var now_ms := 0.0
	## ActorModel.facing_dir (server px direction, ZERO = unknown) and the camera's ground-right (WorldSpace.right_on_ground).
	var heading := Vector2.ZERO
	var cam_right := Vector2.RIGHT
	## The model's movement state: is_moving stays true between the legs of a route until MoveStop.
	var is_moving := false
	var move_dest := Vector2.ZERO
	var move_final_dest := Vector2.ZERO
	var move_arrival_ms := 0.0
	var speed_px_s := 0.0
	## SwingMath.compute_cast_arc (0..1 while the timer runs, -1 otherwise) and the model's cast_end (-1 = none / interrupted).
	var cast_progress := -1.0
	var cast_end_ms := -1.0
	var cast_skill_id := ""
	var cast_class := ""
	## SwingMath.compute_channel_arc.
	var channel_progress := -1.0
	## ActorModel.last_hit_ms (-1 = never hit).
	var last_hit_ms := -1.0


## The state shown this frame.
var state := State.IDLE
## What to draw: the clip, its frame, and the cell of that frame's pose (sheet index and column) on the row of the facing.
var clip: StringName = &""
var frame := 0
var sheet := 0
var column := 0
var row := 0
## Draw the row flipped (the shader's flip_h).
var mirrored := false
## The facing sector (0 S .. 7 SW, WorldSpace.facing_sector), -1 before the first update and always for a one-row set.
var sector := -1
## Vertical offset of the picture, world px (BillboardBody.set_bob).
var bob_px := 0.0
## Tilt of the picture about the feet, radians (BillboardBody.set_sway): the walking rock, one left-right swing per cycle.
var sway_rad := 0.0

var _active: SpriteSetDef.Clip = null
var _time_s := 0.0
var _phase := 0.0
var _flinch_start_ms := -1.0e18
var _seen_hit_ms := -1.0


## Back to the state of a new animator (a different set was assigned to the view).
func reset() -> void:
	state = State.IDLE
	clip = &""
	frame = 0
	sheet = 0
	column = 0
	row = 0
	mirrored = false
	sector = -1
	bob_px = 0.0
	sway_rad = 0.0
	_active = null
	_time_s = 0.0
	_phase = 0.0
	_flinch_start_ms = -1.0e18
	_seen_hit_ms = -1.0


## Advances by `delta` seconds and picks the cell for `input`. True when the clip, frame, sector or mirroring changed.
func update(def: SpriteSetDef, input: AnimInput, delta: float) -> bool:
	var was_clip := clip
	var was_frame := frame
	var was_sector := sector
	var was_mirrored := mirrored
	_time_s += delta

	if def.is_one_row():
		row = 0
		mirrored = WorldSpace.facing_left(input.heading, input.cam_right, mirrored)
	else:
		sector = WorldSpace.facing_sector(input.heading, input.cam_right, sector)
		var entry := def.dir_entry(sector)
		row = entry.x
		mirrored = entry.y == 1

	bob_px = 0.0
	sway_rad = 0.0
	if _try_cast(def, input):
		state = State.CAST
	elif _try_gather(def, input, delta):
		state = State.GATHER
	elif _try_hit(def, input):
		state = State.HIT
	elif _try_locomotion(def, input, delta):
		state = State.LOCOMOTION
	else:
		_idle(def, input, delta)
		state = State.IDLE

	sheet = _active.sheet_of(frame)
	column = _active.column_of(frame)
	clip = _active.name
	return clip != was_clip or frame != was_frame or sector != was_sector or mirrored != was_mirrored


# --- pure helpers (public for tests) ----------------------------------------------------------------------------------

## Whether the actor is walking: moving, and not past the predicted arrival of its FINAL leg. Between the legs of a route
## (the leg's dest is a corner, not the final dest) it keeps walking while it waits for the next MoveStart.
static func is_walking(is_moving: bool, dest: Vector2, final_dest: Vector2, arrival_ms: float, now_ms: float) -> bool:
	return is_moving and not (now_ms >= arrival_ms and dest == final_dest)


## The walk cycle's rate for a leg of `speed_px_s` on a clip whose cycle looks right at `ref_speed` (0 = no scaling).
static func cycle_rate(speed_px_s: float, ref_speed: float) -> float:
	if ref_speed <= 0.0:
		return 1.0
	return clampf(speed_px_s / ref_speed, RATE_MIN, RATE_MAX)


## A repeatable fraction 0..1 per actor id (golden-ratio steps spread neighbouring ids far apart).
static func idle_phase_offset(actor_id: int) -> float:
	return fposmod(float(actor_id) * 0.6180339887498949, 1.0)


## The bob of `amplitude_px` at `cycle` (0..1 of one period): 0 at the start, the full amplitude half-way, snapped to BOB_STEP_PX.
static func bob_at(amplitude_px: float, cycle: float) -> float:
	return snappedf(amplitude_px * 0.5 * (1.0 - cos(TAU * cycle)), BOB_STEP_PX)


## The rock of `amplitude_rad` at `cycle` (0..1 of one period): 0 at the start, a full swing each way, snapped to SWAY_STEP_RAD.
static func sway_at(amplitude_rad: float, cycle: float) -> float:
	return snappedf(amplitude_rad * sin(TAU * cycle), SWAY_STEP_RAD)


# --- states ---------------------------------------------------------------------------------------------------------------

func _try_cast(def: SpriteSetDef, input: AnimInput) -> bool:
	var winding_up := input.cast_progress >= 0.0
	var releasing := false
	if not winding_up and input.cast_end_ms >= 0.0:
		# Cheap test first: nothing else has to be looked up for an actor that has not cast for a while.
		var since := input.now_ms - input.cast_end_ms
		releasing = since >= 0.0 and since < MAX_RELEASE_MS
	if not (winding_up or releasing):
		return false
	var c := def.clip(def.clip_for_skill(input.cast_skill_id, input.cast_class))
	if c == null:
		return false
	if winding_up:
		_select(c, 0.0)
		frame = mini(int(input.cast_progress * float(c.strike)), maxi(c.strike - 1, 0))
		return true
	var after := input.now_ms - input.cast_end_ms
	var hold := maxf(float(c.frame_count() - c.strike) / c.fps * 1000.0, MIN_STRIKE_HOLD_MS)
	if after >= hold:
		return false
	_select(c, 0.0)
	frame = mini(c.strike + int(after / 1000.0 * c.fps), c.frame_count() - 1)
	return true


func _try_gather(def: SpriteSetDef, input: AnimInput, delta: float) -> bool:
	if input.channel_progress < 0.0:
		return false
	var c := def.clip(CLIP_GATHER)
	if c == null:
		return false
	_loop(c, delta, 1.0, 0.0)
	return true


func _try_hit(def: SpriteSetDef, input: AnimInput) -> bool:
	var c := def.clip(CLIP_HIT)
	if c == null:
		return false
	if input.last_hit_ms > _seen_hit_ms:
		_seen_hit_ms = input.last_hit_ms
		if input.last_hit_ms - _flinch_start_ms >= HIT_MIN_INTERVAL_MS:
			_flinch_start_ms = input.last_hit_ms
	var elapsed := input.now_ms - _flinch_start_ms
	if elapsed < 0.0 or elapsed >= maxf(c.duration_ms(), MIN_ONE_SHOT_MS):
		return false
	_select(c, 0.0)
	frame = mini(int(elapsed / 1000.0 * c.fps), c.frame_count() - 1)
	return true


func _try_locomotion(def: SpriteSetDef, input: AnimInput, delta: float) -> bool:
	if not is_walking(input.is_moving, input.move_dest, input.move_final_dest, input.move_arrival_ms, input.now_ms):
		return false
	var walk := def.clip(CLIP_WALK)
	var run := def.clip(CLIP_RUN)
	var c := walk
	if run != null and (walk == null or (walk.ref_speed > 0.0 and input.speed_px_s > walk.ref_speed * RUN_SPEED_FACTOR)):
		c = run
	if c == null:
		return false
	_loop(c, delta, cycle_rate(input.speed_px_s, c.ref_speed), 0.0)
	# Two hops per cycle (one per step), the lowest point on each step's first frame.
	bob_px = bob_at(def.walk_bob_px, fposmod(_phase / float(c.frame_count()) * 2.0, 1.0))
	# One full left-right rock per cycle (two steps).
	sway_rad = sway_at(def.walk_sway_rad, fposmod(_phase / float(c.frame_count()), 1.0))
	return true


func _idle(def: SpriteSetDef, input: AnimInput, delta: float) -> void:
	var offset := idle_phase_offset(input.actor_id)
	var c := def.clip(CLIP_IDLE)
	_loop(c, delta, 1.0, offset * float(c.frame_count()))
	if def.idle_bob_px > 0.0:
		bob_px = bob_at(def.idle_bob_px, fposmod(def.idle_bob_hz * _time_s + offset, 1.0))


# Makes `c` the active clip; a different clip than last frame restarts at `start_phase` frames.
func _select(c: SpriteSetDef.Clip, start_phase: float) -> void:
	if c != _active:
		_active = c
		_phase = start_phase


# Plays `c` looping (or clamped on its last frame when it does not loop) at `rate` x its fps; `start_phase` frames in when
# it was not the active clip.
func _loop(c: SpriteSetDef.Clip, delta: float, rate: float, start_phase: float) -> void:
	_select(c, start_phase)
	var count := float(c.frame_count())
	_phase += delta * c.fps * rate
	if c.loop:
		_phase = fposmod(_phase, count)
	else:
		_phase = minf(_phase, count - 0.001)
	frame = mini(int(_phase), c.frame_count() - 1)
