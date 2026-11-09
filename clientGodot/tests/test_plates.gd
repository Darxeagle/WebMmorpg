extends TestCase
## Over-head plates: one TokenDraw per token on the world's WorldOverlay (npc, player, self, resource node, loot), placed
## at the rounded projection of the body centre (half a plate height up the billboard from the feet), following the
## entity and the camera, hidden off the screen, stacked by screen y, with offsets that grow from the projected half
## height; the occlusion fade (PlateFade). The real world.tscn runs in a 1600x900 SubViewport, so the framing (1 texel =
## 1 px at the followed point) does not depend on the headless root window.

const FOCUS := Vector2(2000, 1500)
const TOKEN_SCENE := "res://src/world/token_view.tscn"
const OVERLAY_SCENE := "res://src/world/world_overlay.tscn"

## A token that counts how often its plate draws it.
class CountingView:
	extends TokenView
	var draws := 0
	var spot := Vector2.ZERO

	func is_bound() -> bool:
		return true

	func _server_position() -> Vector2:
		return spot

	func draw_over(_canvas: CanvasItem) -> void:
		draws += 1


var viewport: SubViewport
var session: Session
var world: WorldView
var state: GameState
var overlay: WorldOverlay
var _loose: Array = []


func before_each() -> void:
	viewport = SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	session = Session.new()
	root.add_child(session)
	world = load("res://src/world/world.tscn").instantiate()
	viewport.add_child(world)
	world.bind(session)
	state = session.state
	state.begin_session(1)
	state.self_player.stop_at(FOCUS)
	world.set_active(true)
	MapFixtures.unit_zoom(world.rig)
	overlay = world.get_node("%Overlay") as WorldOverlay


func after_each() -> void:
	for n in _loose:
		if is_instance_valid(n):
			(n as Node).queue_free()
	_loose.clear()
	viewport.queue_free()
	session.queue_free()
	await root.get_tree().process_frame


func _feed(type: String, payload: Variant) -> void:
	session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _frames(n: int = 2) -> void:
	for i in n:
		await root.get_tree().process_frame


func _view(layer: String, index: int = 0) -> TokenView:
	var live: Array = []
	for child in world.get_node("%" + layer).get_children():
		if not child.is_queued_for_deletion():
			live.append(child)
	return live[index] as TokenView


func _spawn_npc(id: int, pos: Vector2) -> void:
	_feed("NpcSpawn", {"objectId": id, "name": "N%d" % id, "hp": 50, "maxHp": 100, "kind": "Monster", "canAggro": true,
			"pos": {"x": pos.x, "y": pos.y}})


## Where the test expects `view`'s plate: the rounded screen point half a plate height up the billboard from the feet.
func _expected_origin(view: TokenView) -> Vector2:
	var cam := world.camera
	var frame := WorldSpace.billboard_frame(cam.global_basis)
	var center := WorldSpace.billboard_point(view.ground_position(), frame, view._plate_height_px() * 0.5)
	return cam.unproject_position(center).round()


## The projected half height the test expects: from the body centre down to the feet, on screen.
func _expected_half(view: TokenView) -> float:
	var cam := world.camera
	var frame := WorldSpace.billboard_frame(cam.global_basis)
	var feet := cam.unproject_position(WorldSpace.to_3d(view.ground_position()))
	var center := cam.unproject_position(WorldSpace.billboard_point(view.ground_position(), frame, view._plate_height_px() * 0.5))
	return feet.y - center.y


# --- lifecycle -----------------------------------------------------------------------------------------------------

func test_every_bound_token_gets_one_plate_on_the_overlay() -> void:
	_spawn_npc(-1, FOCUS + Vector2(100, 0))
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": FOCUS.x - 100, "y": FOCUS.y}})
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": FOCUS.x, "y": FOCUS.y - 150}})
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Log", "pos": {"x": FOCUS.x + 50, "y": FOCUS.y + 100}})
	await _frames()
	var layers := ["Npcs", "Players", "ResourceNodes", "GroundItems", "SelfLayer"]
	assert_eq(overlay.plates().size(), layers.size(), "one plate per token, nothing else")
	for layer in layers:
		var view := _view(layer)
		var plate := view.plate()
		assert_not_null(plate, layer)
		if plate == null:
			continue
		assert_eq(plate.get_parent(), overlay, "%s: the plate lives on the overlay, not under the token" % layer)
		assert_eq(plate.view, view, layer)
		assert_true(plate.visible, "%s: shown once projected" % layer)
		assert_eq(view.find_children("*", "CanvasItem", true, false).size(), 0, "%s: nothing 2D under the token" % layer)


func test_a_plate_is_freed_with_its_token() -> void:
	_spawn_npc(-1, FOCUS)
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Log", "pos": {"x": FOCUS.x, "y": FOCUS.y}})
	await _frames()
	var npc_plate := _view("Npcs").plate()
	var loot_plate := _view("GroundItems").plate()
	assert_eq(overlay.plates().size(), 3)
	_feed("NpcDespawn", {"objectId": -1})
	_feed("LootDespawn", {"objectId": 9})
	await _frames(1)
	assert_false(is_instance_valid(npc_plate), "despawned npc: plate gone")
	assert_false(is_instance_valid(loot_plate), "despawned loot: plate gone")
	assert_eq(overlay.plates().size(), 1, "only the local player's")
	state.begin_session(1)
	await _frames(1)
	assert_eq(overlay.plates().size(), 1, "a new session: only the new self view's")
	assert_eq(overlay.plates()[0].view, _view("SelfLayer"))


func test_a_respawn_leaves_one_plate() -> void:
	_spawn_npc(-1, FOCUS)
	_spawn_npc(-1, FOCUS + Vector2(10, 0))
	await _frames()
	assert_eq(overlay.plates().size(), 2, "the replaced npc's plate went with it (+ the local player's)")


# --- placement -----------------------------------------------------------------------------------------------------

func test_the_plate_sits_on_the_projected_body_centre() -> void:
	_spawn_npc(-1, FOCUS + Vector2(240, -130))
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": FOCUS.x - 300, "y": FOCUS.y + 90}})
	await _frames()
	for layer in ["Npcs", "Players", "SelfLayer"]:
		var view := _view(layer)
		var plate := view.plate()
		assert_vec_almost(plate.position, _expected_origin(view), 1e-3, layer)
		assert_eq(plate.position, plate.position.round(), "%s: whole px (crisp text)" % layer)
	# The followed point is the middle of the screen: the self plate is 36 px (half the 72 px reference) above it.
	assert_vec_almost(_view("SelfLayer").plate().position, Vector2(800, 450 - 36), 1.0)


func test_the_plate_follows_its_entity_and_the_camera() -> void:
	_spawn_npc(-1, FOCUS + Vector2(200, 0))
	await _frames()
	var view := _view("Npcs")
	var npc: NpcModel = state.world.npcs[-1]
	var first := view.plate().position
	npc.stop_at(FOCUS + Vector2(-250, 120))
	await _frames()
	assert_vec_almost(view.plate().position, _expected_origin(view), 1e-3, "after the npc moved")
	assert_true(view.plate().position.distance_to(first) > 100.0, "it really moved")
	var moved := view.plate().position
	state.self_player.stop_at(FOCUS + Vector2(0, 200))
	await _frames()
	assert_vec_almost(view.plate().position, _expected_origin(view), 1e-3, "after the camera followed the player")
	assert_true(view.plate().position.distance_to(moved) > 100.0)


func test_actor_plates_share_one_row_and_loot_anchors_on_its_crate() -> void:
	_spawn_npc(-1, FOCUS + Vector2(-200, 60))
	_feed("PlayerSpawn", {"objectId": 42, "name": "Bob", "pos": {"x": FOCUS.x + 200, "y": FOCUS.y + 60}})
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Log", "pos": {"x": FOCUS.x, "y": FOCUS.y}})
	await _frames()
	assert_almost(_view("Npcs").plate().position.y, _view("Players").plate().position.y, 1.0,
			"a disc npc and a 72/73 px player at the same depth: the same plate row (to the rounded px)")
	var loot := _view("GroundItems") as GroundItemView
	assert_almost(loot._plate_height_px(), 12.0)
	assert_vec_almost(loot.plate().position, Vector2(800, 450 - 6), 1.0, "the crate's centre, 6 px above the followed point")


func test_plates_off_the_screen_are_hidden() -> void:
	# The camera looks straight down at 1 px = 1 px: 3000 px south is far below the 900 px high view.
	_spawn_npc(-1, FOCUS + Vector2(0, 3000))
	await _frames()
	var view := _view("Npcs")
	assert_false(view.plate().visible, "off the screen")
	(state.world.npcs[-1] as NpcModel).stop_at(FOCUS + Vector2(0, 100))
	await _frames()
	assert_true(view.plate().visible, "in front again")


func test_a_shown_plate_redraws_every_frame_and_a_hidden_one_does_not() -> void:
	var token: TokenView = (load(TOKEN_SCENE) as PackedScene).instantiate()
	token.set_script(CountingView)
	var counting := token as CountingView
	counting.spot = FOCUS + Vector2(50, 0)
	counting.overlay = overlay
	viewport.add_child(counting)
	_loose.append(counting)
	await _frames(4)
	assert_true(counting.plate().visible)
	assert_true(counting.draws >= 2, "draw_over runs every frame while shown (got %d)" % counting.draws)
	counting.spot = FOCUS + Vector2(0, 3000)   # off the screen
	await _frames(2)
	assert_false(counting.plate().visible)
	var hidden_at := counting.draws
	await _frames(3)
	assert_eq(counting.draws, hidden_at, "a hidden plate is not redrawn")


func test_nearer_plates_stack_on_top() -> void:
	_spawn_npc(-1, FOCUS + Vector2(0, -250))
	_spawn_npc(-2, FOCUS + Vector2(30, 250))
	await _frames()
	var far := _view("Npcs", 0).plate()
	var near := _view("Npcs", 1).plate()
	assert_true(near.position.y > far.position.y, "nearer = lower on screen")
	assert_true(near.z_index > far.z_index, "nearer = drawn on top")
	assert_eq(near.z_index, int(near.position.y), "z_index is the screen y")
	assert_eq(far.z_index, int(far.position.y))


# --- offsets -----------------------------------------------------------------------------------------------------------

func test_offsets_grow_from_the_projected_half_height() -> void:
	_spawn_npc(-1, FOCUS)
	_spawn_npc(-2, FOCUS + Vector2(0, -400))
	_spawn_npc(-3, FOCUS + Vector2(0, 400))
	await _frames()
	var me := _view("SelfLayer") as ActorView
	assert_almost(me.plate_half_px(), 36.0, 0.5, "at the followed point the 72 px reference is 72 px tall")
	for i in 3:
		var npc := _view("Npcs", i) as ActorView
		assert_almost(npc.plate_half_px(), _expected_half(npc), 1e-3, "measured on screen, npc %d" % i)
	assert_almost(_view("Npcs", 1).plate_half_px(), 36.0, 0.5, "orthographic: as tall 400 px north of the focus")
	assert_almost(_view("Npcs", 2).plate_half_px(), 36.0, 0.5, "and 400 px south of it")

	var view := _view("Npcs", 0) as NpcActorView
	view._plate_half_px = 36.0
	assert_eq(view.hp_bar_offset(), 72.0 / 2.0 + 4.0 + 6.0, "the old HP_BAR_OFFSET = 46")
	assert_eq(view.name_offset(), 72.0 / 2.0 + 4.0 + 6.0 + 6.0, "the old NAME_OFFSET = 52")
	assert_eq(view.mana_bar_offset(), 72.0 / 2.0 + 4.0 + 6.0 - 6.0, "the old MANA_BAR_OFFSET = 40")
	assert_eq(view.quest_indicator_offset(), 72.0 / 2.0 + 4.0 + 6.0 + 6.0 + 16.0, "the old QUEST_INDICATOR_OFFSET = 68")
	view._plate_half_px = 50.0
	assert_eq(view.hp_bar_offset(), 60.0)
	assert_eq(view.name_offset(), 66.0)
	assert_eq(view.mana_bar_offset(), 54.0)
	assert_eq(view.quest_indicator_offset(), 82.0)


func test_nodes_and_loot_label_under_their_feet() -> void:
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": FOCUS.x, "y": FOCUS.y}})
	_feed("LootSpawn", {"objectId": 9, "templateId": 14, "name": "Log", "pos": {"x": FOCUS.x, "y": FOCUS.y}})
	await _frames()
	var node := _view("ResourceNodes") as ResourceNodeView
	var loot := _view("GroundItems") as GroundItemView
	assert_almost(node.plate_half_px(), 36.0, 0.5)
	assert_eq(ResourceNodeView.NAME_GAP_PX, 2.0, "the name's baseline: 2 px under the feet (half + 2)")
	assert_almost(loot.plate_half_px(), 6.0, 0.5, "half the crate, not clamped up to the 8 px floor")
	assert_eq(GroundItemView.LABEL_GAP_PX, 14.0, "6 + 14 = the 2D client's 20 px under the crate's centre")


func test_an_unprojected_token_uses_its_nominal_half_height() -> void:
	var token: TokenView = (load(TOKEN_SCENE) as PackedScene).instantiate()
	assert_eq(token.plate_half_px(), 36.0)
	var loot: GroundItemView = (load("res://src/world/ground_item_view.tscn") as PackedScene).instantiate()
	assert_eq(loot.plate_half_px(), 6.0)
	token.free()
	loot.free()


# --- occlusion fade ------------------------------------------------------------------------------------------------

func test_set_occluded_fades_the_plate_and_back() -> void:
	_spawn_npc(-1, FOCUS)
	await _frames()
	var view := _view("Npcs")
	var plate := view.plate()
	var cam := world.camera
	assert_eq(view.plate_alpha(), 1.0)
	assert_false(view.is_occluded())
	view.set_occluded(true)
	assert_true(view.is_occluded())
	view.update_plate(cam, 0.05)
	assert_almost(view.plate_alpha(), 1.0 - 0.05 * PlateFade.RATE_PER_SEC, 1e-5, "fading")
	assert_almost(plate.modulate.a, view.plate_alpha(), 1e-5, "applied to the plate")
	view.update_plate(cam, 1.0)
	assert_almost(plate.modulate.a, PlateFade.OCCLUDED_ALPHA, 1e-5, "settled dim")
	assert_true(plate.visible, "dimmed, not hidden")
	view.set_occluded(false)
	view.update_plate(cam, 0.05)
	assert_almost(plate.modulate.a, PlateFade.OCCLUDED_ALPHA + 0.05 * PlateFade.RATE_PER_SEC, 1e-5, "coming back")
	view.update_plate(cam, 1.0)
	assert_almost(plate.modulate.a, 1.0, 1e-5)


func test_the_overlay_drives_the_fade_every_frame() -> void:
	_spawn_npc(-1, FOCUS)
	await _frames()
	var view := _view("Npcs")
	# WorldView decides occlusion every frame (a tree drawn 2 px in front of the unit covers the unit's probe point 16 px up its sprite).
	_feed("ResourceNodeSpawn", {"objectId": 5, "name": "Oak", "available": true, "pos": {"x": FOCUS.x, "y": FOCUS.y + 2.0}})
	# Real frame deltas: wait (at most 3 s of wall time) for the ~0.13 s fade to finish.
	var deadline := Time.get_ticks_msec() + 3000
	while view.plate().modulate.a > PlateFade.OCCLUDED_ALPHA + 1e-4 and Time.get_ticks_msec() < deadline:
		await root.get_tree().process_frame
	assert_almost(view.plate().modulate.a, PlateFade.OCCLUDED_ALPHA, 1e-4, "reached the dim alpha by itself")
	assert_almost(view.plate_alpha(), PlateFade.OCCLUDED_ALPHA, 1e-4)


func test_plates_far_outside_the_screen_are_not_shown() -> void:
	_spawn_npc(-1, FOCUS)
	_spawn_npc(-2, FOCUS + Vector2(6000, 0))
	await _frames()
	assert_true(_view("Npcs", 0).plate().visible, "on screen")
	assert_false(_view("Npcs", 1).plate().visible, "6000 px to the side of the camera")


func test_plate_fade_steps_toward_its_target_at_a_fixed_rate() -> void:
	assert_eq(PlateFade.target(false), PlateFade.VISIBLE_ALPHA)
	assert_eq(PlateFade.target(true), PlateFade.OCCLUDED_ALPHA)
	assert_eq(PlateFade.OCCLUDED_ALPHA, 0.2)
	assert_eq(PlateFade.VISIBLE_ALPHA, 1.0)
	assert_almost(PlateFade.step(1.0, true, 0.1), 1.0 - 0.1 * PlateFade.RATE_PER_SEC, 1e-6)
	assert_almost(PlateFade.step(0.2, false, 0.1), 0.2 + 0.1 * PlateFade.RATE_PER_SEC, 1e-6)
	assert_eq(PlateFade.step(1.0, true, 10.0), 0.2, "never overshoots")
	assert_eq(PlateFade.step(0.2, false, 10.0), 1.0)
	assert_eq(PlateFade.step(0.2, true, 0.5), 0.2, "stays put at its target")
	assert_eq(PlateFade.step(0.6, true, -1.0), 0.6, "a negative delta does nothing")
	assert_eq(PlateFade.step(0.6, false, 0.0), 0.6)
	var a := 1.0
	var frames := 0
	while a > PlateFade.OCCLUDED_ALPHA and frames < 1000:
		a = PlateFade.step(a, true, 1.0 / 60.0)
		frames += 1
	assert_true(frames >= 6 and frames <= 10, "a full fade takes ~0.13 s at 60 fps (got %d frames)" % frames)


# --- robustness ----------------------------------------------------------------------------------------------------

func test_a_token_without_overlay_or_camera_is_harmless() -> void:
	var bare: TokenView = (load(TOKEN_SCENE) as PackedScene).instantiate()
	root.add_child(bare)
	_loose.append(bare)
	await _frames()
	assert_null(bare.plate(), "no overlay: no plate")
	bare.set_occluded(true)
	bare.update_plate(null, 0.1)
	assert_null(bare.plate())

	var lone_overlay: WorldOverlay = (load(OVERLAY_SCENE) as PackedScene).instantiate()
	root.add_child(lone_overlay)
	_loose.append(lone_overlay)
	var token: TokenView = (load(TOKEN_SCENE) as PackedScene).instantiate()
	token.overlay = lone_overlay
	root.add_child(token)
	_loose.append(token)
	var plate := token.plate()
	assert_not_null(plate, "a plate as soon as it is in the tree")
	assert_eq(lone_overlay.plates().size(), 1)
	await _frames()
	assert_false(plate.visible, "unbound: nothing to show")
	token.update_plate(null, 0.1)
	assert_false(plate.visible, "no camera: hidden")
	root.remove_child(token)
	assert_null(token.plate(), "leaving the tree drops it")
	assert_eq(lone_overlay.plates().size(), 0)
	await _frames(1)
	assert_false(is_instance_valid(plate), "and frees it")


func test_the_overlay_sits_under_the_hud_and_hides_with_the_world() -> void:
	assert_eq(overlay.layer, 0, "below main.tscn's UI layer (1)")
	assert_true(overlay.visible)
	world.set_active(false)
	assert_false(overlay.visible, "the lobby hides the world and its plates")
	world.set_active(true)
	assert_true(overlay.visible)
