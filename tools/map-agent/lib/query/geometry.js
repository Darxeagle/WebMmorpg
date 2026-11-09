// Distance / containment of a point against any shape of the shape view (shapes.js).

import { pointInPolygon } from '../bridge/editorBridge.js';
import { nearestOnEx } from '../geom/region.js';

/** @typedef {import('../geom/poly.js').Point} Point */

const round1 = (v) => Math.round(v * 10) / 10;

/**
 * Where a point stands relative to one shape: inside it, and the distance to its boundary / the nearest boundary
 * point. Grids count by their WALL cells (a grid's open cells are floor); points by their position.
 * @param {import('../doc/shapes.js').Shape} shape
 * @param {Point} p
 * @returns {{ inside: boolean, distance: number, nearest: Point|null }} distance 0 when inside (`nearest` is then p itself)
 */
export function relationToShape(shape, p) {
  if (shape.point) return { inside: false, distance: Math.hypot(p.x - shape.point.x, p.y - shape.point.y), nearest: { x: shape.point.x, y: shape.point.y } };
  const polys = shape.kind === 'grid' ? shape.wallPolygons ?? [] : shape.polygon ? [shape.polygon] : [];
  let best = null;
  for (const poly of polys) {
    if (!Array.isArray(poly) || poly.length < 3) continue;
    const holes = shape.kind === 'bakedObstacle' ? shape.holes ?? [] : [];
    const inside = pointInPolygon(p, poly) && !holes.some((h) => pointInPolygon(p, h));
    if (inside) return { inside: true, distance: 0, nearest: { x: p.x, y: p.y } };
    const n = nearestOnEx([{ points: poly, holes }], p);
    if (n && (best === null || n.distance < best.distance)) best = { inside: false, distance: n.distance, nearest: { x: n.x, y: n.y } };
  }
  return best ?? { inside: false, distance: Infinity, nearest: null };
}

/** `round1` for results. */
export { round1 };

