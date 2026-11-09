// Shared pieces of the organic ShapeSpec types (ridge, arc, edgeBand, ragged ...) and of the generators that build outlines.
// OWNER: G1. (The rounding-safe `finish` and `roughenRegions` live in geom/finish.js: they need no op context.)
//
//   organicNoises(ctx, spec, rel, kind = 'organic')  the two position-based noise fields (wave: width variation, rough: outline roughness) of a shape
//                                     node. A shape-level `seed` pins them absolutely (key `<kind>:<seed>`), else they come from the op seed.
//   tubeAlong(path, opts)             beads (centre + radius) along a path with end taper and width waver
//   tubeRegions(beads, opts)          beads -> FINISHED pieces, chunked by maxSpan so each piece stays under the vertex limit (roughened, finish() per chunk)
//   windowWeight(ctx, windows, rel, fallbackCentre)  -> (p) => 0..1 weight of an edge window (edgeBand, arc)
//   ORGANIC                           the schema props shared by ridge / arc / edgeBand (waver waverScale taper rough roughScale seed)
//
// All coordinates stay UNROUNDED; the emit layer rounds once.

import { booleanRegions } from '../../geom/clip.js';
import { finish, roughenRegions } from '../../geom/finish.js';
import { makeNoise, smoothstep } from '../../geom/noise.js';
import { beadRegion } from '../../geom/tube.js';
import { cumulative, pointAt } from '../../geom/path.js';
import { DEG, norm360 } from '../../geom/poly.js';
import { checkPoint } from '../points.js';

export const num = (extra = {}) => ({ type: 'number', ...extra });

/** profile(t): 1 in the middle, narrowing towards both ends by `taper` (0 = none, 1 = pointed) over the first and last 30% of the length. */
export function endProfile(t, taper) {
  if (!(taper > 0)) return 1;
  const k = smoothstep(0, 0.3, t) * smoothstep(0, 0.3, 1 - t);
  return 1 + (k - 1) * taper;
}

/** The organic parameters shared by ridge, arc and edgeBand (all optional); each type documents its own defaults. */
export const ORGANIC = Object.freeze({
  waver: num({ min: 0, max: 0.8 }),
  waverScale: num({ min: 20, max: 5000 }),
  taper: num({ min: 0, max: 1 }),
  rough: num({ min: 0, max: 200 }),
  roughScale: num({ min: 8, max: 2000 }),
  seed: { type: 'integer' },
});

/**
 * The noise fields of one shape node. Precedence (R2_PLUMBING 8): a shape-level `seed` pins the node (`organic:<seed>`, independent of the batch
 * and op seeds); otherwise the stream comes from the op (`ctx.seedKey` = batch seed : scope : op seed) and the node's place in the op (`rel`).
 * @param {import('../context.js').OpContext} ctx
 * @param {{ seed?: number }} spec
 * @param {string} rel
 * @param {string} [kind]
 */
export function organicNoises(ctx, spec, rel, kind = 'organic') {
  const key = ctx.pinnedKey(kind, spec.seed, rel);
  return { key, wave: makeNoise(`${key}:w`), rough: makeNoise(`${key}:r`) };
}

// ---- tubes ------------------------------------------------------------------------------------------------

/**
 * Beads along a (smoothed) path with an end taper and a width waver. The step along the path follows the local radius (at most 0.6 r, and at most
 * width x 0.16 up to 30): neighbouring beads always overlap, so a tapered tip or a pinched stretch stays ONE shape instead of falling apart into detached discs
 * (a ridge with a pointed end used to leave a separate blob 12 units from its body: an obst.sealed_gap finding against itself).
 * @param {import('../../geom/poly.js').Point[]} path
 * @param {{ width: number, taper: number, waver: number, waverScale: number, noise: ReturnType<typeof makeNoise>, closed?: boolean, phase?: number, pinEnds?: boolean }} opts
 *   `phase` shifts the waver along the path (arc pieces continue the same noise); `closed` makes the profile uniform (a ring has no ends);
 *   `pinEnds` fades the waver out over the first and last 12% so the end radius is exactly width/2 * (1 - taper) (an arc gate needs to know it)
 * @returns {{ x: number, y: number, r: number, s: number }[]}
 */
export function tubeAlong(path, { width, taper, waver, waverScale, noise, closed = false, phase = 0, pinEnds = false }) {
  const pts = closed ? [...path, path[0]] : path; // a ring walked as a polyline that returns to its start (no wrapping)
  const info = cumulative(pts, false);
  const total = info.total;
  const maxStep = Math.max(5, Math.min(30, width * 0.16));
  const radiusAt = (s) => {
    const t = total > 0 ? s / total : 0;
    const pin = pinEnds && !closed ? smoothstep(0, 0.12, t) * smoothstep(0, 0.12, 1 - t) : 1;
    const w = 1 + waver * pin * noise.fbm1(2, (s + phase) / waverScale);
    return (width / 2) * (closed ? 1 : endProfile(t, taper)) * Math.max(0.25, w);
  };
  const beads = [];
  let s = 0;
  while (s < total - 1e-9) {
    const p = pointAt(pts, false, s, info);
    const r = radiusAt(s);
    beads.push({ x: p.x, y: p.y, r, s });
    s += Math.max(2, Math.min(maxStep, 0.6 * r));
  }
  if (!closed || beads.length === 0) {
    const p = pointAt(pts, false, total, info);
    beads.push({ x: p.x, y: p.y, r: radiusAt(total), s: total }); // an open path ends exactly on its last point
  }
  return beads;
}

/**
 * Beads -> FINISHED pieces, split into chunks of at most `maxSpan` along the path (each chunk is roughened and finished on its own, so it stays under
 * the vertex limit and the chunks stay separate polygons); neighbouring chunks overlap by 2 beads. `rough` units of roughness at wavelength
 * `roughScale` (0 = smooth); `finishOpts` go to finish(). `clip` (regions) cuts every chunk to that area, before AND after the roughening, so a band
 * along the territory edge stays flush with it; `wrap` (a closed ring of beads) lets the first and last chunk overlap across the seam.
 * @param {{ x: number, y: number, r: number, s: number }[]} beads
 * @param {{ maxSpan?: number, rough?: number, roughScale?: number, noise?: ReturnType<typeof makeNoise>|null, finishOpts?: object, clip?: import('../../geom/poly.js').ExPolygon[]|null, wrap?: boolean }} opts
 * @returns {import('../../geom/poly.js').ExPolygon[]}
 */
export function tubeRegions(beads, { maxSpan = 1100, rough = 0, roughScale = 40, noise = null, finishOpts = {}, clip = null, wrap = false } = {}) {
  const out = [];
  let start = 0;
  const total = beads.length;
  while (start < total) {
    let end = start + 1;
    while (end < total && beads[end].s - beads[start].s < maxSpan) end++;
    if (beads[total - 1].s - beads[end - 1].s < 0.25 * maxSpan) end = total; // a short tail joins the last chunk instead of becoming a sliver piece
    let chunk;
    if (wrap) {
      chunk = [];
      for (let i = start - 2; i < end + 2; i++) chunk.push(beads[((i % total) + total) % total]);
    } else chunk = beads.slice(Math.max(0, start - 2), Math.min(total, end + 2));
    let region = beadRegion(chunk);
    if (clip) region = booleanRegions('intersect', region, clip);
    if (noise && rough > 0) region = roughenRegions(region, { amp: rough, scale: roughScale, noise });
    if (clip) region = booleanRegions('intersect', region, clip);
    out.push(...finish(region, finishOpts));
    start = end;
  }
  return out;
}

// ---- windows ----------------------------------------------------------------------------------------------

/**
 * The weight (0..1) of an edge window at a point. A window is one of
 *   { from, to, around?, feather? }     an angular window as seen from `around` (default `fallbackCentre`): angles in degrees, clockwise on screen,
 *                                       0 = +x, from -> to going clockwise; `feather` degrees (default 12) of smooth falloff at both ends
 *   { at, radius, feather? }            the part near a point: full inside radius - feather, smoothstep to 0 at `radius` (feather default radius / 2)
 * An array of windows is their union (the largest weight); no windows at all means 1 everywhere.
 * @param {import('../context.js').OpContext} ctx
 * @param {object|object[]|undefined} windows
 * @param {string} rel
 * @param {{ x: number, y: number }} fallbackCentre
 * @returns {(p: { x: number, y: number }) => number}
 */
export function windowWeight(ctx, windows, rel, fallbackCentre) {
  const list = windows === undefined ? [] : Array.isArray(windows) ? windows : [windows];
  if (list.length === 0) return () => 1;
  const prepared = list.map((w, i) => {
    if (w.at !== undefined) {
      const at = ctx.point(w.at, `${rel}[${i}].at`);
      const radius = w.radius;
      const feather = Math.min(radius, w.feather ?? radius * 0.5);
      return (p) => 1 - smoothstep(radius - feather, radius, Math.hypot(p.x - at.x, p.y - at.y));
    }
    const around = w.around !== undefined ? ctx.point(w.around, `${rel}[${i}].around`) : fallbackCentre;
    const span = norm360(w.to - w.from) || 360;
    const feather = Math.min(span / 2, w.feather ?? 12);
    return (p) => {
      const ang = norm360(Math.atan2(p.y - around.y, p.x - around.x) / DEG - w.from);
      if (ang > span) return 0;
      return feather > 0 ? smoothstep(0, feather, Math.min(ang, span - ang)) : 1;
    };
  });
  return (p) => {
    let best = 0;
    for (const f of prepared) best = Math.max(best, f(p));
    return best;
  };
}

/** Static check of one edge window (the shape of the `window` param of edgeBand). */
export function checkWindow(w, path, errors) {
  if (w === null || typeof w !== 'object' || Array.isArray(w)) {
    errors.push({ path, message: 'a window is an object { from, to, around?, feather? } or { at, radius, feather? }' });
    return;
  }
  const known = ['from', 'to', 'around', 'feather', 'at', 'radius'];
  for (const k of Object.keys(w)) if (!known.includes(k)) errors.push({ path: `${path}.${k}`, message: `unknown property (use ${known.join(', ')})` });
  const isAngle = w.from !== undefined || w.to !== undefined || w.around !== undefined;
  const isNear = w.at !== undefined || w.radius !== undefined;
  if (isAngle && isNear) errors.push({ path, message: 'give either an angular window (from, to) or a near-a-point window (at, radius), not both' });
  else if (isNear) {
    if (w.at === undefined || !Number.isFinite(w.radius) || w.radius <= 0) errors.push({ path, message: 'a near-a-point window needs "at" (a point) and "radius" > 0' });
  } else if (!Number.isFinite(w.from) || !Number.isFinite(w.to)) errors.push({ path, message: 'an angular window needs numeric "from" and "to" (degrees, clockwise on screen, 0 = east)' });
  if (w.feather !== undefined && !(Number.isFinite(w.feather) && w.feather >= 0)) errors.push({ path: `${path}.feather`, message: 'expected a number >= 0' });
  if (w.at !== undefined) checkPoint(w.at, `${path}.at`, errors);
  if (w.around !== undefined) checkPoint(w.around, `${path}.around`, errors);
}
