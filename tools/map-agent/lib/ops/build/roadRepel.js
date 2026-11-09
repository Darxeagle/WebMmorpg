// road.repel: moves the centre line of roads AWAY from what blocks walking (walls, rocks, forests, water barriers ...): every point of the road gets pushed out of the
// obstacles and kept `clearance` from their edges, the points are kept smooth, the ends stay where they are. A gap between two obstacles (a gate, a bridge opening) is
// pushed on from both sides, so the road ends up in the middle of the opening: nothing special is needed for gates.
//
// The obstacles are the movement geometry of the map as it is at the op (validation/context.js movementUnion: everything that is not passable). Deterministic.

import { densify } from '../../geom/path.js';
import { nearestOnPath, pointInRing } from '../../geom/nearest.js';
import { strokePath, roundAndRepair } from '../../geom/clip.js';
import { area, simplifyRing } from '../../geom/poly.js';

/** Rings of a region with their bounding boxes, for a fast nearest-edge search. */
export function ringIndex(region) {
  const rings = [];
  for (const ex of region) {
    for (const [k, ring] of [ex.points, ...(ex.holes ?? [])].entries()) {
      if (ring.length < 3) continue;
      const xs = ring.map((q) => q.x);
      const ys = ring.map((q) => q.y);
      rings.push({ ring, hole: k > 0, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys), ex });
    }
  }
  return rings;
}

export const insideAny = (p, region) => region.some((ex) => pointInRing(p, ex.points) && !(ex.holes ?? []).some((h) => pointInRing(p, h)));

/** The push on a point: the sum over the obstacle rings within `clearance` of (clearance - distance) away from the edge; a point INSIDE an obstacle is pushed out through the nearest edge. */
function pushOf(p, index, region, clearance) {
  let fx = 0;
  let fy = 0;
  let touched = 0;
  const inside = insideAny(p, region);
  for (const r of index) {
    if (p.x < r.minX - clearance || p.x > r.maxX + clearance || p.y < r.minY - clearance || p.y > r.maxY + clearance) continue;
    const hit = nearestOnPath(p, r.ring, true);
    if (!hit || hit.d > clearance) continue;
    touched += 1;
    if (hit.d < 1e-6) continue;
    const dx = (p.x - hit.x) / hit.d;
    const dy = (p.y - hit.y) / hit.d;
    // inside the obstacle the edge point is the way OUT: towards it and `clearance` beyond; a hole ring is the other way round
    const outward = inside !== r.hole ? -1 : 1;
    const amount = inside ? hit.d + clearance : clearance - hit.d;
    fx += outward * dx * amount;
    fy += outward * dy * amount;
  }
  return { fx, fy, touched };
}

/** Ramer-Douglas-Peucker for an open path. */
function simplifyPath(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Array(pts.length).fill(false);
  keep[0] = keep[pts.length - 1] = true;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const dx = pts[b].x - pts[a].x;
      const dy = pts[b].y - pts[a].y;
      const len = Math.hypot(dx, dy) || 1;
      const d = Math.abs((pts[i].x - pts[a].x) * dy - (pts[i].y - pts[a].y) * dx) / len;
      if (d > worst) { worst = d; at = i; }
    }
    if (worst > tol) {
      keep[at] = true;
      stack.push([a, at], [at, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

/**
 * Moves a centre line away from the obstacles of `region`.
 * @param {{x:number,y:number}[]} path
 * @param {import('../../geom/poly.js').ExPolygon[]} region what blocks walking
 * @param {{ clearance: number, step?: number, iterations?: number, maxShift?: number, keepEnds?: boolean }} o
 * @returns {{ path: {x:number,y:number}[], moved: number, maxMove: number, clear: boolean }}
 */
export function repelPath(path, region, { clearance, step = 50, iterations = 40, maxShift = 500, keepEnds = true }) {
  const index = ringIndex(region);
  const start = densify(path, false, step);
  const pts = start.map((p) => ({ x: p.x, y: p.y }));
  const last = pts.length - 1;
  for (let it = 0; it < iterations; it++) {
    let anyTouched = false;
    const next = pts.map((p, i) => {
      if (keepEnds && (i === 0 || i === last)) return p;
      const { fx, fy, touched } = pushOf(p, index, region, clearance);
      if (touched > 0) anyTouched = true;
      let x = p.x + 0.5 * fx;
      let y = p.y + 0.5 * fy;
      const ox = start[i].x;
      const oy = start[i].y;
      const shift = Math.hypot(x - ox, y - oy);
      if (shift > maxShift) { x = ox + ((x - ox) / shift) * maxShift; y = oy + ((y - oy) / shift) * maxShift; }
      return { x, y };
    });
    // a little smoothing so the road bends in soft curves, not kinks (the points that still touch an obstacle are not smoothed back into it)
    const smoothed = next.map((p, i) => {
      if (i === 0 || i === last) return p;
      const a = next[i - 1];
      const b = next[i + 1];
      return { x: p.x * 0.7 + 0.15 * (a.x + b.x), y: p.y * 0.7 + 0.15 * (a.y + b.y) };
    });
    for (let i = 0; i < pts.length; i++) pts[i] = smoothed[i];
    if (!anyTouched && it > 2) break;
  }
  let maxMove = 0;
  let moved = 0;
  pts.forEach((p, i) => {
    const d = Math.hypot(p.x - start[i].x, p.y - start[i].y);
    if (d > 1) moved += 1;
    if (d > maxMove) maxMove = d;
  });
  const out = simplifyPath(pts, 3).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }));
  const clear = pts.every((p, i) => (keepEnds && (i === 0 || i === last)) || (pushOf(p, index, region, clearance * 0.5).touched === 0 && !insideAny(p, region)));       // (a kept end may lie at a doorstep or a gate)
  return { path: out, moved, maxMove, clear };
}

/** The strip of a road of `width` along `path` as one integer hole-free ring (what emit.road makes), or null. */
export function stripOf(path, width, thin = 1.5) {
  const strips = strokePath(path, width, { cap: 'round', join: 'round', arcTolerance: 0.5 }).sort((a, b) => area(b.points) - area(a.points));
  if (strips.length === 0) return null;
  const rings = roundAndRepair(thin > 0 ? simplifyRing(strips[0].points, thin) : strips[0].points).sort((a, b) => area(b) - area(a));
  return rings[0] ?? null;
}
