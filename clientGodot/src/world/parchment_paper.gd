class_name ParchmentPaper
extends RefCounted
## Pure data of the PARCHMENT look's paper: the world has no visible edge, the ground fades into aged paper.
##
## Two things come out of here and nothing touches the scene:
##   * quad_rect(bounds): the rectangle (server px) of ONE paper quad drawn under the whole ground (paper_parchment.gdshader), the map's
##     bounds grown by PAPER_MARGIN_PX on every side, so the camera never sees a flat clear colour past the map;
##   * territory_mask(rings, bounds): a small blurred coverage image of the ground (R8, 1 = painted ground, 0 = no ground), the
##     ground shaders' "how far inside the territory am I" (a soft distance-like falloff over about BLUR_PX), which they turn
##     into an alpha so the outer edge of the ground melts into the paper instead of ending in a crisp line. One texture, no draw.
##
## The mask is rasterised on the CPU once per map (scanline, even-odd, cells of CELL_PX) and blurred with three box passes
## (a close match of a Gaussian of sigma BLUR_PX). It lives under mask_rect(bounds): a cell (i, j) is the square
## (rect.position + (i, j) * CELL_PX, CELL_PX); the shader maps a world point to uv = (p - rect.position) / rect.size.

## The paper quad reaches this far past the ground's bounds on every side (px): a camera can stand at the map's edge and look
## half a view (about 2300 px at the parchment zoom) beyond it.
const PAPER_MARGIN_PX := 7000.0
## The mask covers the ground's bounds plus this margin (px), room for the blur to fall to 0 outside the territory.
const MASK_MARGIN_PX := 900.0
## World px per mask cell, and the cap on the cells per side (a huge map coarsens its cells instead of growing the image).
const CELL_PX := 40.0
const MAX_CELLS := 512
## The blur's sigma (px): the width of the ground's fade at its edge is a few times this.
const BLUR_PX := 320.0


## The rectangle of the paper quad: `bounds` (server px) grown by PAPER_MARGIN_PX.
static func quad_rect(bounds: Rect2) -> Rect2:
	return bounds.grow(PAPER_MARGIN_PX)


## The rectangle the territory mask covers: `bounds` grown by MASK_MARGIN_PX, its sides rounded UP to whole cells of `cell_px`.
static func mask_rect(bounds: Rect2, cell_px: float = CELL_PX) -> Rect2:
	var grown := bounds.grow(MASK_MARGIN_PX)
	var cell := effective_cell(grown, cell_px)
	var size := Vector2(ceilf(grown.size.x / cell), ceilf(grown.size.y / cell)) * cell
	return Rect2(grown.position, size)


## The cell size really used for `rect`: `cell_px`, coarsened so that no side has more than MAX_CELLS cells.
static func effective_cell(rect: Rect2, cell_px: float = CELL_PX) -> float:
	return maxf(cell_px, maxf(rect.size.x, rect.size.y) / float(MAX_CELLS))


## The paper quad's two triangles as ArrayMesh arrays: scene points on y = 0 (WorldSpace.to_3d), uvs = the corner in 0..1, wound like the
## ground (front face up).
static func quad_arrays(rect: Rect2) -> Array:
	var corners := PackedVector2Array([rect.position, Vector2(rect.end.x, rect.position.y), rect.end, Vector2(rect.position.x, rect.end.y)])
	var vertices := PackedVector3Array()
	var uvs := PackedVector2Array()
	for p in corners:
		vertices.append(WorldSpace.to_3d(p))
	uvs.append_array(PackedVector2Array([Vector2(0, 0), Vector2(1, 0), Vector2(1, 1), Vector2(0, 1)]))
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = vertices
	arrays[Mesh.ARRAY_TEX_UV] = uvs
	# Clockwise seen from above (server +y is scene +z: down the screen): (0, 1, 2) and (0, 2, 3) have a positive shoelace area in px.
	arrays[Mesh.ARRAY_INDEX] = PackedInt32Array([0, 1, 2, 0, 2, 3])
	return arrays


## The coverage of `rings` (server px polygons, any winding; a point covered by an odd number of them counts: the union of the ground
## zones is not needed exactly, a zone drawn over another only adds more of the same) as a blurred R8 image of `mask_rect(bounds)`.
## Returns {image: Image, rect: Rect2, cell_px: float}; the image is null for an empty ring list.
static func territory_mask(rings: Array, bounds: Rect2, blur_px: float = BLUR_PX, cell_px: float = CELL_PX) -> Dictionary:
	var rect := mask_rect(bounds, cell_px)
	var cell := effective_cell(rect, cell_px)
	var w := maxi(1, roundi(rect.size.x / cell))
	var h := maxi(1, roundi(rect.size.y / cell))
	if rings.is_empty():
		return {"image": null, "rect": rect, "cell_px": cell}
	var field := coverage(rings, rect.position, cell, w, h)
	var radius := maxi(1, roundi(blur_px / cell * 0.8))   # three box passes of this radius: sigma ~ radius x 1.25 (cells)
	for pass_i in 3:
		field = _box_blur(field, w, h, radius)
	var bytes := PackedByteArray()
	bytes.resize(w * h)
	for i in w * h:
		bytes[i] = clampi(roundi(field[i] * 255.0), 0, 255)
	return {"image": Image.create_from_data(w, h, false, Image.FORMAT_R8, bytes), "rect": rect, "cell_px": cell}


## 1.0 for the cells whose centre lies inside any of `rings`, else 0.0; a w x h grid of `cell` px from `origin`, row-major.
## Even-odd scanline per ring; the union of overlapping rings (a cell is set once any ring covers it).
static func coverage(rings: Array, origin: Vector2, cell: float, w: int, h: int) -> PackedFloat32Array:
	var field := PackedFloat32Array()
	field.resize(w * h)
	for ring: PackedVector2Array in rings:
		var runs := PolygonFill.fill_runs(ring, origin, cell, w, h)
		for i in range(0, runs.size(), 3):
			for col in range(runs[i + 1], runs[i + 2] + 1):
				field[runs[i] * w + col] = 1.0
	return field


## One separable box blur (edge cells read 0: the outside of the mask is no territory).
static func _box_blur(field: PackedFloat32Array, w: int, h: int, radius: int) -> PackedFloat32Array:
	var tmp := PackedFloat32Array()
	tmp.resize(w * h)
	var norm := 1.0 / float(2 * radius + 1)
	for row in h:
		var sum := 0.0
		for col in range(0, radius):
			sum += field[row * w + col]
		for col in w:
			var add := col + radius
			var sub := col - radius - 1
			if add < w:
				sum += field[row * w + add]
			if sub >= 0:
				sum -= field[row * w + sub]
			tmp[row * w + col] = sum * norm
	var out := PackedFloat32Array()
	out.resize(w * h)
	for col in w:
		var sum := 0.0
		for row in range(0, radius):
			sum += tmp[row * w + col]
		for row in h:
			var add := row + radius
			var sub := row - radius - 1
			if add < h:
				sum += tmp[add * w + col]
			if sub >= 0:
				sum -= tmp[sub * w + col]
			out[row * w + col] = sum * norm
	return out
