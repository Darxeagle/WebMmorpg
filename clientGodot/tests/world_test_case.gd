class_name WorldTestCase
extends TestCase
## Base for the tests that run inside the real world scene (test_token_views.gd, test_animated_tokens.gd): before each test a
## Session is bound to a fresh world.tscn (WorldView) with a begun session and an active world, and after it everything is
## freed. Fields: `session`, `world`, `state`. Helpers: _feed (a packet through the router, as the network would deliver it),
## _frames, _view / _body / _ring (the live token in a layer and its parts), _loose_node (a scene added beside the world, freed
## with it) and _rgba (a blank texture). A test file that needs more in before_each / after_each overrides them and calls
## super() (and `await super()` in after_each). Not run by itself: the runner only picks up tests/test_*.gd.

var session: Session
var world: WorldView
var state: GameState
var _loose: Array = []
var _saved_player_set := ""


func before_each() -> void:
	# The player set is a setting (--player-set=...): the world tests run against the default one whatever the machine's command line / cfg says.
	_saved_player_set = Config.player_set
	Config.set_player_set(Config.DEFAULT_PLAYER_SET)
	# The shipped player set is bundled with the client: a world test starts from the static player sprite unless it installs a set.
	Assets.put_no_player_sprite_set()
	session = Session.new()
	root.add_child(session)
	world = load("res://src/world/world.tscn").instantiate()
	root.add_child(world)
	world.bind(session)
	state = session.state
	state.begin_session(1)
	world.set_active(true)
	MapFixtures.unit_zoom(world.rig)   # the world's own look is top-down: 1 world px = 1 screen px, as the figures below assume


func after_each() -> void:
	for n in _loose:
		(n as Node).queue_free()
	_loose.clear()
	world.queue_free()
	session.queue_free()
	Config.set_player_set(_saved_player_set)
	await root.get_tree().process_frame


func _feed(type: String, payload: Variant) -> void:
	session.router.dispatch(JSON.parse_string(JSON.stringify({"type": type, "payload": payload})))


func _frames(n: int = 2) -> void:
	for i in n:
		await root.get_tree().process_frame


## The live (not dying) view in a layer; the first one by default.
func _view(layer: String, index: int = 0) -> TokenView:
	var live: Array = []
	for child in world.get_node("%" + layer).get_children():
		if not child.is_queued_for_deletion():
			live.append(child)
	return live[index] as TokenView


func _body(view: TokenView) -> BillboardBody:
	return view.get_node("%Body") as BillboardBody


func _ring(view: TokenView) -> GroundMarker:
	return view.get_node("%Ring") as GroundMarker


func _rgba(w: int, h: int) -> Texture2D:
	return ImageTexture.create_from_image(Image.create_empty(w, h, false, Image.FORMAT_RGBA8))


func _loose_node(path: String) -> Node:
	var node: Node = (load(path) as PackedScene).instantiate()
	root.add_child(node)
	_loose.append(node)
	return node
