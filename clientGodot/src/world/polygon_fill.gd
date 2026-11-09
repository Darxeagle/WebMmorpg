class_name PolygonFill
extends RefCounted
## Turns "outer ring minus hole rings" (what the web client painted with canvas fill('evenodd')) into plain simple
## polygons that Geometry2D.triangulate_polygon can triangulate (the ground and footprint meshes; it can't take holes).
##
## Method: for every hole, split each region by a vertical line through the hole's center; the hole now straddles the
## cut, so subtracting it from each half leaves a simple polygon with a notch instead of a polygon with an island.
## Neighbouring pieces share the cut edge exactly, so same-colored pieces leave no visible seam.


## Returns the simple polygons covering `outer` minus every ring in `holes`.
static func subtract_holes(outer: PackedVector2Array, holes: Array) -> Array:
	var regions: Array = [outer]
	for hole in holes:
		var h: PackedVector2Array = hole
		if h.size() < 3:
			continue
		var hole_box := bounds(h)
		var cut_x := hole_box.get_center().x
		var next: Array = []
		for region in regions:
			var region_poly: PackedVector2Array = region
			if not bounds(region_poly).intersects(hole_box):
				next.append(region_poly)
				continue
			var rb := bounds(region_poly)
			var pad := 10.0
			var left := _rect(rb.position.x - pad, rb.position.y - pad, cut_x, rb.end.y + pad)
			var right := _rect(cut_x, rb.position.y - pad, rb.end.x + pad, rb.end.y + pad)
			for half in [left, right]:
				for piece in Geometry2D.intersect_polygons(region_poly, half):
					for remainder in Geometry2D.clip_polygons(piece, h):
						# clip_polygons marks leftover holes as clockwise; the cut guarantees there are none, but be safe.
						if not Geometry2D.is_polygon_clockwise(remainder):
							next.append(remainder)
		regions = next
	return regions


## The axis-aligned box of a polygon's points.
static func bounds(poly: PackedVector2Array) -> Rect2:
	var r := Rect2(poly[0], Vector2.ZERO)
	for p in poly:
		r = r.expand(p)
	return r


## The length of the closed outline `ring` (the last point joins the first).
static func perimeter(ring: PackedVector2Array) -> float:
	var total := 0.0
	for i in ring.size():
		total += ring[i].distance_to(ring[(i + 1) % ring.size()])
	return total


## The axis-aligned box of every point of every ring in `rings` (PackedVector2Array outlines; an empty ring adds nothing). An empty Rect2 when
## there is no point at all.
static func union_bounds(rings: Array) -> Rect2:
	var lo := Vector2(INF, INF)
	var hi := Vector2(-INF, -INF)
	for ring: PackedVector2Array in rings:
		for p in ring:
			lo = lo.min(p)
			hi = hi.max(p)
	if lo.x > hi.x:
		return Rect2()
	return Rect2(lo, hi - lo)


## The even-odd scanline fill of ONE ring over a w x h grid of square cells of `cell` px whose top-left corner is `origin`: the runs of cells
## whose CENTRE lies inside the ring, as a flat PackedInt32Array of (row, first_col, last_col) triples (columns inclusive, already clipped
## to 0..w-1, rows to 0..h-1). Empty for a ring with fewer than 3 points. The one rasteriser of the territory mask (ParchmentPaper) and the
## walkable mask of the map tour (MapTourPlan).
static func fill_runs(ring: PackedVector2Array, origin: Vector2, cell: float, w: int, h: int) -> PackedInt32Array:
	var runs := PackedInt32Array()
	var n := ring.size()
	if n < 3:
		return runs
	var top := INF
	var bottom := -INF
	for p in ring:
		top = minf(top, p.y)
		bottom = maxf(bottom, p.y)
	var r0 := maxi(0, ceili((top - origin.y) / cell - 0.5))
	var r1 := mini(h - 1, floori((bottom - origin.y) / cell - 0.5))
	var xs: Array[float] = []
	for r in range(r0, r1 + 1):
		var y := origin.y + (r + 0.5) * cell
		xs.clear()
		for i in n:
			var a := ring[i]
			var b := ring[(i + 1) % n]
			if (a.y <= y) != (b.y <= y):
				xs.append(a.x + (y - a.y) / (b.y - a.y) * (b.x - a.x))   # the edge crosses this scanline
		xs.sort()
		for k in range(0, xs.size() - 1, 2):
			var c0 := maxi(0, ceili((xs[k] - origin.x) / cell - 0.5))
			var c1 := mini(w - 1, floori((xs[k + 1] - origin.x) / cell - 0.5))
			if c0 <= c1:
				runs.append_array(PackedInt32Array([r, c0, c1]))
	return runs


static func _rect(x0: float, y0: float, x1: float, y1: float) -> PackedVector2Array:
	return PackedVector2Array([Vector2(x0, y0), Vector2(x1, y0), Vector2(x1, y1), Vector2(x0, y1)])


static func area(poly: PackedVector2Array) -> float:
	var a := 0.0
	for i in poly.size():
		var p := poly[i]
		var q := poly[(i + 1) % poly.size()]
		a += p.x * q.y - q.x * p.y
	return absf(a) / 2.0
