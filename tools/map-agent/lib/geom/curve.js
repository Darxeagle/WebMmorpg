// Pure curve helpers for rivers and routed roads (R2 W): a meander for a centre line, how sharply a path turns around a position, how tight its
// tightest bend is, which parts of a path lie inside a region, and where two paths cross. They sit on the arc-length addressing of path.js and on the
// Clipper layer (clip.js); nothing here knows about ops, maps or randomness (a meander takes the random stream as an argument).
//
// Conventions (poly.js): world units, y down, angles in degrees, a path is Point[] (open). Coordinates returned are UNROUNDED.

import { offsetRegions } from './clip.js';
import { pointInEx } from './region.js';
import { cumulative, pointAt, resample } from './path.js';
import { lineCross } from './segment.js';
import { smoothstep } from './noise.js';
import { DEG } from './poly.js';

/** @typedef {import('./poly.js').Point} Point */
/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

const TWO_PI = 2 * Math.PI;
const hyp = Math.hypot;

/**
 * Bends a path sideways like a river: the samples (every `step` units) are moved along the normal by a sum of two sines with seeded phases
 * (the second one a third of the wavelength, a quarter as strong, so the bends are not all alike). The first and the last `fade` units
 * fade in and out smoothly, so both ends stay exactly where the path began and ended. Deterministic for a given `rng` state: it draws two numbers.
 * @param {Point[]} path at least 2 points
 * @param {{ amplitude?: number, wavelength?: number, rng: { next: () => number }, step?: number, fade?: number }} opts
 *   amplitude: the largest sideways shift (world units); wavelength: the length of one bend; step: sample spacing; fade: length of the pinned ends
 * @returns {Point[]}
 */
export function meander(path, { amplitude = 40, wavelength = 400, rng, step = 25, fade = 150 } = {}) {
  const pts = resample(path, false, step);
  const info = cumulative(pts, false);
  const ph1 = rng.next() * TWO_PI;
  const ph2 = rng.next() * TWO_PI;
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const s = info.cum[i];
    const q = pointAt(pts, false, s, info);
    const f = fade > 0 ? Math.max(0, Math.min(1, s / fade, (info.total - s) / fade)) : 1;
    const off = smoothstep(0, 1, f) * amplitude * (0.75 * Math.sin((TWO_PI * s) / wavelength + ph1) + 0.25 * Math.sin((TWO_PI * s) / (wavelength * 0.37) + ph2));
    out.push({ x: q.x - q.ty * off, y: q.y + q.tx * off });
  }
  return out;
}

/**
 * How much the path turns around arc length `s`: the angle in degrees (0 = straight on, 180 = a U-turn) between its direction `w` units before
 * and `w` units after that position.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {number} s
 * @param {number} w half-length of the stretch that is judged
 * @param {import('./path.js').PathInfo} [info]
 */
export function bendAt(path, closed, s, w, info = cumulative(path, closed)) {
  const a = pointAt(path, closed, s - w, info);
  const b = pointAt(path, closed, s + w, info);
  return Math.abs(Math.atan2(a.tx * b.ty - a.ty * b.tx, a.tx * b.tx + a.ty * b.ty)) / DEG;
}

/**
 * The tightest bend of a path: the smallest circumscribed radius of three consecutive samples. A river wider than twice this radius folds
 * over itself there. Infinity for a straight path.
 * @param {Point[]} path
 * @returns {{ radius: number, index: number, x: number, y: number }}
 */
export function tightestBend(path) {
  let best = { radius: Infinity, index: -1, x: 0, y: 0 };
  for (let i = 1; i + 1 < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const c = path[i + 1];
    const ab = hyp(b.x - a.x, b.y - a.y);
    const bc = hyp(c.x - b.x, c.y - b.y);
    const ca = hyp(a.x - c.x, a.y - c.y);
    const twiceArea = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    if (twiceArea < 1e-9) continue;
    const radius = (ab * bc * ca) / (2 * twiceArea);
    if (radius < best.radius) best = { radius, index: i, x: b.x, y: b.y };
  }
  return best;
}

/** Parameters t in (0,1) where the segment a-b crosses an edge of any ring of `regions` (sorted, unique). */
function crossingsWithRings(a, b, rings) {
  const ts = [];
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      if (Math.max(p.x, q.x) < minX || Math.min(p.x, q.x) > maxX || Math.max(p.y, q.y) < minY || Math.min(p.y, q.y) > maxY) continue;
      const h = lineCross(a, rx, ry, p, q.x - p.x, q.y - p.y);
      if (h && h.t > 1e-9 && h.t < 1 - 1e-9 && h.u >= 0 && h.u <= 1) ts.push(h.t);
    }
  }
  return ts.sort((x, y) => x - y);
}

/**
 * The parts of an open path that lie inside `regions` grown by `margin` (the part of a river inside the territory plus a little beyond the
 * edge, so the round end of a stroke never shows inside). The path is cut exactly where it crosses the outline, so every run starts and ends
 * ON the grown outline (or at the path's own end). A path that leaves and comes back gives several runs. Each run says where it starts along
 * the path (`s0`, an arc length of the input path) and how long it is. [] when nothing is inside.
 * @param {Point[]} path
 * @param {ExPolygon[]} regions
 * @param {number} [margin] world units >= 0
 * @returns {{ points: Point[], s0: number, length: number }[]} runs of at least 2 points, in path order
 */
export function trimPathRuns(path, regions, margin = 0) {
  if (path.length < 2 || regions.length === 0) return [];
  const area = margin > 0 ? offsetRegions(regions, margin, { join: 'miter' }) : regions;
  if (area.length === 0) return [];
  const rings = area.flatMap((ex) => [ex.points, ...(ex.holes ?? [])]);
  const inside = (p) => pointInEx(area, p) >= 0;
  const cum = cumulative(path, false).cum;
  const runs = [];
  let run = null;
  const close = () => {
    if (run && run.points.length >= 2) runs.push({ points: run.points, s0: run.s0, length: run.length });
    run = null;
  };
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i];
    const b = path[i + 1];
    const segLength = cum[i + 1] - cum[i];
    const ts = [0, ...crossingsWithRings(a, b, rings), 1];
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k];
      const t1 = ts[k + 1];
      if (t1 - t0 < 1e-9) continue;
      const mid = { x: a.x + (b.x - a.x) * ((t0 + t1) / 2), y: a.y + (b.y - a.y) * ((t0 + t1) / 2) };
      const p0 = { x: a.x + (b.x - a.x) * t0, y: a.y + (b.y - a.y) * t0 };
      const p1 = { x: a.x + (b.x - a.x) * t1, y: a.y + (b.y - a.y) * t1 };
      if (inside(mid)) {
        if (!run) run = { points: [p0], s0: cum[i] + t0 * segLength, length: 0 };
        run.points.push(p1);
        run.length += (t1 - t0) * segLength;
      } else close();
    }
  }
  close();
  return runs;
}

/**
 * trimPathRuns without the bookkeeping: just the runs' points.
 * @param {Point[]} path
 * @param {ExPolygon[]} regions
 * @param {number} [margin] world units >= 0
 * @returns {Point[][]} runs of at least 2 points, in path order
 */
export function trimPathToRegion(path, regions, margin = 0) {
  return trimPathRuns(path, regions, margin).map((r) => r.points);
}

/**
 * Where two open paths cross: every proper crossing of a segment of `a` with a segment of `b`, with the arc length along each path. Touching
 * ends count (one hit per shared vertex); parallel overlapping stretches contribute nothing. Sorted by arc length along `a`.
 * @param {Point[]} a
 * @param {Point[]} b
 * @returns {{ x: number, y: number, sa: number, sb: number }[]}
 */
export function intersectPaths(a, b) {
  const ia = cumulative(a, false);
  const ib = cumulative(b, false);
  const out = [];
  for (let i = 0; i + 1 < a.length; i++) {
    const p = a[i];
    const q = a[i + 1];
    const rx = q.x - p.x;
    const ry = q.y - p.y;
    for (let j = 0; j + 1 < b.length; j++) {
      const c = b[j];
      const d = b[j + 1];
      const sx = d.x - c.x;
      const sy = d.y - c.y;
      const h = lineCross(p, rx, ry, c, sx, sy);
      if (!h) continue;
      const { t, u } = h;
      if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
      out.push({ x: p.x + rx * t, y: p.y + ry * t, sa: ia.cum[i] + t * hyp(rx, ry), sb: ib.cum[j] + u * hyp(sx, sy) });
    }
  }
  out.sort((x, y) => x.sa - y.sa || x.sb - y.sb);
  // a crossing exactly at a vertex is found by both segments that meet there: keep one
  return out.filter((h, i) => i === 0 || Math.hypot(h.x - out[i - 1].x, h.y - out[i - 1].y) > 1e-6 || Math.abs(h.sa - out[i - 1].sa) > 1e-6);
}
