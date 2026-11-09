// How a token's plate (its over-head furniture: name, bars, arcs, glyphs) fades while the unit itself is hidden behind an
// obstacle: the alpha walks at a fixed rate toward OCCLUDED_ALPHA while occluded and back to VISIBLE_ALPHA once it is in
// sight again, so a unit passing behind a tree does not make its name blink. Pure numbers. Port of plate_fade.gd.

/** Alpha of a plate whose unit is in sight. */
export const VISIBLE_ALPHA = 1.0;
/** Alpha of a plate whose unit is hidden: dimmed, still readable (a name is never lost behind scenery). */
export const OCCLUDED_ALPHA = 0.2;
/** Alpha change per second: the whole fade between the two takes (1.0 - 0.2) / 6 = 0.13 s. */
export const RATE_PER_SEC = 6.0;

/** The alpha a plate settles at. */
export function target(occluded) {
    return occluded ? OCCLUDED_ALPHA : VISIBLE_ALPHA;
}

/** `alpha` after `delta` seconds of fading toward target(occluded); never overshoots, a negative delta does nothing. */
export function step(alpha, occluded, delta) {
    const to = target(occluded);
    const maxDelta = RATE_PER_SEC * Math.max(delta, 0);
    if (Math.abs(to - alpha) <= maxDelta) return to;
    return alpha + Math.sign(to - alpha) * maxDelta;
}
