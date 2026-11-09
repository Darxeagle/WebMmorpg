// Point / path / smoothing values: static checks (registered as formats) and runtime readers.
//
// A point is [x, y], {x, y}, a reference string ("@alias", "@Spawn", "@Elder Maren Home", "@Camp A.centroid") or a selector
// object ({"kind":"point","name":"Spawn"}: the mean reference point of the shapes it matches). A path is an array of points.

import { childPath } from '../cli/schema.js';
import { COORD_LIMIT } from './util.js';
import { refProblem } from './refs.js';
import { registerFormat } from './formats.js';
import { OPS_CODES } from './codes.js';
import { meanReference } from './transform.js';

const POINT_FORMS = '[x, y], {x, y}, an "@name" reference or a selector object';

/**
 * The selector module registers itself here (points.js cannot import it: selectors.js imports points.js); until it does
 * a selector object is not accepted as a point.
 * @type {{ check: (value: unknown, path: string, errors: import('./formats.js').FormatError[]) => void }|null}
 */
let selectorHooks = null;
export function registerSelectorHooks(hooks) {
  selectorHooks = hooks;
}

/** A plain object that is not an {x, y} point: the selector form of a point. */
const isSelectorPoint = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !('x' in value) && !('y' in value);

function brief(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value.length > 30 ? `${value.slice(0, 27)}...` : value);
  if (typeof value === 'object') {
    const json = JSON.stringify(value);
    return json.length <= 40 ? json : Array.isArray(value) ? `array(${value.length})` : 'object';
  }
  return String(value);
}

/**
 * [x, y] or {x, y} (finite numbers) as a fresh {x, y}; null for anything else (including reference strings).
 * @param {unknown} value
 * @returns {{ x: number, y: number }|null}
 */
export function pointXY(value) {
  if (Array.isArray(value)) {
    if (value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])) return { x: value[0], y: value[1] };
    return null;
  }
  if (value && typeof value === 'object' && Number.isFinite(value.x) && Number.isFinite(value.y)) return { x: value.x, y: value.y };
  return null;
}

/** @param {unknown} value @param {string} path @param {import('./formats.js').FormatError[]} errors */
export function checkPoint(value, path, errors) {
  if (typeof value === 'string') {
    const problem = refProblem(value);
    if (problem) errors.push({ path, message: `expected a point (${POINT_FORMS}): ${problem}` });
    return;
  }
  if (isSelectorPoint(value) && selectorHooks) {
    selectorHooks.check(value, path, errors);
    return;
  }
  const p = pointXY(value);
  if (!p) errors.push({ path, message: `expected a point (${POINT_FORMS}), got ${brief(value)}` });
  else if (Math.abs(p.x) > COORD_LIMIT || Math.abs(p.y) > COORD_LIMIT) errors.push({ path, message: `coordinate out of range (limit +-${COORD_LIMIT}), got ${p.x}, ${p.y}` });
}

/** @param {unknown} value @param {string} path @param {import('./formats.js').FormatError[]} errors @param {{ minPoints?: number }} [schema] */
export function checkPath(value, path, errors, schema = {}) {
  const min = schema.minPoints ?? 2;
  if (!Array.isArray(value)) {
    errors.push({ path, message: `expected an array of points, got ${brief(value)}` });
    return;
  }
  if (value.length < min) errors.push({ path, message: `expected at least ${min} point(s), got ${value.length}` });
  if (value.length > 5000) errors.push({ path, message: `too many points (${value.length}, limit 5000)` });
  value.forEach((p, i) => checkPoint(p, childPath(path, i), errors));
}

/** smooth: true | { tension 0..1, step 4..1000 } */
export function checkSmooth(value, path, errors) {
  if (value === true || value === false) return;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ path, message: `expected true or { tension, step }, got ${brief(value)}` });
    return;
  }
  for (const key of Object.keys(value)) {
    if (key !== 'tension' && key !== 'step') errors.push({ path: childPath(path, key), message: 'unknown property' });
  }
  if (value.tension !== undefined && !(Number.isFinite(value.tension) && value.tension >= 0 && value.tension <= 1)) errors.push({ path: childPath(path, 'tension'), message: `expected a number from 0 to 1, got ${brief(value.tension)}` });
  if (value.step !== undefined && !(Number.isFinite(value.step) && value.step >= 4 && value.step <= 1000)) errors.push({ path: childPath(path, 'step'), message: `expected a number from 4 to 1000, got ${brief(value.step)}` });
}

/**
 * Normalised smoothing options or null (no smoothing).
 * @param {unknown} smooth
 * @returns {{ tension: number, step: number }|null}
 */
export function readSmooth(smooth) {
  if (smooth === undefined || smooth === false || smooth === null) return null;
  const o = smooth === true ? {} : smooth;
  return { tension: o.tension ?? 0.5, step: o.step ?? 30 };
}

registerFormat('point', (value, path, errors) => checkPoint(value, path, errors));
registerFormat('path', (value, path, errors, schema) => checkPath(value, path, errors, schema));
registerFormat('smooth', (value, path, errors) => checkSmooth(value, path, errors));

/**
 * Runtime: a point value as a fresh {x, y} (reference strings resolve through the context).
 * @param {import('./context.js').OpContext} ctx
 * @param {unknown} value
 * @param {string} rel param path relative to the op, for messages ("at", "path[2]", "shape.at")
 */
export function readPoint(ctx, value, rel) {
  if (typeof value === 'string') return ctx.refPoint(value, rel);
  if (isSelectorPoint(value)) return meanReference(ctx.select(value, rel, { allowEmpty: false }));
  const p = pointXY(value);
  if (!p) ctx.fail(OPS_CODES.E_PARAM, `${rel}: expected a point (${POINT_FORMS})`);
  return p;
}

/**
 * Runtime: a list of points as fresh {x, y} objects.
 * @param {import('./context.js').OpContext} ctx
 * @param {unknown} value
 * @param {string} rel
 * @returns {{ x: number, y: number }[]}
 */
export function readPath(ctx, value, rel) {
  if (!Array.isArray(value)) ctx.fail(OPS_CODES.E_PARAM, `${rel}: expected an array of points`);
  return value.map((p, i) => readPoint(ctx, p, `${rel}[${i}]`));
}
