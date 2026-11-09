// How one NPC differs from the animated sprite set it is drawn from (NpcSpawn `sprite`: set id + these four numbers, NpcParams.Sprite on the server):
// one source set gives many different sprites. Neutral values leave the set exactly as it was made. Port of clientGodot/src/logic/sprite_look.gd.
//   scale       size multiplier around the feet: the picture, what is clickable, the ring, the shadow and the plate height (1 = as drawn)
//   brightness  colour multiplier (1 = as drawn, < 1 darker)
//   contrast    spread of the colours around mid grey (1 = as drawn, 0 = flat grey)
//   hue         hue rotation in degrees (0 = as drawn)
// The scale is the draw scale (the view's `scale`, no pixel work). Brightness, contrast and hue are applied ONCE to a copy of the set's sheets
// (`gradeBitmap`, cached per set and look by SpriteSets), the same maths as clientGodot's billboard_token.gdshader `look_rgb` (in linear light).

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 4;
export const MAX_GRADE = 4;
/** The set format's id rule (SpriteSetDef is_valid_id). */
const SET_ID = /^[a-z][a-z0-9_]{2,40}$/;
/** Mid grey of the contrast, in linear light (0.5 as drawn). */
const MID = 0.21;

export function isValidSetId(id) {
    return typeof id === 'string' && SET_ID.test(id);
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The look an NpcSpawn `sprite` object carries (absent or non-numeric numbers are neutral, the rest clamped to what the data validation allows), or null when `d` is not an object. */
export function parseLook(d) {
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    const num = (key, fallback) => (isNum(d[key]) ? d[key] : fallback);
    return {
        scale: clamp(num('scale', 1), MIN_SCALE, MAX_SCALE),
        brightness: clamp(num('brightness', 1), 0, MAX_GRADE),
        contrast: clamp(num('contrast', 1), 0, MAX_GRADE),
        hue: ((num('hue', 0) % 360) + 360) % 360,
    };
}

/** True when the colours are untouched (no pixel work is needed). */
export function hasNeutralGrade(look) {
    return !look || (Math.abs(look.brightness - 1) < 1e-6 && Math.abs(look.contrast - 1) < 1e-6 && Math.abs(look.hue) < 1e-6);
}

/** A cache key / frame id suffix for the colours of a look ('' when they are neutral). */
export function gradeKey(look) {
    return hasNeutralGrade(look) ? '' : `~b${look.brightness}c${look.contrast}h${look.hue}`;
}

const toLinear = (u8) => {
    const c = u8 / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const toSrgb8 = (lin) => {
    const c = clamp(lin, 0, 1);
    return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
};
const LINEAR = new Float32Array(256).map((_, i) => toLinear(i));

/** Grades RGBA straight-alpha pixels IN PLACE (hue about the grey axis, then brightness, then contrast around mid grey, in linear light); alpha is untouched. */
export function gradePixels(data, look) {
    if (hasNeutralGrade(look)) return data;
    const a = (look.hue * Math.PI) / 180;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const k = Math.sqrt(1 / 3);
    for (let i = 0; i < data.length; i += 4) {
        const r = LINEAR[data[i]];
        const g = LINEAR[data[i + 1]];
        const b = LINEAR[data[i + 2]];
        const dot = k * (r + g + b) * (1 - cos);
        // c * cos + cross(k, c) * sin + k * dot(k, c) * (1 - cos), with k = (1, 1, 1) / sqrt 3
        const rr = (r * cos + k * (b - g) * sin + k * dot) * look.brightness;
        const gg = (g * cos + k * (r - b) * sin + k * dot) * look.brightness;
        const bb = (b * cos + k * (g - r) * sin + k * dot) * look.brightness;
        data[i] = toSrgb8((rr - MID) * look.contrast + MID);
        data[i + 1] = toSrgb8((gg - MID) * look.contrast + MID);
        data[i + 2] = toSrgb8((bb - MID) * look.contrast + MID);
    }
    return data;
}

const defaultCanvas = (w, h) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
};

/** A graded copy of a decoded sheet (an ImageBitmap or a canvas): the same size, drawn on a new canvas. `makeCanvas(w, h)` is injectable for tests. */
export function gradeBitmap(bitmap, look, makeCanvas = defaultCanvas) {
    if (hasNeutralGrade(look)) return bitmap;
    const canvas = makeCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const img = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    gradePixels(img.data, look);
    ctx.putImageData(img, 0, 0);
    return canvas;
}
