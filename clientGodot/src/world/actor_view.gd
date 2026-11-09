class_name ActorView
extends TokenView
## A moving, damageable token (NPC / player): interpolated position from its ActorModel, a camera-relative facing flip,
## plus the over-head furniture, drawn in this order: channel arc, cast arc, nameplate, [hook], HP bar, level label, [hook].
## NpcActorView and PlayerActorView only say WHAT their art/colors are and add their one extra (quest glyph / mana bar).

const BAR_WIDTH := 28.0
const ARC_RADIUS := 16.0
const CAST_COLOR := Color("#b98cff")

var model: ActorModel = null

## The last flip, kept while the heading runs along the view axis (or there is none yet). Static art only: an animated set
## picks its own row and mirroring from the heading (ActorAnimator).
var _flip := false


func bind(p_model: ActorModel, p_state: GameState) -> void:
	model = p_model
	state = p_state
	_update_position()


func _server_position() -> Vector2:
	return model.position_at(Clock.now_ms(), Clock.offset_ms)


## The art faces right; it is mirrored when the actor's last move heads toward the camera's screen-left, whatever the
## camera orientation (a heading straight toward / away from the camera keeps the previous facing).
func _flipped() -> bool:
	_flip = WorldSpace.facing_left(model.facing_dir, _cam_right(), _flip)
	return _flip


## Where the current camera's screen-right points on the ground (server px axes); the world's +x without a camera.
func _cam_right() -> Vector2:
	var camera: Camera3D = get_viewport().get_camera_3d() if is_inside_tree() else null
	return WorldSpace.right_on_ground(camera.global_basis) if camera != null else Vector2.RIGHT


## This frame's animator input (animated sprite sets only): the heading and the camera for the facing, the leg and its speed,
## the cast / channel timers and the last hit, all straight from the model.
func _fill_anim_input(input: ActorAnimator.AnimInput) -> void:
	var now := Clock.server_now_ms()
	input.actor_id = model.id
	input.now_ms = now
	input.heading = model.facing_dir
	input.cam_right = _cam_right()
	input.is_moving = model.is_moving
	input.move_dest = model.move_dest
	input.move_final_dest = model.move_final_dest
	input.move_arrival_ms = model.move_arrival_time
	input.speed_px_s = model.leg_speed_px_s()
	input.cast_progress = SwingMath.compute_cast_arc(model, now)
	input.cast_end_ms = model.cast_end
	input.cast_skill_id = model.cast_skill_id
	input.cast_class = model.cast_class
	input.channel_progress = SwingMath.compute_channel_arc(model, now)
	input.last_hit_ms = model.last_hit_ms


# The over-head stack, in px above the plate's origin (the middle of the 72 px reference height above the feet; all art is
# authored at up to 72 px tall, so at the follow depth the half height is 36). The HP bar sits just above the head: that
# half height plus a small gap, plus 6 px so the level label beside the bar has room. Everything else stacks on that. Only
# the half height follows the camera's zoom; the gaps, bars and text keep their px size.

## HP bar top (and level label), px above the body centre: 46 at the nominal half height of 36.
func hp_bar_offset() -> float:
	return plate_half_px() + 4.0 + 6.0

## Nameplate baseline: 52 at nominal.
func name_offset() -> float:
	return hp_bar_offset() + 6.0

## The local player's mana bar: 40 at nominal.
func mana_bar_offset() -> float:
	return hp_bar_offset() - 6.0

## A quest giver's "!" / "?" baseline: 68 at nominal.
func quest_indicator_offset() -> float:
	return name_offset() + 16.0


func draw_over(canvas: CanvasItem) -> void:
	super.draw_over(canvas)
	var server_now := Clock.server_now_ms()
	_draw_arc_timer(canvas, SwingMath.compute_channel_arc(model, server_now), Color.WHITE)
	_draw_arc_timer(canvas, SwingMath.compute_cast_arc(model, server_now), CAST_COLOR)
	if model.name != "":
		WorldFonts.draw_centered(canvas, model.name, 0.0, -name_offset(), 12, _name_color())
	_draw_after_nameplate(canvas)
	_draw_hp_bar(canvas)
	_draw_level_label(canvas)
	_draw_after_level(canvas)


func _name_color() -> Color:
	return Color.WHITE

## Hooks for the one extra each kind draws.
func _draw_after_nameplate(_canvas: CanvasItem) -> void:
	pass

func _draw_after_level(_canvas: CanvasItem) -> void:
	pass


# A semicircle over the head that fills left -> top -> right. Channel (gather etc.) and cast timers are single-phase,
# drawn in different colors so they read as distinct at a glance.
func _draw_arc_timer(canvas: CanvasItem, progress: float, color: Color) -> void:
	if progress < 0.0:
		return
	var sweep := progress * PI
	canvas.draw_arc(Vector2.ZERO, ARC_RADIUS, PI, PI + sweep, maxi(4, int(24.0 * progress) + 2), color, 3.0)


func _draw_hp_bar(canvas: CanvasItem) -> void:
	var ratio := Fmt.ratio(model.hp, model.max_hp)
	var fill := Color("#5ec95e") if ratio > 0.5 else (Color("#e0c040") if ratio > 0.2 else Color("#d24f4f"))
	_draw_bar(canvas, -hp_bar_offset(), 4.0, Color("#3a3a3a"), fill, ratio)


## A thin bar centred on x = 0 with its top at `y`: a dark frame, the empty track, then the filled part.
func _draw_bar(canvas: CanvasItem, y: float, height: float, track: Color, fill: Color, ratio: float) -> void:
	canvas.draw_rect(Rect2(-BAR_WIDTH / 2.0 - 1.0, y - 1.0, BAR_WIDTH + 2.0, height + 2.0), Color(0, 0, 0, 0.6))
	canvas.draw_rect(Rect2(-BAR_WIDTH / 2.0, y, BAR_WIDTH, height), track)
	canvas.draw_rect(Rect2(-BAR_WIDTH / 2.0, y, BAR_WIDTH * ratio, height), fill)


# Entity level, right-aligned just left of the HP bar and vertically centered on it.
func _draw_level_label(canvas: CanvasItem) -> void:
	WorldFonts.draw_right_middle(canvas, str(model.level), SkillUiMath.level_label_x(0.0), -hp_bar_offset() + 2.0, 11,
			SELECTION_COLOR, WorldFonts.bold())
