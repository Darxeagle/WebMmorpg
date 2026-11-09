// road.trim (cutting a road at what blocks walking) and the logical hole of roads for the generators of rocks and forests.
//
//   trimPath(path, region, o)        the pieces of a road centre line that lie clear of `region` (a piece shorter than minLength is dropped)
//   stripRegion(path, width, extra)  the area a road covers, as a region
//   roadHoles(ctx, targets, margin)  the strips of the named roads as one region: the `passages` of rocks.mass, the `clearings` of forest.grow

import { densify } from '../../geom/path.js';
import { strokePath, booleanRegions, offsetRegions } from '../../geom/clip.js';
import { toRegion } from '../../geom/poly.js';
import { nearestOnPath } from '../../geom/nearest.js';
import { ringIndex, insideAny } from './roadRepel.js';

/** The distance from p to the nearest edge of the indexed rings, up to `limit` (Infinity beyond it). */
function distNear(p, index, limit) {
  let best = Infinity;
  for (const r of index) {
    if (p.x < r.minX - limit || p.x > r.maxX + limit || p.y < r.minY - limit || p.y > r.maxY + limit) continue;
    const hit = nearestOnPath(p, r.ring, true);
    if (hit && hit.d < best) best = hit.d;
  }
  return best <= limit ? best : Infinity;
}

/**
 * The parts of a centre line that are clear of `region` by `margin`.
 * @returns {{x:number,y:number}[][]} pieces, in order, each at least `minLength` long
 */
export function trimPath(path, region, { margin = 0, minLength = 80, step = 20 }) {
  const index = ringIndex(region);
  const pts = densify(path, false, step);
  const blocked = pts.map((p) => insideAny(p, region) || distNear(p, index, margin) < margin);
  const pieces = [];
  let run = [];
  const flush = () => {
    if (run.length >= 2) {
      let len = 0;
      for (let i = 1; i < run.length; i++) len += Math.hypot(run[i].x - run[i - 1].x, run[i].y - run[i - 1].y);
      if (len >= minLength) pieces.push(run);
    }
    run = [];
  };
  pts.forEach((p, i) => {
    if (blocked[i]) flush();
    else run.push({ x: Math.round(p.x), y: Math.round(p.y) });
  });
  flush();
  return pieces;
}

/** The ground a road covers (centre line x width, plus `extra` each side), as a region. */
export function stripRegion(path, width, extra = 0) {
  return strokePath(path, width + 2 * extra, { cap: 'round', join: 'round', arcTolerance: 1 }).map((s) => toRegion(s.points));
}

/**
 * The logical hole of roads for a generator (rocks.mass `passages`, forest.grow `clearings`): the strips of the roads named by `targets` (road features, selectors), each
 * `margin` wider on both sides, as ONE region. The generator then builds its Voronoi cells AROUND the road, so the rock or forest edge follows the cells and the road is a way
 * through it; nothing is cut afterwards. The roads must be above the generator in the batch.
 * @param {import('../context.js').OpContext} ctx
 * @param {unknown[]} targets
 * @param {number} margin
 */
export function roadHoles(ctx, targets, margin) {
  const strips = [];
  const seen = new Set();
  (targets ?? []).forEach((t, i) => {
    for (const sh of ctx.select(t, `roads[${i}]`, { allowEmpty: false })) {
      const road = sh.raw?.road;
      if (!road || !Array.isArray(road.path) || road.path.length < 2) continue;
      const key = road.path.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).join(';');
      if (seen.has(key)) continue;
      seen.add(key);
      strips.push(...stripRegion(road.path, road.width, margin));
    }
  });
  return strips.length > 1 ? booleanRegions('union', strips) : strips;
}

export { offsetRegions };
