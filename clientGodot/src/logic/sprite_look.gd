class_name SpriteLook
extends RefCounted
## How one NPC differs from the animated sprite set it is drawn from (NpcSpawn `sprite`: set id + these four numbers, NpcParams.Sprite on the server):
## one source set gives many different sprites. Neutral values leave the set exactly as it was made.
##   scale       size multiplier around the feet: the picture, what is clickable, the ring, the shadow and the plate height (1 = as drawn)
##   brightness  colour multiplier (1 = as drawn, < 1 darker)
##   contrast    spread of the colours around mid grey (1 = as drawn, 0 = flat grey)
##   hue_deg     hue rotation in degrees (0 = as drawn)
## The shader (billboard_token.gdshader, look_grade) does brightness, contrast and hue; BillboardBody does the scale (it sizes the quad and the rects).

const MAX_SCALE := 4.0
const MAX_GRADE := 4.0
const MIN_SCALE := 0.05

var scale := 1.0
var brightness := 1.0
var contrast := 1.0
var hue_deg := 0.0


## The look an NpcSpawn `sprite` object carries (absent numbers are neutral), or null when `sprite` is not an object. Numbers are clamped to the
## ranges the data validation allows (scale 0.05..4, brightness 0..4, contrast 0..4) so a bad value never makes a token vanish or explode.
static func from_wire(d: Variant) -> SpriteLook:
	if not d is Dictionary:
		return null
	var look := SpriteLook.new()
	look.scale = clampf(_num(d, "scale", 1.0), MIN_SCALE, MAX_SCALE)
	look.brightness = clampf(_num(d, "brightness", 1.0), 0.0, MAX_GRADE)
	look.contrast = clampf(_num(d, "contrast", 1.0), 0.0, MAX_GRADE)
	look.hue_deg = fposmod(_num(d, "hue", 0.0), 360.0)
	return look


## True when nothing differs from the set as it was made.
func is_neutral() -> bool:
	return is_equal_approx(scale, 1.0) and has_neutral_grade()


## True when the colours are untouched (the shader then skips the grade).
func has_neutral_grade() -> bool:
	return is_equal_approx(brightness, 1.0) and is_equal_approx(contrast, 1.0) and is_zero_approx(hue_deg)


func equals(other: SpriteLook) -> bool:
	return other != null and is_equal_approx(scale, other.scale) and is_equal_approx(brightness, other.brightness) \
			and is_equal_approx(contrast, other.contrast) and is_equal_approx(hue_deg, other.hue_deg)


static func _num(d: Dictionary, key: String, fallback: float) -> float:
	var v: Variant = d.get(key)
	return float(v) if (v is float or v is int) else fallback
