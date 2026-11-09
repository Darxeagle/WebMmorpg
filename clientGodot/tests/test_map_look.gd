extends TestCase
## MapLook: the one parchment profile, a variant built with `make`, and the plumbing of a look through WorldView to the camera and the ground.
## The pictures are the gallery's job (look_<id>_<view>).

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


func _map(id: String, look := "") -> MapModel:
	var map := MapFixtures.ground_map([[MapFixtures.square(0, 0, 400), MapFixtures.colour("meadow")]])
	map.map_id = id
	map.look = look
	return map


## A look that is not the parchment one: no background, zoom 1, no marks.
func _plain() -> MapLook:
	return MapLook.make(&"plain", MapLook.NO_BACKGROUND)


func test_the_parchment_look_is_the_paper_profile_with_its_marks() -> void:
	var look := MapLook.PARCHMENT
	assert_eq(look.id, &"parchment", "the tools write overview_parchment.png")
	assert_true(look.has_background())
	assert_eq(look.background, MapLook.PAPER)
	assert_almost(look.background.a, 1.0, 0.0, "an opaque paper colour")
	assert_almost(look.zoom, MapLook.PARCHMENT_ZOOM, 0.0, "zoomed out")
	assert_eq(look.flat_relax, MapLook.PARCHMENT_FLAT_RELAX)
	assert_eq(look.tokens, TokenStyle.DEFAULT)


func test_make_builds_a_bare_variant() -> void:
	var look := MapLook.make(&"above", MapLook.PAPER, 0.5)
	assert_eq(look.id, &"above")
	assert_true(look.has_background())
	assert_almost(look.zoom, 0.5, 0.0)
	assert_eq(look.flat_relax, 0)
	var plain := _plain()
	assert_false(plain.has_background())
	assert_almost(plain.zoom, 1.0, 0.0, "zoom defaults to 1")
	assert_eq(plain.tokens, TokenStyle.DEFAULT)


func test_with_setters_return_the_look_itself() -> void:
	var look := _plain()
	assert_true(look.with_flat_relax(3) == look)
	assert_eq(look.flat_relax, 3)


func test_the_environment_paints_the_looks_own_background_or_the_fallback() -> void:
	var env := MapLook.PARCHMENT.make_environment()
	assert_not_null(env)
	assert_eq(env.background_mode, Environment.BG_COLOR)
	assert_eq(env.background_color, MapLook.PAPER)
	assert_null(_plain().make_environment(), "no background and no fallback: the camera keeps the world's own")
	var fallback := _plain().make_environment(Color(0.2, 0.3, 0.4, 1.0))
	assert_eq(fallback.background_color, Color(0.2, 0.3, 0.4, 1.0), "the fallback stands in")
	assert_eq(MapLook.PARCHMENT.make_environment(Color(0.2, 0.3, 0.4, 1.0)).background_color, MapLook.PAPER, "the look's own wins")


# --- the plumbing: WorldView hands the look to the camera and the ground -----------------------------------------

func _world() -> WorldView:
	var world: WorldView = load("res://src/world/world.tscn").instantiate()
	root.add_child(world)
	_nodes.append(world)
	return world


func test_a_new_world_is_in_the_parchment_look() -> void:
	var world := _world()
	assert_true(world.current_look() == MapLook.PARCHMENT)
	assert_not_null(world.camera.environment)


func test_set_look_reaches_the_rig_and_the_ground() -> void:
	var world := _world()
	var plain := _plain()
	world.set_look(plain)
	assert_true(world.current_look() == plain)
	assert_null(world.camera.environment)
	assert_true((world.get_node("%Ground") as GroundView).current_look() == plain)
	world.set_look(null)
	assert_true(world.current_look() == MapLook.PARCHMENT, "null = the parchment look")
	assert_not_null(world.camera.environment)
	assert_true((world.get_node("%Ground") as GroundView).current_look() == MapLook.PARCHMENT)


func test_the_look_reaches_the_camera_zoom() -> void:
	var world := _world()
	assert_eq(world.camera.projection, Camera3D.PROJECTION_ORTHOGONAL, "orthographic")
	assert_almost(world.rig.effective_zoom(), MapLook.PARCHMENT.zoom, 1e-6, "at the look's own zoom")


func test_a_map_change_applies_the_parchment_look_whatever_the_file_says_and_an_inactive_world_goes_back() -> void:
	var session := Session.new()
	root.add_child(session)
	_nodes.append(session)
	var world := _world()
	world.bind(session)
	session.state.begin_session(1)
	world.set_active(true)
	world.set_look(_plain())
	session.state.world.set_map(_map("walled_town", "parchment"))
	assert_true(world.current_look() == MapLook.PARCHMENT, "the map change resets the look")
	assert_true((world.get_node("%Ground") as GroundView).current_look() == MapLook.PARCHMENT, "set before the ground's set_map")
	session.state.world.set_map(_map("hearthfield"))
	assert_true(world.current_look() == MapLook.PARCHMENT, "a map without a look key is parchment too")
	session.state.world.set_map(_map("other", "sepia"))
	assert_true(world.current_look() == MapLook.PARCHMENT, "the file's `look` is ignored")
	world.set_look(_plain())
	world.set_active(false)
	assert_true(world.current_look() == MapLook.PARCHMENT, "an inactive world resets the look")
