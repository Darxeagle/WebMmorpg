// Pure timing math behind the two over-head arc timers (channel + cast). Kept free of any drawing code so it is plain-data
// testable. All timestamps are server-clock ms. Port of swing_math.gd (the old client's SwingMath.js).
//
// The models keep -1 for "no timer" (the old client used null): both read as "none". The cast and the channel timers are
// independent pairs of fields, so a stale, interrupted gather can never collide with a fresh cast on the same actor; the caller
// asks about each pair separately (castStart / castEnd, channelStart / channelEnd).

/**
 * Progress 0..1 of a timer pair (start, end) at `now`, or -1 when there is nothing to draw (no timer, ended, or an empty span).
 * Allocation-free: the draw-list builder calls it for every actor every frame.
 */
export function timerProgress(start, end, now) {
    if (start == null || end == null || start < 0 || end < 0 || now >= end) return -1;
    const total = end - start;
    if (total <= 0) return -1;
    const t = (now - start) / total;
    return t < 0 ? 0 : t > 1 ? 1 : t;
}
