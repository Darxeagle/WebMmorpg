extends TestCase
## MapTourPlan: the camera's ground footprint, the walkable mask and the shot lattice of tools/map_tour.gd.

const ASPECT := 16.0 / 9.0
const VIEW_H := 900.0


## The footprint of a view at the game's own scale (zoom 1: 1600 x 900 world px).
func _fp(view_h: float = VIEW_H) -> PackedVector2Array:
	return MapTourPlan.footprint_top_down(view_h, 1.0, ASPECT)


func _rect_ring(r: Rect2) -> PackedVector2Array:
	return PackedVector2Array([r.position, Vector2(r.end.x, r.position.y), r.end, Vector2(r.position.x, r.end.y)])


func _mask(ground: Array, blocked: Array = [], max_cells: int = 60) -> MapTourPlan.Mask:
	var g: Array = []
	for r in ground:
		g.append(_rect_ring(r))
	var b: Array = []
	for r in blocked:
		b.append(_rect_ring(r))
	return MapTourPlan.walkable_mask(g, b, max_cells)


## Every walkable cell centre of `mask` lies in at least one shot's footprint.
func _uncovered(shots: Array, mask: MapTourPlan.Mask) -> int:
	var missed := 0
	for cy in mask.size.y:
		for cx in mask.size.x:
			if mask.bits[cy * mask.size.x + cx] == 0:
				continue
			var p := mask.center_of(cx, cy)
			var seen := false
			for s in shots:
				if Geometry2D.is_point_in_polygon(p, s["corners"]):
					seen = true
					break
			if not seen:
				missed += 1
	return missed


func _find(shots: Array, ix: int, iy: int) -> Dictionary:
	for s in shots:
		if s["ix"] == ix and s["iy"] == iy:
			return s
	return {}


func test_mask_is_the_ground_zones_minus_the_obstacles() -> void:
	var mask := _mask([Rect2(0, 0, 1000, 1000), Rect2(800, 0, 600, 200)], [Rect2(400, 400, 200, 200)], 70)
	assert_almost(mask.cell, 20.0, 1e-6, "1400 px / 70 cells")
	assert_true(mask.is_walkable(Vector2(100, 100)))
	assert_true(mask.is_walkable(Vector2(1300, 100)), "a second ground zone adds to the first")
	assert_false(mask.is_walkable(Vector2(1300, 500)), "outside every ground zone")
	assert_false(mask.is_walkable(Vector2(500, 500)), "inside an obstacle")
	assert_false(mask.is_walkable(Vector2(-50, 100)), "off the grid")
	assert_false(mask.is_walkable(Vector2(390, 500)) or mask.is_walkable(Vector2(10, 500)), "the cell next to an obstacle or the edge is eroded")
	assert_true(mask.is_walkable(Vector2(370, 500)) and mask.is_walkable(Vector2(30, 500)), "the one after it is not")
	assert_eq(mask.bounds, Rect2(20, 20, 1360, 960))
	# Inside the grid's border: the square's 48 x 48, the column where the second zone joins it (9), the second zone's 19 x 8; less the
	# obstacle's 10 x 10 and the 4 x 10 cells that touch it.
	assert_eq(mask.walkable_cells, 48 * 48 + 9 + 19 * 8 - (10 * 10 + 4 * 10), "the ground less a one-cell margin round it and round the obstacle")
	var empty := MapTourPlan.walkable_mask([], [], 70)
	assert_eq(empty.walkable_cells, 0)
	assert_eq(MapTourPlan.plan(_fp(), empty, 0.25).size(), 0, "no ground, no shots")


func test_a_sliver_no_unit_could_stand_in_is_not_walkable() -> void:
	# A 30 px strip of ground left between a border wall and the world's edge, on 20 px cells.
	var mask := _mask([Rect2(0, 0, 4000, 4000)], [Rect2(30, 30, 3940, 3940)], 200)
	assert_eq(mask.walkable_cells, 0)
	assert_eq(MapTourPlan.plan(_fp(), mask, 0.25).size(), 0, "no views of the rim")
	var wider := _mask([Rect2(0, 0, 4000, 4000)], [Rect2(100, 100, 3800, 3800)], 200)
	assert_true(wider.walkable_cells > 0 and MapTourPlan.plan(_fp(), wider, 0.25).size() > 0, "a 100 px strip stays")


func test_plan_covers_the_walkable_area() -> void:
	var mask := _mask([Rect2(0, 0, 6000, 4000)])
	var fp := _fp()
	var shots := MapTourPlan.plan(fp, mask, 0.25)
	assert_true(shots.size() > 4, "%d shots" % shots.size())
	assert_eq(_uncovered(shots, mask), 0, "every walkable cell is in some view")
	for s in shots:
		assert_vec_almost(s["corners"][0], fp[0] + s["center"], 0.01)
		assert_eq(s["rect"], MapTourPlan.rect_of(s["corners"]))


func test_neighbours_overlap_by_the_given_share() -> void:
	var mask := _mask([Rect2(0, 0, 6000, 4000)])
	var fp := _fp()
	var s := MapTourPlan.shape(fp)
	var shots := MapTourPlan.plan(fp, mask, 0.25)
	var a := _find(shots, 1, 1)
	var right := _find(shots, 2, 1)
	var below := _find(shots, 1, 2)
	assert_false(a.is_empty() or right.is_empty() or below.is_empty(), "an inner shot and its neighbours")
	assert_almost((right["center"] - a["center"]).x, s["near_px"] * 0.75, 1.0, "a quarter of the near width shared sideways")
	assert_almost((below["center"] - a["center"]).y, s["depth_px"] * 0.75, 1.0, "a quarter of the depth shared up and down")
	# No overlap: the near edges of side neighbours just touch, and so do the rows.
	var abut := MapTourPlan.plan(fp, mask, 0.0)
	var b := _find(abut, 1, 1)
	assert_vec_almost(_find(abut, 2, 1)["corners"][0], b["corners"][1], 1.5, "the right neighbour starts where this view's bottom edge ends")
	assert_almost(_find(abut, 1, 2)["corners"][3].y, b["corners"][0].y, 1.5, "the next row's top edge is this row's bottom edge")
	assert_true(MapTourPlan.plan(fp, mask, 0.5).size() > shots.size() and shots.size() > abut.size(), "more overlap, more shots")


func test_views_that_show_no_walkable_ground_are_skipped() -> void:
	# Two islands in opposite corners: the lattice spans both, most of its views show neither.
	var islands := _mask([Rect2(0, 0, 1000, 1000), Rect2(9000, 6000, 1000, 1000)])
	var whole := _mask([Rect2(0, 0, 10000, 7000)])
	var fp := _fp()
	var shots := MapTourPlan.plan(fp, islands, 0.25)
	assert_true(shots.size() > 0 and shots.size() < MapTourPlan.plan(fp, whole, 0.25).size() / 4)
	assert_eq(_uncovered(shots, islands), 0)
	for s in shots:
		var r: Rect2 = s["rect"]
		assert_true(r.intersects(Rect2(0, 0, 1000, 1000)) or r.intersects(Rect2(9000, 6000, 1000, 1000)), "view at %s" % s["center"])
	# A wide obstacle band through the middle of the ground: no view lies wholly inside it.
	var band := _mask([Rect2(0, 0, 8000, 8000)], [Rect2(-100, 2000, 8200, 4000)])
	var cut := MapTourPlan.plan(fp, band, 0.25)
	assert_true(cut.size() < MapTourPlan.plan(fp, _mask([Rect2(0, 0, 8000, 8000)]), 0.25).size())
	for s in cut:
		var r: Rect2 = s["rect"]
		assert_true(r.position.y < 2000.0 or r.end.y > 6000.0, "view at %s shows only the obstacle" % s["center"])
	assert_eq(_uncovered(cut, band), 0)


func test_a_region_keeps_the_full_plans_shots_that_show_it() -> void:
	var mask := _mask([Rect2(0, 0, 6000, 4000)])
	var fp := _fp()
	var full := MapTourPlan.plan(fp, mask, 0.25)
	var region := Rect2(1000, 1000, 1500, 1000)
	var part := MapTourPlan.plan(fp, mask, 0.25, region)
	assert_true(part.size() > 0 and part.size() < full.size())
	for s in part:
		var same := _find(full, s["ix"], s["iy"])
		assert_false(same.is_empty(), "shot %d,%d is in the full plan" % [s["ix"], s["iy"]])
		assert_eq(same.get("center"), s["center"], "same lattice, same place")
		assert_true(MapTourPlan.shows_walkable(s["corners"], mask, region))
	var inside := 0
	for s in full:
		if MapTourPlan.shows_walkable(s["corners"], mask, region):
			inside += 1
	assert_eq(part.size(), inside, "every full-plan view that shows the region")
	assert_eq(MapTourPlan.plan(fp, mask, 0.25, Rect2(20000, 0, 500, 500)).size(), 0, "a region off the map")

# --- the orthographic camera's footprint is a plain rectangle -------------------------------------

func test_the_footprint_is_the_rectangle_the_orthographic_camera_shows() -> void:
	var zoom := MapLook.PARCHMENT.zoom
	var fp := MapTourPlan.footprint_top_down(VIEW_H, zoom, ASPECT)
	assert_eq(fp.size(), 4)
	var w := ASPECT * VIEW_H / zoom
	var h := VIEW_H / zoom
	assert_vec_almost(fp[0], Vector2(-w / 2.0, h / 2.0), 1e-3, "bottom-left: screen-down is server +y")
	assert_vec_almost(fp[2], Vector2(w / 2.0, -h / 2.0), 1e-3, "top-right")
	var s := MapTourPlan.shape(fp)
	assert_almost(s["near_px"], w, 1e-3)
	assert_almost(s["depth_px"], h, 1e-3)
	assert_vec_almost(s["right"], Vector2(1, 0), 1e-6)
	assert_vec_almost(MapTourPlan.footprint_top_down(VIEW_H * 0.5, zoom, ASPECT)[1], fp[1] * 0.5, 1e-3, "a close-up at half the view height shows half the ground")


func test_the_footprint_is_what_the_real_rig_shows() -> void:
	var viewport := SubViewport.new()
	viewport.size = Vector2i(1600, 900)
	root.add_child(viewport)
	var rig: CameraRig = load("res://src/world/camera_rig.tscn").instantiate()
	viewport.add_child(rig)
	rig.set_current(true)
	var focus := Vector2(2345, 1678)
	rig.follow(focus)
	var fp := MapTourPlan.at(MapTourPlan.footprint_top_down(rig.view_height_px, MapLook.PARCHMENT.zoom, ASPECT), focus)
	var image_corners := [Vector2(0, 900), Vector2(1600, 900), Vector2(1600, 0), Vector2.ZERO]
	for i in 4:
		assert_vec_almost(rig.camera.unproject_position(WorldSpace.to_3d(fp[i])), image_corners[i], 0.5, "corner %d lands on the image corner" % i)
	viewport.queue_free()
	await root.get_tree().process_frame


func test_a_plan_is_a_grid_of_rectangles_that_covers_the_ground() -> void:
	var mask := _mask([Rect2(0, 0, 9000, 6000)])
	var fp := MapTourPlan.footprint_top_down(VIEW_H, 0.4, ASPECT)
	var shots := MapTourPlan.plan(fp, mask, 0.25)
	assert_true(shots.size() > 1, "%d shots" % shots.size())
	assert_eq(_uncovered(shots, mask), 0, "every walkable cell is in some view")
	var s := MapTourPlan.shape(fp)
	var a := _find(shots, 0, 0)
	var right := _find(shots, 1, 0)
	assert_false(a.is_empty() or right.is_empty(), "two neighbours in the first row")
	assert_almost((right["center"] - a["center"]).x, s["near_px"] * 0.75, 1.0, "a quarter of the width shared sideways")
	assert_almost((right["center"] - a["center"]).y, 0.0, 1.0, "one row: no sideways drift (the camera is not turned)")
	assert_true(MapTourPlan.plan(fp, mask, 0.5).size() > shots.size(), "more overlap, more shots")
	# Zoomed out further, fewer and larger views.
	assert_true(MapTourPlan.plan(MapTourPlan.footprint_top_down(VIEW_H, 0.2, ASPECT), mask, 0.25).size() < shots.size())

