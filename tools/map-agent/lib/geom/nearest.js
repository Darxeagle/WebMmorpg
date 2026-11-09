// Nearest points and distances between a point and a polyline or a polygon outline. Plain arrays of { x, y }; used by the road tools (road.area snap, house.road) and by the
// road.* validation checks.

/**
 * The nearest point of the segment a-b to p.
 * @param {{x:number,y:number}} p
 * @param {{x:number,y:number}} a
 * @param {{x:number,y:number}} b
 * @returns {{ x: number, y: number, d: number }}
 */
export function nearestOnSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const x = a.x + t * dx;
  const y = a.y + t * dy;
  return { x, y, d: Math.hypot(p.x - x, p.y - y) };
}

/** The nearest point of a polyline (`closed`: the last point joins the first) to p, or null for fewer than 2 points. @param {{x:number,y:number}[]} path @param {boolean} [closed] */
export function nearestOnPath(p, path, closed = false) {
  let best = null;
  const n = closed ? path.length : path.length - 1;
  for (let i = 0; i < n; i++) {
    const hit = nearestOnSegment(p, path[i], path[(i + 1) % path.length]);
    if (best === null || hit.d < best.d) best = hit;
  }
  return best;
}

/** Distance from p to a polyline (Infinity for fewer than 2 points). */
export const distToPath = (p, path) => nearestOnPath(p, path)?.d ?? Infinity;

/** True when p lies inside the ring (even-odd). @param {{x:number,y:number}} p @param {{x:number,y:number}[]} ring */
export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Distance from p to a polygon: 0 inside, else to its outline. */
export const distToPolygon = (p, ring) => (pointInRing(p, ring) ? 0 : nearestOnPath(p, ring, true)?.d ?? Infinity);
