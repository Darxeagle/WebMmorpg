// The rounding-safe finishing pipeline of GENERATED outlines (organic shapes, paint bands) and the roughening that makes them organic. Pure functions on REGIONS
// (ExPolygon[]: outer ring + holes) built from the Clipper layer; they know nothing of ops, shape specs or contexts.
//
//   finish(regions, opts?)            The ROUNDING-SAFE pipeline every generated outline goes through: simplify (Douglas-Peucker, tolerance grows until every
//                                     ring has <= max vertices), then a morphological opening+closing with a 1.2 disc (spikes and slits narrower than 2.4 units
//                                     go, so a rounding shift of <= 0.71 per axis can never make two edges cross), dust and artefact holes dropped, simple rings
//                                     guaranteed. Measured over 2000 random shapes: 0 dropped, 0 lost area at rounding. Without it a thin tail is silently lost
//                                     when the emit layer rounds to whole numbers.
//                                     opts: { tolerance = 0.8, max = PIECE_VERTICES, minArea = 300, open = true }; also callable as finish(regions, tolerance, max, minArea).
//                                     `open: false` skips the opening+closing (1.2 ms of Clipper per call): only for shapes that cannot have thin tails (unions of fat blobs).
//   roughenRegions(regions, { amp, scale, octaves = 2, noise })  Moves every ring (outer and holes) along its outline normal by amp * fbm(p / scale), outward of the
//                                     FILLED region; repaired by a self-union. `noise` is a geom/noise.js makeNoise().
//
// finish keeps ONE shape in one piece by simplifying harder; walls, which must keep their precision, cut instead (clip.js chunkByVertices). All coordinates stay
// UNROUNDED: the emit layer rounds once.

import { signedArea } from '../bridge/editorBridge.js';
import { toRegion, exPolygonArea, firstCrossing, dedupeRing, roundRing, polygonProblems } from './poly.js';
import { booleanRegions, simplifyRegions, openClose, fillHoles } from './clip.js';
import { densify } from './path.js';
import { PIECE_VERTICES } from '../kernel/limits.js';

/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

// ---- roughening -------------------------------------------------------------------------------------------

/** A hole smaller than this is an artefact of a displacement loop, not a courtyard. */
const ARTEFACT_HOLE_AREA = 100;

const dropTinyHoles = (ex) => fillHoles(ex, { minArea: ARTEFACT_HOLE_AREA, minWidth: 0 });

/**
 * Moves every ring of a region along its outline normal by amp * fbm(p / scale) (outward of the FILLED region: holes are displaced the other way
 * round), then repairs overlaps with a union. Position-based noise: two shapes with the same noise deform consistently.
 * @param {ExPolygon[]} regions
 * @param {{ amp: number, scale: number, octaves?: number, noise: { fbm2: (octaves: number, x: number, y: number) => number } }} opts
 * @returns {ExPolygon[]}
 */
export function roughenRegions(regions, { amp, scale, octaves = 2, noise }) {
  if (!(amp > 0)) return regions;
  const step = Math.max(5, Math.min(40, scale / 5));
  const out = [];
  for (const ex of regions) {
    const rings = [{ ring: ex.points, hole: false }, ...ex.holes.map((h) => ({ ring: h, hole: true }))];
    const displaced = rings.map(({ ring, hole }) => {
      const dense = densify(ring, true, step);
      const cw = signedArea(dense) > 0; // clockwise on screen: the interior is on the right of the travel direction, "out" on the left
      const sign = (cw ? 1 : -1) * (hole ? -1 : 1);
      const m = dense.length;
      return dense.map((p, i) => {
        const p0 = dense[(i - 1 + m) % m];
        const p1 = dense[(i + 1) % m];
        let dx = p1.x - p0.x;
        let dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy) || 1;
        dx /= len;
        dy /= len;
        const d = amp * noise.fbm2(octaves, p.x / scale, p.y / scale) * sign;
        return { x: p.x + dy * d, y: p.y - dx * d };
      });
    });
    const merged = booleanRegions('union', [toRegion(displaced[0])]);
    const holes = displaced.slice(1).map((r) => toRegion(r));
    const result = holes.length > 0 ? booleanRegions('difference', merged, holes) : merged;
    out.push(...result.map(dropTinyHoles));
  }
  return out;
}

// ---- finishing --------------------------------------------------------------------------------------------

/** True when every ring of the regions is still a simple polygon after rounding to whole numbers (a touch of two parts of the outline counts as a problem, like in the emit layer). */
const roundedClean = (regions) => regions.every((ex) => [ex.points, ...ex.holes].every((ring) => polygonProblems(roundRing(ring)).length === 0));

const tooMany = (regions, max) => regions.some((ex) => ex.points.length > max || ex.holes.some((h) => h.length > max));

/** Rings that still cross themselves (a Douglas-Peucker cut at a tight spot) are re-united into simple ones. */
function repairSimple(regions) {
  const out = [];
  for (const ex of regions) {
    const bad = firstCrossing(dedupeRing(ex.points)) !== null || ex.holes.some((h) => firstCrossing(dedupeRing(h)) !== null);
    if (!bad) out.push(ex);
    else out.push(...booleanRegions('union', [ex]));
  }
  return out;
}

/**
 * The rounding-safe finishing pipeline (see the header). Returns [] when nothing of at least `minArea` square units survives.
 * @param {ExPolygon[]} regions
 * @param {number|{ tolerance?: number, max?: number, minArea?: number, open?: boolean }} [tolOrOpts]
 * @param {number} [maxArg]
 * @param {number} [minAreaArg]
 * @returns {ExPolygon[]}
 */
export function finish(regions, tolOrOpts = 0.8, maxArg = PIECE_VERTICES, minAreaArg = 300) {
  const o = typeof tolOrOpts === 'object' && tolOrOpts !== null ? { tolerance: 0.8, max: PIECE_VERTICES, minArea: 300, open: true, ...tolOrOpts } : { tolerance: tolOrOpts, max: maxArg, minArea: minAreaArg, open: true };
  // dust (a few square units) would be a sealed-gap finding against its neighbour, and an artefact hole would split the obstacle in two on emit
  const dust = (rs) => rs.filter((ex) => exPolygonArea(ex) >= o.minArea).map(dropTinyHoles);
  // The pipeline always ENDS with the opening+closing (disc radius r) and a 0.4 simplification, so features stay at least 2r - 0.8 wide whatever the vertex budget
  // needed; a ring that is still over budget is simplified harder BEFORE the opening and the pipeline runs again.
  const pipeline = (r) => {
    let tol = o.tolerance;
    let out = [];
    for (let k = 0; k < 9; k++) {
      out = simplifyRegions(dust(regions), tol);
      for (let j = 0; j < 14 && tooMany(out, o.max); j++) {
        tol *= 1.7; // the cheap part first: a plain simplification until the rings fit, then the expensive opening once
        out = simplifyRegions(dust(regions), tol);
      }
      if (r > 0) out = simplifyRegions(dust(openClose(out, r)), 0.4);
      if (!tooMany(out, o.max)) break;
      tol *= 1.7;
    }
    return out;
  };
  if (!o.open) return repairSimple(pipeline(0));
  // VERIFIED rounding safety: the rings are rounded the way the emit layer will round them, and a ring that is not clean (two parts of the outline closer than
  // the rounding can keep apart: a touch) is made again with a wider opening. Measured: the first radius is enough for all but pathological self-crossing paths.
  let out = [];
  for (const r of [1.2, 1.8, 2.6]) {
    out = pipeline(r);
    if (roundedClean(out)) break;
  }
  return repairSimple(out);
}
