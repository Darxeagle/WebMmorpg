class_name StatBar
extends ProgressBar
## A thin 0..1 bar (HP / MP / EXP / quest progress / buff time). The look comes from the ProgressBar theme variation
## set on the node (HpBar, MpBar, ExpBar, TargetBar, QuestProgressBar...); this only adds ratio-setting conveniences.

## Seconds to ease towards a new ratio (0 = jump). The web HUD bars eased width over 0.15s.
@export var smooth_seconds: float = 0.0
## Tint the fill green / yellow / red by remaining ratio (the selected-target HP bar).
@export var color_by_ratio: bool = false

const COLOR_HIGH := Color("#5ec95e")
const COLOR_MID := Color("#e0c040")
const COLOR_LOW := Color("#d24f4f")

var _fill: StyleBoxFlat = null
var _tween: Tween = null


func _ready() -> void:
	min_value = 0.0
	max_value = 1.0
	step = 0.0
	show_percentage = false


func set_ratio(ratio: float) -> void:
	ratio = clampf(ratio, 0.0, 1.0)
	if color_by_ratio:
		_ensure_fill()
		_fill.bg_color = COLOR_HIGH if ratio > 0.5 else (COLOR_MID if ratio > 0.2 else COLOR_LOW)
	if smooth_seconds > 0.0 and is_inside_tree() and visible:
		if _tween != null:
			_tween.kill()
		_tween = create_tween()
		_tween.tween_property(self, "value", ratio, smooth_seconds)
	else:
		value = ratio


## Convenience: hp / max with a non-positive max meaning an empty bar.
func set_values(current: float, maximum: float) -> void:
	set_ratio(0.0 if maximum <= 0.0 else current / maximum)


func _ensure_fill() -> void:
	if _fill != null:
		return
	# Own copy of the theme's fill style, so tinting one bar never recolors every bar sharing the theme.
	_fill = (get_theme_stylebox("fill") as StyleBoxFlat).duplicate()
	add_theme_stylebox_override("fill", _fill)
