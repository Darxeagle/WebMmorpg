class_name PlateFade
extends RefCounted
## How a token's plate (its over-head furniture on WorldOverlay: name, bars, arcs, glyphs) fades while the unit itself is
## hidden behind an obstacle: the alpha walks at a fixed rate toward OCCLUDED_ALPHA while occluded and back to
## VISIBLE_ALPHA once it is in sight again, so a unit passing behind a tree does not make its name blink. Pure numbers;
## TokenView applies the result to its plate's modulate.a every frame (TokenView.set_occluded feeds `occluded`).

## Alpha of a plate whose unit is in sight.
const VISIBLE_ALPHA := 1.0
## Alpha of a plate whose unit is hidden: dimmed, still readable (a name is never lost behind scenery).
const OCCLUDED_ALPHA := 0.2
## Alpha change per second: the whole fade between the two takes (1.0 - 0.2) / 6 = 0.13 s.
const RATE_PER_SEC := 6.0


## The alpha a plate settles at.
static func target(occluded: bool) -> float:
	return OCCLUDED_ALPHA if occluded else VISIBLE_ALPHA


## `alpha` after `delta` seconds of fading toward target(occluded); never overshoots, a negative delta does nothing.
static func step(alpha: float, occluded: bool, delta: float) -> float:
	return move_toward(alpha, target(occluded), RATE_PER_SEC * maxf(delta, 0.0))
