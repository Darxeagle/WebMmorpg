class_name GroundStyle
extends RefCounted
## How the watercolour edge of ONE ground zone is drawn: its FEATHER (softness / bleed width in px) and its EDGE (strength of the dark pigment pooled along it).
## A zone may carry both as optional fields (`feather`, `edge`, in the map file and the compiled client file); a zone that does not gets DEFAULTS from its colour:
## the numbers of the nearest anchor colour in OKLab. The anchors are the palette colours of shared/maps/ground_palette.json (the recommendations designers read
## there; tests/test_ground_style.gd pins the two together) plus the old editor colours of the first maps. This is a lookup by colour, not a ground type: nothing
## else about a zone depends on it, and an explicit field always wins.
##
## The numbers reach the shaders through the mesh: UV.x of every vertex of a zone is `code(feather, edge)`, one exactly representable integer (feather px x 256 +
## edge x 100), decoded by `ground_paint.gdshaderinc`. The edge's other shape numbers (bleed, band, noise period, raggedness) follow from the feather
## (`bleed_scale` ... `ragged`), so a wide feather bleeds wider and a crisp one stays crisp; the shader and ParchmentEdgeModel mirror these formulas (a test compares them).

## Feather in px: 0 = a crisp edge, no skirt. Edge strength: 0 = a plain soft edge, 1.2 = the strongest pooled line.
const FEATHER_MAX := 255.0
const EDGE_MAX := 1.2
## Zones thinner than this are never given a feather (GroundMeshBuilder.effective_feather has the 2 px rule); a feather under RAGGED_FROM_PX is a crisp,
## straight anti-aliasing skirt, from RAGGED_FULL_PX the border is fully ragged.
const RAGGED_FROM_PX := 8.0
const RAGGED_FULL_PX := 48.0
## One noise period of the fine (ragged) octave per this many px of feather, kept between the two limits (world px).
const NOISE_PER_FEATHER := 4.4
const NOISE_MIN_PX := 64.0
const NOISE_MAX_PX := 420.0
## The fine octave's period is this many times the noise period above.
const FINE_SCALE := 1.6
## The edge strength steps in the code (edge x EDGE_STEPS, rounded).
const EDGE_STEPS := 100.0

## The default numbers by colour: [color, feather, edge]. The first 13 rows are the palette's (ground_palette.json), the rest are the old editor colours.
const ANCHORS := [
	["#6f8a51", 96.0, 0.38],    # meadow
	["#d4aa67", 96.0, 0.42],    # dry_grass
	["#648645", 48.0, 0.5],     # crop_green
	["#93816a", 64.0, 0.65],    # packed_earth
	["#be9f66", 64.0, 0.65],    # field_soil
	["#c19667", 56.0, 1.0],     # dirt_road
	["#ad9f89", 28.0, 0.7],     # cobble
	["#969086", 28.0, 0.28],    # flagstone
	["#815b3e", 4.0, 0.8],      # wood_planks
	["#62593b", 96.0, 0.45],    # leaf_litter
	["#263a1a", 96.0, 0.5],     # undergrowth
	["#c1b294", 40.0, 0.55],    # pebble_bank
	["#3f849e", 40.0, 0.8],     # water
	["#29a337", 96.0, 0.38], ["#6bcf4f", 96.0, 0.38], ["#7ec850", 96.0, 0.38], ["#59c9c6", 96.0, 0.38],    # the first maps' greens
	["#ffb347", 96.0, 0.42], ["#c9a227", 96.0, 0.42],                                                        # dry yellows
	["#e5a824", 56.0, 1.0], ["#9c8a5e", 64.0, 0.65],                                                         # road amber, earth
	["#c9b380", 28.0, 0.7], ["#b8a97a", 28.0, 0.7], ["#7f7f8a", 28.0, 0.7],                                   # cobble tones
	["#7a5230", 4.0, 0.8], ["#4c4337", 96.0, 0.45],                                                           # planks, dark leaves
]

static var _labs: Array[Vector3] = []


## The default {feather, edge} of a zone painted `color`: the numbers of the nearest anchor colour.
static func defaults(color: Color) -> Dictionary:
	if _labs.is_empty():
		for row in ANCHORS:
			_labs.append(OkLab.of(Color(String(row[0]))))
	var lab := OkLab.of(color)
	var best := 0
	var best_distance := INF
	for i in _labs.size():
		var d := lab.distance_to(_labs[i])
		if d < best_distance:
			best_distance = d
			best = i
	return {"feather": float(ANCHORS[best][1]), "edge": float(ANCHORS[best][2])}


## The style of a ground zone ({color, feather?, edge?}): its own fields where it has them (clamped), else the defaults of its colour. {feather, edge}.
static func of_zone(zone: Dictionary) -> Dictionary:
	var style := defaults(zone["color"])
	if zone.has("feather"):
		style["feather"] = clampf(float(zone["feather"]), 0.0, FEATHER_MAX)
	if zone.has("edge"):
		style["edge"] = clampf(float(zone["edge"]), 0.0, EDGE_MAX)
	return style


## The mesh code of a style: feather (whole px) x 256 + edge x EDGE_STEPS, one integer below 2^16 (exact in a float, so three equal vertex values stay equal).
static func code(feather: float, edge: float) -> float:
	return float(roundi(clampf(feather, 0.0, FEATHER_MAX)) * 256 + roundi(clampf(edge, 0.0, EDGE_MAX) * EDGE_STEPS))


## The feather px a code stands for.
static func feather_of_code(code_value: float) -> float:
	return float(floori((code_value + 0.5) / 256.0))


## The edge strength a code stands for.
static func edge_of_code(code_value: float) -> float:
	return (floorf(code_value + 0.5) - feather_of_code(code_value) * 256.0) / EDGE_STEPS


## How ragged the border is, 0 (a crisp straight skirt) .. 1 (fully ragged), from the (nominal) feather.
static func ragged(feather: float) -> float:
	return clampf((feather - RAGGED_FROM_PX) / (RAGGED_FULL_PX - RAGGED_FROM_PX), 0.0, 1.0)


## World px per unit of the fine (ragged) noise octave of the edge.
static func fine_period(feather: float) -> float:
	return clampf(feather * NOISE_PER_FEATHER, NOISE_MIN_PX, NOISE_MAX_PX) * FINE_SCALE


## Scales of the edge's outward bleed and of its pooled band: a wide feather bleeds wider and pools in a wider band.
static func bleed_scale(feather: float) -> float:
	return 0.75 + 0.0068 * feather


static func band_scale(feather: float) -> float:
	return 0.9 + 0.003 * feather
