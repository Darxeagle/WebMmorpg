class_name TokenStyle
extends RefCounted
## How the TOKENS (the billboard sprites of players, NPCs, monsters, resource nodes and loot, and their ground shadows) are drawn, as data: a
## colour grade on the sprite, a thin ink outline, the shape of the ground shadow and an optional flat "base" under the feet. A MapLook carries one
## (MapLook.tokens); DEFAULT is today's token look exactly, the others are experiments for the parchment look (design and pictures:
## .claude/design/walled-town/reports/tokens-proposal.md).
##
## Pure data and lookups, like MapLook. Whoever draws reads the fields: BillboardBody turns them into the token shader's uniforms (ONE
## ShaderMaterial per body, the same numbers in all of them: no instance uniforms, no extra shader variant), ShadowBatch into its instance
## transforms and its one material. Nothing here adds a draw call: the outline lives in the sprite shader, the cast shadow and the base disc are
## still the one shadow MultiMesh.
##
## GDScript has no object constants, so the presets are static vars built once: read them, never write their fields.

## The shape of the ground shadow of a token.
enum Shadow {
	BLOB,   ## today: a round soft blob under the feet, black, every light direction at once
	CAST,   ## an ellipse falling toward the map's light (ObjectZones.SHADOW_DIR), long by the figure's height
	BASE,   ## no shadow: a flat disc under the feet in the token's hostility colour with an ink rim (a "map token" base)
	SPRITE, ## the sprite's own silhouette, squashed and sheared along the light, drawn INSIDE the token's quad (BillboardBody pads the quad; the batch keeps only the shots' blobs)
}

## Centimetres per sprite px: a 72 px figure is a ~175 cm person (the building shadows of the parchment look are px-per-cm of height).
const CM_PER_PX := 175.0 / 72.0
## Where the light falls (a unit vector, server px): the building shadows' direction (ObjectZones.SHADOW_DIR).
const LIGHT_DIR := Vector2(0.70710678, 0.70710678)

## Colours of the style's own ink and its (brown, not black) shadows: the footprint look's line colour and shadow tint.
const INK := Color("#2a1a0a")
const SHADOW_TINT := Color(0.18, 0.11, 0.04)
## The colour of a player's halo ring in the p2w presets (the ring that is green for townsfolk and red for monsters): light grey, exactly #EEEEEE.
const PLAYER_WHITE := Color("#eeeeee")
## The width (world px) of a halo ring: what the baked halo blobs reach beyond their sprite (77 vs 64 px wide, 85 vs 72 tall). A halo-less player sprite
## (the Warlord set) gets the same ring from the shader (a "virtual halo": the sprite's alpha dilated by this much), so players and NPCs share one outline.
const HALO_WORLD_PX := 6.5
## A sprite shadow's blur: how far apart (ground px) its five alpha taps lie, and how much room (px) the quad keeps round the shadow so it fades out before its border.
const SPRITE_SHADOW_TAP_PX := 3.0
const SPRITE_SHADOW_SOFT_PX := 6.0

## The ids, in the order the tools show them.
const IDS: Array[StringName] = [&"default", &"tinted", &"cast", &"ink", &"marker", &"p1", &"p2", &"p3", &"p2w", &"p2ws"]
## The ids of the three presets worth choosing between.
const PRESET_IDS: Array[StringName] = [&"p1", &"p2", &"p3"]

static var DEFAULT: TokenStyle = TokenStyle.new()
static var _by_id: Dictionary = {}

var id: StringName = &"default"
## One-line description for tools and docs.
var label := "today's tokens"

# --- the sprite's grade (billboard_token.gdshader, in picture mode only) -------------------------------------------------------------------
## How much of the sprite's colour is pulled toward its luminance (0 = untouched, 1 = grey).
var desat := 0.0
## How far the sprite is pulled toward the parchment paper colour (the ground grade's PG_PAPER fade) and given the warm sepia multiply.
var fade := 0.0
## The same for the hostility / hue halo: it keeps its hue (it is the hostility cue) but loses `halo_mute` of its saturation and brightness.
var halo_mute := 0.0
## +- brightness depth of the paper grain (procedural world-space noise, procedural_noise.gdshaderinc) on the sprite; 0 = no grain.
var grain := 0.0
## Texture LOD bias of the sprite fetch: a sprite drawn at zoom 0.4 is ~2.5x minified, trilinear mips soften it; negative = sharper.
var lod_bias := 0.0
## Sprite scale around the feet (1 = the art's own size).
var scale := 1.0
## False = no halo at all (the base disc carries the hostility colour instead).
var halo := true

# --- the ink outline ----------------------------------------------------------------------------------------------------------------------
## Outline width in SCREEN px (0 = off). Eight taps of the silhouette alpha at that distance; it follows the zoom.
var ink_px := 0.0
var ink_color := INK
## True: the line is drawn round sprite + halo together (the halo is a coloured band inside the ink); false: round the sprite only, the halo
## sits outside it.
var ink_outside_halo := true
## The halo colour of PLAYER tokens (a body that BillboardBody.set_player_token marked); alpha 0 = today's per-id hue. The outline is otherwise the
## NPC's own scheme: that halo ring, then the same dark ink line round it; a player without a halo texture gets the ring from the shader.
var player_halo_color := Color(0.0, 0.0, 0.0, 0.0)

# --- the ground shadow --------------------------------------------------------------------------------------------------------------------
var shadow := Shadow.BLOB
## Shadow strength at its darkest and its colour (BLOB / CAST).
var shadow_alpha := 0.35
var shadow_color := Color.BLACK
## CAST: px of shadow length per centimetre of the figure's height. The buildings use 0.05 (ObjectZones.SHADOW_PX_PER_CM): a person's 175 cm
## would be 9 px = 3.5 screen px at zoom 0.4, too little to read, so the tokens' own value is a readable exaggeration (see the proposal).
var shadow_px_per_cm := 0.05
## BASE: radius of the ring as a multiple of the usual blob radius, its overall strength and the width of its coloured band (fraction of the radius).
var base_radius := 1.3
var base_alpha := 1.0
var base_rim := 0.26


## The style called `style_id`; the default one for an empty or unknown id. A spec `base:key=value;key=value` is that preset with fields changed
## (for tuning from the command line: `--tokens=p2:ink_px=1.5;desat=0.4`); the keys are PROPERTIES, `shadow` takes blob / cast / base.
static func for_id(style_id: Variant) -> TokenStyle:
	_ensure()
	var text := str(style_id).strip_edges()
	var colon := text.find(":")
	if colon < 0:
		return _by_id.get(StringName(text), DEFAULT)
	var base: TokenStyle = _by_id.get(StringName(text.substr(0, colon)), null)
	if base == null:
		return DEFAULT
	return base._with_overrides(text, text.substr(colon + 1))


## True for an id (or a spec) of a known style. Ids are lowercase words, any case is NOT folded.
static func is_known(style_id: Variant) -> bool:
	_ensure()
	var text := str(style_id).strip_edges()
	var colon := text.find(":")
	return _by_id.has(StringName(text if colon < 0 else text.substr(0, colon)))


## True when this style draws exactly today's tokens (every uniform at its default: the shader's extra work is skipped).
func is_default() -> bool:
	return desat == 0.0 and fade == 0.0 and halo_mute == 0.0 and grain == 0.0 and lod_bias == 0.0 and scale == 1.0 and halo \
			and ink_px == 0.0 and shadow == Shadow.BLOB and shadow_alpha == 0.35 and shadow_color == Color.BLACK


## The colour the ground shadow's material is tinted with: black for the blob, the shadow tint for a cast shadow, the ink for a base disc's rim.
func shadow_tint() -> Color:
	match shadow:
		Shadow.CAST, Shadow.SPRITE:
			return shadow_color
		Shadow.BASE:
			return ink_color
	return Color.BLACK


## `c` (a hostility / hue colour) with `amount` (0..1) of its saturation and a quarter of that much of its brightness taken away: the same
## hue, quieter on the paper (the halo's mute in the sprite shader, and the base disc's fill).
static func mute_color(c: Color, amount: float) -> Color:
	var lum := c.r * 0.299 + c.g * 0.587 + c.b * 0.114
	var grey := Color(lum, lum, lum, c.a)
	var out := c.lerp(grey, clampf(amount, 0.0, 1.0))
	var k := 1.0 - 0.25 * clampf(amount, 0.0, 1.0)
	return Color(out.r * k, out.g * k, out.b * k, c.a)


## True when player tokens get their own halo colour.
func has_player_halo() -> bool:
	return player_halo_color.a > 0.0


## True when the shadow is drawn inside each token's own quad (Shadow.SPRITE).
func sprite_shadow() -> bool:
	return shadow == Shadow.SPRITE


## Where the shadow of a point of the figure lands, per px of its height: the light's direction times the shadow length per px of height
## (px_per_cm x CM_PER_PX). A sprite row `h` px above the feet lies `h * this` px from the feet on the ground (x right, y down).
func ground_per_height() -> Vector2:
	return LIGHT_DIR * (shadow_px_per_cm * CM_PER_PX)


## Length (px, server px) of a cast shadow of a figure `height_px` tall.
func cast_length_px(height_px: float) -> float:
	return maxf(height_px, 0.0) * CM_PER_PX * shadow_px_per_cm


## Extra quad room (px each side) the ink needs outside the art: a line of `ink_px` screen px is `ink_px / zoom` world px wide, plus a texel.
func ink_pad_px(zoom: float) -> float:
	if ink_px <= 0.0:
		return 0.0
	return ceilf(ink_px / maxf(zoom, 0.05)) + 1.0


## The fields a spec may set.
const PROPERTIES: Array[StringName] = [&"desat", &"fade", &"halo_mute", &"grain", &"lod_bias", &"scale", &"halo", &"ink_px", &"ink_outside_halo",
		&"shadow_alpha", &"shadow_px_per_cm", &"base_radius", &"base_alpha", &"base_rim"]


# A copy of this style under the id `new_id` with the `key=value;...` changes of `spec` applied (unknown keys are ignored with a warning).
func _with_overrides(new_id: String, spec: String) -> TokenStyle:
	var copy := TokenStyle.new()
	for prop in PROPERTIES:
		copy.set(prop, get(prop))
	copy.shadow = shadow
	copy.shadow_color = shadow_color
	copy.ink_color = ink_color
	copy.player_halo_color = player_halo_color
	copy.id = StringName(new_id)
	copy.label = label + " (tuned)"
	for pair in spec.split(";", false):
		var kv := pair.split("=", false)
		if kv.size() != 2:
			continue
		var key := StringName(kv[0].strip_edges())
		var value := kv[1].strip_edges()
		if key == &"shadow":
			match value:
				"blob":
					copy.shadow = Shadow.BLOB
				"cast":
					copy.shadow = Shadow.CAST
					copy.shadow_color = SHADOW_TINT
				"base":
					copy.shadow = Shadow.BASE
				"sprite":
					copy.shadow = Shadow.SPRITE
					copy.shadow_color = SHADOW_TINT
		elif key == &"player_outline":
			copy.player_halo_color = PLAYER_WHITE if value == "white" else Color(0.0, 0.0, 0.0, 0.0)
		elif PROPERTIES.has(key):
			if typeof(get(key)) == TYPE_BOOL:
				copy.set(key, value == "true" or value == "1")
			else:
				copy.set(key, float(value))
		else:
			push_warning("TokenStyle: unknown key \"%s\" in the spec \"%s\"" % [key, new_id])
	return copy


static func _ensure() -> void:
	if not _by_id.is_empty():
		return
	_by_id[&"default"] = DEFAULT
	# A: "tinted": the sprite takes part of the parchment grade, its hostility halo is muted but keeps its hue.
	var tinted := _make(&"tinted", "A: graded toward the paper")
	_grade(tinted)
	# C: "cast": the round blob becomes a soft ellipse falling toward the light, as long as the figure is tall.
	var cast := _make(&"cast", "C: one-sided cast shadow")
	_cast(cast)
	# B: "ink": a thin ink outline round sprite + halo (on top of A's grade).
	var ink := _make(&"ink", "B: ink outline + A")
	_grade(ink)
	_ink(ink)
	# D: "marker": a flat disc base under the feet in the hostility colour with an ink rim, the sprite a little larger, no halo.
	var marker := _make(&"marker", "D: flat base disc")
	marker.desat = 0.25
	marker.fade = 0.15
	marker.halo_mute = 0.3
	marker.lod_bias = -0.5
	marker.scale = 1.12
	marker.halo = false
	marker.shadow = Shadow.BASE
	# P1 = A + C
	var p1 := _make(&"p1", "P1: graded + cast shadow")
	_grade(p1)
	_cast(p1)
	# P2 = A + B + C
	var p2 := _make(&"p2", "P2: graded + ink + cast shadow")
	_grade(p2)
	_ink(p2)
	_cast(p2)
	# P2W = P2 with a white outline for players (the dark ink stays for everyone else)
	var p2w := _make(&"p2w", "P2W: P2 + white outline for players")
	_grade(p2w)
	_ink(p2w)
	_cast(p2w)
	p2w.player_halo_color = PLAYER_WHITE
	# P2WS = P2W with the real shadow: the sprite's own silhouette, squashed and sheared along the light, inside the token's quad
	var p2ws := _make(&"p2ws", "P2WS: P2W + the sprite's own shadow")
	_grade(p2ws)
	_ink(p2ws)
	_cast(p2ws)
	p2ws.shadow = Shadow.SPRITE
	p2ws.shadow_alpha = 0.6
	p2ws.player_halo_color = PLAYER_WHITE
	# P3 = D with a light grade and a thin ink contour
	var p3 := _make(&"p3", "P3: map token (base disc + ink)")
	p3.desat = 0.25
	p3.fade = 0.15
	p3.halo_mute = 0.3
	p3.lod_bias = -0.5
	p3.scale = 1.12
	p3.halo = false
	p3.ink_px = 0.9
	p3.ink_outside_halo = false
	p3.shadow = Shadow.BASE


static func _make(style_id: StringName, text: String) -> TokenStyle:
	var s := TokenStyle.new()
	s.id = style_id
	s.label = text
	_by_id[style_id] = s
	return s


static func _grade(s: TokenStyle) -> void:
	s.desat = 0.42
	s.fade = 0.26
	s.halo_mute = 0.40
	s.grain = 0.06
	s.lod_bias = -0.5


static func _ink(s: TokenStyle) -> void:
	s.ink_px = 1.0
	s.ink_outside_halo = true


static func _cast(s: TokenStyle) -> void:
	s.shadow = Shadow.CAST
	s.shadow_alpha = 0.55
	s.shadow_px_per_cm = 0.12
	s.shadow_color = SHADOW_TINT
