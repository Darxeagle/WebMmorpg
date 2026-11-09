// Pure queries on REGIONS (ExPolygon[]: outer ring + holes, the shape Clipper PolyTrees and the navmesh walkable area
// come in): point-in, nearest boundary point, a marker point inside, a bounds index for huge regions, GeoJSON
// conversion. The Clipper operations (union / difference / offset ...) are in clip.js, the polygon basics (area, bounds,
// centroid, distance to a ring) in poly.js; nothing here needs Clipper.
//
// Conventions: world units, Y down. A ring is a Point[] implicitly closed.

import { pointInPolygonWithHoles, polygonBounds } from '../bridge/editorBridge.js';
import { centroid, closestPointOnSegment, distanceToBoundary, exPolygonArea, ringsOf, boundsOverlap } from './poly.js';

/** @typedef {import('./poly.js').Point} Point */
/** @typedef {import('./poly.js').Bounds} Bounds */
/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

/**
 * Bounds of every outer ring and hole of a region, computed once, so that a huge region (thousands of obstacle holes) can be
 * cut down to what a small box can see with localEx.
 * @param {ExPolygon[]} exs
 */
export function indexEx(exs) {
  return exs.map((ex) => ({ ex, bounds: polygonBounds(ex.points), holeBounds: (ex.holes ?? []).map((h) => polygonBounds(h)) }));
}

const meets = boundsOverlap;

/**
 * The part of an indexed region that matters inside `box`: only the ExPolygons whose outer ring meets the box and, of
 * those, only the holes that meet it. For any shape lying inside `box` the intersection with the result equals the
 * intersection with the whole region, at a fraction of the Clipper cost on a region with thousands of holes.
 * @param {ReturnType<typeof indexEx>} index
 * @param {Bounds} box
 * @returns {ExPolygon[]}
 */
export function localEx(index, box) {
  const out = [];
  for (const { ex, bounds, holeBounds } of index) {
    if (!meets(bounds, box)) continue;
    const holes = (ex.holes ?? []).filter((h, i) => meets(holeBounds[i], box));
    out.push(holes.length === (ex.holes ?? []).length ? ex : { points: ex.points, holes });
  }
  return out;
}

/**
 * Index of the first ExPolygon that contains `p` (outer ring, not inside a hole; nonzero rule), else -1. Boundary
 * points count as inside when `tolerance` > 0 and the point is that close to an outer/hole edge.
 * @param {ExPolygon[]} exs
 * @param {Point} p
 * @param {number} [tolerance]
 * @param {Bounds[]} [boundsCache] optional precomputed per-ExPolygon bounds (same order)
 * @returns {number}
 */
export function pointInEx(exs, p, tolerance = 0, boundsCache) {
  for (let i = 0; i < exs.length; i++) {
    const b = boundsCache ? boundsCache[i] : polygonBounds(exs[i].points);
    if (p.x < b.minX - tolerance || p.x > b.maxX + tolerance || p.y < b.minY - tolerance || p.y > b.maxY + tolerance) continue;
    if (pointInPolygonWithHoles(p, exs[i].points, exs[i].holes ?? [])) return i;
    if (tolerance > 0 && distanceToExBoundary(exs[i], p) <= tolerance) return i;
  }
  return -1;
}

/** Shortest distance from `p` to any ring edge of one ExPolygon. @param {ExPolygon} ex @param {Point} p */
export function distanceToExBoundary(ex, p) {
  let best = Infinity;
  for (const ring of ringsOf([ex])) best = Math.min(best, distanceToBoundary(p, ring));
  return best;
}

/**
 * The point of the boundary of `exs` that is closest to `p` (exact scan over every edge).
 * @param {ExPolygon[]} exs
 * @param {Point} p
 * @returns {{ x: number, y: number, distance: number, polygon: number }|null} null for an empty list
 */
export function nearestOnEx(exs, p) {
  let best = null;
  exs.forEach((ex, polygon) => {
    for (const ring of ringsOf([ex])) {
      for (let i = 0; i < ring.length; i++) {
        const c = closestPointOnSegment(p, ring[i], ring[(i + 1) % ring.length]);
        if (best === null || c.distance < best.distance) best = { x: c.x, y: c.y, distance: c.distance, polygon };
      }
    }
  });
  return best;
}

/**
 * A point that lies inside the largest ExPolygon of the list (area-weighted centroid of its outer ring when that is
 * inside, else the middle of the widest horizontal span through the centroid row). Deterministic marker position
 * for a region that may be concave.
 * @param {ExPolygon[]} exs
 * @returns {Point|null}
 */
export function interiorPoint(exs) {
  if (exs.length === 0) return null;
  const ex = exs.reduce((a, b) => (exPolygonArea(b) > exPolygonArea(a) ? b : a));
  const ring = ex.points;
  const c = centroid(ring);
  if (pointInPolygonWithHoles(c, ex.points, ex.holes)) return c;
  // scan rows around the centroid for a span that is inside
  const b = polygonBounds(ex.points);
  const steps = 32;
  for (let k = 0; k <= steps; k++) {
    const y = c.y + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * ((b.maxY - b.minY) / steps);
    if (y < b.minY || y > b.maxY) continue;
    for (let m = 0; m <= steps; m++) {
      const x = b.minX + ((m + 0.5) / (steps + 1)) * (b.maxX - b.minX);
      if (pointInPolygonWithHoles({ x, y }, ex.points, ex.holes)) return { x, y };
    }
  }
  return { x: ring[0].x, y: ring[0].y };
}

/**
 * ExPolygons from a GeoJSON MultiPolygon `coordinates` value (closed rings: the repeated last position is dropped).
 * @param {number[][][][]} multi
 * @returns {ExPolygon[]}
 */
export function exFromMultiPolygon(multi) {
  const ring = (r) => r.slice(0, -1).map(([x, y]) => ({ x, y }));
  return multi.map((poly) => ({ points: ring(poly[0]), holes: poly.slice(1).map(ring) }));
}
