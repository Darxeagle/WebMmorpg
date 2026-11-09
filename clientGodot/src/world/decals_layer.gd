class_name DecalsLayer
extends Node3D
## Flat markers on the ground under the bodies (GroundMarkers from one GroundMarkerPool, RenderBands.GROUND_MARKER tier):
##   - the move-destination ring of the local player;
##   - the server-confirmed AoE indicators (GroundTargetIndicator), until their server-clock expiry;
##   - the dashed aiming reticle of a ground-targeted skill that has not been cast yet (HotbarController.preview).
## Event-driven: a marker is only touched when what it shows changed. The reticle follows HotbarController.aim_changed
## (emitted on arm / mouse motion / cancel, so it moves with the cursor, not every frame); the move marker is re-checked
## each frame and moved only when its destination changed; indicators are pruned each frame while there are any.

const MOVE_COLOR := Color("#00e5ff")
const MOVE_RADIUS_PX := 6.0
const INDICATOR_FILL := Color(1.0, 80 / 255.0, 80 / 255.0, 0.15)
const INDICATOR_STROKE := Color(INDICATOR_FILL, 0.85)
const AIM_COLOR := Color(MOVE_COLOR, 0.9)

var _state: GameState = null
var _hotbar: HotbarController = null
var _pool: GroundMarkerPool = null
## Taken from the pool on first use and kept.
var _move: GroundMarker = null
var _move_shown := false
var _move_dest := Vector2.ZERO
var _aim: GroundMarker = null
var _indicators: Array = []   # { expires_at: float (server ms), marker: GroundMarker }


func _init() -> void:
	_pool = GroundMarkerPool.new(self, RenderBands.GROUND_MARKER)


func bind(state: GameState, hotbar: HotbarController) -> void:
	_state = state
	_hotbar = hotbar
	state.world.ground_indicator_added.connect(_on_indicator_added)
	state.reset_done.connect(_clear_indicators)
	if hotbar != null:
		hotbar.aim_changed.connect(_on_aim_changed)
		_on_aim_changed()


func _process(_delta: float) -> void:
	if _state == null:
		return
	_update_move_marker()
	if not _indicators.is_empty():
		_prune_indicators(Clock.server_now_ms())


# Where the local player's current move command is headed, self only. Suppressed while approaching an attack/interact
# target (that walk is a means to reach an object, not a deliberate "go stand here" click); only a plain ground click
# gets the marker, and never the joystick's walk (there is no destination to mark: it is a direction). Reads the walk's
# FINAL destination: for a pathfound multi-hop route `move_dest` is only the current
# leg's corner, so the marker would hop corner to corner. Clears itself the moment the move stops.
func _update_move_marker() -> void:
	var me := _state.self_player
	var wanted := me != null and me.is_moving and not _state.targeting.has_target() and not _state.targeting.has_interact() \
			and not _state.stick_driving
	if not wanted:
		if _move_shown:
			_move.hide_marker()
			_move_shown = false
		return
	if _move_shown and me.move_final_dest == _move_dest:
		return
	if _move == null:
		_move = _pool.take()
	_move_dest = me.move_final_dest
	_move_shown = true
	_move.show_circle(_move_dest, MOVE_RADIUS_PX, Color.TRANSPARENT, MOVE_COLOR, GroundMarker.STROKE_PX)


func _on_indicator_added(data: Dictionary) -> void:
	var expires := float(data.get("expiresAt", 0.0))
	if Clock.server_now_ms() >= expires:
		return
	var marker := _pool.take()
	marker.show_circle(Vector2(float(data["x"]), float(data["y"])), float(data["radius"]), INDICATOR_FILL, INDICATOR_STROKE, GroundMarker.STROKE_PX)
	_indicators.append({"expires_at": expires, "marker": marker})


func _prune_indicators(now_ms: float) -> void:
	for i in range(_indicators.size() - 1, -1, -1):
		if now_ms >= float(_indicators[i]["expires_at"]):
			_pool.release(_indicators[i]["marker"])
			_indicators.remove_at(i)


func _clear_indicators() -> void:
	for indicator in _indicators:
		_pool.release(indicator["marker"])
	_indicators.clear()


# Dashed cyan so it reads as "not cast yet and may never be" (Escape / right-click cancels with no server round-trip).
# Hidden while no skill is armed, before the first cursor move after arming, and for a skill without a radius.
func _on_aim_changed() -> void:
	var preview := _hotbar.preview
	var radius := float(preview.get("radius", 0.0))
	if preview.is_empty() or radius <= 0.0:
		if _aim != null:
			_aim.hide_marker()
		return
	if _aim == null:
		_aim = _pool.take()
	var center := Vector2(float(preview["x"]), float(preview["y"]))
	_aim.show_circle(center, radius, Color.TRANSPARENT, AIM_COLOR, GroundMarker.STROKE_PX, SkillUiMath.aim_dash_count(radius))
