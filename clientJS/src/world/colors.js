// Colour helpers for the world layer: 0xRRGGBB integers everywhere (the draw list's format), CSS strings only at the model boundary.
// Parsing and formatting (cssToRgb / rgbToCss) live in core/color.js; this file keeps the game-specific colour maths.

/** Godot Color.from_hsv(h, s, v) with h, s, v in 0..1. */
export function hsvToRgb(h, s, v) {
    const hh = ((h % 1) + 1) % 1 * 6;
    const i = Math.floor(hh);
    const f = hh - i;
    const p = v * (1 - s);
    const q = v * (1 - s * f);
    const t = v * (1 - s * (1 - f));
    let r;
    let g;
    let b;
    switch (i % 6) {
        case 0: r = v; g = t; b = p; break;
        case 1: r = q; g = v; b = p; break;
        case 2: r = p; g = v; b = t; break;
        case 3: r = p; g = q; b = v; break;
        case 4: r = t; g = p; b = v; break;
        default: r = v; g = p; b = q; break;
    }
    return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255);
}

/** Godot Color.darkened(amount): every channel times (1 - amount). */
export function darken(rgb, amount) {
    const k = 1 - amount;
    const r = Math.round(((rgb >> 16) & 255) * k);
    const g = Math.round(((rgb >> 8) & 255) * k);
    const b = Math.round((rgb & 255) * k);
    return (r << 16) | (g << 8) | b;
}

/** The colour a player's token wears: hsv(round((id * 137.508) mod 360) / 360, 1, 1); the golden-angle step spreads neighbouring ids apart. */
export function playerHue(id) {
    const hue = Math.round((((id * 137.508) % 360) + 360) % 360);
    return hsvToRgb(hue / 360, 1, 1);
}
