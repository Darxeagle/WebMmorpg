extends TestCase
## ParchmentPaper (pure): the paper quad's rectangle and triangles, and the blurred territory mask the parchment ground shaders fade their
## alpha with. Plus the shaders' agreement with the constants (the files are read as text: shaders compile only in real renders).

const PAPER_SHADER_PATH := "res://src/world/shaders/paper_parchment.gdshader"
const TERRITORY_INC_PATH := "res://src/world/shaders/parchment_territory.gdshaderinc"


func _bounds() -> Rect2:
	return Rect2(0, 0, 4000, 3000)


## The mask value (0..255) at server point `p`.
func _value_at(mask: Dictionary, p: Vector2) -> int:
	var image: Image = mask["image"]
	var rect: Rect2 = mask["rect"]
	var cell: float = mask["cell_px"]
	var cx := clampi(floori((p.x - rect.position.x) / cell), 0, image.get_width() - 1)
	var cy := clampi(floori((p.y - rect.position.y) / cell), 0, image.get_height() - 1)
	return int(image.get_pixel(cx, cy).r * 255.0 + 0.5)


func test_the_paper_quad_reaches_far_past_the_ground() -> void:
	var rect := ParchmentPaper.quad_rect(_bounds())
	assert_eq(rect.position, _bounds().position - Vector2.ONE * ParchmentPaper.PAPER_MARGIN_PX)
	assert_eq(rect.size, _bounds().size + Vector2.ONE * 2.0 * ParchmentPaper.PAPER_MARGIN_PX)
	assert_true(ParchmentPaper.PAPER_MARGIN_PX > 2.0 * 2300.0, "a camera at the edge sees half a parchment view (about 2300 px) beyond it, twice over")


func test_the_quad_is_two_front_facing_triangles_on_the_ground() -> void:
	var rect := Rect2(-500, -400, 1000, 800)
	var arrays := ParchmentPaper.quad_arrays(rect)
	var vertices: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
	var indices: PackedInt32Array = arrays[Mesh.ARRAY_INDEX]
	assert_eq(vertices.size(), 4)
	assert_eq(indices.size(), 6)
	var area := 0.0
	for t in range(0, 6, 3):
		var a := WorldSpace.to_world(vertices[indices[t]])
		var b := WorldSpace.to_world(vertices[indices[t + 1]])
		var c := WorldSpace.to_world(vertices[indices[t + 2]])
		var twice := (b - a).cross(c - a)
		assert_true(twice > 0.0, "wound like the ground fills: a positive shoelace area in server px")
		area += twice / 2.0
	assert_almost(area, rect.get_area(), 0.5, "the two triangles tile the rectangle")
	for v in vertices:
		assert_eq(v.y, 0.0, "on the ground plane")
	var box := Rect2(WorldSpace.to_world(vertices[0]), Vector2.ZERO)
	for v in vertices:
		box = box.expand(WorldSpace.to_world(v))
	assert_true(box.is_equal_approx(rect), "the corners are the rectangle's")


func test_the_mask_rect_is_whole_cells_around_the_bounds_with_a_margin() -> void:
	var rect := ParchmentPaper.mask_rect(_bounds())
	assert_true(rect.encloses(_bounds().grow(ParchmentPaper.MASK_MARGIN_PX)), "bounds plus the blur's room")
	var cell := ParchmentPaper.effective_cell(rect)
	assert_almost(fposmod(rect.size.x, cell), 0.0, 0.01, "a whole number of cells across")
	assert_almost(fposmod(rect.size.y, cell), 0.0, 0.01, "and down")


func test_a_huge_map_coarsens_the_cells_instead_of_growing_the_image() -> void:
	var huge := Rect2(0, 0, 100000, 60000)
	var rect := ParchmentPaper.mask_rect(huge)
	var cell := ParchmentPaper.effective_cell(rect)
	assert_true(cell > ParchmentPaper.CELL_PX)
	assert_true(rect.size.x / cell <= ParchmentPaper.MAX_CELLS + 1.0)
	assert_eq(ParchmentPaper.effective_cell(Rect2(0, 0, 1000, 1000)), ParchmentPaper.CELL_PX, "a small map keeps the base cell")


func test_coverage_marks_the_cells_whose_centre_is_inside_a_ring() -> void:
	var ring := MapFixtures.square(100, 100, 200)
	var field := ParchmentPaper.coverage([ring], Vector2.ZERO, 50.0, 10, 10)
	assert_eq(field[2 * 10 + 2], 1.0, "the cell centred at (125, 125)")
	assert_eq(field[5 * 10 + 5], 1.0, "(275, 275) is the last cell inside")
	assert_eq(field[7 * 10 + 7], 0.0, "(375, 375) is outside the ring")
	assert_eq(field[1 * 10 + 1], 0.0, "(75, 75) is outside")
	var count := 0
	for v in field:
		count += int(v)
	assert_eq(count, 16, "a 200 px square is 4 x 4 cells of 50 px")


func test_coverage_is_the_union_of_overlapping_rings_and_ignores_winding_and_degenerate_rings() -> void:
	var a := MapFixtures.square(0, 0, 200)
	var b := MapFixtures.reversed(MapFixtures.square(100, 0, 200))
	var field := ParchmentPaper.coverage([a, b, PackedVector2Array([Vector2(0, 0), Vector2(10, 10)])], Vector2.ZERO, 50.0, 8, 8)
	var count := 0
	for v in field:
		count += int(v)
	assert_eq(count, 4 * 6, "300 x 200 px: 6 x 4 cells, once each, whichever way a ring is wound")


func test_the_mask_is_full_inside_empty_far_outside_and_half_at_a_straight_edge() -> void:
	var big := Rect2(0, 0, 6000, 6000)
	var mask := ParchmentPaper.territory_mask([MapFixtures.square(0, 0, 6000)], big)
	var image: Image = mask["image"]
	assert_eq(image.get_format(), Image.FORMAT_R8, "one 8-bit channel: no float texture needed on the web")
	assert_eq(_value_at(mask, Vector2(3000, 3000)), 255, "deep inside")
	assert_eq(_value_at(mask, Vector2(-800, 3000)), 0, "far outside")
	var edge := _value_at(mask, Vector2(5.0, 3000.0))
	assert_true(edge > 90 and edge < 175, "about half at the edge, got %d" % edge)
	var last := -1
	for x in [-600.0, -300.0, 0.0, 300.0, 600.0, 900.0, 1500.0]:
		var v := _value_at(mask, Vector2(x, 3000))
		assert_true(v >= last, "a monotonic rise toward the inside (x = %d: %d after %d)" % [int(x), v, last])
		last = v
	assert_true(_value_at(mask, Vector2(-100, 3000)) < _value_at(mask, Vector2(300, 3000)))


func test_the_fade_falls_over_a_few_hundred_px_not_a_line() -> void:
	var big := Rect2(0, 0, 8000, 8000)
	var mask := ParchmentPaper.territory_mask([MapFixtures.square(0, 0, 8000)], big)
	var near := 0
	var far := 0
	for x in range(-1000, 1500, 40):
		var v := _value_at(mask, Vector2(float(x), 4000.0))
		if v > 40 and v < 215:
			near += 1
		far = maxi(far, v)
	assert_true(near * 40 >= 300, "the 40..215 band (the visible fade) is at least 300 px wide, got %d px" % (near * 40))
	assert_eq(far, 255)


func test_no_rings_no_image() -> void:
	var mask := ParchmentPaper.territory_mask([], _bounds())
	assert_null(mask["image"])
	assert_true((mask["rect"] as Rect2).has_area())


func test_a_territory_mask_of_the_real_walled_town_is_a_small_image() -> void:
	var map := MapFixtures.real_map("walled_town")
	if map == null:
		return
	var rings: Array = []
	var bounds := Rect2()
	for zone in map.ground_zones():
		var ring: PackedVector2Array = zone["points"]
		var box := PolygonFill.bounds(ring)
		bounds = box if rings.is_empty() else bounds.merge(box)
		rings.append(ring)
	var started := Time.get_ticks_msec()
	var mask := ParchmentPaper.territory_mask(rings, bounds)
	var image: Image = mask["image"]
	print("    (territory mask of walled_town: %d ms, %d x %d cells of %d px)" % [Time.get_ticks_msec() - started, image.get_width(), image.get_height(), int(mask["cell_px"])])
	assert_true(image.get_width() <= ParchmentPaper.MAX_CELLS and image.get_height() <= ParchmentPaper.MAX_CELLS)
	assert_eq(_value_at(mask, Vector2(0, 0)), 255, "the middle of the town is deep inside the territory")


func test_the_paper_shader_pins_its_scale_and_the_territory_include_its_constants() -> void:
	var paper := FileAccess.get_file_as_string(PAPER_SHADER_PATH)
	assert_true(paper != "", "the paper shader file reads")
	assert_true(paper.contains("uniform float px_per_unit = %s;" % _shader_float(1.0 / WorldSpace.SCALE)), "px_per_unit default is 1 / WorldSpace.SCALE")
	assert_true(paper.contains("parchment_paper(wpos, SCREEN_UV)"), "the paper is the grade's paper function")
	var inc := FileAccess.get_file_as_string(TERRITORY_INC_PATH)
	assert_true(inc.contains("uniform sampler2D territory_tex"), "the mask texture uniform GroundView sets")
	assert_true(inc.contains("uniform vec4 territory_rect"), "and its rectangle")
	assert_true(inc.contains("hint_default_white"), "unset = white = no fade")


func _shader_float(v: float) -> String:
	var s := str(v)
	return s if s.contains(".") else s + ".0"
