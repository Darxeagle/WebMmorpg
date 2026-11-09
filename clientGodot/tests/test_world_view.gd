extends TestCase
## The world scene tree: packets in, one view node per entity out (spawn / respawn / despawn / clear), plus the
## token layering rules. Uses the real world.tscn.

var session: Session
var world: WorldView
var state: GameState


func before_each() -> void:
	session = Session.new()
	root.add_child(session)
	world = load("res://src/world/world.tscn").instantiate()
	root.add_child(world)
	world.bind(session)
	state = session.state
	state.begin_session(1)
	world.set_active(true)


func after_each() -> void:
	world.queue_free()
	session.queue_free()
	await root.get_tree().process_frame


func _feed(type: String, payload: Variant) -> void:
	session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _count(layer: String) -> int:
	var n := 0
	for child in world.get_node("%" + layer).get_children():
		if not child.is_queued_for_deletion():
			n += 1
	return n


func _npc(id: int, kind: String = "Monster") -> void:
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": 10, "maxHp": 10, "kind": kind, "pos": {"x": 5, "y": 5}})


func test_the_local_player_gets_a_self_view() -> void:
	assert_eq(_count("SelfLayer"), 1)
	var view := world.get_node("%SelfLayer").get_child(0) as PlayerActorView
	assert_not_null(view)
	assert_true(view.is_self)


func test_switching_character_replaces_the_self_view() -> void:
	state.begin_session(2)
	await root.get_tree().process_frame
	assert_eq(_count("SelfLayer"), 1, "the old self view is freed, not stacked")


func test_npc_spawn_creates_exactly_one_view_and_despawn_removes_it() -> void:
	_npc(-1)
	_npc(-2)
	assert_eq(_count("Npcs"), 2)
	_feed("NpcDespawn", {"objectId": -1})
	await root.get_tree().process_frame
	assert_eq(_count("Npcs"), 1)


func test_respawn_with_the_same_id_replaces_the_view() -> void:
	_npc(-1)
	_npc(-1)
	await root.get_tree().process_frame
	assert_eq(_count("Npcs"), 1, "NpcSpawn for a known id must not leave a duplicate token behind")


func test_other_players_loot_nodes_and_shots_each_get_a_view() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Log", "pos": {"x": 2, "y": 2}})
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 3, "y": 3}})
	_feed("ProjectileLaunch", {"projectileId": 3, "attackerId": 1, "targetId": 42, "origin": {"x": 0, "y": 0}, "launchTime": 0, "speed": 100})
	_feed("SkillshotLaunch", {"skillshotId": 4, "casterId": 1, "origin": {"x": 0, "y": 0}, "aimPoint": {"x": 9, "y": 0}, "launchTime": 0, "speed": 100})
	assert_eq(_count("Players"), 1)
	assert_eq(_count("GroundItems"), 1)
	assert_eq(_count("ResourceNodes"), 1)
	assert_eq(_count("Shots"), 2)
	_feed("ProjectileEnd", {"projectileId": 3})
	_feed("SkillshotEnd", {"skillshotId": 4})
	_feed("LootDespawn", {"objectId": 9})
	await root.get_tree().process_frame
	assert_eq(_count("Shots"), 0)
	assert_eq(_count("GroundItems"), 0)


func test_entering_a_new_session_clears_every_entity_view() -> void:
	_npc(-1)
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	state.begin_session(1)
	await root.get_tree().process_frame
	assert_eq(_count("Npcs"), 0)
	assert_eq(_count("Players"), 0)


func test_views_follow_their_model_each_frame() -> void:
	_npc(-1)
	var view := world.get_node("%Npcs").get_child(0) as NpcActorView
	var npc: NpcModel = state.world.npcs[-1]
	var now := Clock.now_ms() + Clock.offset_ms
	npc.set_move(Vector2(0, 0), Vector2(1000, 0), now - 500.0, now + 500.0)
	await root.get_tree().process_frame
	await root.get_tree().process_frame
	assert_true(view.ground_position().x > 300.0 and view.ground_position().x < 700.0, "mid-walk, got x=%s" % view.ground_position().x)


func test_camera_tracks_the_player() -> void:
	state.self_player.stop_at(Vector2(321, 654))
	await root.get_tree().process_frame
	await root.get_tree().process_frame
	assert_vec_almost(world.camera_focus(), Vector2(321, 654), 0.01)
	# The camera really looks at that point: it projects to the middle of the camera's viewport.
	var screen: Variant = world.world_to_screen(Vector2(321, 654))
	assert_not_null(screen)
	assert_vec_almost(screen, world.camera.get_viewport().get_visible_rect().size / 2.0, 1.0)
	# ...and a picker built on the same camera sends a click there back to the same ground point.
	assert_vec_almost(world.pick_at(screen).ground, Vector2(321, 654), 1.0)


func _npc_at(id: int, pos: Vector2) -> NpcActorView:
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": 10, "maxHp": 10, "kind": "Monster", "pos": {"x": pos.x, "y": pos.y}})
	return world.get_node("%Npcs").get_child(world.get_node("%Npcs").get_child_count() - 1) as NpcActorView


func _frames(n: int = 3) -> void:
	for i in n:
		await root.get_tree().process_frame


func test_clicking_an_npcs_body_picks_it_through_the_real_views() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	_npc_at(-4, Vector2(1000, 1000))
	await _frames()
	# (Offline there is no art, so the NPC is its fallback disc, about 20 px tall: aim at its middle.)
	var body: Variant = world.world_to_screen(Vector2(1000, 1000), 10.0)
	assert_not_null(body)
	var pick := world.pick_at(body)
	assert_eq(pick.hit(), {"kind": WorldModel.KIND_NPC, "id": -4})
	var ground: Variant = world.world_to_screen(Vector2(1400, 1000))
	assert_false(world.pick_at(ground).has_hit(), "empty ground")
	assert_vec_almost(world.pick_at(ground).ground, Vector2(1400, 1000), 1.0)


func test_the_wheel_zoom_reaches_the_token_style_and_the_projection() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	world.set_look(MapLook.PARCHMENT)
	await _frames()
	assert_almost(BillboardBody.style_zoom, MapLook.PARCHMENT.zoom, 1e-6, "the look's own zoom to start with")
	world.rig.set_user_zoom(2.0, true)   # zoom 0.8
	assert_almost(BillboardBody.style_zoom, 0.8, 1e-6, "the ink padding and the ring follow the wheel zoom")
	var mid := world.world_to_screen(Vector2(1000, 1100)) as Vector2
	assert_vec_almost(world.world_to_screen(Vector2(1000, 1000)) - mid, Vector2(0.0, -80.0), 1.0, "100 world px = 80 screen px at 0.8")
	world.rig.reset_zoom()
	for i in 300:
		world.rig.advance_zoom(1.0 / 60.0)
	assert_almost(BillboardBody.style_zoom, MapLook.PARCHMENT.zoom, 1e-6, "a settled glide applies the final zoom")
	world.rig.set_user_zoom(2.0, true)
	world.set_look(MapLook.PARCHMENT)   # a new map: back to the look's zoom
	assert_almost(BillboardBody.style_zoom, MapLook.PARCHMENT.zoom, 1e-6)


func test_top_down_picking_end_to_end_through_the_real_views() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	var back := _npc_at(-4, Vector2(1000, 1000))
	var front := _npc_at(-5, Vector2(1000, 1010))   # stands 10 px further down the screen, over the lower part of `back`
	world.set_look(MapLook.PARCHMENT)
	await _frames()
	assert_eq(world.camera.projection, Camera3D.PROJECTION_ORTHOGONAL, "the real world scene is orthographic")
	# World y -> screen: the focus (the player) is the middle, and server +y is screen-down at zoom px per world px.
	var zoom := MapLook.PARCHMENT.zoom
	var mid := world.world_to_screen(Vector2(1000, 1100)) as Vector2
	assert_vec_almost(mid, world.camera.get_viewport().get_visible_rect().size / 2.0, 1.0, "the player is in the middle of the screen")
	assert_vec_almost(world.world_to_screen(Vector2(1000, 1000)) - mid, Vector2(0.0, -100.0 * zoom), 1.0, "100 world px up = 100*zoom screen px up")
	# The click targets are padded in SCREEN px, so in world px they are 1/zoom bigger than at zoom 1.
	var pad_scale := 1.0 / zoom
	var back_reach := 1000.0 - WorldPicker._padded(back.pick_rect_px(), pad_scale).end.y    # world y of the highest clickable point
	var front_reach := 1010.0 - WorldPicker._padded(front.pick_rect_px(), pad_scale).end.y
	assert_almost(front_reach - back_reach, 10.0, 1e-3, "the same sprite 10 px lower reaches 10 px lower")
	# A point inside both rects: the front one (larger feet y) wins, though both are NPCs at one depth.
	var both := Vector2(1000, 1000.0)
	assert_eq(world.pick_at(world.world_to_screen(both)).hit(), {"kind": WorldModel.KIND_NPC, "id": -5}, "overlap: the one standing lower")
	# A point only the back sprite reaches (above the front one's padded rect).
	var only_back := Vector2(1000, back_reach + 5.0)
	assert_eq(world.pick_at(world.world_to_screen(only_back)).hit(), {"kind": WorldModel.KIND_NPC, "id": -4}, "its own top")
	assert_false(world.pick_at(world.world_to_screen(Vector2(1000, back_reach - 5.0))).has_hit(), "past its padded top")
	# Empty ground reports the server position under the cursor (the ortho ray lands straight down).
	var empty := world.pick_at(world.world_to_screen(Vector2(1400, 1000)))
	assert_false(empty.has_hit())
	assert_vec_almost(empty.ground, Vector2(1400, 1000), 1.0)
	assert_vec_almost(world.pick_at(world.world_to_screen(Vector2(700, 1300))).ground, Vector2(700, 1300), 1.0, "below and left of the player")
	# The stick maps screen-right to server +x and screen-up to server -y (no foreshortening straight down).
	var basis := world.camera.global_basis
	assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(1, 0)), Vector2(1, 0), 1e-4)
	assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(0, -1)), Vector2(0, -1), 1e-4)
	assert_vec_almost(WorldSpace.ground_dir_from_screen(basis, Vector2(0, 1)), Vector2(0, 1), 1e-4)


func test_a_tree_in_front_of_a_unit_fades_its_plate() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	var npc := _npc_at(-4, Vector2(1000, 1000))
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 1000, "y": 1006}})
	await _frames()
	assert_true(npc.is_occluded(), "the tree stands between the camera and the unit")
	_feed("ResourceNodeDespawn", {"objectId": 5})
	_feed("ResourceNodeSpawn", {"objectId": 6, "name": "Far oak", "available": true, "pos": {"x": 1400, "y": 1006}})
	await _frames()
	assert_false(npc.is_occluded(), "a tree off to the side hides nothing")


func test_a_plate_fades_only_under_a_tree_drawn_over_the_unit() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	var npc := _npc_at(-4, Vector2(1000, 1000))
	# (Offline the tree is its fallback disc, 22 px tall: a tree 4 px further down the screen covers the unit's plate probe, 16 px above its feet.)
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 1000, "y": 1004}})
	await _frames()
	assert_true(npc.is_occluded(), "top-down: the tree's feet are lower on the screen, so it is drawn over the unit")
	_feed("ResourceNodeDespawn", {"objectId": 5})
	_feed("ResourceNodeSpawn", {"objectId": 6, "name": "Back oak", "available": true, "pos": {"x": 1000, "y": 996}})
	await _frames()
	assert_false(npc.is_occluded(), "a tree whose feet are above the unit's is drawn under it, though its sprite reaches over the probe")
	_feed("ResourceNodeDespawn", {"objectId": 6})
	_feed("ResourceNodeSpawn", {"objectId": 7, "name": "Far oak", "available": true, "pos": {"x": 1400, "y": 1004}})
	await _frames()
	assert_false(npc.is_occluded(), "a tree off to the side covers nothing")


func test_a_wall_never_fades_a_plate() -> void:
	state.self_player.stop_at(Vector2(1000, 1100))
	state.world.set_map(MapModel.from_dict({"mapId": "t", "ground": [],
			"obstacles": [{"kind": "Wall", "points": [
				{"x": 900, "y": 1000}, {"x": 1100, "y": 1000}, {"x": 1100, "y": 1024}, {"x": 900, "y": 1024}]}]}))
	var npc := _npc_at(-4, Vector2(1000, 990))
	await _frames()
	assert_false(npc.is_occluded(), "straight down the wall is a flat footprint: no fade")


func test_inactive_world_is_hidden_and_not_processing() -> void:
	assert_true(world.camera.current, "the active world's camera is the current one")
	world.set_active(false)
	assert_false(world.visible)
	assert_eq(world.process_mode, Node.PROCESS_MODE_DISABLED)
	assert_false(world.camera.current)


func test_npc_outline_color_is_hostility() -> void:
	_npc(-1, "Civilian")
	var view := world.get_node("%Npcs").get_child(0) as NpcActorView
	assert_eq(view._outline_color(), Color("#3a9451"), "friendly = green")

	_feed("NpcSpawn", {"objectId": -2, "name": "Neutral", "hp": 1, "maxHp": 1, "kind": "Monster", "canAggro": false, "pos": {"x": 0, "y": 0}})
	_feed("NpcSpawn", {"objectId": -3, "name": "Hostile", "hp": 1, "maxHp": 1, "kind": "Monster", "canAggro": true, "pos": {"x": 0, "y": 0}})
	var neutral := world.get_node("%Npcs").get_child(1) as NpcActorView
	var hostile := world.get_node("%Npcs").get_child(2) as NpcActorView
	assert_eq(neutral._outline_color(), Color("#b8960c"))
	assert_eq(hostile._outline_color(), Color("#aa3333"))
	state.targeting.set_target(-3, true, false)
	assert_eq(hostile._outline_color(), Color("#ff3b3b"), "targeted hostile brightens")
	assert_true(hostile._is_selected())
	assert_false(neutral._is_selected())


func test_interact_target_selects_an_npc_without_brightening_it() -> void:
	_npc(-1, "Merchant")
	var view := world.get_node("%Npcs").get_child(0) as NpcActorView
	state.targeting.set_interact(TargetingState.INTERACT_NPC, -1)
	assert_true(view._is_selected())
	assert_false(view._is_targeted())


func test_player_outline_hue_comes_from_the_id() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	var view := world.get_node("%Players").get_child(0) as PlayerActorView
	var expected_hue := roundf(fposmod(42.0 * 137.508, 360.0)) / 360.0
	assert_almost(view._outline_color().h, expected_hue, 0.01)


func test_player_name_color_shows_pvp_status() -> void:
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": 1, "y": 1}})
	var view := world.get_node("%Players").get_child(0) as PlayerActorView
	assert_eq(view._name_color(), Color.WHITE)
	_feed("FlagStateChanged", {"actorId": 42, "isFlagged": true, "isPk": false})
	assert_eq(view._name_color(), Color("#c04cff"))
	_feed("FlagStateChanged", {"actorId": 42, "isFlagged": true, "isPk": true})
	assert_eq(view._name_color(), Color("#ff3b3b"), "PK wins over Flagged")


func test_depleted_resource_node_hides_its_art_layers() -> void:
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": 3, "y": 3}})
	var view := world.get_node("%ResourceNodes").get_child(0) as ResourceNodeView
	assert_true(view._layers_visible())
	_feed("ResourceNodeUpdate", {"objectId": 5, "available": false})
	assert_false(view._layers_visible(), "a gathered node shows just its stump")
