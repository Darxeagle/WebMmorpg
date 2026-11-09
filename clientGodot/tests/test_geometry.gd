extends TestCase
## Map geometry helpers: polygon-with-holes decomposition and token halo sizing integration.


func _square(x: float, y: float, size: float) -> PackedVector2Array:
	return PackedVector2Array([Vector2(x, y), Vector2(x + size, y), Vector2(x + size, y + size), Vector2(x, y + size)])


func _total_area(polys: Array) -> float:
	var total := 0.0
	for p in polys:
		total += PolygonFill.area(p)
	return total


func test_no_holes_is_unchanged_area() -> void:
	var regions := PolygonFill.subtract_holes(_square(0, 0, 100), [])
	assert_eq(regions.size(), 1)
	assert_almost(_total_area(regions), 10000.0)


func test_one_hole_area_is_outer_minus_hole() -> void:
	var regions := PolygonFill.subtract_holes(_square(0, 0, 100), [_square(30, 30, 40)])
	assert_almost(_total_area(regions), 10000.0 - 1600.0, 1.0)
	assert_true(regions.size() >= 2, "the cut through the hole splits the region")
	for r in regions:
		assert_false(Geometry2D.triangulate_polygon(r).is_empty(), "every piece must be a simple, drawable polygon")


func test_two_holes() -> void:
	var regions := PolygonFill.subtract_holes(_square(0, 0, 200), [_square(20, 20, 30), _square(120, 100, 40)])
	assert_almost(_total_area(regions), 40000.0 - 900.0 - 1600.0, 2.0)
	for r in regions:
		assert_false(Geometry2D.triangulate_polygon(r).is_empty())


func test_hole_outside_the_polygon_changes_nothing() -> void:
	var regions := PolygonFill.subtract_holes(_square(0, 0, 100), [_square(500, 500, 10)])
	assert_almost(_total_area(regions), 10000.0)


func test_degenerate_hole_is_ignored() -> void:
	var regions := PolygonFill.subtract_holes(_square(0, 0, 100), [PackedVector2Array([Vector2(1, 1), Vector2(2, 2)])])
	assert_almost(_total_area(regions), 10000.0)


func test_union_bounds_boxes_every_point_of_every_ring_and_is_empty_for_none() -> void:
	var box := PolygonFill.union_bounds([_square(0, 0, 10), PackedVector2Array(), _square(-5, 20, 10)])
	assert_eq(box, Rect2(-5, 0, 15, 30))
	assert_eq(PolygonFill.union_bounds([]), Rect2())
	assert_eq(PolygonFill.union_bounds([PackedVector2Array()]), Rect2())


func test_fill_runs_lists_the_cells_whose_centre_is_inside_clipped_to_the_grid() -> void:
	# A 20 x 20 square at the origin over a 4 x 4 grid of 10 px cells starting at (-10, -10): cells (1..2, 1..2) have their centres inside.
	var runs := PolygonFill.fill_runs(_square(0, 0, 20), Vector2(-10, -10), 10.0, 4, 4)
	assert_eq(Array(runs), [1, 1, 2, 2, 1, 2])
	# Clipped: the same square over a grid that only reaches (0, 0) to (10, 10) keeps cell (0, 0) only.
	assert_eq(Array(PolygonFill.fill_runs(_square(0, 0, 20), Vector2.ZERO, 10.0, 1, 1)), [0, 0, 0])
	assert_true(PolygonFill.fill_runs(PackedVector2Array([Vector2.ZERO, Vector2.ONE]), Vector2.ZERO, 10.0, 4, 4).is_empty(), "a degenerate ring fills nothing")


func test_perimeter_closes_the_ring() -> void:
	assert_almost(PolygonFill.perimeter(_square(0, 0, 10)), 40.0, 1e-4)


func test_real_hearthfield_map_polygons_all_triangulate() -> void:
	var path := ProjectSettings.globalize_path("res://").path_join("../shared/maps/hearthfield/hearthfield.client.json").simplify_path()
	if not FileAccess.file_exists(path):
		assert_true(true, "map data not present (running outside the repo), skipped")
		return
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	assert_true(data is Dictionary)
	var map := MapModel.from_dict(data)
	assert_true(map.ground.size() > 0)
	for g in map.ground:
		assert_false(Geometry2D.triangulate_polygon(g["points"]).is_empty(), "a ground zone must triangulate")
	for o in map.obstacles:
		if GroundMeshBuilder.is_fillable(o["points"]):
			assert_false(Geometry2D.triangulate_polygon(o["points"]).is_empty(), "an obstacle that is a real polygon must triangulate")
