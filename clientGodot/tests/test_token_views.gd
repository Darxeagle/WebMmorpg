extends WorldTestCase
## Token billboards: the NPC / player / resource-node / loot scenes and the shots inside the real world.tscn (feet
## anchor, body = picture / fallback disc / stump / crate / lifted shot disc, the flat selection ring, camera-relative
## facing, the shadow batch registry), plus the BillboardBody and ShadowBatch prefabs and ProcTextures on their own.
## Offline, Assets returns null for NPC and node art, so those show their fallback disc; players always have their
## bundled art. (Plates: test_plates.gd.)

const BODY_SCENE := "res://src/world/billboard_body.tscn"
const SHADOW_SCENE := "res://src/world/shadow_batch.tscn"
const TOKEN_SCENE := "res://src/world/token_view.tscn"
const ITEM_SCENE := "res://src/world/ground_item_view.tscn"
const SHOT_SCENE := "res://src/world/shot_view.tscn"
## Every uniform BillboardBody writes (the header of billboard_body.gd documents them).
const BODY_UNIFORMS := ["body_tex", "halo_tex", "halo_color", "halo_on", "flip_h", "body_uv_rect", "body_cell", "quad_px", "below_px",
		"lift_px", "sway_rad", "px_to_unit", "disc_mode", "disc_radius_px", "disc_fill", "disc_stroke", "disc_stroke_px"]


## The least a ShadowBatch needs from a registered view.
class ShadowCaster:
	extends Node3D
	var pos := Vector2.ZERO
	var radius := 10.0

	func ground_position() -> Vector2:
		return pos

	func shadow_radius_px() -> float:
		return radius


## The live (not dying) shot in %Shots; the first one by default.
func _shot(index: int = 0) -> ShotView:
	var live: Array = []
	for child in world.get_node("%Shots").get_children():
		if not child.is_queued_for_deletion():
			live.append(child)
	return live[index] as ShotView


func _spawn_loot(id: int, pos: Vector2, name: String = "Log", stackable: bool = false, count: int = 1) -> void:
	_feed("LootSpawn", {"objectId": id, "templateId": 14, "name": name, "stackable": stackable, "count": count,
			"pos": {"x": pos.x, "y": pos.y}})


func _spawn_npc(id: int, pos: Vector2, max_hp: int = 100) -> void:
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": max_hp, "maxHp": max_hp, "kind": "Monster",
			"canAggro": true, "pos": {"x": pos.x, "y": pos.y}})


# --- tokens in the world -----------------------------------------------------------------------------------------

func test_every_token_stands_its_feet_on_its_model_position() -> void:
	_spawn_npc(-1, Vector2(300, 200))
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": -150, "y": 75}})
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 1200, "y": 640}})
	state.self_player.stop_at(Vector2(10, 20))
	await _frames()
	var cases := {
		"Npcs": Vector2(300, 200),
		"Players": Vector2(-150, 75),
		"ResourceNodes": Vector2(1200, 640),
		"SelfLayer": Vector2(10, 20),
	}
	for layer in cases:
		var view := _view(layer)
		assert_vec_almost(view.global_position, WorldSpace.to_3d(cases[layer]), 1e-4, "%s: node origin = feet" % layer)
		assert_vec_almost(view.ground_position(), cases[layer], 1e-3, layer)
		assert_almost(view.global_position.y, 0.0, 1e-6, "%s stands on the ground" % layer)


func test_a_walking_token_keeps_its_feet_under_the_interpolated_position() -> void:
	_spawn_npc(-1, Vector2.ZERO)
	var npc: NpcModel = state.world.npcs[-1]
	var now := Clock.now_ms() + Clock.offset_ms
	npc.set_move(Vector2(0, 0), Vector2(1000, 0), now - 500.0, now + 500.0)
	await _frames()
	var view := _view("Npcs")
	assert_true(view.ground_position().x > 300.0 and view.ground_position().x < 700.0, "mid-walk")
	assert_vec_almost(WorldSpace.to_world(view.global_position), view.ground_position(), 30.0, "the node follows it")


func test_an_npc_without_art_is_a_hostility_disc_standing_on_its_feet() -> void:
	_spawn_npc(-1, Vector2(50, 50), 100)   # fallback radius = min(22, 8 + sqrt(100) / 2) = 13
	await _frames()
	var view := _view("Npcs") as NpcActorView
	var body := _body(view)
	var shown := body.shown()
	assert_eq(shown.get("mode"), &"disc")
	assert_almost(float(shown["radius"]), 13.0)
	assert_eq(shown["fill"], Color("#aa3333"), "aggressive monster red")
	assert_eq(shown["stroke"], Color("#aa3333").darkened(0.35), "a darker edge")
	assert_eq(view.pick_rect_px(), Rect2(-13, 0, 26, 26), "the disc's square, on the feet")
	assert_eq(body.quad_rect_px(), Rect2(-15, -2, 30, 30), "the disc plus TokenSizing.DISC_PAD_PX on every side")
	assert_true(body.visible)
	assert_almost(view.shadow_radius_px(), TokenSizing.shadow_radius(26.0))


func test_a_player_shows_its_bundled_art_over_its_tinted_halo() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	await _frames()
	var view := _view("Players") as PlayerActorView
	var body := _body(view)
	var shown := body.shown()
	assert_eq(shown.get("mode"), &"texture")
	assert_eq(shown["body"], PlayerActorView.SPRITE)
	assert_eq(shown["halo"], PlayerActorView.BLOB)
	assert_eq(shown["halo_color"], view._outline_color(), "the per-player hue")
	var sprite := PlayerActorView.SPRITE.get_size()
	var quad := TokenSizing.quad_size(sprite, PlayerActorView.BLOB.get_size())
	assert_eq(view.pick_rect_px(), Rect2(-sprite.x / 2.0, 0.0, sprite.x, sprite.y), "the sprite, bottom-centre on the feet")
	assert_eq(body.quad_rect_px(), TokenSizing.quad_rect(sprite, quad), "the halo rect, centred on the sprite")
	assert_true(quad.x >= sprite.x + 8.0 and quad.y >= sprite.y + 8.0, "the halo pokes out on every side")
	assert_almost(view.shadow_radius_px(), TokenSizing.shadow_radius(sprite.x))


func test_the_selection_ring_shows_only_while_selected() -> void:
	_spawn_npc(-1, Vector2(80, 90), 100)
	await _frames()
	var view := _view("Npcs")
	var ring := _ring(view)
	assert_eq(ring.shown(), {}, "not selected: no ring")
	state.targeting.set_target(-1, true, false)
	await _frames(1)
	var shown := ring.shown()
	assert_false(shown.is_empty(), "targeted: ringed")
	assert_almost(float(shown.get("radius", 0.0)), TokenSizing.disc_ring_radius(13.0), 1e-3)
	assert_vec_almost(ring.global_position, view.global_position, 1e-5, "around the feet")
	assert_almost(ring.global_position.y, 0.0, 1e-6, "flat on the ground")
	assert_eq((ring.material_override as ShaderMaterial).get_shader_parameter("stroke_color"), TokenView.SELECTION_COLOR)
	state.targeting.clear_target()
	await _frames(1)
	assert_eq(ring.shown(), {}, "cleared")


func test_the_local_player_always_wears_a_white_ring_sized_by_its_sprite() -> void:
	await _frames()
	var me := _view("SelfLayer")
	var shown := _ring(me).shown()
	assert_false(shown.is_empty())
	assert_almost(float(shown.get("radius", 0.0)), TokenSizing.ring_radius(PlayerActorView.SPRITE.get_width()), 1e-3)
	assert_eq((_ring(me).material_override as ShaderMaterial).get_shader_parameter("stroke_color"), Color.WHITE)


func test_flip_follows_the_heading_on_screen() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 0, "y": 0}})
	var bob: PlayerModel = state.world.other_players[42]
	var now := Clock.now_ms() + Clock.offset_ms
	bob.set_move(Vector2(0, 0), Vector2(1000, 0), now, now + 100000.0)
	await _frames()
	var view := _view("Players")
	assert_false(_body(view).shown()["flip"], "heading screen-right: the art's own facing")
	bob.set_move(Vector2(1000, 0), Vector2(0, 0), now, now + 100000.0)
	await _frames()
	assert_true(_body(view).shown()["flip"], "heading screen-left: mirrored")
	bob.set_move(Vector2(0, 0), Vector2(0, 500), now, now + 100000.0)
	await _frames()
	assert_true(_body(view).shown()["flip"], "a heading along the view axis keeps the last facing")
	bob.set_move(Vector2(0, 500), Vector2(900, 500), now, now + 100000.0)
	await _frames()
	assert_false(_body(view).shown()["flip"], "and screen-right un-mirrors it again")


func test_a_depleted_node_shows_the_stump_and_casts_no_shadow() -> void:
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 400, "y": 400}})
	await _frames()
	var view := _view("ResourceNodes") as ResourceNodeView
	var shown := _body(view).shown()
	assert_eq(shown.get("mode"), &"disc", "no art offline: the green fallback disc")
	assert_eq(shown["fill"], ResourceNodeView.OUTLINE_COLOR)
	assert_eq(shown["stroke"], ResourceNodeView.FALLBACK_STROKE)
	assert_eq(view.pick_rect_px(), Rect2(-11, 0, 22, 22))
	assert_true(view.shadow_radius_px() > 0.0)

	_feed("ResourceNodeUpdate", {"objectId": 5, "available": false})
	await _frames()
	shown = _body(view).shown()
	assert_eq(shown.get("mode"), &"texture")
	assert_eq(shown["body"], ProcTextures.stump())
	assert_null(shown["halo"], "no halo around a stump")
	assert_eq(view.pick_rect_px(), Rect2(-3, 0, 6, 10), "the stump's own rect")
	assert_eq(view.shadow_radius_px(), 0.0, "no shadow while depleted")

	state.targeting.set_interact(TargetingState.INTERACT_RESOURCE, 5)
	await _frames(1)
	assert_almost(float(_ring(view).shown().get("radius", 0.0)), TokenSizing.ring_radius(6.0), 1e-3, "still ringed")
	_feed("ResourceNodeUpdate", {"objectId": 5, "available": true})
	await _frames(1)
	assert_eq(_body(view).shown().get("mode"), &"disc", "grown back")


func test_tokens_register_with_the_shadow_batch_while_in_the_tree() -> void:
	var shadows := world.get_node("%Shadows") as ShadowBatch
	assert_true(shadows.has_view(_view("SelfLayer")), "the local player casts a shadow too")
	var before := shadows.registered_count()
	_spawn_npc(-1, Vector2(10, 10))
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 3, "y": 3}})
	assert_true(shadows.has_view(_view("Npcs")), "registered as soon as it is in the tree")
	assert_eq(shadows.registered_count(), before + 3)
	_feed("NpcDespawn", {"objectId": -1})
	await _frames(1)
	assert_eq(shadows.registered_count(), before + 2, "a despawned token leaves the batch")
	state.begin_session(1)
	await _frames(1)
	assert_eq(shadows.registered_count(), 1, "a new session: only the new self view")
	assert_eq((shadows.material_override as ShaderMaterial).render_priority, RenderBands.SHADOW)


func test_an_unchanged_token_pushes_nothing_to_its_material() -> void:
	_spawn_npc(-1, Vector2(10, 10))
	await _frames()
	var body := _body(_view("Npcs"))
	var settled := body.revision
	await _frames(3)
	assert_eq(body.revision, settled, "idle frames write no uniforms")
	state.targeting.set_target(-1, true, false)
	await _frames(1)
	assert_true(body.revision > settled, "targeting brightens the colour: pushed once")
	settled = body.revision
	await _frames(2)
	assert_eq(body.revision, settled)


func test_bodies_share_one_quad_mesh_but_each_has_its_own_material() -> void:
	_spawn_npc(-1, Vector2(10, 10))
	_spawn_npc(-2, Vector2(20, 20), 400)
	await _frames()
	var a := _body(_view("Npcs", 0))
	var b := _body(_view("Npcs", 1))
	assert_ne(a.material_override, b.material_override)
	assert_eq(a.mesh, b.mesh)
	assert_eq(a.mesh, BillboardBody.quad_mesh())
	assert_almost(float(a.shown()["radius"]), 13.0, 1e-3, "no shared per-body state")
	assert_almost(float(b.shown()["radius"]), 18.0, 1e-3)
	assert_eq((a.material_override as ShaderMaterial).render_priority, RenderBands.BODY)
	assert_eq(a.cast_shadow, GeometryInstance3D.SHADOW_CASTING_SETTING_OFF)
	# POSITION is written by the shader: the culling box must hold any token around its feet (the tallest art is < 1 unit).
	assert_true(a.custom_aabb.has_point(Vector3(0.0, 1.2, 0.0)) and a.custom_aabb.has_point(Vector3(-1.2, -0.2, 1.2)))


func test_the_shared_quad_has_four_corners_with_explicit_uvs() -> void:
	var mesh := BillboardBody.quad_mesh()
	assert_eq(mesh.get_surface_count(), 1)
	assert_eq(mesh.surface_get_array_len(0), 4)
	assert_eq(mesh.surface_get_array_index_len(0), 6)


# --- loot ------------------------------------------------------------------------------------------------------------

func test_the_loot_scene_inherits_the_token_scene() -> void:
	var view: GroundItemView = _loose_node(ITEM_SCENE)
	assert_true(view is TokenView)
	assert_true(view.get_node_or_null("%Body") is BillboardBody)
	assert_true(view.get_node_or_null("%Ring") is GroundMarker)
	await _frames()
	assert_false(view.is_bound())
	assert_eq(view.label_text(), "")
	assert_eq(_body(view).shown(), {}, "unbound: nothing shown")
	assert_eq(view.shadow_radius_px(), 0.0)


func test_loot_is_a_crate_standing_on_its_position() -> void:
	_spawn_loot(9, Vector2(300, -200))
	await _frames()
	var view := _view("GroundItems")
	assert_true(view is GroundItemView, "instanced from ground_item_view.tscn")
	assert_vec_almost(view.ground_position(), Vector2(300, -200), 1e-4)
	assert_vec_almost(view.global_position, WorldSpace.to_3d(Vector2(300, -200)), 1e-5, "node origin = feet")
	var shown := _body(view).shown()
	assert_eq(shown.get("mode"), &"texture")
	assert_eq(shown["body"], ProcTextures.crate())
	assert_null(shown["halo"], "no halo around loot")
	assert_eq(view.pick_rect_px(), Rect2(-6, 0, 12, 12), "the crate, bottom-centre on the feet")
	assert_eq(_body(view).quad_rect_px(), Rect2(-10, -4, 20, 20), "the crate + the 4 px padding")
	assert_almost(view.shadow_radius_px(), TokenSizing.shadow_radius(12.0))
	assert_true((world.get_node("%Shadows") as ShadowBatch).has_view(view), "casts a blob shadow")


func test_loot_labels_name_stacks_only() -> void:
	_spawn_loot(1, Vector2(10, 10), "Log", true, 3)
	_spawn_loot(2, Vector2(20, 10), "Arrow", true, 1)
	_spawn_loot(3, Vector2(30, 10), "Sword", false, 5)
	_spawn_loot(4, Vector2(40, 10), "", true, 2)
	assert_eq((_view("GroundItems", 0) as GroundItemView).label_text(), "Log x3")
	assert_eq((_view("GroundItems", 1) as GroundItemView).label_text(), "Arrow", "a stack of one")
	assert_eq((_view("GroundItems", 2) as GroundItemView).label_text(), "Sword", "not stackable: no count")
	assert_eq((_view("GroundItems", 3) as GroundItemView).label_text(), " x2", "built exactly as the 2D client did")
	await _frames()   # drawn on their plates without errors (an unnamed item draws no label)


func test_the_loot_ring_shows_while_it_is_the_interact_target() -> void:
	_spawn_loot(9, Vector2(300, -200))
	await _frames()
	var view := _view("GroundItems")
	assert_eq(_ring(view).shown(), {}, "not selected")
	state.targeting.set_interact(TargetingState.INTERACT_ITEM, 9)
	await _frames(1)
	var shown := _ring(view).shown()
	assert_almost(float(shown.get("radius", 0.0)), TokenSizing.ring_radius(12.0), 1e-3)
	assert_vec_almost(_ring(view).global_position, view.global_position, 1e-5, "around the feet")
	assert_eq((_ring(view).material_override as ShaderMaterial).get_shader_parameter("stroke_color"), TokenView.SELECTION_COLOR)
	state.targeting.set_interact(TargetingState.INTERACT_RESOURCE, 9)
	await _frames(1)
	assert_eq(_ring(view).shown(), {}, "the same id of another kind is not this loot")


func test_loot_is_picked_by_its_crate() -> void:
	_spawn_loot(9, Vector2(300, -200))
	await _frames()
	var screen: Variant = world.world_to_screen(Vector2(300, -200), 6.0)
	assert_not_null(screen)
	assert_eq(world.pick_at(screen).hit(), {"kind": WorldModel.KIND_ITEM, "id": 9}, "the crate's centre")


# --- shots ------------------------------------------------------------------------------------------------------------

func test_the_shot_scene_is_inert_until_bound() -> void:
	var shot: ShotView = _loose_node(SHOT_SCENE)
	await _frames()
	assert_false(shot.is_bound())
	assert_eq(shot.shadow_radius_px(), 0.0)
	assert_eq(shot.body().shown(), {})
	assert_false(shot.body().visible)
	assert_vec_almost(shot.ground_position(), Vector2.ZERO, 1e-6)


func test_a_projectile_is_a_lifted_disc_homing_on_its_target() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1000, "y": 0}})
	# Launched long ago: it has caught up with its target and rides on it.
	_feed("ProjectileLaunch", {"projectileId": 3, "attackerId": 1, "targetId": 42, "origin": {"x": 0, "y": 0},
			"launchTime": 0, "speed": 1000, "radius": 6, "color": "#ff0000", "outlineColor": "#00ff00"})
	await _frames()
	var shot := _shot()
	assert_true(shot is ShotView, "instanced from shot_view.tscn")
	assert_vec_almost(shot.ground_position(), Vector2(1000, 0), 1e-3)
	assert_vec_almost(shot.global_position, WorldSpace.to_3d(Vector2(1000, 0)), 1e-4, "node origin on the ground point")
	(state.world.other_players[42] as PlayerModel).stop_at(Vector2(1000, 600))
	await _frames()
	assert_vec_almost(shot.ground_position(), Vector2(1000, 600), 1e-3, "homes on the target's live position")
	assert_vec_almost(shot.global_position, WorldSpace.to_3d(Vector2(1000, 600)), 1e-4)

	var body := shot.body()
	var shown := body.shown()
	assert_eq(shown.get("mode"), &"disc")
	assert_almost(float(shown["radius"]), 6.0)
	assert_eq(shown["fill"], Color("#ff0000"))
	assert_eq(shown["stroke"], Color("#00ff00"), "the outline is the disc's edge")
	assert_eq(ShotView.SHOT_HEIGHT_PX, 36.0)
	assert_eq(body.lift_px, ShotView.SHOT_HEIGHT_PX)
	assert_almost(float((body.material_override as ShaderMaterial).get_shader_parameter("lift_px")), 36.0)
	assert_eq(body.pick_rect_px(), Rect2(-6, 36, 12, 12), "the disc flies 36 px up the screen axis")
	assert_vec_almost(body.position, Vector3.ZERO, 1e-6, "while the body's origin stays on the ground point")
	assert_true(body.visible)
	assert_almost(shot.shadow_radius_px(), 6.0, 1e-6, "a shadow about the disc's size")


func test_a_skillshot_flies_straight_without_a_stroke_unless_outlined() -> void:
	var launch := Clock.server_now_ms() - 1000.0
	_feed("SkillshotLaunch", {"skillshotId": 4, "casterId": 1, "origin": {"x": 100, "y": 100},
			"aimPoint": {"x": 100, "y": -100}, "launchTime": launch, "speed": 200, "radius": 3})
	await _frames()
	var shot := _shot()
	var g := shot.ground_position()
	assert_almost(g.x, 100.0, 1e-3, "straight along the aim line")
	assert_true(g.y < -90.0 and g.y > -200.0, "about 1 s at 200 px/s from y = 100 (got %s)" % g.y)
	assert_vec_almost(WorldSpace.to_world(shot.global_position), g, 20.0, "the node follows it")
	var shown := shot.body().shown()
	assert_almost(float(shown["radius"]), 3.0)
	assert_eq(shown["fill"], SkillshotModel.DEFAULT_COLOR)
	assert_eq(shown["stroke"], Color(SkillshotModel.DEFAULT_COLOR, 0.0), "no outline: a stroke of alpha 0 is none")
	assert_eq(shot.body().lift_px, ShotView.SHOT_HEIGHT_PX)
	assert_almost(shot.shadow_radius_px(), ShotView.MIN_SHADOW_RADIUS_PX, 1e-6, "a tiny shot still casts a 4 px shadow")


func test_shots_cast_a_shadow_and_are_not_pickable() -> void:
	var shadows := world.get_node("%Shadows") as ShadowBatch
	var before := shadows.registered_count()
	_feed("ProjectileLaunch", {"projectileId": 3, "attackerId": 1, "targetId": 1, "origin": {"x": 0, "y": 0},
			"launchTime": 0, "speed": 100, "radius": 6})
	_feed("SkillshotLaunch", {"skillshotId": 4, "casterId": 1, "origin": {"x": 0, "y": 0}, "aimPoint": {"x": 9, "y": 0},
			"launchTime": 0, "speed": 100})
	assert_true(shadows.has_view(_shot(0)), "tracked as soon as it is added")
	assert_true(shadows.has_view(_shot(1)))
	assert_eq(shadows.registered_count(), before + 2)
	assert_false(_shot(0).has_method("pick_rect_px"), "shots answer no pick rect")
	assert_false(WorldPicker._is_pickable(_shot(0)))
	assert_null(_shot(0).get_node_or_null("%Ring"), "no selection ring")
	_feed("ProjectileEnd", {"projectileId": 3})
	_feed("SkillshotEnd", {"skillshotId": 4})
	await _frames(1)
	assert_eq(shadows.registered_count(), before, "a finished shot leaves the batch")


# --- BillboardBody on its own --------------------------------------------------------------------------------------

func test_every_uniform_the_body_writes_is_declared_by_its_shader() -> void:
	var body: BillboardBody = _loose_node(BODY_SCENE)
	var declared := {}
	for u in ((body.material_override as ShaderMaterial).shader.get_shader_uniform_list()):
		declared[String(u["name"])] = true
	for name in BODY_UNIFORMS:
		assert_true(declared.has(name), "billboard_token.gdshader declares %s" % name)


func test_a_texture_body_pushes_the_quad_geometry_the_sizing_rules_give() -> void:
	var body: BillboardBody = _loose_node(BODY_SCENE)
	var sprite := _rgba(64, 72)
	var halo := _rgba(62, 70)   # smaller than sprite + padding: drawn at sprite + 4 px per side
	body.show_texture(sprite, halo, true, Color.RED)
	var m := body.material_override as ShaderMaterial
	assert_vec_almost(m.get_shader_parameter("quad_px"), Vector2(72, 80), 1e-4)
	assert_almost(float(m.get_shader_parameter("below_px")), 4.0, 1e-4)
	assert_vec_almost(m.get_shader_parameter("body_uv_rect"), Vector4(4.0 / 72.0, 4.0 / 80.0, 64.0 / 72.0, 72.0 / 80.0), 1e-5)
	assert_almost(float(m.get_shader_parameter("halo_on")), 1.0)
	assert_almost(float(m.get_shader_parameter("flip_h")), 1.0)
	assert_almost(float(m.get_shader_parameter("disc_mode")), 0.0)
	assert_almost(float(m.get_shader_parameter("px_to_unit")), WorldSpace.SCALE, 1e-9)
	assert_eq(m.get_shader_parameter("halo_color"), Color.RED)
	assert_eq(body.quad_rect_px(), Rect2(-36, -4, 72, 80))
	assert_eq(body.pick_rect_px(), Rect2(-32, 0, 64, 72))
	assert_true(body.visible)


func test_without_a_halo_the_quad_is_the_padded_sprite_and_no_halo_is_drawn() -> void:
	var body: BillboardBody = _loose_node(BODY_SCENE)
	body.show_texture(_rgba(30, 72), null, false, Color.WHITE)
	var m := body.material_override as ShaderMaterial
	assert_almost(float(m.get_shader_parameter("halo_on")), 0.0)
	assert_eq(body.quad_rect_px(), Rect2(-19, -4, 38, 80))
	assert_eq(body.pick_rect_px(), Rect2(-15, 0, 30, 72))
	assert_false(body.shown()["flip"])


func test_a_disc_body_and_hiding_it() -> void:
	var body: BillboardBody = _loose_node(BODY_SCENE)
	assert_false(body.visible, "a new body shows nothing")
	assert_eq(body.shown(), {})
	body.show_disc(10.0, Color.GREEN, Color.DARK_GREEN)
	var m := body.material_override as ShaderMaterial
	assert_almost(float(m.get_shader_parameter("disc_mode")), 1.0)
	assert_vec_almost(m.get_shader_parameter("quad_px"), Vector2(24, 24), 1e-4, "disc + 2 px pad per side")
	assert_almost(float(m.get_shader_parameter("below_px")), 2.0, 1e-4)
	assert_almost(float(m.get_shader_parameter("disc_stroke_px")), BillboardBody.DISC_STROKE_PX)
	assert_eq(body.pick_rect_px(), Rect2(-10, 0, 20, 20))
	body.hide_body()
	assert_false(body.visible)
	assert_eq(body.shown(), {})
	assert_eq(body.pick_rect_px(), Rect2())


func test_a_lifted_body_raises_its_picture_but_not_its_origin() -> void:
	var body: BillboardBody = _loose_node(BODY_SCENE)
	assert_eq(body.lift_px, 0.0, "standing on the feet by default")
	body.show_disc(10.0, Color.GREEN, Color.DARK_GREEN)
	assert_eq(body.pick_rect_px(), Rect2(-10, 0, 20, 20))
	var before := body.revision
	body.set_lift(36.0)
	var m := body.material_override as ShaderMaterial
	assert_almost(float(m.get_shader_parameter("lift_px")), 36.0)
	assert_eq(body.lift_px, 36.0)
	assert_true(body.revision > before, "pushed to the material")
	assert_eq(body.pick_rect_px(), Rect2(-10, 36, 20, 20), "the picture rose 36 px")
	assert_eq(body.quad_rect_px(), Rect2(-12, 34, 24, 24), "the whole quad with it")
	assert_almost(float(m.get_shader_parameter("below_px")), 2.0, 1e-4, "the quad's own geometry is unchanged")
	assert_vec_almost(body.position, Vector3.ZERO, 1e-6, "the origin (depth sort point) did not move")
	var settled := body.revision
	body.set_lift(36.0)
	assert_eq(body.revision, settled, "an unchanged lift pushes nothing")
	body.hide_body()
	assert_eq(body.pick_rect_px(), Rect2(), "hidden: nothing, lifted or not")
	assert_eq(body.quad_rect_px(), Rect2())
	body.set_lift(0.0)
	body.show_disc(10.0, Color.GREEN, Color.DARK_GREEN)
	assert_eq(body.pick_rect_px(), Rect2(-10, 0, 20, 20), "back on the feet")


func test_a_bare_token_scene_is_inert() -> void:
	var token: TokenView = _loose_node(TOKEN_SCENE)
	await _frames()
	assert_false(token.is_bound())
	assert_eq(token.shadow_radius_px(), 0.0)
	assert_eq(token.pick_rect_px(), Rect2())
	assert_vec_almost(token.ground_position(), Vector2.ZERO, 1e-6)
	assert_eq(_body(token).shown(), {})
	assert_eq(_ring(token).shown(), {})


# --- the vertex shader's maths ---------------------------------------------------------------------------------------

## Line-by-line GDScript mirror of billboard_token.gdshader's vertex(): the view-space position of the quad corner
## `local_px` (px from the feet, y up) of a billboard standing on `feet`, seen by `cam`.
func _shader_corner(cam: Camera3D, feet: Vector3, local_px: Vector2) -> Vector3:
	var view_matrix := cam.get_camera_transform().affine_inverse()
	var feet_v := view_matrix * feet
	return feet_v + Vector3(local_px.x, local_px.y, 0.0) * WorldSpace.SCALE


## Under the orthographic top-down camera the quad is not slid, so every corner keeps the feet's depth and lands on the
## screen point of the view-parallel rect the picker tests.
func test_the_billboard_corners_keep_the_feet_depth_and_the_pickers_screen_point() -> void:
	var viewport := SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	_loose.append(viewport)
	var rig: CameraRig = (load("res://src/world/camera_rig.tscn") as PackedScene).instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	var focus := Vector2(2000, 1500)
	rig.follow(focus)
	var cam := rig.camera
	var frame := WorldSpace.billboard_frame(cam.global_basis)
	var view_matrix := cam.get_camera_transform().affine_inverse()
	for offset in [Vector2.ZERO, Vector2(0, -300), Vector2(500, 120)]:
		var feet_px: Vector2 = focus + offset
		var feet := WorldSpace.to_3d(feet_px)
		for local in [Vector2(-20, -4), Vector2(20, 76), Vector2(0, 36)]:
			var corner := cam.get_camera_transform() * _shader_corner(cam, feet, local)
			var expected := cam.unproject_position(WorldSpace.billboard_point(feet_px, frame, local.y, local.x))
			assert_vec_almost(cam.unproject_position(corner), expected, 0.05, "screen position %s %s" % [offset, local])
			assert_almost((view_matrix * corner).z, (view_matrix * feet).z, 1e-5, "the depth of the feet")
			assert_almost(corner.y, 0.0, 1e-5, "and lying on the ground plane")


# --- ShadowBatch on its own ----------------------------------------------------------------------------------------

func test_shadow_batch_keeps_one_entry_per_registered_view() -> void:
	var batch: ShadowBatch = _loose_node(SHADOW_SCENE)
	var a := ShadowCaster.new()
	var b := ShadowCaster.new()
	_loose.append(a)
	_loose.append(b)
	batch.register(a)
	batch.register(a)
	batch.register(b)
	assert_eq(batch.registered_count(), 2, "registering twice is one entry")
	batch.unregister(a)
	assert_false(batch.has_view(a))
	assert_true(batch.has_view(b))
	batch.unregister(a)
	assert_eq(batch.registered_count(), 1, "unregistering an unknown view is harmless")


func test_a_tracked_view_is_registered_until_it_leaves_the_tree() -> void:
	var batch: ShadowBatch = _loose_node(SHADOW_SCENE)
	var token: TokenView = (load(TOKEN_SCENE) as PackedScene).instantiate()
	root.add_child(token)
	assert_false(batch.has_view(token), "a token knows nothing about the batch: only tracking registers it")
	batch.track(token)
	batch.track(token)
	assert_true(batch.has_view(token))
	assert_eq(batch.registered_count(), 1, "tracking twice is one entry")
	root.remove_child(token)
	assert_false(batch.has_view(token), "leaving the tree unregisters it")
	token.free()
	await _frames(1)
	assert_eq(batch.registered_count(), 0)


func test_shadow_instances_lie_on_the_ground_under_the_feet() -> void:
	var t := ShadowBatch.instance_transform(Vector2(500, -300), 20.0)
	assert_vec_almost(t.origin, WorldSpace.to_3d(Vector2(500, -300)), 1e-5)
	assert_almost(t.origin.y, 0.0, 1e-6)
	assert_vec_almost(t.basis.get_scale(), Vector3(0.4, 1.0, 0.4), 1e-5, "the unit quad scaled to the 40 px diameter")
	assert_true(ShadowBatch.instance_transform(Vector2.ZERO, 0.0).basis.get_scale().x > 0.0, "never a degenerate basis")
	assert_almost(ShadowBatch.instance_alpha(20.0, true), ShadowBatch.SHADOW_ALPHA)
	assert_eq(ShadowBatch.instance_alpha(0.0, true), 0.0, "no shadow radius")
	assert_eq(ShadowBatch.instance_alpha(20.0, false), 0.0, "hidden")


# --- ProcTextures ----------------------------------------------------------------------------------------------------

func test_the_crate_is_gold_with_a_dark_one_px_outline() -> void:
	var img := ProcTextures.crate_image()
	assert_eq(img.get_size(), Vector2i(12, 12))
	for p in [Vector2i(0, 0), Vector2i(11, 0), Vector2i(0, 11), Vector2i(11, 11), Vector2i(5, 0), Vector2i(11, 6)]:
		assert_true(img.get_pixelv(p).is_equal_approx(ProcTextures.CRATE_OUTLINE), "outline at %s" % p)
	for p in [Vector2i(1, 1), Vector2i(10, 10), Vector2i(6, 6)]:
		assert_true(img.get_pixelv(p).is_equal_approx(ProcTextures.CRATE_FILL), "fill at %s" % p)
	assert_eq(ProcTextures.CRATE_FILL, Color("#c9a227"))
	assert_eq(ProcTextures.CRATE_OUTLINE, Color("#7a5c12"))


func test_the_stump_is_a_plain_trunk_and_both_textures_are_built_once() -> void:
	var img := ProcTextures.stump_image()
	assert_eq(img.get_size(), Vector2i(6, 10))
	for p in [Vector2i(0, 0), Vector2i(5, 9), Vector2i(3, 5)]:
		assert_true(img.get_pixelv(p).is_equal_approx(Color("#6b4a2f")), "trunk colour at %s" % p)
	assert_eq(ProcTextures.stump(), ProcTextures.stump())
	assert_eq(ProcTextures.crate(), ProcTextures.crate())
	assert_eq(ProcTextures.stump().get_size(), Vector2(6, 10))
	assert_eq(ProcTextures.crate().get_size(), Vector2(12, 12))
