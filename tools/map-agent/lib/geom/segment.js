// Segments, rays and the gaps between outlines: THE place for "where do these two cross", "where does this ray leave that outline" and "how far apart
// are these two outlines". Before this file the same few lines of line-line algebra were written about ten times (walls, rivers, camps, scatter, the
// silhouette), each with its own copy of the cross-product predicate and of the four-point segment distance.
//
//   orient(a, b, c)                          cross product (b - a) x (c - a): > 0 when c lies to the right of a -> b on screen (y down), 0 when collinear
//   lineCross(o, rx, ry, p, sx, sy)          { t, u }: the lines o + t (rx, ry) and p + u (sx, sy) meet at those parameters; null when they are parallel
//   rayHits(path, closed, origin, dx, dy)    every crossing of a ray with the edges of a path or ring: [{ t, u, i }] (t = distance along the ray, i = the edge, u = 0..1 on it)
//   segmentsCross(a, b, c, d)                true when the segments cross THROUGH each other (a touch does not count; the inclusive test is the bridge's segmentsIntersect)
//   segmentGapSq / segmentGap(a, b, c, d)    distance between two segments that do NOT cross: the closest of their four end points to the other segment
//   boundaryGap(a, b, limit?)                distance between the BOUNDARIES of two rings (0 when an edge of one touches or crosses an edge of the other)
//   ringGap(a, b, limit?)                    distance between two rings as AREAS (0 when they overlap or one lies inside the other)
//   regionGap(ring, ex, limit?)              the same between a ring and a polygon with holes (inside a hole is NOT overlap)
//
// Pure functions of plain points; coordinates are never rounded here.

import { segmentsIntersect, pointInPolygon, pointInPolygonWithHoles } from '../bridge/editorBridge.js';

/** @typedef {import('./poly.js').Point} Point */
/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

/** (b - a) x (c - a): twice the signed area of the triangle a b c. */
export const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/**
 * Where the line `o + t (rx, ry)` meets the line `p + u (sx, sy)`: the two parameters, or null for parallel lines. For a ray t > 0 is "in front", for a
 * segment p -> q (s = q - p) 0 <= u <= 1 is "on the segment"; the caller chooses its own tolerance.
 * @param {Point} o
 * @param {number} rx
 * @param {number} ry
 * @param {Point} p
 * @param {number} sx
 * @param {number} sy
 * @returns {{ t: number, u: number }|null}
 */
export function lineCross(o, rx, ry, p, sx, sy) {
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-12) return null;
  const wx = p.x - o.x;
  const wy = p.y - o.y;
  return { t: (wx * sy - wy * sx) / den, u: (wx * ry - wy * rx) / den };
}

/**
 * Every crossing of the ray from `origin` along the unit direction (dx, dy) with the edges of `path` (the closing edge too when `closed`).
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {Point} origin
 * @param {number} dx
 * @param {number} dy
 * @param {number} [minT] hits closer than this along the ray are ignored (default 0: strictly in front)
 * @returns {{ t: number, u: number, i: number }[]} in edge order
 */
export function rayHits(path, closed, origin, dx, dy, minT = 0) {
  const n = path.length;
  const m = closed ? n : n - 1;
  const out = [];
  for (let i = 0; i < m; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const h = lineCross(origin, dx, dy, a, b.x - a.x, b.y - a.y);
    if (h && h.t > minT && h.u >= 0 && h.u <= 1) out.push({ t: h.t, u: h.u, i });
  }
  return out;
}

/** True when segments ab and cd cross through each other (all four orientations strictly opposite): an end point lying on the other segment is not a crossing. */
export function segmentsCross(a, b, c, d) {
  const d1 = orient(a, b, c);
  const d2 = orient(a, b, d);
  const d3 = orient(c, d, a);
  const d4 = orient(c, d, b);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function pointSegmentSq(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const l = dx * dx + dy * dy;
  let t = l === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - ax - t * dx;
  const ey = py - ay - t * dy;
  return ex * ex + ey * ey;
}

/** Squared distance between segments ab and cd that do not cross (the closest of the four end points to the other segment). */
export function segmentGapSq(a, b, c, d) {
  return Math.min(pointSegmentSq(a.x, a.y, c.x, c.y, d.x, d.y), pointSegmentSq(b.x, b.y, c.x, c.y, d.x, d.y), pointSegmentSq(c.x, c.y, a.x, a.y, b.x, b.y), pointSegmentSq(d.x, d.y, a.x, a.y, b.x, b.y));
}

/** Distance between segments ab and cd that do not cross (see segmentGapSq). */
export const segmentGap = (a, b, c, d) => Math.sqrt(segmentGapSq(a, b, c, d));

/**
 * Distance between the BOUNDARIES of two rings (0 when an edge of one touches or crosses an edge of the other). No containment test:
 * ring a lying inside ring b is not detected here (ringGap does). With `limit` > 0 the search stops at the first pair of edges closer than
 * `limit`; the value returned then is that distance (< limit, not necessarily the minimum).
 * @param {Point[]} a
 * @param {Point[]} b
 * @param {number} [limit]
 * @returns {number}
 */
export function boundaryGap(a, b, limit = 0) {
  const na = a.length;
  const nb = b.length;
  const lim2 = limit * limit;
  let best = Infinity;
  for (let i = 0; i < na; i++) {
    const p = a[i];
    const q = a[(i + 1) % na];
    const loX = Math.min(p.x, q.x);
    const hiX = Math.max(p.x, q.x);
    const loY = Math.min(p.y, q.y);
    const hiY = Math.max(p.y, q.y);
    for (let j = 0; j < nb; j++) {
      const c = b[j];
      const d = b[(j + 1) % nb];
      // box test: when the boxes of the two edges are farther apart than the best distance so far the edges are too
      const gx = Math.max(0, Math.min(c.x, d.x) - hiX, loX - Math.max(c.x, d.x));
      const gy = Math.max(0, Math.min(c.y, d.y) - hiY, loY - Math.max(c.y, d.y));
      if (gx * gx + gy * gy >= best) continue;
      if (segmentsIntersect(p, q, c, d)) return 0;
      const d2 = segmentGapSq(p, q, c, d);
      if (d2 < best) {
        best = d2;
        if (limit > 0 && best < lim2) return Math.sqrt(best);
      }
    }
  }
  return Math.sqrt(best);
}

/**
 * Exact distance between two simple rings as AREAS: 0 when their boundaries touch or cross, or when one lies inside the other.
 * With `limit` > 0 the result is only exact when it is >= limit; below that it is some value < limit (early exit).
 * @param {Point[]} a
 * @param {Point[]} b
 * @param {number} [limit]
 * @returns {number}
 */
export function ringGap(a, b, limit = 0) {
  const d = boundaryGap(a, b, limit);
  if (d === 0 || (limit > 0 && d < limit)) return d;
  if (pointInPolygon(a[0], b) || pointInPolygon(b[0], a)) return 0;
  return d;
}

/**
 * Exact distance between a ring and a polygon with holes: the distance to its outer boundary or to a hole boundary, 0 when the ring
 * overlaps the polygon's AREA. A ring inside a hole is not overlapping (the gap is the distance to the hole's boundary).
 * @param {Point[]} ring
 * @param {ExPolygon} ex
 * @param {number} [limit] see ringGap
 * @returns {number}
 */
export function regionGap(ring, ex, limit = 0) {
  const holes = ex.holes ?? [];
  let d = boundaryGap(ring, ex.points, limit);
  if (d === 0 || (limit > 0 && d < limit)) return d;
  for (const h of holes) {
    if (h.length < 3) continue;
    d = Math.min(d, boundaryGap(ring, h, limit));
    if (d === 0 || (limit > 0 && d < limit)) return d;
  }
  if (pointInPolygonWithHoles(ring[0], ex.points, holes)) return 0;
  if (pointInPolygon(ex.points[0], ring)) return 0;
  return d;
}
