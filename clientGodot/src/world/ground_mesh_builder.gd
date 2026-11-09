class_name GroundMeshBuilder
extends RefCounted
## Pure geometry of the static ground; GroundView turns the result into its ground mesh (one draw). No scene and no
## RenderingServer needed, so every number is unit-tested headless.
##
##   build_ground(map, options)
##                      every ground zone (MapModel.ground_zones(): the file's colour zones, then one floor zone per forest) arranged by GroundZones (paint order: height,
##                      order, list position; identical zones merged into one polygon with holes) as ONE flat triangle list on y = 0, in PAINTER'S ORDER, group after group,
##                      so a later group overpaints an earlier one when the list is drawn without depth writes. Nothing else goes in it: the buildings are FootprintMeshBuilder's.
##                      Every zone is drawn in its OWN colour (the vertex COLOR; a ground zone is a colour and nothing else). The mesh is only the FILL of the zone: the
##                      polygon, and nothing outside it; the watercolour edge is made INSIDE it by the painted shaders from a signed distance field (no feather skirt any more).
##                      Per vertex UV = (style code, 1): the code is GroundStyle.code(feather, edge) of the zone (the shaders decode it); UV2 = (first edge, edge count) of the
##                      zone's piece in the EDGE LIST (`edges`: four floats a.x, a.y, b.x, b.y per ring edge, outlines and holes of every piece): the shader measures the distance
##                      from a fragment to the nearest edge of ITS piece and turns it into the wash (the feather is how deep the wash fades in from the outline: alpha 0 on the
##                      outline, solid a feather in; a strip thinner than twice the feather never gets there). UV only: packed CUSTOM formats lose components in the Compatibility renderer.
##
## build_ground returns a Dictionary:
##   vertices  PackedVector3Array   scene points from WorldSpace.to_3d (scene units: the mesh nodes carry no scale)
##   colors    PackedColorArray     one per vertex, alpha forced to 1.0 (a translucent zone would be a deliberate change), except under
##                                  options.ink: there the alpha carries the zone's ink factor (ink_of_zones; the parchment shaders read it)
##   uvs       PackedVector2Array   (style code, 1) per vertex (see above)
##   uv2s      PackedVector2Array   (first edge, edge count) per vertex under options.painted, else empty
##   edges     PackedFloat32Array   the edge list (painted only)
##   indices   PackedInt32Array     triangles, each wound so its front face (Godot: clockwise as seen from the front)
##                                  points up. The materials cull nothing, but the winding is honest and tested.
##   skipped   int                  polygons left out because they cannot be triangulated (fewer than 3 points, no area,
##                                  self-intersecting): counted, never an engine error
##   aabb      AABB                 the extents of `vertices` (AABB() when there are none)
## and adds            zones: one {zone, zones, height, order, rects, first_index, index_count, color, feather_px, edge, style_code} per drawn group, in draw order
##                     (`zone` the index of the group's first zone in the zone list; first_index / index_count are the group's fill; `color` the vertex colour written;
##                     `feather_px` the zone's feather; `rects` the box of each piece when the group has a height), triangle_count, relief, merged_zones, merge_fallbacks.

## A ring with less area than this (px^2) is degenerate (collinear points): the engine triangulator would still accept it
## with zero-area triangles.
const MIN_AREA_PX2 := 0.01
## The painted quad of a piece reaches this far beyond the outer reach of its feather (px: room for the anti-aliasing and the noise-warped cut).
const QUAD_MARGIN_PX := 4.0
## The haze ramp of a raised or sunk crisp zone reaches this far beyond its polygon (ground_height_mask.gdshader RAMP_PX): its quad does too.
const RAMP_PX := 3.0
## UV.y of a zone's vertices packs two numbers the shaders unpack (uv_outline_px / uv_outline_vary): the outline width in 1/16 px and its width variation (0 .. 1) in eighths:
## outline x 16 + 257 x (variation x 8). (The haze and the shadow are not in the mesh: GroundShading reads them from the height field.)
static func pack_outline(outline_px: float, vary: float = 0.25) -> float:
	return float(roundi(clampf(outline_px, 0.0, 16.0) * 16.0)) + 257.0 * float(roundi(clampf(vary, 0.0, 1.0) * 8.0))


## The share of the feather that lies outside a zone outline (the shader PW_OUT_SHARE): the feather straddles the outline.
const PW_OUT_SHARE := 0.5
## A ring edge shorter than this (px) is no edge.
const MIN_EDGE_PX := 0.001
## The ink factor (ink_of_zones) of a zone that lies wholly inside an earlier zone of the same style: the stacked washes of a road, the
## patches inside a big floor. Only the outermost wash of a stack gets the full pooled edge of the watercolour look.
const NESTED_INK := 0.2
## ink_of_zones tests at most this many points of a zone's ring.
const INK_SAMPLES := 16
## A skirt's round corner fan is cut into arcs of at most this many degrees.
const SKIRT_ARC_STEP_DEG := 30.0
## sin(turn angle) under which a ring corner counts as straight: no fan (FootprintMeshBuilder's round corners).
const MIN_CORNER_SIN := 0.001
## A zone's feather never exceeds half its mean width (0.5 x 2A/P = A/P), and under MIN_SKIRT_PX it is no skirt at all: a 10 px
## furrow would otherwise get a 64 px cloud around it.
const MIN_SKIRT_PX := 2.0


## options: {painted: bool = false, floors: Dictionary = {}, ink: bool = false, merge: bool = true}. See the file comment: not painted = the flat colour ground; `painted` (the
## parchment tiers) adds the edge list and UV2 the shaders measure the wash from. `ink` (needs painted) writes ink_of_zones into the zones' vertex alpha, for the parchment look's
## pooled edges; off, the alpha stays 1. `floors` is MapModel.ground_zones' look override. `merge` false only sorts (every zone its own group).
static func build_ground(map: MapModel, options: Dictionary = {}) -> Dictionary:
	var painted := bool(options.get("painted", false))
	var floors: Dictionary = options.get("floors", {})
	var raw_zones := map.ground_zones(floors)
	# The paint order and the merging of identical zones (GroundZones): the mesh is built from the GROUPS, in order. The look's rim-band relaxation (floors.flat) is applied
	# by arrange, AFTER the union of identical zones, not zone by zone before it.
	var flat: Dictionary = floors.get("flat", {})
	var plain_zones := raw_zones
	if not flat.is_empty():
		var plain_floors := floors.duplicate()
		plain_floors.erase("flat")
		plain_zones = map.ground_zones(plain_floors)
		flat = flat.duplicate()
		flat["limit"] = map.ground.size()
	var arranged := GroundZones.arrange(plain_zones, bool(options.get("merge", true)), flat)
	var zones: Array = arranged["groups"]
	var relief := GroundZones.has_relief(raw_zones)
	var inks := ink_of_zones(zones) if painted and bool(options.get("ink", false)) else PackedFloat32Array()
	var out := _Buffers.new()
	out.uv_enabled = true
	out.edges_enabled = painted
	var drawn: Array = []
	var skipped := 0
	for i in zones.size():
		var zone: Dictionary = zones[i]
		var color := _opaque(zone["color"])
		if not inks.is_empty():
			color.a = inks[i]
		var code := GroundStyle.code(zone["feather"], zone["edge"])
		out.outline = pack_outline(float(zone["outline"]), float(zone["outline_vary"]))
		out.wobble_code = float(roundi(clampf(float(zone["wobble"]), 0.0, GroundZones.WOBBLE_MAX) * 4.0)) * 65536.0
		var first := out.indices.size()
		var filled := false
		for part: Dictionary in zone["parts"]:
			if painted:
				out.register_edges(part)
				if _add_part_quad(out, part, color, code, QUAD_MARGIN_PX + PW_OUT_SHARE * float(zone["feather"]) + float(zone["outline"]) + float(zone["wobble"]) + (RAMP_PX if zone["height"] != 0.0 else 0.0)):
					filled = true
			elif _add_part_fill(out, part, color, code):
				filled = true
		if not filled:
			skipped += 1
			continue
		var rects: Array[Rect2] = []
		if zone["height"] != 0.0:
			for part: Dictionary in zone["parts"]:
				rects.append(PolygonFill.bounds(part["outer"]))      # one relief shadow per connected piece (GroundView)
		drawn.append({"zone": zone["first"], "zones": zone["zones"], "height": zone["height"], "order": zone["order"], "rects": rects, "first_index": first,
				"index_count": out.indices.size() - first, "outline": zone["outline"], "color": color, "feather_px": zone["feather"], "wobble": zone["wobble"], "edge": zone["edge"], "style_code": code})
	var result := out.result()
	result["skipped"] = skipped
	result["zones"] = drawn
	result["relief"] = relief
	result["merged_zones"] = arranged["merged"]
	result["merge_fallbacks"] = arranged["fallbacks"]
	return result


## One quad (two triangles) over the box of `part`'s outline grown by `grow` px: the whole mesh of a piece in the painted tiers. The shader decides, from the edge list, which of
## its fragments are the zone (the polygon is never triangulated, offset or skirted); false for an outline that is not a real polygon.
static func _add_part_quad(out: _Buffers, part: Dictionary, color: Color, code: float, grow: float) -> bool:
	var outer: PackedVector2Array = part["outer"]
	if not is_fillable(outer):
		return false
	var box := PolygonFill.bounds(outer).grow(0.0 if part.has("circles") else grow)       # the tiles of circle primitives do not overlap: no margin
	return out.add_fill(PackedVector2Array([box.position, Vector2(box.end.x, box.position.y), box.end, Vector2(box.position.x, box.end.y)]), color, code)


## Fills one part of a zone group ({outer, holes}; the holes are cut out with PolygonFill) into `out`; false when nothing of it could be triangulated.
static func _add_part_fill(out: _Buffers, part: Dictionary, color: Color, code: float) -> bool:
	if part.has("circles"):
		# the flat tier has no shader to measure circles: each is a plain 12-gon of its colour
		var any_circle := false
		var circles: PackedFloat32Array = part["circles"]
		for k in int(circles.size() / 3.0):
			var ring := PackedVector2Array()
			for s in 12:
				ring.append(Vector2(circles[3 * k], circles[3 * k + 1]) + Vector2.from_angle(TAU * s / 12.0) * circles[3 * k + 2])
			if out.add_fill(ring, color, code):
				any_circle = true
		return any_circle
	var outer: PackedVector2Array = part["outer"]
	if not is_fillable(outer):
		return false
	var holes: Array = part["holes"]
	if holes.is_empty():
		return out.add_fill(outer, color, code)
	var any := false
	for piece: PackedVector2Array in PolygonFill.subtract_holes(outer, holes):
		if is_fillable(piece) and out.add_fill(piece, color, code):
			any = true
	return any


## The one rule of effective_feather: the feather, at most the mean width area / perimeter, and 0 under MIN_SKIRT_PX.
static func _skirt_width(area: float, perimeter: float, feather_px: float) -> float:
	if feather_px <= 0.0 or perimeter <= 0.0 or area <= 0.0:
		return 0.0
	var width := minf(feather_px, area / perimeter)
	return width if width >= MIN_SKIRT_PX else 0.0


## The width a zone's feather skirt really gets: `feather_px` (the zone's feather) but never more than half the zone's mean width
## (0.5 x 2A/P, area over perimeter), and 0 under MIN_SKIRT_PX. A square of side s keeps up to s / 4; a long strip of width w gets w / 2.
static func effective_feather(ring: PackedVector2Array, feather_px: float) -> float:
	if feather_px <= 0.0 or ring.size() < 3:
		return 0.0
	return _skirt_width(PolygonFill.area(ring), PolygonFill.perimeter(ring), feather_px)


## The ink factor of every zone (0..1, 1 = a zone of its own): NESTED_INK where the zone's ring lies inside earlier zones of the SAME STYLE
## (the same feather and edge: the stacked washes of one road; a road over a field has another style and keeps its own full edge), in between where only some of its ring does (sampled at up to INK_SAMPLES ring points). The parchment look pools
## pigment along the edge where a wash meets a different ground, not where it overlaps itself.
static func ink_of_zones(zones: Array) -> PackedFloat32Array:
	var out := PackedFloat32Array()
	out.resize(zones.size())
	out.fill(1.0)
	var bounds: Array[Rect2] = []
	var codes := PackedFloat32Array()
	for zone in zones:
		var ring: PackedVector2Array = zone["points"]
		bounds.append(PolygonFill.bounds(ring) if is_fillable(ring) else Rect2())
		var style := GroundStyle.of_zone(zone)
		codes.append(GroundStyle.code(style["feather"], style["edge"]))
	for i in zones.size():
		var ring: PackedVector2Array = zones[i]["points"]
		if not is_fillable(ring):
			continue
		var samples := mini(ring.size(), INK_SAMPLES)
		var inside := 0
		for s in samples:
			var p := ring[int(s * ring.size() / float(samples))]
			for j in i:
				if bounds[j].has_point(p) and codes[j] == codes[i] and Geometry2D.is_point_in_polygon(p, zones[j]["points"]):
					inside += 1
					break
		out[i] = lerpf(1.0, NESTED_INK, float(inside) / float(samples))
	return out


## Which side of a ring's edges is OUT, from its winding (either winding works): +1.0 when the right-hand normal (d.y, -d.x)
## of an edge p -> q points out of the ring, -1.0 when it points in. Geometry2D reads the ring in the usual y-up sense, so
## a ring with a positive shoelace area (not clockwise) has the outside on its right. The ONE place this is decided: the
## ground skirts and the footprint and marks builders ask. `ring` must be a real polygon (see is_fillable).
static func ring_out_side(ring: PackedVector2Array) -> float:
	return -1.0 if Geometry2D.is_polygon_clockwise(ring) else 1.0


## Unit normal of the ring edge p -> q pointing OUT of the ring; `side` is ring_out_side(ring) (computed once per ring).
static func edge_out_normal(p: Vector2, q: Vector2, side: float) -> Vector2:
	var d := (q - p).normalized()
	return Vector2(d.y, -d.x) * side


## `ring` without consecutive repeated points (zero-length edges), the closing edge included.
static func without_repeats(ring: PackedVector2Array) -> PackedVector2Array:
	var out := PackedVector2Array()
	for p in ring:
		if out.is_empty() or p.distance_to(out[out.size() - 1]) >= MIN_EDGE_PX:
			out.append(p)
	while out.size() > 1 and out[0].distance_to(out[out.size() - 1]) < MIN_EDGE_PX:
		out.remove_at(out.size() - 1)
	return out


## True when `points` is a real polygon: at least 3 points and an area of MIN_AREA_PX2. (Public: FootprintMeshBuilder asks too.)
static func is_fillable(points: PackedVector2Array) -> bool:
	return points.size() >= 3 and PolygonFill.area(points) >= MIN_AREA_PX2


static func _opaque(c: Color) -> Color:
	return Color(c.r, c.g, c.b, 1.0)


## The growing vertex / colour / index lists (members, so appends land in place).
class _Buffers:
	var vertices := PackedVector3Array()
	var colors := PackedColorArray()
	var indices := PackedInt32Array()
	## (style code, t) per vertex: only the ground fills these (add_fill / add_skirt append one when `uv_enabled`).
	var uvs := PackedVector2Array()
	var uv_enabled := false
	## The edge list of the painted ground (GroundMeshBuilder file comment): with `edges_enabled` every vertex also gets UV2 = `span` (first edge, edge count) of the piece being filled.
	var edges := PackedFloat32Array()
	var uv2s := PackedVector2Array()
	var edges_enabled := false
	var span := Vector2.ZERO
	## The ink outline width of the group being filled (UV.y of every vertex: 0 = none).
	var outline := 0.0
	## The wobble of the group being filled (px x 4 x 65536, added to UV.x: the style code stays below 65536).
	var wobble_code := 0.0

	## Appends the triangulation of `points` (server px, on the ground plane) in `color` (UV (style code, 1) when uv_enabled); false
	## (nothing appended) when the engine cannot triangulate it. Geometry2D returns every triangle counter-clockwise in
	## server px (positive shoelace), which is clockwise seen from above in the scene: a front face pointing up.
	func add_fill(points: PackedVector2Array, color: Color, code: float = 0.0) -> bool:
		var tris := Geometry2D.triangulate_polygon(points)
		if tris.is_empty():
			return false
		var base := vertices.size()
		for p in points:
			vertices.append(WorldSpace.to_3d(p))
			colors.append(color)
			if uv_enabled:
				uvs.append(Vector2(code + wobble_code, outline))
			if edges_enabled:
				uv2s.append(span)
		for i in tris:
			indices.append(base + i)
		return true

	## Adds the ring edges of `part` ({outer, holes}) to the edge list and makes them the span the next fills carry.
	func register_edges(part: Dictionary) -> void:
		var first := int(edges.size() / 4.0)
		if part.has("circles"):
			# circle primitives: one texel (x, y, r, 0) a circle; the span carries a NEGATIVE count, which ground_depth reads as "circles"
			var circles: PackedFloat32Array = part["circles"]
			for k in int(circles.size() / 3.0):
				edges.append_array(PackedFloat32Array([circles[3 * k], circles[3 * k + 1], circles[3 * k + 2], 0.0]))
			span = Vector2(first, -int(circles.size() / 3.0))
			return
		var rings: Array = [part["outer"]]
		rings.append_array(part["holes"])
		for ring: PackedVector2Array in rings:
			var n := ring.size()
			for k in n:
				var a := ring[k]
				var c := ring[(k + 1) % n]
				if a.distance_squared_to(c) < MIN_EDGE_PX * MIN_EDGE_PX:
					continue
				edges.append_array(PackedFloat32Array([a.x, a.y, c.x, c.y]))
		span = Vector2(first, int(edges.size() / 4.0) - first)

	func result() -> Dictionary:
		var box := AABB()
		if not vertices.is_empty():
			box = AABB(vertices[0], Vector3.ZERO)
			for v in vertices:
				box = box.expand(v)
		return {"vertices": vertices, "colors": colors, "uvs": uvs, "uv2s": uv2s, "edges": edges, "indices": indices, "aabb": box,
				"triangle_count": int(indices.size() / 3.0)}
