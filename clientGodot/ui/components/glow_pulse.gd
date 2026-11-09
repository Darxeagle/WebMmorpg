class_name GlowPulse
extends RefCounted
## A short glow around a Control that fades away: the level-up glow of the status panel and the pulse of a hotbar slot that
## just learned a skill are this one effect. Purely cosmetic and self-clearing.
##
## It works on the control's own StyleBoxFlat (a duplicate laid over the theme's as an override, so the theme is never
## touched): the shadow is lit, then its colour alpha and size tween to nothing and the override is removed. The shadow is
## drawn outside the control's rect, so a control that clips its contents shows nothing.

const GOLD := Color(1.0, 0.88, 0.4, 0.9)
const DEFAULT_SIZE := 14
const DEFAULT_SECONDS := 1.2
## Where the running tween of a control is parked: a new pulse on the same control restarts instead of stacking.
const META_TWEEN := &"glow_pulse_tween"


## Lights the glow on each of `styles` (names of the control's theme styleboxes: "panel" for a panel, "normal" / "hover" /
## "pressed" for a button) and fades it out over `seconds`. Returns the tween (its `finished` fires when the glow is gone;
## a restart by a newer pulse kills it instead).
static func play(control: Control, styles: Array, color: Color = GOLD, size: int = DEFAULT_SIZE,
		seconds: float = DEFAULT_SECONDS) -> Tween:
	if control.has_meta(META_TWEEN):   # (get_meta with a null default logs an error)
		var running: Variant = control.get_meta(META_TWEEN)
		if running is Tween and (running as Tween).is_valid():
			(running as Tween).kill()
	var tween := control.create_tween().set_parallel(true)
	control.set_meta(META_TWEEN, tween)
	for style_name in styles:
		var style := control.get_theme_stylebox(style_name).duplicate() as StyleBoxFlat
		style.shadow_color = color
		style.shadow_size = size
		control.add_theme_stylebox_override(style_name, style)
		tween.tween_property(style, "shadow_color:a", 0.0, seconds)
		tween.tween_property(style, "shadow_size", 0, seconds)
	tween.chain().tween_callback(func():
		if is_instance_valid(control):
			for style_name in styles:
				control.remove_theme_stylebox_override(style_name))
	return tween
