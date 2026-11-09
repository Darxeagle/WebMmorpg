// Tiny number / text formatting helpers shared by the HUD and the text builders in this folder. Port of core/fmt.gd.

/** Rounds half away from zero (Godot's roundf; Math.round rounds -2.5 to -2). */
export function roundAway(v) {
    return v < 0 ? -Math.round(-v) : Math.round(v);
}

/** JS-style number to string: 33 -> "33", 33.5 -> "33.5", 1.2345 -> "1.23" (at most 2 decimals); null -> "-". */
export function num(v) {
    if (v === null || v === undefined) return '-';
    const f = Number(v);
    if (!Number.isFinite(f)) return String(f);
    if (Math.abs(f - roundAway(f)) < 1e-5 * Math.max(1, Math.abs(f))) return String(roundAway(f));
    return String(Number(f.toFixed(2)));
}

/** 1500 -> "1.5" (cooldown / duration seconds with one decimal). */
export function seconds(ms) {
    return (ms / 1000).toFixed(1);
}

/** Clamp a ratio into 0..1, treating a non-positive denominator as 0. */
export function ratio(value, maximum) {
    if (maximum <= 0) return 0;
    return Math.min(1, Math.max(0, value / maximum));
}
