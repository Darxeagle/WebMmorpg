class_name ViewScale
extends RefCounted
## The phone layout's UI scale, as pure maths (the node that applies it is ViewScaler).
##
## The project stretches `canvas_items` / `expand` from a 1600x900 base: right for a desktop window, but a phone's 390x844 CSS px portrait screen then
## gets a scale of 0.24 (the 1600 px width must fit) and a 1600x3460 logical viewport: everything is tiny. In the PHONE LAYOUT (Config.phone_layout:
## the web export on a phone, or `?phone=1` / `?uiscale=`) the window is instead scaled by one number: `css_scale` CSS px per logical UI px, times the
## device pixel ratio so a 2-3x screen stays sharp. The logical viewport is then (window px / factor): about 560 wide in portrait.

## The layout wants at least this much logical room: the scale shrinks until a screen shows UI_MIN_LOGICAL_W x UI_MIN_LOGICAL_H of it.
## 560 is what the HUD's windows (640 wide cap, they shrink to fit) and a wrapped hotbar need; 420 is what a landscape phone can spare for the HUD stack.
const UI_MIN_LOGICAL_W := 560.0
const UI_MIN_LOGICAL_H := 420.0
## CSS px per logical UI px: never below / above this (a tablet or a desktop browser window in the phone layout stays readable and not huge).
const UI_SCALE_MIN := 0.4
const UI_SCALE_MAX := 1.3
## A touch screen narrower than this (CSS px, the shorter side) counts as a phone even when the browser does not say so.
const PHONE_SHORT_SIDE_CSS := 700.0


## CSS px per logical UI px for a browser window of `css_size`: the fit to UI_MIN_LOGICAL_*, clamped; `override` (> 0, `?uiscale=`) replaces the fit.
static func css_scale(css_size: Vector2, override: float = 0.0) -> float:
	if override > 0.0:
		return clampf(override, UI_SCALE_MIN, 4.0)
	var fit := minf(css_size.x / UI_MIN_LOGICAL_W, css_size.y / UI_MIN_LOGICAL_H)
	return clampf(fit, UI_SCALE_MIN, UI_SCALE_MAX)


## `Window.content_scale_factor` (window px per logical px) for `css_size`, a device pixel ratio of `dpr` and an optional `override`.
static func content_scale_factor(css_size: Vector2, dpr: float, override: float = 0.0) -> float:
	return css_scale(css_size, override) * maxf(dpr, 0.5)


## The logical viewport a window of `window_px` has at `factor` (Window.content_scale_size zero: size / factor).
static func logical_size(window_px: Vector2, factor: float) -> Vector2:
	return window_px / maxf(factor, 1e-3)


## Whether the phone layout applies: a web export in a phone browser (`has_feature` answers the feature tags `mobile`, `web_android`, `web_ios`), or a
## touch screen whose shorter CSS side is under PHONE_SHORT_SIDE_CSS. Never outside the web: the desktop client keeps its stretch.
static func is_phone_layout(is_web: bool, has_feature: Callable, touch_screen: bool, css_size: Vector2) -> bool:
	if not is_web:
		return false
	for tag in ["mobile", "web_android", "web_ios"]:
		if has_feature.call(tag):
			return true
	return touch_screen and minf(css_size.x, css_size.y) < PHONE_SHORT_SIDE_CSS


## The nearest zoom (the wheel and the pinch): ZOOM_MAX_PHONE in the phone layout, ZOOM_MAX otherwise.
static func max_zoom(phone_layout: bool) -> float:
	return WorldSpace.ZOOM_MAX_PHONE if phone_layout else WorldSpace.ZOOM_MAX


## The absolute zoom a top-down map starts at: PHONE_START_ZOOM in the phone layout, 0 (= the look's own) otherwise.
static func start_zoom(phone_layout: bool) -> float:
	return WorldSpace.PHONE_START_ZOOM if phone_layout else 0.0
