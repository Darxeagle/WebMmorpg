class_name GroundZones
extends RefCounted
## The painter's order and the merging of the ground colour zones (D2 and D3 of .claude/design/zone-height/DECISIONS.md). Pure: no scene, no RenderingServer.
##
## A zone may carry `height` (centimetres, signed, 0 = on the ground: a positive one is raised and casts a shadow, a negative one is sunk and is shaded inside) and
## `order` (an integer, 0 by default) and `outline` (the width in px of an ink line round it, 0 = none). `arrange` turns the raw zone list (MapModel.ground_zones) into the GROUPS the ground mesh is built from:
##   * zones with an IDENTICAL tuple (colour, resolved feather, resolved edge, height, order) form one group, the UNION of their polygons (holes kept): one flat fill and one
##     watercolour edge round the union, no seam where the members overlap or touch;
##   * the groups are sorted by height ascending, then by order ascending, then by the list position of the group's FIRST member (so a group sits where its first zone was
##     added, and a map whose zones all have height 0 and order 0 keeps its list order apart from the merging).
##
## A group is { zones: Array[int] (member indices into the input list), first: int, color, feather, edge, height: float, order: int, points: PackedVector2Array (the biggest outer ring:
## what code that wants one ring reads), parts: [{outer: PackedVector2Array (counter-clockwise when merged), holes: Array[PackedVector2Array]}] }. A group of one zone has
## one part with the zone's own ring, untouched, so a map without identical zones is built exactly as before.

## The range of `height` (cm) and `order` the client honours; the tools validate the same numbers.
const HEIGHT_MAX := 2000.0
const ORDER_MAX := 1000
## The widest zone outline (px).
const OUTLINE_MAX := 16.0
## The largest wobble (px: 1/4 px steps in the mesh code) and the default variation of the outline width (a wall's +-25 %).
const WOBBLE_MAX := 15.75
## The largest vertex wobble (px) and the share of the outline's thinnest dimension (2 x area / perimeter) a corner may be nudged by (a 30 px wall allows 5 px).
const VERTEX_WOBBLE_MAX := 30.0
const VERTEX_WOBBLE_THICKNESS_SHARE := 0.17
## The vertex noise is applied at this share of the zone's `vertexWobble` (and of the thickness cap): a quarter of the strength everywhere (owner 2026-10-27, halved twice).
const VERTEX_WOBBLE_STRENGTH := 0.25
## Two corners are "near" under this distance (px); the blob size (px) of the vertex noise is VERTEX_NOISE_BASE_PX for a corner without a near one, plus one more base for each near one, at most VERTEX_NOISE_MAX_PX.
const VERTEX_NEAR_PX := 30.0
const VERTEX_NOISE_BASE_PX := 12.0
const VERTEX_NOISE_MAX_PX := 400.0
const OUTLINE_VARY_DEFAULT := 0.25
## Zones that were cut apart by the compile (a polygon with a hole is split along a line) share their cut edge only up to rounding to whole px, so two neighbours can leave a
## sliver of a gap or overlap by a px and the union would keep them apart (an ink line across the middle of the wash). Every ring is grown by this many px before the
## union and the result shrunk by it again (a closing): gaps and notches under twice this vanish, anything bigger is untouched.
const MERGE_CLOSE_PX := 1.5
## Circle primitives are cut into tiles of this size (px); a group's tiles cover the circles grown by the feather, the outline, the wobble and this pad.
const CIRCLE_TILE := 160
const CIRCLE_REACH_PAD := 12.0


## The zone's height in cm (0 when it has none), clamped to +-HEIGHT_MAX.
static func height_of(zone: Dictionary) -> float:
	return clampf(float(zone.get("height", 0.0)), -HEIGHT_MAX, HEIGHT_MAX)


## The zone's order (0 when it has none), clamped to +-ORDER_MAX.
static func order_of(zone: Dictionary) -> int:
	return clampi(roundi(float(zone.get("order", 0.0))), -ORDER_MAX, ORDER_MAX)


## The zone's ink OUTLINE width in px (0 = none, the default), clamped to 0 .. OUTLINE_MAX: a pixel-exact line like a wall's, centred on the zone's outline (ground_paint.gdshaderinc).
static func outline_of(zone: Dictionary) -> float:
	return clampf(float(zone.get("outline", 0.0)), 0.0, OUTLINE_MAX)


## True when the zone opts OUT of the look's outline relaxation (field `relax` 0): its outline is drawn exactly as authored (the map tools rely on it to keep one floor of a rock inside the one below).
static func relax_off(zone: Dictionary) -> bool:
	return zone.has("relax") and float(zone["relax"]) <= 0.0


## The zone's WOBBLE in px (0 = none, the default), clamped to 0 .. WOBBLE_MAX: how far its outline (the edge of the wash, the line, the haze, the shadow) wanders from the polygon, hand-drawn style: world-space noise
## added to the signed distance in the shader, so it moves the line AND the body edge together, with no polygon touched.
static func wobble_of(zone: Dictionary) -> float:
	return clampf(float(zone.get("wobble", 0.0)), 0.0, WOBBLE_MAX)


## The zone's VERTEX WOBBLE in px (0 = none, the default), clamped to 0 .. VERTEX_WOBBLE_MAX: how far every corner of its polygon is nudged, hand-drawn style. The nudge is a hash of the corner's own position, so
## corners that coincide (two buildings sharing one, the halves of a cut zone) move together and stay joined; it is capped by a share of the outline's thinnest dimension so a thin wall stays a wall, and a ring that would cross itself is left as it was.
static func vertex_wobble_of(zone: Dictionary) -> float:
	return clampf(float(zone.get("vertexWobble", 0.0)), 0.0, VERTEX_WOBBLE_MAX)


## The corners of `rings` in a grid of VERTEX_NEAR_PX cells ({Vector2i: PackedVector2Array}), coincident corners kept once: what `jittered` counts the near corners in. Build it ONCE for
## all the rings that are nudged together, so that a corner shared by two of them (or cut apart from one) sees the same neighbours in both and moves the same.
static func vertex_index(rings: Array) -> Dictionary:
	var cells := {}
	var seen := {}
	for ring: PackedVector2Array in rings:
		for p in ring:
			var key := Vector2i(roundi(p.x * 8.0), roundi(p.y * 8.0))
			if seen.has(key):
				continue
			seen[key] = true
			var cell := _cell(p)
			var list: PackedVector2Array = cells.get(cell, PackedVector2Array())       # (a packed array is a value: append to the copy, then store it back)
			list.append(p)
			cells[cell] = list
	return cells


static func _cell(p: Vector2) -> Vector2i:
	return Vector2i(floori(p.x / VERTEX_NEAR_PX), floori(p.y / VERTEX_NEAR_PX))


## How many other corners of `index` lie within VERTEX_NEAR_PX of `p` (the corner itself and corners that coincide with it do not count).
static func _near_count(index: Dictionary, p: Vector2) -> int:
	var c := _cell(p)
	var n := 0
	for dx in range(-1, 2):
		for dy in range(-1, 2):
			var list: PackedVector2Array = index.get(Vector2i(c.x + dx, c.y + dy), PackedVector2Array())
			for q in list:
				var d := p.distance_to(q)
				if d > 0.125 and d < VERTEX_NEAR_PX:
					n += 1
	return n


## `ring` with every corner nudged by up to `amp` px (see vertex_wobble_of), deterministic. The nudge is a smooth value noise of the corner's position, and the SIZE of its blobs grows with the
## number of near corners (VERTEX_NOISE_BASE_PX for a lone corner, one more base for every corner within VERTEX_NEAR_PX, up to VERTEX_NOISE_MAX_PX): where corners crowd (a rounded end, a small detail)
## they are nudged almost alike and keep their shape, where they are far apart they wander on their own. `index` (vertex_index) is the set of corners to count in, the ring's own when omitted.
static func jittered(ring: PackedVector2Array, amp: float, index: Dictionary = {}) -> PackedVector2Array:
	if amp <= 0.0 or ring.size() < 3:
		return ring
	var perimeter := PolygonFill.perimeter(ring)
	if perimeter <= 0.0:
		return ring
	var cap := VERTEX_WOBBLE_THICKNESS_SHARE * 2.0 * PolygonFill.area(ring) / perimeter
	var radius := minf(amp, cap) * VERTEX_WOBBLE_STRENGTH
	if radius <= 0.01:
		return ring
	var near := index if not index.is_empty() else vertex_index([ring])
	var out := PackedVector2Array()
	for p in ring:
		var size := clampf(VERTEX_NOISE_BASE_PX * float(1 + _near_count(near, p)), VERTEX_NOISE_BASE_PX, VERTEX_NOISE_MAX_PX)
		var q := p / size
		var v := Vector2(_value_noise(q.x, q.y, 1), _value_noise(q.x, q.y, 2)) * 1.5       # value noise rarely reaches +-1: stretch it, then cap the length
		if v.length() > 1.0:
			v = v.normalized()
		out.append(p + v * radius)
	return out if RingRelax.is_simple(out) else ring


## A random value -1 .. 1 for a lattice point.
static func _lattice(ix: int, iy: int, salt: int) -> float:
	return float(_hash2(ix + salt * 131, iy - salt * 197) & 0xFFFF) / 32767.5 - 1.0


## Smooth 2D value noise -1 .. 1 whose blobs are one unit wide.
static func _value_noise(x: float, y: float, salt: int) -> float:
	var ix := floori(x)
	var iy := floori(y)
	var fx := x - float(ix)
	var fy := y - float(iy)
	var sx := fx * fx * (3.0 - 2.0 * fx)
	var sy := fy * fy * (3.0 - 2.0 * fy)
	var a := lerpf(_lattice(ix, iy, salt), _lattice(ix + 1, iy, salt), sx)
	var b := lerpf(_lattice(ix, iy + 1, salt), _lattice(ix + 1, iy + 1, salt), sx)
	return lerpf(a, b, sy)


static func _hash2(x: int, y: int) -> int:
	var h := (x * 73856093) ^ (y * 19349663)
	h = (h ^ (h >> 13)) * 1274126177
	h = h ^ (h >> 16)
	return h & 0x7FFFFFFF


## How much the outline's WIDTH varies along its length, 0 (an even line) .. 1 (down to nothing and up to twice the width); default OUTLINE_VARY_DEFAULT (a wall's).
static func outline_vary_of(zone: Dictionary) -> float:
	return clampf(float(zone.get("outlineVary", OUTLINE_VARY_DEFAULT)), 0.0, 1.0)


## True when any of `zones` is raised or sunk (height != 0): only then does the ground need the height mask.
static func has_relief(zones: Array) -> bool:
	for zone: Dictionary in zones:
		if height_of(zone) != 0.0:
			return true
	return false


## The groups of `zones` in paint order: {groups, merged (zones that joined another one), fallbacks (groups whose union could not be built or triangulated and stayed separate)}.
## `merge` false only sorts (every zone is its own group). `flat` ({min_points, passes, limit}, the look's rim-band relaxation, MapLook.flat_relax; {} = none) smooths the zigzag teeth
## of the long jagged zones AFTER the union: a group whose members include a zone of `min_points` points or more (among the first `limit` zones: the file's colour zones, not the floors)
## has every outline and hole relaxed `passes` times (RingRelax.relaxed). Relaxing the pieces first would move the two sides of a cut edge apart.
static func arrange(input_zones: Array, merge: bool = true, flat: Dictionary = {}) -> Dictionary:
	var zones := input_zones.duplicate()       # the zones with their corners nudged replace the originals here
	var wobble_rings: Array = []               # every nudged corner counts its near corners among ALL of them, so a corner two zones share moves the same in both
	for z: Dictionary in zones:
		if vertex_wobble_of(z) > 0.0 and not z.has("holes"):
			wobble_rings.append(z["points"])
	var near := vertex_index(wobble_rings) if not wobble_rings.is_empty() else {}
	var groups: Array = []
	var by_key := {}
	for i in zones.size():
		var zone: Dictionary = zones[i]
		var ring: PackedVector2Array = zone["points"]
		var style := GroundStyle.of_zone(zone)
		var height := height_of(zone)
		var order := order_of(zone)
		var outline := outline_of(zone)
		var wobble := wobble_of(zone)
		var vertex_wobble := vertex_wobble_of(zone)
		if vertex_wobble > 0.0 and not zone.has("holes"):
			ring = jittered(ring, vertex_wobble, near)
			zone = zone.duplicate()
			zone["points"] = ring
			zones[i] = zone
		var vary := outline_vary_of(zone)
		var key := ""
		if merge and GroundMeshBuilder.is_fillable(ring) and not zone.has("holes"):       # a zone with holes of its own (an object a doorway was cut out of) never merges
			key = "%d|%s|%s|%d|%s|%s|%s|%s" % [(zone["color"] as Color).to_rgba32(), str(GroundStyle.code(style["feather"], style["edge"])), str(height), order, str(outline), str(wobble), str(vary), str(vertex_wobble) + ("x" if relax_off(zone) else "")]
		var circles: PackedFloat32Array = zone.get("circles", PackedFloat32Array())       # circle primitives (zone field `circles`: x, y, r, ...): drawn by the shader, never unioned as polygons
		var is_circles := circles.size() >= 3 and circles.size() % 3 == 0
		if is_circles and key != "":
			key = "c|" + key
		if key != "" and by_key.has(key):
			var group: Dictionary = by_key[key]
			(group["zones"] as Array).append(i)
			if is_circles:
				var joined: PackedFloat32Array = group["circles"]       # (a packed array is a value: append to the copy, store it back)
				joined.append_array(circles)
				group["circles"] = joined
			continue
		var made := {"zones": [i], "first": i, "color": zone["color"], "feather": style["feather"], "edge": style["edge"], "height": height, "order": order, "outline": outline, "wobble": wobble, "outline_vary": vary, "points": ring}
		if is_circles:
			made["circles"] = circles.duplicate()
		if key != "":
			by_key[key] = made
		groups.append(made)
	var merged := 0
	var fallbacks := 0
	for group: Dictionary in groups:
		var members: Array = group["zones"]
		if group.has("circles"):
			# circle primitives: the parts are TILES (each with the circles near it); the union is made per fragment by the shader (ground_depth), so nothing is merged here
			group["parts"] = circle_parts(group["circles"], float(group["feather"]) + float(group["outline"]) + float(group["wobble"]) + CIRCLE_REACH_PAD)
			merged += members.size() - 1
			if OS.has_environment("GROUND_PROFILE"):
				print("GROUND_PROFILE circles: %d circles of %d zone(s) -> %d tile(s)" % [int((group["circles"] as PackedFloat32Array).size() / 3.0), members.size(), (group["parts"] as Array).size()])
			continue
		var rings: Array = []
		for i: int in members:
			rings.append((zones[i] as Dictionary)["points"])
		var parts: Array = []
		if members.size() > 1:
			var started := Time.get_ticks_msec()
			parts = _union_parts(rings)
			if OS.has_environment("GROUND_PROFILE"):
				print("GROUND_PROFILE union: %d zones -> %d parts in %d ms (height %s)" % [members.size(), parts.size(), Time.get_ticks_msec() - started, str(group["height"])])
			if parts.is_empty():
				fallbacks += 1
				for ring: PackedVector2Array in rings:
					parts.append({"outer": ring, "holes": []})
			else:
				merged += members.size() - 1
		else:
			parts.append({"outer": rings[0], "holes": (zones[members[0]] as Dictionary).get("holes", [])})
		if _wants_relax(members, zones, flat):
			for part: Dictionary in parts:
				if (part["outer"] as PackedVector2Array).size() < int(flat.get("min_points", MapModel.RIM_MIN_POINTS)):
					continue         # a union that lost its points (collinear ones merge away) is no jagged band: relaxing a sparse ring would eat it
				part["outer"] = RingRelax.relaxed(part["outer"], int(flat.get("passes", 0)))
				var relaxed_holes: Array = []
				for hole: PackedVector2Array in part["holes"]:
					relaxed_holes.append(RingRelax.relaxed(hole, int(flat.get("passes", 0))))
				part["holes"] = relaxed_holes
		group["parts"] = parts
		group["points"] = _biggest_outer(parts)
	groups.sort_custom(_before)
	return {"groups": groups, "merged": merged, "fallbacks": fallbacks}


## The circle primitives of one group cut into TILES of CIRCLE_TILE px: parts [{outer: the tile's rectangle, holes: [], circles: the circles whose disc grown by `grow` touches the tile}]. The tiles do not overlap,
## so the zone is drawn once everywhere, and a fragment of the shader loops over the few circles near it instead of all of them (a forest has thousands).
static func circle_parts(circles: PackedFloat32Array, grow: float) -> Array:
	var tiles := {}
	for i in int(circles.size() / 3.0):
		var x := circles[3 * i]
		var y := circles[3 * i + 1]
		var reach := circles[3 * i + 2] + grow
		for ty in range(floori((y - reach) / CIRCLE_TILE), floori((y + reach) / CIRCLE_TILE) + 1):
			for tx in range(floori((x - reach) / CIRCLE_TILE), floori((x + reach) / CIRCLE_TILE) + 1):
				var nearest := Vector2(clampf(x, tx * CIRCLE_TILE, (tx + 1) * CIRCLE_TILE), clampf(y, ty * CIRCLE_TILE, (ty + 1) * CIRCLE_TILE))
				if Vector2(x, y).distance_to(nearest) > reach:
					continue       # a corner tile the grown disc does not reach
				var key := Vector2i(tx, ty)
				var list: PackedFloat32Array = tiles.get(key, PackedFloat32Array())       # (a packed array is a value: append to the copy, store it back)
				list.append_array(PackedFloat32Array([x, y, circles[3 * i + 2]]))
				tiles[key] = list
	var parts: Array = []
	for key: Vector2i in tiles:
		var origin := Vector2(key.x * CIRCLE_TILE, key.y * CIRCLE_TILE)
		parts.append({"outer": PackedVector2Array([origin, origin + Vector2(CIRCLE_TILE, 0), origin + Vector2(CIRCLE_TILE, CIRCLE_TILE), origin + Vector2(0, CIRCLE_TILE)]), "holes": [], "circles": tiles[key]})
	return parts


## True when the look's relaxation (`flat`) applies to a group of the zones `members`: one of its colour zones has at least flat.min_points points.
static func _wants_relax(members: Array, zones: Array, flat: Dictionary) -> bool:
	if flat.is_empty() or int(flat.get("passes", 0)) <= 0:
		return false
	if not members.is_empty() and relax_off(zones[members[0]]):
		return false
	for i: int in members:
		if i < int(flat.get("limit", zones.size())) and (zones[i]["points"] as PackedVector2Array).size() >= int(flat.get("min_points", MapModel.RIM_MIN_POINTS)):
			return true
	return false


## True when group `a` is painted before group `b`: lower height, then lower order, then added earlier.
static func _before(a: Dictionary, b: Dictionary) -> bool:
	if a["height"] != b["height"]:
		return a["height"] < b["height"]
	if a["order"] != b["order"]:
		return a["order"] < b["order"]
	return a["first"] < b["first"]


static func _biggest_outer(parts: Array) -> PackedVector2Array:
	var best: PackedVector2Array = (parts[0] as Dictionary)["outer"]
	var best_area := PolygonFill.area(best)
	for part: Dictionary in parts:
		var area := PolygonFill.area(part["outer"])
		if area > best_area:
			best = part["outer"]
			best_area = area
	return best


## The union of `rings` as separate pieces [{outer, holes}] (each piece is connected: a polygon and the holes inside it), or [] when it could not be built cleanly
## (a ring that cannot be triangulated, a piece whose fill pieces fail): the caller then keeps the zones separate.
static func _union_parts(rings: Array) -> Array:
	var comps: Array = []
	var grown: Array = []
	for ring: PackedVector2Array in rings:
		for piece in Geometry2D.offset_polygon(_ccw(ring), MERGE_CLOSE_PX, Geometry2D.JOIN_MITER):
			if not Geometry2D.is_polygon_clockwise(piece):
				grown.append(piece)
		if grown.is_empty():
			return []
	for ring: PackedVector2Array in grown:
		var current := _comp(ring, [])
		var i := 0
		while i < comps.size():
			if not (comps[i]["box"] as Rect2).intersects(current["box"], true):
				i += 1
				continue
			var joined: Variant = _join(comps[i], current)
			if joined == null:
				i += 1
				continue
			current = joined
			comps.remove_at(i)
			i = 0                              # the union grew: it may now touch pieces it did not
		comps.append(current)
	var parts: Array = []
	for comp: Dictionary in comps:
		for shrunk: Dictionary in _shrunk(comp):
			if not _fillable(shrunk):
				return []
			parts.append({"outer": shrunk["outer"], "holes": shrunk["holes"]})
	return parts


## The component shrunk back by MERGE_CLOSE_PX (the outline in, the holes out): a list of components, the component itself when shrinking would leave nothing of it.
static func _shrunk(comp: Dictionary) -> Array:
	var outers: Array = []
	for piece in Geometry2D.offset_polygon(comp["outer"], -MERGE_CLOSE_PX, Geometry2D.JOIN_MITER):
		if not Geometry2D.is_polygon_clockwise(piece):
			outers.append(_comp(piece, []))
	if outers.is_empty():
		return [comp]
	for hole: PackedVector2Array in comp["holes"]:
		for piece in Geometry2D.offset_polygon(hole, MERGE_CLOSE_PX, Geometry2D.JOIN_MITER):
			if Geometry2D.is_polygon_clockwise(piece):
				continue
			for out: Dictionary in outers:
				if Geometry2D.is_point_in_polygon(piece[0], out["outer"]):
					(out["holes"] as Array).append(piece)
					break
	return outers


static func _comp(outer: PackedVector2Array, holes: Array) -> Dictionary:
	return {"outer": outer, "holes": holes, "box": PolygonFill.bounds(outer)}


static func _ccw(ring: PackedVector2Array) -> PackedVector2Array:
	if not Geometry2D.is_polygon_clockwise(ring):
		return ring
	var copy := ring.duplicate()
	copy.reverse()
	return copy


## The union of component `a` with component `b` (a component may have holes), or null when they do not touch. `b` is added to `a` as simple pieces.
static func _join(a: Dictionary, b: Dictionary) -> Variant:
	var pending: Array = [b["outer"]] if (b["holes"] as Array).is_empty() else PolygonFill.subtract_holes(b["outer"], _ccw_all(b["holes"]))
	var result: Dictionary = a
	var touched := false
	var progress := true
	while not pending.is_empty() and progress:
		progress = false
		var rest: Array = []
		for piece: PackedVector2Array in pending:
			var added: Variant = _add_piece(result, _ccw(piece))
			if added == null:
				rest.append(piece)
			else:
				result = added
				touched = true
				progress = true
		pending = rest
	return result if touched and pending.is_empty() else null


static func _ccw_all(rings: Array) -> Array:
	var out: Array = []
	for ring: PackedVector2Array in rings:
		out.append(_ccw(ring))
	return out


## Component `comp` united with the simple counter-clockwise polygon `piece`, or null when the piece does not touch its solid part (apart from it, or an island inside one of its holes).
## The region is `outer` minus its holes; united with the piece it is outer(outer + piece) minus (the gaps between them and the old holes minus the piece).
static func _add_piece(comp: Dictionary, piece: PackedVector2Array) -> Variant:
	if piece.size() < 3:
		return null
	var merged := Geometry2D.merge_polygons(comp["outer"], piece)
	var outers: Array[PackedVector2Array] = []
	var holes: Array = []
	for poly in merged:
		if Geometry2D.is_polygon_clockwise(poly):
			holes.append(_ccw(poly))
		else:
			outers.append(poly)
	if outers.size() != 1:
		return null
	for hole: PackedVector2Array in comp["holes"]:
		if Geometry2D.clip_polygons(piece, hole).is_empty():
			return null                                   # the piece lies wholly in a hole: an island, not part of this component
	for hole: PackedVector2Array in comp["holes"]:
		for rest in Geometry2D.clip_polygons(hole, piece):
			if not Geometry2D.is_polygon_clockwise(rest):
				holes.append(rest)
	return _comp(outers[0], holes)


## True when every fill piece of the component triangulates (the mesh builder fills the outer minus the holes).
static func _fillable(comp: Dictionary) -> bool:
	if Geometry2D.triangulate_polygon(comp["outer"]).is_empty():
		return false
	if (comp["holes"] as Array).is_empty():
		return true
	for piece: PackedVector2Array in PolygonFill.subtract_holes(comp["outer"], _ccw_all(comp["holes"])):
		if Geometry2D.triangulate_polygon(piece).is_empty():
			return false
	return true
