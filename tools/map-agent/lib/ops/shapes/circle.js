// ShapeSpec type `circle`: a drawn circle, oval, sector (pie), D shape (chord) or curved band, flattened into a polygon. Plain geometry (no noise).
//
//   { "type": "circle", "at": [x, y] | "cx","cy", "r": 120, "r2": 80, "rot": 30, "from": 0, "to": 360, "mode": "pie" | "chord" | "band", "inner": 100, "step": 9 }
//
// WORLD units (the Python stand-in this was ported from worked in picture pixels). Angles are PARAMETRIC (the angle of the point on the unit circle
// before the oval is stretched and turned), in degrees, screen style: 0 = east, 90 = south, clockwise positive. The sweep is `to - from`, signed, at
// most 360 and not 0: 270 -> 90 goes the other way round (north, west, south), 270 -> 450 goes north, east, south. `from` and `to` default to 0 and 360
// (a full circle or oval). `mode`: pie (default; a sector closed through the centre, a full sweep is the plain disc), chord (a D shape closed by the
// straight chord), band (a curved band between `inner` and `r`; an oval band shrinks BOTH radii by r - inner; sweep below 360). `step` is the largest
// angle per segment (default 9, at most 90). The ring is clockwise on screen. A ring of more than 240 vertices (after rounding to whole numbers and
// dropping neighbouring duplicates, which is what the emit layer stores) is OPS-165 with the step that fits in the hint; fewer than 3 is OPS-166.
// Coordinates stay unrounded: the emit layer rounds once.
//
// Shared with `contour` (contour.js): arcPoints, finishRing and the numbers below.

import { registerShapeType } from '../shapeRegistry.js';
import { toRegion, roundRing, DEG } from '../../geom/poly.js';
import { ensureClockwise } from '../../bridge/editorBridge.js';
import { centre, readCentre } from '../params.js';
import { SHAPE_CODES } from '../codes.shapes.js';
import { COORD_LIMIT } from '../util.js';
import { PIECE_VERTICES } from '../../kernel/limits.js';
import { num } from './common.js';

export const ARC_STEP = 9;
export const ARC_STEP_MAX = 90;
/** Vertices of one ring after rounding: the piece budget of kernel/limits.js (under the vertex limit, so that repairing a ring never pushes it over). */
const RING_BUDGET = PIECE_VERTICES;
/** Steps (degrees) the hint of OPS-165 may suggest, smallest first. */
const STEP_LADDER = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 9, 10, 12, 15, 18, 20, 24, 30, 36, 45, 60, 90];

const radius = (extra = {}) => num({ min: 1, max: 2 * COORD_LIMIT, ...extra });
export const STEP = num({ min: 0.1, max: ARC_STEP_MAX, description: `Largest angle per segment in degrees (default ${ARC_STEP}, at most ${ARC_STEP_MAX}).` });
export const R = (description, extra = {}) => radius({ description, ...extra });
export const ROT = num({ min: -3600, max: 3600, description: 'Degrees, turns the whole oval (default 0).' });

/**
 * Points of an elliptical arc from `from` to `to` inclusive, equally spaced by at most `step` degrees (the sweep is signed). `cut` shrinks BOTH radii
 * (the inner edge of a band). Float coordinates.
 * @param {{ c: {x:number,y:number}, r: number, r2: number, rot: number, from: number, to: number, step: number }} a
 * @param {number} [cut]
 * @returns {{x:number,y:number}[]}
 */
export function arcPoints(a, cut = 0) {
  const sweep = a.to - a.from;
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / a.step - 1e-9));
  const rx = a.r - cut;
  const ry = a.r2 - cut;
  const cr = Math.cos(a.rot * DEG);
  const sr = Math.sin(a.rot * DEG);
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = (a.from + (sweep * i) / n) * DEG;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    out.push({ x: a.c.x + ex * cr - ey * sr, y: a.c.y + ex * sr + ey * cr });
  }
  return out;
}

/** The sweep rule shared by `circle` and the arcs of a `contour`: pushes a message when `to - from` is 0 or beyond one turn. */
export function sweepProblem(from, to) {
  const sweep = to - from;
  if (sweep === 0 || Math.abs(sweep) > 360 + 1e-9) return `the sweep "to" - "from" must be non-zero and at most 360 degrees (got ${+sweep.toFixed(6)})`;
  return null;
}

/**
 * The ring of a circle spec at a given step (float points, not yet oriented).
 * @param {{x:number,y:number}} c
 * @param {{ r: number, r2?: number, rot?: number, from?: number, to?: number, mode?: string, inner?: number }} s
 * @param {number} step
 */
export function circleRing(c, s, step) {
  const a = { c, r: s.r, r2: s.r2 ?? s.r, rot: s.rot ?? 0, from: s.from ?? 0, to: s.to ?? 360, step };
  const pts = arcPoints(a);
  if (Math.abs(a.to - a.from) >= 360) return pts.slice(0, -1); // first == last: a full turn does not repeat its first point
  const mode = s.mode ?? 'pie';
  if (mode === 'pie') return [...pts, { x: c.x, y: c.y }];
  if (mode === 'band') return [...pts, ...arcPoints(a, a.r - s.inner).reverse()];
  return pts; // chord: the closing edge is the chord itself
}

/**
 * Checks the vertex budget and the winding of a flattened ring. `rebuild(step)` makes the same ring at another step (for the hint of OPS-165).
 * @param {import('../context.js').OpContext} ctx
 * @param {{x:number,y:number}[]} pts
 * @param {string} rel
 * @param {number} step the step the ring was built with
 * @param {(step:number)=>{x:number,y:number}[]} rebuild
 * @returns {{x:number,y:number}[]} the ring, clockwise on screen, unrounded
 */
export function finishRing(ctx, pts, rel, step, rebuild) {
  const count = roundRing(pts).length;
  if (count < 3) {
    ctx.fail(SHAPE_CODES.E_RING_COLLAPSED, `${rel}: the outline collapses to ${count} vertex(es) when rounded to whole numbers`, {
      hint: 'the shape is too small for whole-number world coordinates: enlarge the radii (or the path)',
    });
  }
  if (count > RING_BUDGET) {
    const fit = STEP_LADDER.find((s) => s > step && roundRing(rebuild(s)).length <= RING_BUDGET);
    ctx.fail(SHAPE_CODES.E_RING_VERTICES, `${rel}: the outline has ${count} vertices after rounding, the budget is ${RING_BUDGET}`, {
      hint: fit !== undefined ? `raise "step" to ${fit} degrees or more (it is ${step} now)` : `even "step": ${ARC_STEP_MAX} does not fit: split the shape into several shapes`,
    });
  }
  return ensureClockwise(pts);
}

registerShapeType('circle', {
  props: {
    ...centre,
    r: radius({ required: true, description: 'Radius in world units (the x radius of an oval).' }),
    r2: radius({ description: 'The y radius: an oval (default r).' }),
    rot: ROT,
    from: num({ description: 'Start angle in degrees (parametric; 0 = east, 90 = south). Default 0; give "from" and "to" together.' }),
    to: num({ description: 'End angle in degrees. The sweep to - from is signed, non-zero and at most 360. Default 360.' }),
    mode: { type: 'string', enum: ['pie', 'chord', 'band'], description: 'pie (default: closed through the centre; a full sweep is the disc), chord (a D shape) or band (between "inner" and "r").' },
    inner: radius({ description: 'band only: the inner radius, 0 < inner < r (an oval band shrinks both radii by r - inner).' }),
    step: STEP,
  },
  centred: true,
  check(s, path, errors) {
    if ((s.from === undefined) !== (s.to === undefined)) errors.push({ path, message: 'give "from" and "to" together (or neither, for a full circle)' });
    const problem = sweepProblem(s.from ?? 0, s.to ?? 360);
    if (problem) errors.push({ path: `${path}.to`, message: problem });
    const mode = s.mode ?? 'pie';
    if (mode === 'band') {
      if (s.inner === undefined || !(s.inner < s.r)) errors.push({ path: `${path}.inner`, message: `a band needs 0 < "inner" < "r" (got inner=${s.inner === undefined ? 'nothing' : s.inner}, r=${s.r})` });
      else if ((s.r2 ?? s.r) - (s.r - s.inner) <= 0) errors.push({ path: `${path}.inner`, message: `the inner edge of an oval band has the y radius r2 - (r - inner) = ${(s.r2 ?? s.r) - (s.r - s.inner)}: make "inner" larger or "r2" bigger` });
      if (Math.abs((s.to ?? 360) - (s.from ?? 0)) >= 360) errors.push({ path: `${path}.to`, message: 'a band needs a sweep below 360 degrees (a full ring has no single outline; use two bands or the ring of an "arc")' });
    } else if (s.inner !== undefined) {
      errors.push({ path: `${path}.inner`, message: '"inner" is only for mode "band"' });
    }
  },
  resolve(ctx, s, rel) {
    const c = readCentre(ctx, s, `${rel}.at`);
    const step = s.step ?? ARC_STEP;
    const pts = circleRing(c, s, step);
    return [toRegion(finishRing(ctx, pts, rel, step, (st) => circleRing(c, s, st)))];
  },
});
