// ONE colour grammar and ONE set of colour helpers for the toolkit.
//
//   authored colours (what ops write, what validation accepts)   HEX_COLOR: #rgb, #rrggbb or #rrggbbaa
//   normalizeColor(raw)   canonical form used wherever colours are GROUPED or COMPARED (baking per colour, selectors,
//                         palette lint, stale-bake check): trimmed, lower-case, #rgb expanded to #rrggbb
//   parseColor(input)     the lenient reader of the preview (also rgb(), names): [r,g,b] or null
//   rgbToOklab / oklabToRgb / deltaE / rampPalette / shiftLightness   perceptually even gradients and lighter / darker (OKLab, see the end of the file)
//   toHex / mixColors / clamp255   [r,g,b] helpers
//
// Pure, no I/O.

const NAMED = Object.freeze({
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0], lime: [0, 255, 0], blue: [0, 0, 255],
  yellow: [255, 255, 0], orange: [255, 165, 0], gray: [128, 128, 128], grey: [128, 128, 128], lightgray: [211, 211, 211],
  lightgrey: [211, 211, 211], darkgray: [169, 169, 169], darkgrey: [169, 169, 169], brown: [165, 42, 42], purple: [128, 0, 128],
  pink: [255, 192, 203], cyan: [0, 255, 255], aqua: [0, 255, 255], magenta: [255, 0, 255], fuchsia: [255, 0, 255], navy: [0, 0, 128],
  teal: [0, 128, 128], olive: [128, 128, 0], maroon: [128, 0, 0], silver: [192, 192, 192], tan: [210, 180, 140], beige: [245, 245, 220],
});

/** The authored-colour grammar: "#rgb", "#rrggbb" or "#rrggbbaa" (any case). `HEX_COLOR.source` is the schema `pattern`. */
export const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** @param {unknown} value */
export const isHexColor = (value) => typeof value === 'string' && HEX_COLOR.test(value);

/**
 * Canonical spelling of a colour for grouping and comparing: trimmed, lower-case, "#abc" expanded to "#aabbcc"
 * (so "#FFF", "#fff" and "#ffffff " are one colour). Anything else (named colours, rgb(), garbage) is trimmed and
 * lower-cased only; a non-string gives ''.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeColor(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const m = /^#([0-9a-f]{3})$/.exec(s);
  return m ? `#${[...m[1]].map((c) => c + c).join('')}` : s;
}

/**
 * A colour as a map file holds it: "#rrggbb", lower case (a short "#abc" is expanded, an alpha part is dropped: a tint has none).
 * @param {unknown} raw
 * @returns {string|undefined} undefined for a value that is not text
 */
export function hex6(raw) {
  if (typeof raw !== 'string') return undefined;
  const c = normalizeColor(raw);
  return /^#[0-9a-f]{8}$/.test(c) ? c.slice(0, 7) : c;
}

export const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/**
 * Parses a CSS-like colour: #rgb, #rrggbb, #rrggbbaa (alpha ignored: both game clients draw ground opaque),
 * rgb(...)/rgba(...) with numbers or percentages, a few basic names. Returns null when it cannot.
 * @param {unknown} input a string, or an [r,g,b] array (returned as a clamped copy)
 * @returns {[number, number, number] | null}
 */
export function parseColor(input) {
  if (Array.isArray(input)) {
    return input.length >= 3 && input.slice(0, 3).every((v) => Number.isFinite(v)) ? [clamp255(input[0]), clamp255(input[1]), clamp255(input[2])] : null;
  }
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  let m = /^#([0-9a-f]{3,4})$/.exec(s);
  if (m) return [...m[1].slice(0, 3)].map((c) => parseInt(c + c, 16));
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(s);
  if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
  m = /^rgba?\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/[\s,\/]+/).filter(Boolean).slice(0, 3);
    if (parts.length === 3) {
      const vals = parts.map((p) => (p.endsWith('%') ? (Number(p.slice(0, -1)) * 255) / 100 : Number(p)));
      if (vals.every(Number.isFinite)) return vals.map(clamp255);
    }
    return null;
  }
  return NAMED[s] ? [...NAMED[s]] : null;
}

/** [r,g,b] -> '#rrggbb'. */
export function toHex(color) {
  return `#${color.map((v) => clamp255(v).toString(16).padStart(2, '0')).join('')}`;
}

/** Linear mix of two colours (t = 0 -> a, t = 1 -> b). */
export function mixColors(a, b, t) {
  return [clamp255(a[0] + (b[0] - a[0]) * t), clamp255(a[1] + (b[1] - a[1]) * t), clamp255(a[2] + (b[2] - a[2]) * t)];
}

// ---- OKLab: perceptually even colour steps -----------------------------------------------------------------------
// Mixing sRGB values linearly gives uneven steps and muddy mid-tones. The game clients draw flat vector fills (no blending), so a gradient
// IS a stack of bands: the steps must look equally far apart. OKLab (Bjorn Ottosson, 2020) is the simplest space where Euclidean
// distance tracks perceived difference.

const toLinear = (c) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (v) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);

/** [r,g,b] (0..255) -> [L, a, b] in OKLab (L 0..1). */
export function rgbToOklab([r, g, b]) {
  const R = toLinear(r);
  const G = toLinear(g);
  const B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** [L, a, b] (OKLab) -> [r,g,b] (0..255, rounded and clamped). */
export function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)].map(clamp255);
}

const asRgb = (input) => {
  const c = parseColor(input);
  if (!c) throw new RangeError(`not a colour: ${JSON.stringify(input)}`);
  return c;
};

/**
 * Colour difference: 100 x the Euclidean distance in OKLab (about 1 = just noticeable on a flat patch; steps above ~4 read as visible bands).
 * @param {string|number[]} c1
 * @param {string|number[]} c2
 */
export function deltaE(c1, c2) {
  const a = rgbToOklab(asRgb(c1));
  const b = rgbToOklab(asRgb(c2));
  return 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/**
 * A colour made lighter (dL > 0) or darker (dL < 0) by shifting its OKLab lightness; chroma and hue are kept, the lightness stays within 0.02..0.98. THE "lighter / darker"
 * of the toolkit (water, accents, palettes of a template).
 * @param {string|number[]} color
 * @param {number} dL OKLab lightness units (0.05 = deltaE 5)
 * @returns {string} #rrggbb
 */
export function shiftLightness(color, dL) {
  const [L, a, b] = rgbToOklab(asRgb(color));
  return toHex(oklabToRgb([Math.max(0.02, Math.min(0.98, L + dL)), a, b]));
}

/**
 * `n` colours along a polyline of anchor colours (2 or more, in painter order), evenly spaced along the OKLab path through the anchors;
 * the first and the last anchor are always included. One anchor gives a flat tone n times.
 * @param {(string|number[])[]} anchors
 * @param {number} n
 * @returns {string[]}
 */
export function rampPalette(anchors, n) {
  if (!Array.isArray(anchors) || anchors.length === 0) throw new RangeError('rampPalette needs at least one anchor colour');
  const labs = anchors.map((c) => rgbToOklab(asRgb(c)));
  if (labs.length === 1) return Array.from({ length: n }, () => toHex(oklabToRgb(labs[0])));
  const lengths = [];
  let total = 0;
  for (let i = 1; i < labs.length; i++) {
    total += Math.hypot(labs[i][0] - labs[i - 1][0], labs[i][1] - labs[i - 1][1], labs[i][2] - labs[i - 1][2]);
    lengths.push(total);
  }
  return Array.from({ length: n }, (_, k) => {
    const at = n === 1 ? 0 : (k / (n - 1)) * total;
    let seg = lengths.findIndex((end) => at <= end + 1e-12);
    if (seg < 0) seg = lengths.length - 1;
    const start = seg === 0 ? 0 : lengths[seg - 1];
    const span = lengths[seg] - start;
    const t = span > 0 ? (at - start) / span : 0;
    const a = labs[seg];
    const b = labs[seg + 1];
    return toHex(oklabToRgb([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]));
  });
}
