class_name MapTourPlan
extends RefCounted
## The shot plan of tools/map_tour.gd (pure: no scene tree, no renderer). Three steps:
##
##   * footprint_top_down(): the ground the world camera shows. The camera is orthographic and straight above the focus, so it is a plain
##     axis-aligned rectangle.
##   * walkable_mask(): a map's walkable area as a coarse raster: its ground zones (what the client draws as the world)
##     minus its collision outlines (MapModel.obstacles), less a one-cell margin so a sliver no unit could stand in (a few px
##     of ground left between a border cliff and the world's edge) does not count. The client knows no navmesh.
##   * plan(): a lattice of camera focus points laid along the camera's own ground axes, stepped so neighbouring
##     footprints overlap by `overlap` of the footprint's width (sideways) and depth (up and down the image); every
##     lattice point whose view shows no walkable ground (inside `region`, when one is given) is dropped. The lattice is
##     anchored on the WHOLE map's walkable bounds, so a region run is a subset of the full run with the same indices.

## Mask resolution: the longer side of the map gets at most this many cells, and a cell is never smaller than MASK_MIN_CELL_PX.
const MASK_MAX_CELLS := 400
const MASK_MIN_CELL_PX := 16.0
## More overlap than this would only multiply the shots.
const MAX_OVERLAP := 0.9


## A map's walkable area rasterised into square cells: a cell is walkable when its CENTRE is walkable and so are its four
## neighbours' (one cell of erosion).
class Mask:
	extends RefCounted
	## World px of the top-left corner of cell (0, 0).
	var origin := Vector2.ZERO
	## Side of a cell, px.
	var cell := 1.0
	## Cells across and down.
	var size := Vector2i.ZERO
	## Row-major, 1 = walkable.
	var bits := PackedByteArray()
	## AABB (world px) of the walkable cells; empty when there are none.
	var bounds := Rect2()
	## How many cells are walkable.
	var walkable_cells := 0

	## The cell under `p`, clamped to the grid.
	func cell_of(p: Vector2) -> Vector2i:
		return Vector2i(clampi(floori((p.x - origin.x) / cell), 0, size.x - 1), clampi(floori((p.y - origin.y) / cell), 0, size.y - 1))

	func center_of(cx: int, cy: int) -> Vector2:
		return origin + (Vector2(cx, cy) + Vector2(0.5, 0.5)) * cell

	func is_walkable(p: Vector2) -> bool:
		var cx := floori((p.x - origin.x) / cell)
		var cy := floori((p.y - origin.y) / cell)
		return cx >= 0 and cy >= 0 and cx < size.x and cy < size.y and bits[cy * size.x + cx] == 1

	## Walkable area in px^2.
	func area_px2() -> float:
		return walkable_cells * cell * cell


## The ground points under the image's bottom-left, bottom-right, top-right and top-left corners (in that order) for the
## orthographic camera straight above the origin: an axis-aligned rectangle of `aspect * H` x `H` world px where H is the camera's own visible
## height, WorldSpace.ortho_size_units(view_height_px, zoom, aspect) in world px (view_height_px / zoom, taller in a window narrower than
## 16:9). Add a focus point to place it (at). Server +y is screen-down. Its shape() is a rectangle: right (1, 0).
static func footprint_top_down(view_height_px: float, zoom: float, aspect: float) -> PackedVector2Array:
	var h := WorldSpace.ortho_size_units(view_height_px, zoom, aspect) / WorldSpace.SCALE * 0.5
	var w := h * aspect
	return PackedVector2Array([Vector2(-w, h), Vector2(w, h), Vector2(w, -h), Vector2(-w, -h)])


## The shape of a footprint: {near_px} (the width of the image's bottom edge on the ground; the top edge is as wide), depth_px (from
## the bottom edge to the top one), behind_px / ahead_px (how far the bottom and top edges lie from the focus), and the
## camera's ground axes `right` and `down` (screen right, and toward the camera = screen down).
static func shape(fp: PackedVector2Array) -> Dictionary:
	var right := (fp[1] - fp[0]).normalized()
	var down := Vector2(-right.y, right.x)
	var behind := fp[0].dot(down)
	var ahead := -fp[3].dot(down)
	return {"near_px": fp[0].distance_to(fp[1]), "depth_px": behind + ahead,
			"behind_px": behind, "ahead_px": ahead, "right": right, "down": down}


## `fp` (a footprint at the origin) moved to look at `center`.
static func at(fp: PackedVector2Array, center: Vector2) -> PackedVector2Array:
	var out := PackedVector2Array()
	for p in fp:
		out.append(p + center)
	return out


## The world AABB of a placed footprint.
static func rect_of(corners: PackedVector2Array) -> Rect2:
	var r := Rect2(corners[0], Vector2.ZERO)
	for p in corners:
		r = r.expand(p)
	return r


## The walkable mask of a map: `ground_rings` (PackedVector2Array outlines whose union is the drawn world) minus
## `blocked_rings` (collision outlines), rasterised at most `max_cells` cells across and eroded by one cell (a strip narrower
## than about two cells drops out). An empty ground gives an empty mask.
static func walkable_mask(ground_rings: Array, blocked_rings: Array, max_cells: int = MASK_MAX_CELLS) -> Mask:
	var mask := Mask.new()
	var box := PolygonFill.union_bounds(ground_rings)
	if not box.has_area():
		return mask
	mask.cell = maxf(MASK_MIN_CELL_PX, ceilf(maxf(box.size.x, box.size.y) / float(maxi(max_cells, 1))))
	mask.origin = box.position
	mask.size = Vector2i(maxi(1, ceili(box.size.x / mask.cell)), maxi(1, ceili(box.size.y / mask.cell)))
	mask.bits.resize(mask.size.x * mask.size.y)
	mask.bits.fill(0)
	for ring in ground_rings:
		_fill(mask, ring, 1)
	for ring in blocked_rings:
		_fill(mask, ring, 0)
	_erode(mask)
	_measure(mask)
	return mask


## The shots that cover `mask` with views shaped `fp` (a footprint at the origin, see footprint_top_down()), neighbours sharing
## `overlap` (0 .. MAX_OVERLAP) of the near width and of the depth, so overlap is at least that everywhere (the far part of
## a view overlaps more). `region` (world px; empty = the whole map) keeps only the views that show walkable ground inside
## it. Each shot: {ix, iy (lattice column and row: ix grows screen right, iy screen down), center (Vector2, whole px),
## corners (the placed footprint), rect (its AABB)}, row by row from the top. Empty for an empty mask or footprint.
static func plan(fp: PackedVector2Array, mask: Mask, overlap: float, region: Rect2 = Rect2()) -> Array:
	var out: Array = []
	if fp.size() != 4 or mask.walkable_cells == 0:
		return out
	var s := shape(fp)
	var right: Vector2 = s["right"]
	var down: Vector2 = s["down"]
	var near_w: float = s["near_px"]
	var depth: float = s["depth_px"]
	var o := clampf(overlap, 0.0, MAX_OVERLAP)
	var step := Vector2(near_w * (1.0 - o), depth * (1.0 - o))
	# The walkable bounds seen along the camera's axes (u = screen right, v = screen down).
	var lo := Vector2(INF, INF)
	var hi := Vector2(-INF, -INF)
	var b := mask.bounds
	for c in [b.position, Vector2(b.end.x, b.position.y), b.end, Vector2(b.position.x, b.end.y)]:
		var uv := Vector2(c.dot(right), c.dot(down))
		lo = lo.min(uv)
		hi = hi.max(uv)
	var nx := maxi(1, ceili((hi.x - lo.x - near_w) / step.x) + 1)
	var ny := maxi(1, ceili((hi.y - lo.y - depth) / step.y) + 1)
	# Centre the lattice's coverage on the bounds: column 0's near edge starts at the left, row 0's top edge at the top.
	var u0 := (lo.x + hi.x - (nx - 1) * step.x) * 0.5
	var v0 := (lo.y + hi.y - depth - (ny - 1) * step.y) * 0.5 + float(s["ahead_px"])
	for iy in ny:
		for ix in nx:
			var center := (right * (u0 + ix * step.x) + down * (v0 + iy * step.y)).round()
			var corners := at(fp, center)
			if shows_walkable(corners, mask, region):
				out.append({"ix": ix, "iy": iy, "center": center, "corners": corners, "rect": rect_of(corners)})
	return out


## Whether the placed footprint `corners` shows a walkable cell (inside `region` when it has an area).
static func shows_walkable(corners: PackedVector2Array, mask: Mask, region: Rect2 = Rect2()) -> bool:
	var box := rect_of(corners).intersection(mask.bounds)
	if region.has_area():
		box = box.intersection(region)
	if not box.has_area():
		return false
	var c0 := mask.cell_of(box.position)
	var c1 := mask.cell_of(box.end)
	for cy in range(c0.y, c1.y + 1):
		var row := cy * mask.size.x
		for cx in range(c0.x, c1.x + 1):
			if mask.bits[row + cx] == 0:
				continue
			var p := mask.center_of(cx, cy)
			if region.has_area() and not region.has_point(p):
				continue
			if Geometry2D.is_point_in_polygon(p, corners):
				return true
	return false


# Sets every cell whose centre is inside `ring` (even-odd) to `value`.
static func _fill(mask: Mask, ring: PackedVector2Array, value: int) -> void:
	var runs := PolygonFill.fill_runs(ring, mask.origin, mask.cell, mask.size.x, mask.size.y)
	for i in range(0, runs.size(), 3):
		var row: int = runs[i] * mask.size.x
		for c in range(runs[i + 1], runs[i + 2] + 1):
			mask.bits[row + c] = value


# Clears every walkable cell with a non-walkable (or off-grid) 4-neighbour.
static func _erode(mask: Mask) -> void:
	var src := mask.bits.duplicate()
	var w := mask.size.x
	var h := mask.size.y
	for cy in h:
		for cx in w:
			var i := cy * w + cx
			if src[i] == 1 and (cx == 0 or cy == 0 or cx == w - 1 or cy == h - 1 or src[i - 1] == 0 or src[i + 1] == 0 or src[i - w] == 0 or src[i + w] == 0):
				mask.bits[i] = 0


# Counts the walkable cells and finds their bounds.
static func _measure(mask: Mask) -> void:
	var lo := Vector2i(mask.size.x, mask.size.y)
	var hi := Vector2i(-1, -1)
	var count := 0
	for cy in mask.size.y:
		var row := cy * mask.size.x
		for cx in mask.size.x:
			if mask.bits[row + cx] == 1:
				count += 1
				lo = lo.min(Vector2i(cx, cy))
				hi = hi.max(Vector2i(cx, cy))
	mask.walkable_cells = count
	mask.bounds = Rect2(mask.origin + Vector2(lo) * mask.cell, Vector2(hi - lo + Vector2i.ONE) * mask.cell) if count > 0 else Rect2()
