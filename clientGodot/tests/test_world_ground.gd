extends TestCase
## The ground half of the real world.tscn: the map's ground and walls (%Ground, GroundView) and the GroundMarkers of
## %Decals (move marker, AoE indicators, aim reticle) and %Effects (impact flashes), driven by packets and model signals
## the way the game drives them. Expiry is tested by moving the server clock (Clock.offset_ms, restored after each test).

var session: Session
var world: WorldView
var state: GameState
var _saved_offset := 0.0


func before_each() -> void:
	_saved_offset = Clock.offset_ms
	session = Session.new()
	root.add_child(session)
	world = load("res://src/world/world.tscn").instantiate()
	root.add_child(world)
	world.bind(session)
	state = session.state
	state.begin_session(1)
	world.set_active(true)


func after_each() -> void:
	Clock.offset_ms = _saved_offset
	world.queue_free()
	session.queue_free()
	await root.get_tree().process_frame


func _feed(type: String, payload: Variant) -> void:
	session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


## Server-clock ms now, as a whole number (sent as a JSON int, like the server does).
func _now() -> int:
	return int(Clock.server_now_ms())


## Moves the server clock `ms` ahead and lets one frame run.
func _advance(ms: float) -> void:
	Clock.offset_ms += ms
	await root.get_tree().process_frame


## The circles the markers of `layer` show: [{center, radius, dashes, priority, marker}].
func _shown(layer: String) -> Array:
	var out: Array = []
	for child in world.get_node("%" + layer).get_children():
		var marker := child as GroundMarker
		if marker == null or not marker.visible:
			continue
		var circle := marker.shown()
		circle["priority"] = (marker.material_override as ShaderMaterial).render_priority
		circle["marker"] = marker
		out.append(circle)
	return out


func _param(marker: GroundMarker, name: String) -> Variant:
	return (marker.material_override as ShaderMaterial).get_shader_parameter(name)


func _indicator(x: float, y: float, radius: float, lifetime_ms: int) -> void:
	_feed("GroundTargetIndicator", {"pos": {"x": x, "y": y}, "radius": radius, "expiresAt": _now() + lifetime_ms})


# --- ground -----------------------------------------------------------------------------------------------------

func test_a_map_change_builds_the_ground_and_an_inactive_world_clears_it() -> void:
	var map := MapModel.new()
	map.ground.append({"points": PackedVector2Array([Vector2(0, 0), Vector2(500, 0), Vector2(500, 500), Vector2(0, 500)]), "color": Color("#3a6b35")})
	state.world.set_map(map)
	var ground := world.get_node("%Ground") as GroundView
	assert_eq(ground.stats()["ground_triangles"], 2)
	assert_not_null((ground.get_node("%GroundMesh") as MeshInstance3D).mesh)
	world.set_active(false)
	assert_null((ground.get_node("%GroundMesh") as MeshInstance3D).mesh, "an inactive world has no ground")


# --- AoE indicators ---------------------------------------------------------------------------------------------

func test_a_ground_indicator_packet_shows_a_marker_until_it_expires() -> void:
	_indicator(70, 80, 60, 5000)
	var shown := _shown("Decals")
	assert_eq(shown.size(), 1)
	assert_vec_almost(shown[0]["center"], Vector2(70, 80), 0.01)
	assert_almost(shown[0]["radius"], 60.0)
	assert_eq(shown[0]["dashes"], 0, "a solid ring")
	assert_eq(shown[0]["priority"], RenderBands.GROUND_MARKER)
	assert_eq(_param(shown[0]["marker"], "fill_color"), DecalsLayer.INDICATOR_FILL)
	assert_eq(_param(shown[0]["marker"], "stroke_color"), DecalsLayer.INDICATOR_STROKE)
	assert_almost(_param(shown[0]["marker"], "stroke_px"), 2.0)
	await _advance(1000)
	assert_eq(_shown("Decals").size(), 1, "still live")
	await _advance(5000)
	assert_eq(_shown("Decals").size(), 0, "gone once the server clock passes expiresAt")


func test_an_already_expired_indicator_never_shows() -> void:
	_indicator(0, 0, 50, -10)
	assert_eq(_shown("Decals").size(), 0)


func test_a_reset_clears_the_indicators() -> void:
	_indicator(0, 0, 50, 60000)
	_indicator(100, 0, 50, 60000)
	assert_eq(_shown("Decals").size(), 2)
	state.begin_session(1)
	assert_eq(_shown("Decals").size(), 0)


func test_markers_are_pooled_hidden_and_reused() -> void:
	var decals := world.get_node("%Decals")
	var before := decals.get_child_count()
	_indicator(0, 0, 50, 1000)
	_indicator(100, 0, 50, 1000)
	assert_eq(decals.get_child_count(), before + 2)
	await _advance(2000)
	assert_eq(_shown("Decals").size(), 0)
	assert_eq(decals.get_child_count(), before + 2, "expired markers stay in the tree, hidden")
	_indicator(200, 0, 50, 1000)
	assert_eq(decals.get_child_count(), before + 2, "a new indicator reuses a hidden marker")
	assert_eq(_shown("Decals").size(), 1)


# --- aim reticle ------------------------------------------------------------------------------------------------

func test_the_aim_reticle_is_a_dashed_ring_at_the_preview_driven_by_aim_changed() -> void:
	var hotbar := session.hotbar_controller
	hotbar.pending_skill = {"templateId": 3, "isGroundTargeted": true, "radius": 80}
	hotbar.aim_changed.emit()
	assert_eq(_shown("Decals").size(), 0, "armed but no cursor position yet: nothing")

	hotbar.update_aim(Vector2(120, -40))
	var shown := _shown("Decals")
	assert_eq(shown.size(), 1)
	assert_vec_almost(shown[0]["center"], Vector2(120, -40), 0.01)
	assert_almost(shown[0]["radius"], 80.0)
	assert_eq(shown[0]["dashes"], 55, "SkillUiMath.aim_dash_count(80)")
	assert_eq(_param(shown[0]["marker"], "stroke_color"), DecalsLayer.AIM_COLOR)
	assert_eq((_param(shown[0]["marker"], "fill_color") as Color).a, 0.0, "a ring, no fill")
	var marker: GroundMarker = shown[0]["marker"]

	hotbar.update_aim(Vector2(300, 10))
	shown = _shown("Decals")
	assert_eq(shown.size(), 1)
	assert_eq(shown[0]["marker"], marker, "the same marker moves")
	assert_vec_almost(shown[0]["center"], Vector2(300, 10), 0.01)

	hotbar.cancel_aim()
	assert_eq(_shown("Decals").size(), 0, "cancelled: hidden")


func test_a_ground_skill_without_a_radius_shows_no_reticle() -> void:
	var hotbar := session.hotbar_controller
	hotbar.pending_skill = {"templateId": 3, "isGroundTargeted": true}
	hotbar.update_aim(Vector2(10, 10))
	assert_eq(_shown("Decals").size(), 0)


# --- move marker ------------------------------------------------------------------------------------------------

func test_the_move_marker_shows_only_while_self_walks_to_a_plain_ground_point() -> void:
	var me := state.self_player
	var now := Clock.now_ms() + Clock.offset_ms
	me.set_move(Vector2.ZERO, Vector2(50, 0), now, now + 60000.0, Vector2(300, 400))
	await root.get_tree().process_frame
	var shown := _shown("Decals")
	assert_eq(shown.size(), 1)
	assert_vec_almost(shown[0]["center"], Vector2(300, 400), 0.01, "at the walk's FINAL destination")
	assert_almost(shown[0]["radius"], DecalsLayer.MOVE_RADIUS_PX)
	assert_eq(_param(shown[0]["marker"], "stroke_color"), DecalsLayer.MOVE_COLOR)

	me.set_move(Vector2(50, 0), Vector2(60, 0), now, now + 60000.0, Vector2(-20, 5))
	await root.get_tree().process_frame
	assert_vec_almost(_shown("Decals")[0]["center"], Vector2(-20, 5), 0.01, "follows a new destination")

	state.targeting.set_target(-3, true, false)
	await root.get_tree().process_frame
	assert_eq(_shown("Decals").size(), 0, "walking to an attack target: no marker")
	state.targeting.clear_target()
	await root.get_tree().process_frame
	assert_eq(_shown("Decals").size(), 1)

	state.targeting.set_interact(TargetingState.INTERACT_NPC, -1)
	await root.get_tree().process_frame
	assert_eq(_shown("Decals").size(), 0, "walking to an interact target: no marker")
	state.targeting.clear_interact()

	me.stop_at(Vector2(-20, 5))
	await root.get_tree().process_frame
	assert_eq(_shown("Decals").size(), 0, "the move ended")


# --- impact flashes ---------------------------------------------------------------------------------------------

func test_an_impact_flash_is_a_flash_tier_marker_that_grows_fades_and_goes() -> void:
	_feed("SkillEffectShown", {"pos": {"x": 10, "y": 20}, "radius": 50, "color": "#ff8000", "expiresAt": _now() + 1000, "durationMs": 1000})
	var shown := _shown("Effects")
	assert_eq(shown.size(), 1)
	assert_eq(shown[0]["priority"], RenderBands.FLASH, "drawn above the bodies")
	assert_vec_almost(shown[0]["center"], Vector2(10, 20), 0.01)
	assert_almost(shown[0]["radius"], 20.0, 1.0, "starts at 40% of its radius")
	var marker: GroundMarker = shown[0]["marker"]
	var fill: Color = _param(marker, "fill_color")
	assert_almost(fill.a, 0.8, 0.05)
	assert_almost(fill.r, 1.0, 1e-3)
	assert_eq(_param(marker, "stroke_color"), fill, "fill and ring in the burst colour")

	await _advance(500)
	shown = _shown("Effects")
	assert_eq(shown.size(), 1)
	assert_almost(shown[0]["radius"], 35.0, 2.0, "halfway: 70% of its radius")
	assert_almost((_param(marker, "fill_color") as Color).a, 0.4, 0.05, "halfway: half the alpha")

	await _advance(600)
	assert_eq(_shown("Effects").size(), 0, "gone after its expiry")
	assert_eq(world.get_node("%Effects").get_child_count(), 1, "its marker stays pooled")


func test_flashes_are_cleared_on_reset() -> void:
	_feed("SkillEffectShown", {"pos": {"x": 0, "y": 0}, "radius": 30, "color": "#ffffff", "expiresAt": _now() + 60000, "durationMs": 60000})
	assert_eq(_shown("Effects").size(), 1)
	state.begin_session(1)
	assert_eq(_shown("Effects").size(), 0)


# --- the pool itself --------------------------------------------------------------------------------------------

func test_ground_marker_pool_grows_on_demand_and_reuses_released_markers() -> void:
	var parent := Node3D.new()
	root.add_child(parent)
	var pool := GroundMarkerPool.new(parent, RenderBands.FLASH)
	var a := pool.take()
	var b := pool.take()
	assert_ne(a, b)
	assert_eq(pool.size(), 2)
	assert_eq(pool.in_use(), 2)
	assert_eq(parent.get_child_count(), 2, "markers live under the parent")
	assert_eq((a.material_override as ShaderMaterial).render_priority, RenderBands.FLASH, "in the pool's tier")
	a.show_circle(Vector2.ZERO, 10.0, Color.WHITE, Color.WHITE)
	pool.release(a)
	assert_false(a.visible, "released = hidden")
	assert_eq(pool.in_use(), 1)
	assert_eq(pool.take(), a, "a released marker is handed out again")
	assert_eq(pool.size(), 2, "no new marker")
	parent.queue_free()
