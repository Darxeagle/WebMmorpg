class_name WorldFonts
extends RefCounted
## Fonts for text drawn straight onto the world canvas (nameplates, item labels, quest glyphs), where there is no
## Control to inherit a theme from. Uses the project theme's font so the world and the UI agree.

static var _regular: Font = null
static var _bold: Font = null


static func regular() -> Font:
	if _regular == null:
		var theme := ThemeDB.get_project_theme()
		_regular = theme.default_font if theme != null and theme.default_font != null else ThemeDB.fallback_font
	return _regular


static func bold() -> Font:
	if _bold == null:
		var v := FontVariation.new()
		v.base_font = regular()
		v.variation_embolden = 0.55
		_bold = v
	return _bold


## Draws `text` horizontally centered on `x` with its baseline at `y`, over a soft dark offset shadow (1px, the same
## look the 2D-canvas client gave every nameplate).
static func draw_centered(item: CanvasItem, text: String, x: float, y: float, size: int, color: Color, font: Font = null) -> void:
	if font == null:
		font = regular()
	var w := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x
	item.draw_string(font, Vector2(x - w / 2.0 + 1.0, y + 1.0), text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, Color(0, 0, 0, 0.6))
	item.draw_string(font, Vector2(x - w / 2.0, y), text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, color)


## Same, but right-aligned so the text ENDS at x and vertically centered on `y` (the level label beside the HP bar).
static func draw_right_middle(item: CanvasItem, text: String, x: float, y: float, size: int, color: Color, font: Font = null) -> void:
	if font == null:
		font = regular()
	var w := font.get_string_size(text, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x
	var baseline := y + (font.get_ascent(size) - font.get_descent(size)) / 2.0
	item.draw_string(font, Vector2(x - w + 1.0, baseline + 1.0), text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, Color(0, 0, 0, 0.6))
	item.draw_string(font, Vector2(x - w, baseline), text, HORIZONTAL_ALIGNMENT_LEFT, -1, size, color)
