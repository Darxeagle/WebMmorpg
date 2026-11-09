// Colour parsing and formatting, in ONE place: server colours are CSS strings ('#rgb', '#rrggbb', '#rrggbbaa'), the draw list and the
// Pixi side use 0xRRGGBB integers, canvas fillStyle wants CSS again.

const CSS_COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The lower-case 6 or 8 digit hex body of a CSS colour ('#rgb' / '#rgba' expanded), or null when `s` is not one. */
function hexBody(s) {
    if (typeof s !== 'string') return null;
    const m = CSS_COLOR.exec(s.trim());
    if (!m) return null;
    const h = m[1].toLowerCase();
    return h.length <= 4 ? h.split('').map((c) => c + c).join('') : h;
}

/** '#rgb' / '#rgba' / '#rrggbb' / '#rrggbbaa' -> 0xRRGGBB (alpha dropped), `fallback` on anything else. */
export function cssToRgb(s, fallback = 0xffffff) {
    const h = hexBody(s);
    return h === null ? fallback : parseInt(h.slice(0, 6), 16);
}

/** 0xRRGGBB -> '#rrggbb'. */
export function rgbToCss(rgb) {
    return `#${(rgb & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** A CSS colour in its canonical lower-case '#rrggbb' / '#rrggbbaa' form (alpha kept), or `fallback` when it is anything else. */
export function normalizeCss(s, fallback = '#ffffff') {
    const h = hexBody(s);
    return h === null ? fallback : `#${h}`;
}
