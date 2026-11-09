// placement/template.js - what ONE scattered instance is made of: a template with ranges, palettes and name patterns.
// OWNER: G1. Used by scatter (scatterCore.js, defs/scatter.js); G2 may reuse the range helpers.
//
// A template (op param `template`, or a list `templates` with weights; every template of one op is of the same CLASS: obstacle | colorZone | point | zone | decor):
//
//   { "kind": "polygon" | "rect" | "colorZone" | "point" | "zone" | "decor",
//     "weight": 5,                                  (templates[] only: the weighted draw per attempt, default 1)
//     "shape": ShapeSpec,                           polygon / colorZone / zone: ANY ShapeSpec, written around the ORIGIN (no centre needed: a centred
//                                                   type without one gets 0,0; the whole shape is then moved to the chosen position)
//     "w": 40 | [30, 60], "h": ..., "rot": 0 | [0, 90] | "any",     rect: size and rotation (whole degrees)
//     "color": "#6a6054" | ["#6a6054", "#5f564b"] | { "from": "#..", "to": "#.." } | { "base": "#6a6054", "variants": 3, "spread": 3 },
//     "colorBy": "random" | "noise" | "cycle",      how a list is used: random per instance, smooth noise (neighbours alike), in turn
//     "obstacleKind": "Rock",                       the `kind` label of an obstacle (polygon / rect; "Rock" and "Cliff" are masses of their own height in the parchment look)
//     "heightCm": 450 | [300, 500], "drawnOnly": true,   obstacle templates, parchment look: the height of each instance (a range = one draw per instance), a picture that blocks nothing
//     "pointKind": "Marker", "zoneKind": "MobSpawn",   the `kind` of a point / zone instance (point: required)
//     "name": "Outcrop {n}",                        overrides the op's `name` pattern; {n} counts the placed instances from 1
//     "type": "haystack",                           decor: the decor type id (query <map> decor); the footprint of the type is the instance's size for spacing and clearance
//     "scale": 1 | [0.8, 1.3], "flip": true | false | "random",     decor: the scale of each instance (0.6 .. 1.6) and whether it is mirrored
//     "feather": 56, "edge": 1,                     colorZone: the optional watercolour-edge tuning of every instance (px 0..255 / strength 0..1.2; left out = the client's default for the colour)
//     "height": 400, "zoneOrder": 1,                colorZone: the optional relief (cm -2000..2000) and paint-order tie-breaker (integer -1000..1000, stored as the zone's `order`) of every instance
//     "extra": {...}, "invisible": true, "passable": true, "shootThrough": true }     (invisible is an obstacle flag; a decor template takes passable / shootThrough as overrides of its type)
//
// RANGES. Any number of a template shape may be a `[min, max]` pair (a uniform draw per instance) or the word "any" (an angle from [0, 180)); `ryK` is
// a factor on rx (or r). A shape type that has its own `seed` gets a fresh one per instance, so every blob / massif / ragged is a different outline.
// An array that is itself the value of a property (massif satSize, a path, points) is NOT a range.
//
//   concretise(shape, rng)      -> a ShapeSpec with every range drawn
//   representative(shape)       -> a ShapeSpec with every range replaced by its middle (for the static check)
//   atOrigin(spec)              -> the spec with a centre of 0,0 given to every centred shape that has none
//   pickTemplate(templates, rng)
//   preparePalette(color)       -> the colour as a list / mix / single string (expands { base, variants, spread })
//   pickColor(palette, colorBy, k, rng, noiseValue)
//   draw(v, rng)                -> a number, or one drawn from a [min, max] range
//   rollDecorLook({ scale, flip }, rng) -> the scale and flip of ONE decor instance (decor.add and the decor template of scatter share it)
//   checkTemplate(t, path, errors, { index })   the static check of one template
//   checkDecorScale / checkDecorFlip(v, path, errors)   the static checks of a decor `scale` and `flip` (decor.add uses them too)

import { isHexColor, parseColor, toHex, mixColors, shiftLightness } from '../../kernel/color.js';
import { checkShapeSpec } from '../shapeSpec.js';
import { extraShapeTypes } from '../shapeRegistry.js';
import { childPath } from '../params.js';
import { DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../../decor/registry.js';
import { MAX_HEIGHT_CM, isHeightCm, isHoleKind } from '../../kernel/look.js';

export const TEMPLATE_KINDS = Object.freeze(['polygon', 'rect', 'colorZone', 'point', 'zone', 'decor']);
/** Which kinds make obstacles (they keep clear of obstacles and the edge by default). */
export const OBSTACLE_KINDS = Object.freeze(['polygon', 'rect']);
export const classOf = (kind) => (OBSTACLE_KINDS.includes(kind) ? 'obstacle' : kind);

const BUILT_IN_CENTRED = new Set(['rect', 'regular', 'ellipse', 'blob', 'roundedRect']);
/** Properties whose value is legitimately an array of two numbers (or a point), never a range. */
const NON_RANGE = new Set(['at', 'satSize', 'satReach', 'points', 'path', 'around', 'toward']);

const isCentred = (type) => BUILT_IN_CENTRED.has(type) || extraShapeTypes().get(type)?.centred === true;
const hasOwnSeed = (type) => type === 'blob' || extraShapeTypes().get(type)?.props?.seed !== undefined;
const arrayProp = (type, key) => extraShapeTypes().get(type)?.props?.[key]?.type === 'array';

/** A range is exactly two finite numbers [min, max]. */
export const isRange = (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isFinite(n));

/** A number as it is, or one uniform draw from a [min, max] range. */
export const draw = (v, rng) => (Array.isArray(v) ? rng.range(v[0], v[1]) : v);

/**
 * The look of ONE decor instance: its scale (a number or a [min, max] range, default 1; kept within the decor bounds, rounded to 2 decimals) and whether it is
 * mirrored (true, false or "random" = a coin flip). The scale is drawn before the flip, so the random stream of an op does not change with how it is used.
 * @param {{ scale?: number|[number, number], flip?: boolean|'random' }} spec
 * @param {{ range: (a: number, b: number) => number, next: () => number }} rng
 * @returns {{ scale: number, flip: boolean }}
 */
export function rollDecorLook({ scale, flip }, rng) {
  return {
    scale: Math.round(Math.min(DECOR_SCALE_MAX, Math.max(DECOR_SCALE_MIN, draw(scale ?? 1, rng))) * 100) / 100,
    flip: flip === 'random' ? rng.next() < 0.5 : flip === true,
  };
}

// ---- concretising a shape -------------------------------------------------------------------------------

/**
 * @param {any} shape a template shape (object form; a "@ref" string or a point array is returned as is)
 * @param {(range: [number, number]) => number} draw how a [min, max] range becomes a number
 * @param {(type: string) => number|null} seedFor a fresh `seed` for a shape type that has one (null = leave it)
 * @param {(word: string) => number} word how the word "any" becomes a number
 */
function walk(shape, draw, seedFor, word) {
  if (shape === null || typeof shape !== 'object' || Array.isArray(shape)) return shape;
  const type = shape.type;
  const out = {};
  for (const [key, value] of Object.entries(shape)) {
    if (key === 'type') out.type = value;
    else if (key === 'of') out.of = walk(value, draw, seedFor, word);
    else if (key === 'a' || key === 'b') out[key] = Array.isArray(value) ? value.map((v) => walk(v, draw, seedFor, word)) : value;
    else if (value === 'any') out[key] = word('any');
    else if (isRange(value) && !NON_RANGE.has(key) && !arrayProp(type, key)) out[key] = draw(value);
    else out[key] = value;
  }
  if (out.ryK !== undefined) {
    const base = out.rx ?? out.r;
    if (out.ry === undefined && base !== undefined) out.ry = base * out.ryK;
    delete out.ryK;
    if (out.type === 'blob' && out.r !== undefined && out.ry !== undefined) {
      out.rx = out.rx ?? out.r;
      delete out.r;
    }
  }
  if (type !== undefined && out.seed === undefined && hasOwnSeed(type)) {
    const s = seedFor(type);
    if (s !== null) out.seed = s;
  }
  return out;
}

/** A ShapeSpec with every range drawn from `rng` and a fresh seed per seeded shape. */
export function concretise(shape, rng) {
  return walk(shape, ([lo, hi]) => rng.range(lo, hi), () => rng.int(1, 1_000_000_000), () => rng.range(0, 180));
}

/** A ShapeSpec with every range replaced by its middle ("any" by 0): the stand-in the static check validates. */
export function representative(shape) {
  return walk(shape, ([lo, hi]) => (lo + hi) / 2, () => 1, () => 0);
}

/** Gives every centred shape that has no centre the centre 0,0 (recursing into of / a / b): the template is written around the origin. */
export function atOrigin(shape) {
  if (shape === null || typeof shape !== 'object' || Array.isArray(shape)) return shape;
  const out = { ...shape };
  if (out.of !== undefined) out.of = atOrigin(out.of);
  if (Array.isArray(out.a)) out.a = out.a.map(atOrigin);
  if (Array.isArray(out.b)) out.b = out.b.map(atOrigin);
  if (typeof out.type === 'string' && isCentred(out.type) && out.at === undefined && out.cx === undefined && out.cy === undefined) {
    out.cx = 0;
    out.cy = 0;
  }
  return out;
}

// ---- picks ----------------------------------------------------------------------------------------------

/** One template out of a weighted list (one draw of `rng`). */
export function pickTemplate(templates, rng) {
  if (templates.length === 1) return templates[0];
  const total = templates.reduce((s, t) => s + t.weight, 0);
  let u = rng.next() * total;
  for (const t of templates) {
    u -= t.weight;
    if (u <= 0) return t;
  }
  return templates[templates.length - 1];
}

/**
 * The colour of a template as what pickColor takes: undefined, one string, a list (a palette), or { from, to } (a random mix). `{ base, variants,
 * spread }` becomes a list of `variants` colours of about the same hue whose lightness steps by `spread` OKLab units (x100): "one base colour per
 * feature plus a small palette of 2-3 close greys across instances". The step of exactly 0 (the middle of an odd count) is the base colour itself, byte
 * for byte (shiftLightness clamps the lightness, which would move a near-black or near-white colour): the step of exactly 0 keeps the base colour exact.
 */
export function preparePalette(color) {
  if (color === undefined || typeof color === 'string' || Array.isArray(color)) return color;
  if (color.base !== undefined) {
    const n = color.variants ?? 3;
    const step = (color.spread ?? 3) / 100;
    return Array.from({ length: n }, (_, i) => {
      const shift = (i - (n - 1) / 2) * step;
      return shift === 0 ? toHex(parseColor(color.base)) : shiftLightness(color.base, shift);
    });
  }
  return color;
}

/**
 * The colour of instance `k`: a string as is, a list by `colorBy` (random from rng, noise = a smooth field value in [-1, 1] so neighbours look alike,
 * cycle = in turn), a { from, to } pair as a mix.
 */
export function pickColor(palette, colorBy, k, rng, noiseValue) {
  if (palette === undefined) return undefined;
  if (typeof palette === 'string') return palette;
  if (Array.isArray(palette)) {
    if (colorBy === 'cycle') return palette[k % palette.length];
    if (colorBy === 'noise') return palette[Math.min(palette.length - 1, Math.max(0, Math.floor((noiseValue * 0.5 + 0.5) * palette.length)))];
    return rng.pick(palette);
  }
  const t = colorBy === 'noise' ? Math.max(0, Math.min(1, noiseValue * 0.5 + 0.5)) : rng.next();
  return toHex(mixColors(parseColor(palette.from), parseColor(palette.to), t));
}

// ---- static check ---------------------------------------------------------------------------------------

export function checkNumberOrRange(v, path, errors, { min, max, any = false }) {
  const bad = (what) => errors.push({ path, message: `expected ${what}, got ${JSON.stringify(v)}` });
  if (any && v === 'any') return;
  if (Number.isFinite(v)) {
    if (v < min || v > max) bad(`a number from ${min} to ${max}`);
  } else if (isRange(v)) {
    if (v[0] > v[1]) errors.push({ path, message: `a range is [min, max] with min <= max, got ${JSON.stringify(v)}` });
    else if (v[0] < min || v[1] > max) bad(`numbers from ${min} to ${max}`);
  } else bad(`a number, a [min, max] range${any ? ' or "any"' : ''}`);
}

/** The static check of a decor `scale`: a number or a [min, max] range within the decor scale bounds. */
export function checkDecorScale(v, path, errors) {
  checkNumberOrRange(v, path, errors, { min: DECOR_SCALE_MIN, max: DECOR_SCALE_MAX });
}

/** The static check of a decor `flip`: true, false or "random". */
export function checkDecorFlip(v, path, errors) {
  if (v !== true && v !== false && v !== 'random') errors.push({ path, message: `expected true, false or "random", got ${JSON.stringify(v)}` });
}

export function checkColor(color, path, errors) {
  const hex = (v, p) => {
    if (!isHexColor(v)) errors.push({ path: p, message: `expected a hex colour such as "#6a6054", got ${JSON.stringify(v)}` });
  };
  if (typeof color === 'string') return hex(color, path);
  if (Array.isArray(color)) {
    if (color.length === 0) errors.push({ path, message: 'a colour list needs at least one colour' });
    color.forEach((c, i) => hex(c, childPath(path, i)));
    return undefined;
  }
  if (color !== null && typeof color === 'object') {
    const keys = Object.keys(color);
    if (keys.includes('from') || keys.includes('to')) {
      hex(color.from, childPath(path, 'from'));
      hex(color.to, childPath(path, 'to'));
      for (const k of keys) if (k !== 'from' && k !== 'to') errors.push({ path: childPath(path, k), message: 'unknown property (a mix takes from and to)' });
    } else if (keys.includes('base')) {
      hex(color.base, childPath(path, 'base'));
      for (const k of keys) {
        if (!['base', 'variants', 'spread'].includes(k)) errors.push({ path: childPath(path, k), message: 'unknown property (a palette takes base, variants, spread)' });
      }
      if (color.variants !== undefined && !(Number.isInteger(color.variants) && color.variants >= 2 && color.variants <= 8)) errors.push({ path: childPath(path, 'variants'), message: 'expected an integer from 2 to 8' });
      if (color.spread !== undefined && !(Number.isFinite(color.spread) && color.spread > 0 && color.spread <= 20)) errors.push({ path: childPath(path, 'spread'), message: 'expected a number above 0 and up to 20 (OKLab units x100 between neighbouring variants)' });
    } else errors.push({ path, message: 'a colour is "#hex", a list of them, { from, to } or { base, variants, spread }' });
    return undefined;
  }
  errors.push({ path, message: 'a colour is "#hex", a list of them, { from, to } or { base, variants, spread }' });
  return undefined;
}

/**
 * Static check of one template; `path` is its path ("template" or "templates[1]").
 * @param {any} t
 * @param {string} path
 * @param {{ path: string, message: string }[]} errors
 */
export function checkTemplate(t, path, errors) {
  const at = (k) => childPath(path, k);
  const needsShape = t.kind === 'polygon' || t.kind === 'colorZone' || t.kind === 'zone';
  if (needsShape) {
    if (t.shape === undefined) errors.push({ path: at('shape'), message: `a "${t.kind}" template needs a "shape" (any ShapeSpec, ranges allowed)` });
    else checkShapeSpec(atOrigin(representative(t.shape)), at('shape'), errors);
    for (const k of ['w', 'h', 'rot']) if (t[k] !== undefined) errors.push({ path: at(k), message: `"${k}" belongs to a rect template; a ${t.kind} takes a "shape"` });
  } else if (t.kind === 'rect') {
    if (t.w === undefined || t.h === undefined) errors.push({ path, message: 'a "rect" template needs "w" and "h" (numbers or [min, max] ranges)' });
    if (t.w !== undefined) checkNumberOrRange(t.w, at('w'), errors, { min: 1, max: 400000 });
    if (t.h !== undefined) checkNumberOrRange(t.h, at('h'), errors, { min: 1, max: 400000 });
    if (t.rot !== undefined) checkNumberOrRange(t.rot, at('rot'), errors, { min: -360, max: 720, any: true });
    if (t.shape !== undefined) errors.push({ path: at('shape'), message: 'a rect template has no "shape" (it takes w, h, rot)' });
  } else if (t.kind === 'point') {
    if (t.pointKind === undefined) errors.push({ path: at('pointKind'), message: 'a "point" template needs a "pointKind" (the kind label of the points, e.g. "Marker")' });
    for (const k of ['shape', 'w', 'h', 'rot']) if (t[k] !== undefined) errors.push({ path: at(k), message: 'a point template has no geometry' });
  }
  if (t.kind === 'decor') {
    if (typeof t.type !== 'string' || t.type === '') errors.push({ path: at('type'), message: 'a "decor" template needs a "type" (a decor type id such as "haystack"; query <map> decor lists them)' });
    for (const k of ['shape', 'w', 'h', 'rot']) if (t[k] !== undefined) errors.push({ path: at(k), message: 'a decor template has no geometry: the footprint belongs to its type' });
    if (t.scale !== undefined) checkDecorScale(t.scale, at('scale'), errors);
    if (t.flip !== undefined) checkDecorFlip(t.flip, at('flip'), errors);
  } else {
    for (const k of ['type', 'scale', 'flip']) if (t[k] !== undefined) errors.push({ path: at(k), message: `${k} belongs to a decor template` });
  }
  if (t.kind !== 'point' && t.pointKind !== undefined) errors.push({ path: at('pointKind'), message: 'pointKind belongs to a point template' });
  if (t.kind !== 'zone' && t.zoneKind !== undefined) errors.push({ path: at('zoneKind'), message: 'zoneKind belongs to a zone template' });
  if (!OBSTACLE_KINDS.includes(t.kind) && t.obstacleKind !== undefined) errors.push({ path: at('obstacleKind'), message: 'obstacleKind belongs to a polygon or rect template' });
  for (const f of ['heightCm', 'drawnOnly']) {
    if (t[f] !== undefined && !OBSTACLE_KINDS.includes(t.kind)) errors.push({ path: at(f), message: `${f} belongs to a polygon or rect template (the parchment look draws obstacles as masses)` });
  }
  if (t.heightCm !== undefined && OBSTACLE_KINDS.includes(t.kind)) {
    const ok = isHeightCm;
    const fine = ok(t.heightCm) || (Array.isArray(t.heightCm) && t.heightCm.length === 2 && t.heightCm.every(ok) && t.heightCm[0] <= t.heightCm[1]);
    if (!fine) errors.push({ path: at('heightCm'), message: `expected a whole number from 1 to ${MAX_HEIGHT_CM} (centimetres) or a [min, max] range of them, got ${JSON.stringify(t.heightCm)}` });
    else if (isHoleKind(t.obstacleKind)) errors.push({ path: at('heightCm'), message: 'a Hole has no height' });
  }
  if (t.drawnOnly !== undefined && typeof t.drawnOnly !== 'boolean') errors.push({ path: at('drawnOnly'), message: 'expected true or false' });
  if (!OBSTACLE_KINDS.includes(t.kind)) {
    // a decor template overrides the passable / shootThrough of its type; invisible is an obstacle flag only
    for (const f of t.kind === 'decor' ? ['invisible'] : ['invisible', 'passable', 'shootThrough']) {
      if (t[f] !== undefined) errors.push({ path: at(f), message: `${f} is an obstacle flag (polygon and rect templates${t.kind === 'decor' ? '; a decor template takes passable and shootThrough' : ''})` });
    }
    for (const f of ['passable', 'shootThrough']) if (t.kind === 'decor' && t[f] !== undefined && typeof t[f] !== 'boolean') errors.push({ path: at(f), message: 'expected true or false' });
  }
  if (t.kind === 'point' && t.color !== undefined) errors.push({ path: at('color'), message: 'a point has no colour' });
  for (const f of ['feather', 'edge', 'height', 'zoneOrder']) {
    if (t[f] !== undefined && t.kind !== 'colorZone') errors.push({ path: at(f), message: `${f} belongs to a colorZone template (the watercolour edge${f === 'height' || f === 'zoneOrder' ? ' / relief' : ''} of a ground zone)` });
  }
  if (t.color !== undefined) checkColor(t.color, at('color'), errors);
  if (t.colorBy !== undefined && t.color === undefined) errors.push({ path: at('colorBy'), message: 'colorBy needs a colour list or mix' });
  if (t.colorBy !== undefined && typeof t.color === 'string') errors.push({ path: at('colorBy'), message: 'colorBy needs a colour list or a { from, to } mix, not a single colour' });
  if (t.name !== undefined && !t.name.includes('{n}')) errors.push({ path: at('name'), message: 'a name pattern must contain {n} so every instance gets its own name' });
}
