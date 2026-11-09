class_name EffectsLayer
extends Node3D
## A skill's impact/explosion flash (SkillEffectShown): a flat disc + ring on the ground at the skill's own authored radius
## and colour that grows from 40% to 100% of the radius while fading from 0.8 alpha to 0, then goes away once its
## server-clock expiry passes (SkillUiMath.compute_burst has the numbers). Each live burst is a GroundMarker from one
## GroundMarkerPool in the RenderBands.FLASH tier: drawn above the bodies, still depth-tested against the walls. Markers
## are re-sized every frame only while a burst is live.

var _pool: GroundMarkerPool = null
var _bursts: Array = []   # { data: { x, y, radius, color, expiresAt, durationMs }, marker: GroundMarker }


func _init() -> void:
	_pool = GroundMarkerPool.new(self, RenderBands.FLASH)


func bind(state: GameState) -> void:
	state.world.effect_burst_added.connect(_on_burst_added)
	state.reset_done.connect(_clear)


func _process(_delta: float) -> void:
	if _bursts.is_empty():
		return
	var now := Clock.server_now_ms()
	for i in range(_bursts.size() - 1, -1, -1):
		if not _show(_bursts[i], now):
			_pool.release(_bursts[i]["marker"])
			_bursts.remove_at(i)


func _on_burst_added(data: Dictionary) -> void:
	var burst := {"data": data, "marker": _pool.take()}
	if _show(burst, Clock.server_now_ms()):
		_bursts.append(burst)
	else:
		_pool.release(burst["marker"])


# Sizes and fades the burst's marker for `now_ms`; false once it has expired.
func _show(burst: Dictionary, now_ms: float) -> bool:
	var data: Dictionary = burst["data"]
	var look := SkillUiMath.compute_burst(data, now_ms)
	if look.is_empty():
		return false
	var color: Color = data.get("color", Color.WHITE)
	color.a = look["alpha"]
	var center := Vector2(float(data["x"]), float(data["y"]))
	(burst["marker"] as GroundMarker).show_circle(center, look["radius"], color, color, GroundMarker.STROKE_PX)
	return true


func _clear() -> void:
	for burst in _bursts:
		_pool.release(burst["marker"])
	_bursts.clear()
