extends WorldTestCase
## Animated sprite sets in the real world scene: a synthetic set (ProcSpriteSet) injected with Assets.put_sprite_set under an
## NPC's art url (or as the bundled player set) makes TokenView draw ONE CELL of its atlas through BillboardBody's cell mode,
## chosen by the ActorAnimator from the model, while a token without a set (or whose sheets are not here yet) keeps the static
## path untouched. Also BillboardBody's cell mode on its own. (The static tokens: test_token_views.gd; the pure state machine:
## test_actor_animator.gd; the parser: test_sprite_set.gd.)
##
## The default synthetic set: 32x32 cells, rows S SE E NE N (W SW NW are those flipped), columns idle step_a step_b windup
## strike hit; clips idle / walk (step_a idle step_b idle, 8 fps) / attack (windup, strike) / hit. No gather clip.

const BODY_SCENE := "res://src/world/billboard_body.tscn"
const ART := "/art-cache/test_animated_npc.png"
## Columns of the default pose sheet.
const IDLE := 0
const STEP_A := 1
const WINDUP := 3
const STRIKE := 4
const HIT := 5
const NO_BOB := {"idle_bob_px": 0.0, "idle_bob_hz": 0.7, "walk_bob_px": 0.0}

var built: Dictionary = {}


func before_each() -> void:
	Assets.clear_sprite_sets()
	super()


func after_each() -> void:
	Assets.clear_sprite_sets()
	await super()


## A plain NPC without art (it stays a disc), for things to look at.
func _spawn_plain_npc(id: int, pos: Vector2) -> void:
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": 100, "maxHp": 100, "kind": "Monster", "canAggro": true,
			"pos": {"x": pos.x, "y": pos.y}})


## A sprite NPC: the static art is pre-seeded so nothing goes to the network, and (unless `register` is false) a synthetic set
## is registered under the same url.
func _spawn_animated_npc(id: int, pos: Vector2, options: Dictionary = {}, register: bool = true) -> NpcActorView:
	Assets._textures[ART] = _rgba(30, 72)
	if register:
		built = ProcSpriteSet.register(ART, options)
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": 100, "maxHp": 100, "kind": "Monster", "canAggro": true,
			"imageLink": ART, "pos": {"x": pos.x, "y": pos.y}})
	return _npc_view(id)


func _npc_view(id: int) -> NpcActorView:
	for child in world.get_node("%Npcs").get_children():
		if not child.is_queued_for_deletion() and (child as NpcActorView).npc.id == id:
			return child as NpcActorView
	return null


func _def() -> SpriteSetDef:
	return built["def"]


## What the body's cell must be for (column, row) of the set's first sheet.
func _cell(col: int, row: int) -> Rect2:
	return _def().cell_uv(0, col, row)


func _now() -> float:
	return Clock.server_now_ms()


# --- tokens in the world ------------------------------------------------------------------------------------------------

func test_an_npc_with_a_set_draws_one_cell_of_it() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200))
	await _frames(3)
	var body := _body(view)
	var shown := body.shown()
	var def := _def()
	var m := body.material_override as ShaderMaterial
	assert_eq(shown.get("mode"), &"cell")
	assert_eq(shown["body"], built["sheets"][0], "the set's atlas, not the static sprite")
	assert_null(shown["halo"], "animated sets have no halo")
	assert_eq(shown["cell"], _cell(IDLE, 0), "never moved: faces the viewer, idle")
	assert_false(shown["flip"])
	assert_almost(float(m.get_shader_parameter("halo_on")), 0.0)
	assert_eq(body.quad_rect_px(), def.quad_rect_px(), "the quad is the whole cell")
	assert_vec_almost(m.get_shader_parameter("quad_px"), Vector2(def.cell), 1e-4)
	assert_almost(float(m.get_shader_parameter("below_px")), (float(def.cell.y) - def.pivot.y) * def.scale, 1e-4)
	assert_true(body.visible)


func test_pick_ring_shadow_and_plate_come_from_the_set_and_never_follow_the_frame() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"cell": Vector2i(64, 64)})
	await _frames(2)
	var def := _def()
	var npc: NpcModel = state.world.npcs[-1]
	var now := _now()
	npc.set_move(Vector2(300, 200), Vector2(1950, 200), now - 500.0, now + 30000.0)   # walking east at about 55 px/s, the walk's ref_speed
	var picks: Array = []
	var cells := {}
	for step in 14:
		view._process(1.0 / 8.0)   # an eighth of a second per step: a new walk frame each time
		cells[_body(view).shown()["cell"]] = true
		picks.append([view.pick_rect_px(), _body(view).quad_rect_px(), view.shadow_radius_px()])
		await _frames(1)
	assert_true(cells.size() >= 3, "the walk cycle really changed the cell (%d distinct)" % cells.size())
	for entry in picks:
		assert_eq(entry[0], def.pick, "the clickable rect is the set's, not the frame's")
		assert_eq(entry[1], def.quad_rect_px())
		assert_almost(entry[2], TokenSizing.footprint_shadow_radius(def.footprint_px()), 1e-4)
	assert_eq(view._plate_height_px(), def.plate_height)
	assert_almost(view.plate_half_px(), def.plate_height * 0.5, 4.0, "the plate is anchored at the set's head height")
	state.targeting.set_target(-1, true, false)
	await _frames(2)
	assert_almost(float(_ring(view).shown().get("radius", 0.0)), def.footprint_px(), 1e-3, "the ring is the set's footprint")


# --- the NPC's own look (SpriteLook: scale, brightness, contrast, hue) ----------------------------------------------------

## An NPC the server drew from the set `wolf` (NpcSpawn `sprite`): the set is registered under its id, never under the art url.
func _spawn_wolf(id: int, sprite: Dictionary, pos: Vector2 = Vector2(300, 200)) -> NpcActorView:
	built = ProcSpriteSet.build({"id": "wolf", "cell": Vector2i(64, 64)})
	Assets.put_sprite_set_by_id("wolf", built["def"], built["sheets"])
	_feed("NpcSpawn", {"objectId": id, "name": "Wolf%d" % -id, "hp": 100, "maxHp": 100, "kind": "Monster", "canAggro": true,
			"sprite": sprite, "pos": {"x": pos.x, "y": pos.y}})
	return _npc_view(id)


func test_an_npc_the_server_names_a_set_for_draws_it_with_no_art_link_at_all() -> void:
	var view := _spawn_wolf(-1, {"set": "wolf"})
	await _frames(3)
	var shown := _body(view).shown()
	assert_eq(shown.get("mode"), &"cell")
	assert_eq(shown["body"], built["sheets"][0])
	assert_eq(_body(view).quad_rect_px(), _def().quad_rect_px(), "neutral look: the set as made")
	assert_null(_body(view).look, "a neutral look is no look")
	var m := _body(view).material_override as ShaderMaterial
	var on: Variant = m.get_shader_parameter("look_on")   # never written for a neutral look: the shader's own default (0) stands
	assert_true(on == null or float(on) < 0.5, "the shader skips the grade")


func test_the_scale_sizes_the_picture_the_clickable_rect_the_ring_the_shadow_and_the_plate() -> void:
	var view := _spawn_wolf(-1, {"set": "wolf", "scale": 0.5})
	await _frames(3)
	var def := _def()
	var body := _body(view)
	assert_eq(body.quad_rect_px(), Rect2(def.quad_rect_px().position * 0.5, def.quad_rect_px().size * 0.5), "half the quad around the feet")
	assert_eq(view.pick_rect_px(), Rect2(def.pick.position * 0.5, def.pick.size * 0.5), "what is clickable follows what is seen")
	var m := body.material_override as ShaderMaterial
	assert_vec_almost(m.get_shader_parameter("quad_px"), Vector2(def.cell) * 0.5, 1e-4)
	assert_almost(view.shadow_radius_px(), TokenSizing.footprint_shadow_radius(def.footprint_px() * 0.5), 1e-4)
	assert_eq(view._plate_height_px(), def.plate_height * 0.5)
	state.targeting.set_target(-1, true, false)
	await _frames(2)
	assert_almost(float(_ring(view).shown().get("radius", 0.0)), def.footprint_px() * 0.5, 1e-3)


func test_the_colour_numbers_reach_the_shader_and_the_scale_does_not_touch_them() -> void:
	var view := _spawn_wolf(-1, {"set": "wolf", "brightness": 0.75, "contrast": 1.2, "hue": 90})
	await _frames(3)
	var m := _body(view).material_override as ShaderMaterial
	assert_almost(float(m.get_shader_parameter("look_on")), 1.0)
	var grade: Vector4 = m.get_shader_parameter("look_grade")
	assert_almost(grade.x, 0.75)
	assert_almost(grade.y, 1.2)
	assert_almost(grade.z, 0.0, 1e-5, "cos 90 degrees")
	assert_almost(grade.w, 1.0, 1e-5, "sin 90 degrees")
	assert_eq(_body(view).quad_rect_px(), _def().quad_rect_px(), "scale 1: the size is the set's")


func test_two_wolves_of_one_set_have_their_own_looks() -> void:
	var cub := _spawn_wolf(-1, {"set": "wolf", "scale": 0.7, "brightness": 1.15}, Vector2(300, 200))
	var big := _spawn_wolf(-2, {"set": "wolf", "scale": 1.15, "brightness": 0.75, "hue": 150}, Vector2(400, 200))
	await _frames(3)
	assert_true(_body(cub).quad_rect_px().size.x < _body(big).quad_rect_px().size.x)
	var a: Vector4 = (_body(cub).material_override as ShaderMaterial).get_shader_parameter("look_grade")
	var b: Vector4 = (_body(big).material_override as ShaderMaterial).get_shader_parameter("look_grade")
	assert_true(a != b, "each body carries its own numbers")


func test_an_unchanged_look_pushes_nothing_after_the_first_frames() -> void:
	var view := _spawn_wolf(-1, {"set": "wolf", "scale": 0.7, "brightness": 1.1}, Vector2(300, 200))
	await _frames(3)
	var body := _body(view)
	var settled := body.revision
	await _frames(5)
	assert_eq(body.revision, settled, "a standing wolf writes no uniform")
	body.set_look(SpriteLook.from_wire({"scale": 0.7, "brightness": 1.1}))
	assert_eq(body.revision, settled, "the same look again does nothing")


func test_the_picker_clicks_the_sets_pick_rect() -> void:
	var view := _spawn_animated_npc(-1, Vector2(1000, 1000), {"motion": NO_BOB})
	state.self_player.stop_at(Vector2(900, 1000))   # the camera follows the player: keep the NPC in front of it
	await _frames(2)
	assert_not_null(view)
	var rect := _def().pick
	var inside: Variant = world.world_to_screen(Vector2(1000, 1000), rect.size.y * 0.5)
	assert_eq(world.pick_at(inside).hit(), {"kind": WorldModel.KIND_NPC, "id": -1})
	var beyond: Variant = world.world_to_screen(Vector2(1000, 1000), rect.size.y + 60.0)
	assert_eq(world.pick_at(beyond).hit(), {}, "well above the set's head: ground")


func test_an_actor_facing_east_shows_the_east_row_as_drawn_and_west_is_that_row_flipped() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": NO_BOB})
	var npc: NpcModel = state.world.npcs[-1]
	npc.facing_dir = Vector2(1, 0)   # looking at server +x
	await _frames(2)
	assert_eq(_body(view).shown()["cell"], _cell(IDLE, 2), "the camera never turns: east is the east row as drawn")
	assert_false(_body(view).shown()["flip"])
	npc.facing_dir = Vector2(-1, 0)
	await _frames(2)
	assert_eq(_body(view).shown()["cell"], _cell(IDLE, 2), "W is the east row...")
	assert_true(_body(view).shown()["flip"], "...flipped")


func test_an_unchanged_cell_pushes_nothing_to_the_material() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": NO_BOB})
	await _frames(3)
	var body := _body(view)
	var settled := body.revision
	await _frames(5)
	assert_eq(body.revision, settled, "a standing, unbobbing, unchanged actor writes no uniform")
	state.targeting.set_target(-1, true, false)
	await _frames(3)
	assert_eq(body.revision, settled, "the ring is another node: the body is not rewritten by a selection")
	assert_false(_ring(view).shown().is_empty())
	state.targeting.clear_target()
	await _frames(2)
	assert_eq(_ring(view).shown(), {})
	(state.world.npcs[-1] as NpcModel).facing_dir = Vector2(-1, 0)
	await _frames(2)
	assert_true(body.revision > settled, "turning to face west changes the cell")


func test_an_npc_without_a_set_runs_the_static_path_untouched() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {}, false)   # same art url, nothing registered for it
	await _frames(3)
	var body := _body(view)
	var shown := body.shown()
	var m := body.material_override as ShaderMaterial
	assert_eq(shown.get("mode"), &"texture", "the static sprite")
	assert_eq(shown["body"], Assets._textures[ART])
	assert_eq(view.pick_rect_px(), Rect2(-15, 0, 30, 72))
	assert_eq(body.quad_rect_px(), Rect2(-19, -4, 38, 80))
	assert_eq(view._plate_height_px(), TokenView.PLATE_HEIGHT_PX)
	assert_almost(float(m.get_shader_parameter("flip_h")), 0.0)
	assert_null(m.get_shader_parameter("body_cell"), "a static token never touches the cell: the shader's identity default stands")
	assert_eq(body.custom_aabb, AABB(Vector3.ONE * -BillboardBody.CULL_HALF_UNITS, Vector3.ONE * (2.0 * BillboardBody.CULL_HALF_UNITS)))
	var settled := body.revision
	await _frames(3)
	assert_eq(body.revision, settled, "and an unchanged static token still pushes nothing")


func test_the_static_art_stays_until_every_sheet_of_the_set_is_loaded() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {}, false)
	built = ProcSpriteSet.build()
	# The set is known but its sheet is not here (put_sprite_set with no textures): a res:// url fails at once, no network.
	var def := SpriteSetDef.from_dict(built["json"], "res://tests/none")
	Assets.put_sprite_set(ART, def, [])
	await _frames(3)
	assert_eq(_body(view).shown().get("mode"), &"texture", "sheet missing: the static sprite, no flash of a disc")
	var arrived: Array[Texture2D] = [built["sheets"][0]]
	Assets.put_sprite_set(ART, def, arrived)
	await _frames(2)
	assert_eq(_body(view).shown().get("mode"), &"cell", "the sheet arrived: the animated look takes over")
	assert_eq(_body(view).shown()["body"], built["sheets"][0])
	Assets.clear_sprite_sets()
	await _frames(2)
	var shown := _body(view).shown()
	assert_eq(shown.get("mode"), &"texture", "no set any more: the static sprite is pushed again, not left stale")
	assert_eq(shown["body"], Assets._textures[ART])
	assert_eq((_body(view).material_override as ShaderMaterial).get_shader_parameter("body_cell"), Vector4(0, 0, 1, 1))
	assert_eq(view._plate_height_px(), TokenView.PLATE_HEIGHT_PX)


func test_a_cast_shows_the_windup_pose_toward_the_target_then_the_strike() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": NO_BOB})
	_spawn_plain_npc(-2, Vector2(500, 200))
	var body := _body(view)
	var now := _now()
	state.hotbar.set_catalog([{"templateId": 20, "skillId": "auto_attack_melee", "name": "Attack", "class": "Combat"}])
	_feed("CastStarted", {"casterId": -1, "skillId": 20, "castStart": now - 100.0, "castEnd": now + 60000.0, "targetId": -2})
	await _frames(2)
	assert_eq(body.shown()["cell"], _cell(WINDUP, 2), "winding up, turned toward the victim in the east: the east row")
	_feed("CastInterrupted", {"casterId": -1, "skillId": 20, "reason": "interrupted"})
	await _frames(2)
	assert_eq(body.shown()["cell"], _cell(IDLE, 2), "interrupted: back to idle at once, still facing the victim")
	var later := _now()
	_feed("CastStarted", {"casterId": -1, "skillId": 20, "castStart": later - 400.0, "castEnd": later - 50.0, "targetId": -2})
	await _frames(1)
	assert_eq(body.shown()["cell"], _cell(STRIKE, 2), "castEnd just passed: the strike")


func test_a_hit_flinches() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": NO_BOB})
	await _frames(2)
	assert_eq(_body(view).shown()["cell"], _cell(IDLE, 0))
	_feed("CombatHit", {"attackerId": 1, "targetId": -1, "damage": 3, "targetHp": 90, "isDead": false})
	await _frames(1)
	assert_eq(_body(view).shown()["cell"], _cell(HIT, 0), "the hit pose, facing the viewer")


func test_a_walk_plays_the_cycle_on_the_row_it_heads_to() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": NO_BOB})
	var npc: NpcModel = state.world.npcs[-1]
	var now := _now()
	npc.set_move(Vector2(300, 200), Vector2(900, 200), now - 100.0, now + 600000.0)
	await _frames(2)
	assert_eq(_body(view).shown()["cell"], _cell(STEP_A, 2), "walking east: the first step on the east row")


func test_a_walking_token_rocks_about_its_feet_without_moving_what_is_clickable() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": {"idle_bob_px": 0.0, "idle_bob_hz": 0.7, "walk_bob_px": 0.0, "walk_sway_deg": 6.0}})
	var npc: NpcModel = state.world.npcs[-1]
	var now := _now()
	npc.set_move(Vector2(300, 200), Vector2(900, 200), now - 100.0, now + 600000.0)
	await _frames(2)
	var body := _body(view)
	var swings := {}
	for step in 24:
		view._process(0.05)
		swings[body.sway_rad] = true
		assert_eq(view.pick_rect_px(), _def().pick, "pick does not rock")
		assert_almost(float((body.material_override as ShaderMaterial).get_shader_parameter("sway_rad")), body.sway_rad, 1e-6)
	assert_true(swings.size() >= 3, "the walk really rocks (%s)" % [swings.keys()])


func test_the_bob_lifts_the_picture_but_not_what_is_clickable() -> void:
	var view := _spawn_animated_npc(-1, Vector2(300, 200), {"motion": {"idle_bob_px": 2.0, "idle_bob_hz": 1.0, "walk_bob_px": 4.0}})
	var body := _body(view)
	await _frames(2)
	var lifts := {}
	for step in 24:
		view._process(0.05)
		lifts[body.bob_px] = true
		assert_eq(view.pick_rect_px(), _def().pick, "pick does not bob")
		assert_eq(body.quad_rect_px(), _def().quad_rect_px(), "nor the quad's rect")
		assert_almost(float((body.material_override as ShaderMaterial).get_shader_parameter("lift_px")), body.bob_px, 1e-5)
		assert_eq(body.lift_px, 0.0)
	assert_true(lifts.size() >= 3, "the idle bob really moves (%s)" % [lifts.keys()])
	for px in lifts:
		assert_true(float(px) >= 0.0 and float(px) <= 2.0, "within the set's idle amplitude")


func test_every_player_wears_the_bundled_player_set_once_it_exists() -> void:
	await _frames(2)
	var me := _view("SelfLayer")
	assert_eq(_body(me).shown().get("mode"), &"texture", "no bundled set yet: the static sprite")
	assert_eq(_body(me).shown()["body"], PlayerActorView.SPRITE)
	var set_built := ProcSpriteSet.build()
	Assets.put_player_sprite_set(set_built["def"], set_built["sheets"])
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	await _frames(3)
	for view in [me, _view("Players")]:
		var shown := _body(view).shown()
		assert_eq(shown.get("mode"), &"cell", "%s animates" % view.name)
		assert_eq(shown["body"], set_built["sheets"][0])
	assert_almost(float(_ring(me).shown().get("radius", 0.0)), (set_built["def"] as SpriteSetDef).footprint_px(), 1e-3, "the white ring follows the set")
	Assets.put_no_player_sprite_set()
	await _frames(2)
	assert_eq(_body(me).shown().get("mode"), &"texture", "back to the fallback sprite")
	assert_eq(_body(me).shown()["body"], PlayerActorView.SPRITE)


func test_with_the_real_bundled_set_every_player_animates_it() -> void:
	Assets.clear_sprite_sets()   # forget the seam: the player set loads from res:// like in the game
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	await _frames(3)
	var def := Assets.player_sprite_set()
	assert_not_null(def, "the shipped Warlord set is bundled")
	for view in [_view("SelfLayer"), _view("Players")]:
		var shown := _body(view).shown()
		assert_eq(shown.get("mode"), &"cell", "%s wears the Warlord set" % view.name)
		assert_eq(shown["body"], Assets.sprite_sheet(def, 0), "%s draws the imported atlas" % view.name)
	assert_almost(float(_ring(_view("SelfLayer")).shown().get("radius", 0.0)), def.footprint_px(), 1e-3, "the white ring follows the set")


func test_a_resource_node_is_never_animated() -> void:
	# Nodes have no sets (a TokenView with no _sprite_set()): their static path is exactly as before.
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 400, "y": 400}})
	await _frames(2)
	assert_eq(_body(_view("ResourceNodes")).shown().get("mode"), &"disc")


# --- BillboardBody cell mode on its own ---------------------------------------------------------------------------------

func test_a_cell_body_pushes_the_sets_quad_and_the_cell() -> void:
	var set_built := ProcSpriteSet.build({"cell": Vector2i(64, 48), "scale": 0.5})
	var def: SpriteSetDef = set_built["def"]
	var body: BillboardBody = _loose_node(BODY_SCENE)
	var cell := def.cell_uv(0, 2, 3)
	body.show_cell(set_built["sheets"][0], def, cell, true)
	var m := body.material_override as ShaderMaterial
	assert_eq(body.shown(), {"mode": &"cell", "body": set_built["sheets"][0], "halo": null, "flip": true, "cell": cell})
	assert_vec_almost(m.get_shader_parameter("quad_px"), Vector2(32, 24), 1e-4, "cell x scale")
	assert_almost(float(m.get_shader_parameter("below_px")), (float(def.cell.y) - def.pivot.y) * def.scale, 1e-4)
	assert_eq(m.get_shader_parameter("body_cell"), Vector4(cell.position.x, cell.position.y, cell.size.x, cell.size.y))
	assert_eq(m.get_shader_parameter("body_uv_rect"), Vector4(0, 0, 1, 1), "the sprite fills the quad")
	assert_almost(float(m.get_shader_parameter("halo_on")), 0.0)
	assert_almost(float(m.get_shader_parameter("flip_h")), 1.0)
	assert_eq(body.quad_rect_px(), def.quad_rect_px())
	assert_eq(body.pick_rect_px(), def.pick)
	assert_true(body.visible)


func test_set_cell_writes_only_what_changed_and_only_in_cell_mode() -> void:
	var set_built := ProcSpriteSet.build()
	var def: SpriteSetDef = set_built["def"]
	var body: BillboardBody = _loose_node(BODY_SCENE)
	var sheet: Texture2D = set_built["sheets"][0]
	body.set_cell(sheet, def.cell_uv(0, 1, 1), true)
	assert_eq(body.shown(), {}, "a hidden body ignores it")
	body.show_cell(sheet, def, def.cell_uv(0, 0, 0), false)
	var settled := body.revision
	body.set_cell(sheet, def.cell_uv(0, 0, 0), false)
	assert_eq(body.revision, settled, "same cell, same flip: nothing")
	body.set_cell(sheet, def.cell_uv(0, 2, 0), false)
	assert_eq(body.revision, settled + 1)
	body.set_cell(sheet, def.cell_uv(0, 2, 0), true)
	assert_eq(body.revision, settled + 2, "only the flip changed")
	assert_true(body.shown()["flip"])
	var other: Texture2D = ProcSpriteSet.build()["sheets"][0]
	body.set_cell(other, def.cell_uv(0, 2, 0), true)
	assert_eq(body.revision, settled + 3, "another sheet")
	assert_eq(body.shown()["body"], other)


func test_leaving_cell_mode_restores_the_plain_sprite_look() -> void:
	var set_built := ProcSpriteSet.build()
	var def: SpriteSetDef = set_built["def"]
	var sheet: Texture2D = set_built["sheets"][0]
	var body: BillboardBody = _loose_node(BODY_SCENE)
	var m := body.material_override as ShaderMaterial
	body.show_cell(sheet, def, def.cell_uv(0, 3, 2), true)
	body.set_bob(2.0)
	body.show_texture(_rgba(30, 72), null, false, Color.WHITE)
	assert_eq(m.get_shader_parameter("body_cell"), Vector4(0, 0, 1, 1), "the whole texture again")
	assert_almost(float(m.get_shader_parameter("flip_h")), 0.0)
	assert_almost(float(m.get_shader_parameter("lift_px")), 0.0, 1e-6, "the bob goes with the set")
	assert_eq(body.shown()["mode"], &"texture")
	body.show_cell(sheet, def, def.cell_uv(0, 0, 0), false)
	body.show_disc(8.0, Color.RED, Color.DARK_RED)
	assert_eq(m.get_shader_parameter("body_cell"), Vector4(0, 0, 1, 1))
	body.show_cell(sheet, def, def.cell_uv(0, 0, 0), false)
	body.hide_body()
	assert_eq(body.shown(), {})
	assert_eq(m.get_shader_parameter("body_cell"), Vector4(0, 0, 1, 1))


func test_the_bob_is_added_to_the_lift_but_moves_only_the_picture() -> void:
	var set_built := ProcSpriteSet.build()
	var def: SpriteSetDef = set_built["def"]
	var body: BillboardBody = _loose_node(BODY_SCENE)
	body.show_cell(set_built["sheets"][0], def, def.cell_uv(0, 0, 0), false)
	var m := body.material_override as ShaderMaterial
	var quad := body.quad_rect_px()
	var pick := body.pick_rect_px()
	var settled := body.revision
	body.set_bob(1.5)
	assert_almost(float(m.get_shader_parameter("lift_px")), 1.5)
	assert_eq(body.revision, settled + 1)
	assert_eq([body.quad_rect_px(), body.pick_rect_px()], [quad, pick], "the rects stay on the ground")
	body.set_bob(1.5)
	assert_eq(body.revision, settled + 1, "an unchanged bob pushes nothing")
	body.set_lift(10.0)
	assert_almost(float(m.get_shader_parameter("lift_px")), 11.5, 1e-5, "lift and bob add up in the shader")
	assert_eq(body.pick_rect_px(), Rect2(pick.position + Vector2(0, 10), pick.size), "but only the lift moves the rects")
	body.set_bob(0.0)
	assert_almost(float(m.get_shader_parameter("lift_px")), 10.0, 1e-5)


func test_a_cell_bigger_than_the_default_culling_box_grows_it() -> void:
	# One pose and one direction: a sheet may not be longer than 2048 texels (SpriteSetDef.SHEET_MAX_PX).
	var set_built := ProcSpriteSet.build({"cell": Vector2i(512, 512), "poses": ["idle"], "stored": ["S"]})
	var body: BillboardBody = _loose_node(BODY_SCENE)
	body.show_cell(set_built["sheets"][0], set_built["def"], (set_built["def"] as SpriteSetDef).cell_uv(0, 0, 0), false)
	assert_true(body.custom_aabb.has_point(Vector3(2.5, 2.5, 0.0)), "a 512 px quad around the feet stays in the box")
	body.show_disc(8.0, Color.RED, Color.DARK_RED)
	assert_eq(body.custom_aabb.size, Vector3.ONE * 3.0, "and a small token is back to the default box")
