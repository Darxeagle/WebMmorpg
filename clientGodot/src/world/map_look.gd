class_name MapLook
extends RefCounted
## How a map is DRAWN, as data: the one parchment profile (a faded, parchment-map reading of the map data, strictly from above): the camera zoom and background,
## the token style and the relaxation of the territory rim bands.
##
## Pure data, no scene dependency: WorldView hands PARCHMENT to the CameraRig and the GroundView, which each take what concerns them (set_look). There is no
## selector: every map is drawn with it (MapModel.look is parsed but ignored). Tools and tests build a variant with `make` plus the `with_*` setters.
##
## GDScript has no object constants, so PARCHMENT is a static var built once: read it, never write its fields.

## The "no background override" colour: fully transparent. A look with any visible alpha asks the camera for that background.
const NO_BACKGROUND := Color(0.0, 0.0, 0.0, 0.0)

## Faded sepia-cream paper (a first pick, tuned on the gallery pictures).
const PAPER := Color("#9a7e4c")
## The parchment look's zoom (see `zoom`): 0.4 shows about 4000 x 2250 world px at 16:9, most of the walled town; a look parameter, tuned on pictures.
const PARCHMENT_ZOOM := 0.4
## The rim bands' zigzag teeth melt with this many relaxation passes (user, 2026-10-22: "what are these inner polygons on the forest?").
const PARCHMENT_FLAT_RELAX := 8
##const PARCHMENT_FOREST_FLOOR := {"color": Color("#2c5640"), "feather": 96.0, "edge": 0.38, "open_px": 24.0, "relax_passes": 10}

## The one look in effect. The id names the overview file the tools write (`overview_<id>.png`).
static var PARCHMENT: MapLook = MapLook.make(&"parchment", PAPER, PARCHMENT_ZOOM).with_flat_relax(PARCHMENT_FLAT_RELAX)

var id: StringName = &"parchment"
## The camera background; alpha 0 = leave the world's own (the global clear colour).
var background := NO_BACKGROUND
## World scale: 1 = a world px is a screen px (of the 1600x900 reference), 0.4 = 2.5 times as much world. Sprites, plates and UI keep
## their pixel size except that sprites shrink with it.
var zoom := 1.0
## How the tokens (sprites and their ground shadows) are drawn in this look: TokenStyle.DEFAULT = today's. A tool or a `--tokens=<id>` override
## (Config.token_style, WorldView.token_style_for) picks an experimental one without touching the look.
var tokens: TokenStyle = TokenStyle.DEFAULT
## Relaxation passes on the long jagged flat zones (the territory rim bands), see MapModel.ground_zones `flat`; 0 = none.
var flat_relax := 0


static func make(look_id: StringName, bg: Color, view_zoom: float = 1.0, token_style: TokenStyle = null) -> MapLook:
	var look := MapLook.new()
	look.id = look_id
	look.background = bg
	look.zoom = view_zoom
	look.tokens = token_style if token_style != null else TokenStyle.DEFAULT
	return look


## Sets the relaxation passes of the flat rim bands (see `flat_relax`) and returns the look.
func with_flat_relax(passes: int) -> MapLook:
	flat_relax = passes
	return self


## True when the look draws its own background colour.
func has_background() -> bool:
	return background.a > 0.0


## The camera Environment painting the look's background colour (BG_COLOR); `fallback` stands in for a look without one. Null when
## neither has a visible alpha: then the camera keeps the world's own (the global clear colour). The ONE place this is built.
func make_environment(fallback: Color = NO_BACKGROUND) -> Environment:
	var color := background if has_background() else fallback
	if color.a <= 0.0:
		return null
	var env := Environment.new()
	env.background_mode = Environment.BG_COLOR
	env.background_color = color
	return env
