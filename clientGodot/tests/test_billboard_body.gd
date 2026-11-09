extends TestCase
## BillboardBody's draw order: a body sorts by its feet (sorting_offset grows with the feet's server y) and ticks every frame to follow them.
## (The shader's maths: test_token_views.gd; which side of a tie the offset resolves to: tools/sort_probe.gd.)

const BODY_SCENE := "res://src/world/billboard_body.tscn"

var _nodes: Array[Node] = []


func after_each() -> void:
	await MapFixtures.free_nodes(_nodes, root.get_tree())


## A disc body standing at server position `at`, in the tree.
func _body(at: Vector2) -> BillboardBody:
	var body: BillboardBody = (load(BODY_SCENE) as PackedScene).instantiate()
	body.position = WorldSpace.to_3d(at)
	root.add_child(body)
	_nodes.append(body)
	body.show_disc(10.0, Color.RED, Color.BLACK)
	return body


func _frames(n: int = 2) -> void:
	for i in n:
		await root.get_tree().process_frame


func test_a_body_ticks_every_frame_to_sort_by_its_feet() -> void:
	var body := _body(Vector2(500, 700))
	assert_true(body.is_processing())
	await _frames()
	assert_almost(body.sorting_offset, WorldSpace.sort_offset(WorldSpace.to_3d(Vector2(500, 700)).z), 1e-4)


func test_a_body_sorts_by_its_feet_so_the_lower_one_draws_on_top() -> void:
	var north := _body(Vector2(500, 700))
	var mid := _body(Vector2(500, 712))
	var south := _body(Vector2(500, 724))
	await _frames()
	assert_true(north.sorting_offset < mid.sorting_offset and mid.sorting_offset < south.sorting_offset, "monotonic in the feet's server y")
	assert_almost(mid.sorting_offset - north.sorting_offset, 12.0, 1e-3, "12 px apart, 12 offset units")
	assert_almost(south.sorting_offset, WorldSpace.sort_offset(WorldSpace.to_3d(Vector2(500, 724)).z), 1e-4)


func test_a_body_that_walks_south_overtakes_the_one_it_was_behind() -> void:
	var still := _body(Vector2(500, 700))
	var walker := _body(Vector2(500, 690))
	await _frames()
	assert_true(walker.sorting_offset < still.sorting_offset)
	walker.position = WorldSpace.to_3d(Vector2(500, 710))
	await _frames()
	assert_true(walker.sorting_offset > still.sorting_offset, "the offset follows the feet every frame")
