class_name ObjectZones
extends RefCounted
## THE ONE DRAWN OBJECT of the map: a ground zone {points, color, feather, edge, outline, height, order, holes?}. A building, a wall, a fence, a rock, a cliff, a room, a courtyard, a hole and a
## forest or bushes area are not drawn by any code of their own any more: the compiled map still lists them as obstacles / forests / bushes (the data of what blocks walking and shots, which the client
## no longer reads for drawing) and this class translates each into the zone it is drawn as, by DEFAULTS of its kind (below), so the same pipeline paints them all: sorted by height, the watercolour edge
## and the ink outline from the signed distance field, the haze (the dark bleed on the lower side of a step, as dark as the shadow of that step) and the shadow (swept along SHADOW_DIR by the height, with a soft
## skirt on the shadow sides) of GroundZones / GroundView. The translation lives HERE, in the client, so every compiled map (shipped, designer-made, old) draws the same new way; when the tools author zones
## directly, this class is the only thing that goes.
##
## The defaults per kind (the old look's numbers, FootprintMeshBuilder's STYLES, kept as data): the colour (the obstacle's own `color`, else the kind's), the height in cm (the obstacle's own `height`
## when it is above 0, else the kind's), a feather and an outline. Floors (Room, Courtyard) lie at height 0 under everything with a soft edge and no line; a Hole is a sunk or raised floor at its
## `depth` (a pit < 0, a raised floor > 0) in its own colour, or, with no colour and depth 0, an OPENING: it only cuts what stands on the ground at that spot (a doorway), and is not drawn.

## THE light direction of the whole look (a unit vector, server px: +x right, +y down): every shadow falls to the lower right.
const SHADOW_DIR := Vector2(0.70710678, 0.70710678)
## How far a shadow falls per centimetre of height (px / cm): a 600 cm building casts 120 px, a 20 m forest 400 px. THE one tunable of the shadows.
const SHADOW_PX_PER_CM := 0.2
## The step (cm) from which a shadow is at full darkness, and the curve of the darkness below it (strength = (step / SHADOW_FULL_CM) ^ SHADOW_POWER): a low step casts a lighter shadow.
const SHADOW_FULL_CM := 400.0
const SHADOW_POWER := 0.6
## The shadow's colour (alpha = darkness): the wall's.
const SHADOW_COLOR := Color(0.18, 0.11, 0.04, 0.5)

## Kind classes.
const BUILDING := "building"
const WALL := "wall"
const FENCE := "fence"
const ROCK := "rock"
const CLIFF := "cliff"
const ROOM := "room"
const COURTYARD := "courtyard"
const HOLE := "hole"
const CLASS_OF_KIND := {"wall": WALL, "fence": FENCE, "rock": ROCK, "cliff": CLIFF, "room": ROOM, "interior": ROOM, "floor": ROOM, "courtyard": COURTYARD, "hole": HOLE}
## The optional numbers of an obstacle that override the defaults of its kind (the compiled data may set any of them on any object; they are the zone fields of the same names).
const OVERRIDE_KEYS := ["feather", "edge", "outline", "wobble", "vertexWobble", "outlineVary", "order"]
## Per class: {color, height (cm), feather (px), edge, outline (px), wobble (px), vertexWobble (px)}.
const DEFAULTS := {
	BUILDING: {"color": Color("#816b46"), "height": 500, "feather": 0.0, "edge": 0.0, "outline": 3.5, "wobble": 2.0, "vertexWobble": 4.0},
	WALL: {"color": Color("#5c4125"), "height": 350, "feather": 0.0, "edge": 0.0, "outline": 3.0, "wobble": 1.5, "vertexWobble": 2.0},
	FENCE: {"color": Color("#5c4125"), "height": 120, "feather": 0.0, "edge": 0.0, "outline": 3.0, "wobble": 1.0, "vertexWobble": 1.0},
	ROCK: {"color": Color("#786d4e"), "height": 400, "feather": 0.0, "edge": 0.0, "outline": 3.0, "wobble": 2.0, "vertexWobble": 3.0},
	CLIFF: {"color": Color("#756b4d"), "height": 600, "feather": 0.0, "edge": 0.0, "outline": 3.0, "wobble": 2.0, "vertexWobble": 3.0},
	ROOM: {"color": Color("#877049"), "height": 0, "feather": 24.0, "edge": 0.3, "outline": 0.0, "wobble": 0.0, "vertexWobble": 0.0},
	COURTYARD: {"color": Color("#8b7d52"), "height": 0, "feather": 24.0, "edge": 0.3, "outline": 0.0, "wobble": 0.0, "vertexWobble": 0.0},
	HOLE: {"color": Color("#877049"), "height": 0, "feather": 0.0, "edge": 0.0, "outline": 2.0, "wobble": 1.0, "vertexWobble": 0.0},
}
## A forest and a bushes area: a wash in the area's colour, raised (a forest is taller than any house).
const FOREST := {"height": 2000, "feather": 96.0, "edge": 0.38, "outline": 0.0, "wobble": 0.0, "vertexWobble": 0.0}
const BUSHES := {"height": 150, "feather": 64.0, "edge": 0.38, "outline": 0.0, "wobble": 0.0, "vertexWobble": 0.0}
## A Hole with a depth and no colour: a pit's darker earth, a raised floor's tone.
const HOLE_PIT := Color("#5f4c2c")
const HOLE_RAISED := Color("#9a8458")


## The class of an obstacle `kind` string ("" or any unknown word is a building).
static func class_of(kind: String) -> String:
	return CLASS_OF_KIND.get(kind.to_lower(), BUILDING)


## Every drawn object of `map` as zones, in paint order BEFORE the sort of GroundZones (the obstacles in the file's order, then the forests, then the bushes areas), with the holes
## (doorways and the like) already cut out of what they cut.
static func zones_of(map: MapModel) -> Array:
	var objects: Array = []
	var cutters: Array = []
	var rings: Array = []       # the corners of every drawn object: each corner counts its near ones among all of them (GroundZones.jittered), so a corner two objects share moves the same
	for o: Dictionary in map.obstacles:
		if class_of(String(o.get("kind", ""))) != HOLE and GroundMeshBuilder.is_fillable(o["points"]):
			rings.append(o["points"])
	var near := GroundZones.vertex_index(rings)
	for o: Dictionary in map.obstacles:
		var klass := class_of(String(o.get("kind", "")))
		var ring: PackedVector2Array = o["points"]
		if not GroundMeshBuilder.is_fillable(ring):
			continue
		if klass == HOLE:
			var depth := float(o.get("depth", 0.0))
			var floor_zone := _hole_zone(o, ring, depth)
			cutters.append({"ring": ring, "level": depth})
			if not floor_zone.is_empty():
				objects.append(floor_zone)
			continue
		objects.append(_object_zone(o, klass, ring, near))
	for kind in MapModel.AREA_KEYS:
		var style: Dictionary = FOREST if kind == "forest" else BUSHES
		for area in map.get(MapModel.AREA_KEYS[kind]):
			if GroundMeshBuilder.is_fillable(area["points"]):
				objects.append({"points": area["points"], "color": area["color"], "feather": style["feather"], "edge": style["edge"], "outline": style["outline"],
						"wobble": style["wobble"], "vertexWobble": style["vertexWobble"], "height": float(style["height"]), "kind": kind})
	return _cut(objects, cutters)


static func _object_zone(o: Dictionary, klass: String, ring: PackedVector2Array, near: Dictionary = {}) -> Dictionary:
	var d: Dictionary = DEFAULTS[klass]
	var height := float(d["height"])
	if o.has("height") and float(o["height"]) > 0.0 and klass != ROOM and klass != COURTYARD:
		height = float(o["height"])
	var color: Color = Color(String(o["color"])) if o.has("color") and String(o["color"]) != "" else d["color"]
	var zone := {"points": ring, "color": color, "feather": d["feather"], "edge": d["edge"], "outline": d["outline"], "wobble": d["wobble"], "vertexWobble": d["vertexWobble"], "height": height, "kind": klass}
	for key in OVERRIDE_KEYS:
		if o.has(key):
			zone[key] = float(o[key])
	zone["points"] = GroundZones.jittered(ring, float(zone["vertexWobble"]), near)      # the corners are nudged BEFORE a doorway is cut out of it, so the cut piece keeps them
	zone["vertexWobble"] = 0.0
	return zone


## The floor of a hole: a zone at its depth in its own colour (or the pit / raised default), {} for an opening (no colour, depth 0).
static func _hole_zone(o: Dictionary, ring: PackedVector2Array, depth: float) -> Dictionary:
	var has_color: bool = o.has("color") and String(o["color"]) != ""
	if not has_color and depth == 0.0:
		return {}
	var d: Dictionary = DEFAULTS[HOLE]
	var color: Color = Color(String(o["color"])) if has_color else (HOLE_PIT if depth < 0.0 else HOLE_RAISED)
	return {"points": ring, "color": color, "feather": d["feather"], "edge": d["edge"], "outline": d["outline"], "wobble": d["wobble"], "vertexWobble": d["vertexWobble"], "height": depth, "kind": HOLE}


## `objects` with every cutter polygon subtracted from the objects that stand higher than its level (a mass of height h > f is cut down to the floor at f by a hole): an object that is cut
## into pieces becomes one zone per outer piece, each with its `holes`.
static func _cut(objects: Array, cutters: Array) -> Array:
	if cutters.is_empty():
		return objects
	var out: Array = []
	for zone: Dictionary in objects:
		var pieces: Array = [{"outer": zone["points"], "holes": []}]
		if zone["kind"] != HOLE and zone["kind"] != ROOM and zone["kind"] != COURTYARD:
			var box := PolygonFill.bounds(zone["points"])
			for cutter: Dictionary in cutters:
				if float(zone["height"]) <= float(cutter["level"]) or not box.intersects(PolygonFill.bounds(cutter["ring"])):
					continue
				var next: Array = []
				for piece: Dictionary in pieces:
					next.append_array(_subtract(piece, cutter["ring"]))
				pieces = next
		for piece: Dictionary in pieces:
			var made := zone.duplicate()
			made["points"] = piece["outer"]
			if not (piece["holes"] as Array).is_empty():
				made["holes"] = piece["holes"]
			out.append(made)
	return out


## One piece {outer, holes} minus the polygon `ring`: the pieces that are left (each an outer polygon with the holes the cut made inside it).
static func _subtract(piece: Dictionary, ring: PackedVector2Array) -> Array:
	var result: Array = []
	var outers: Array = []
	var holes: Array = []
	for poly in Geometry2D.clip_polygons(piece["outer"], ring):
		if Geometry2D.is_polygon_clockwise(poly):
			holes.append(poly)
		else:
			outers.append({"outer": poly, "holes": []})
	for hole: PackedVector2Array in holes:
		for o: Dictionary in outers:
			if Geometry2D.is_point_in_polygon(hole[0], o["outer"]):
				(o["holes"] as Array).append(hole)
				break
	for old_hole: PackedVector2Array in piece["holes"]:
		for o: Dictionary in outers:
			if Geometry2D.is_point_in_polygon(old_hole[0], o["outer"]):
				(o["holes"] as Array).append(old_hole)
				break
	result.append_array(outers)
	return result
