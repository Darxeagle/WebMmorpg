import { totalArea, exPolygonArea } from '../geom/poly.js';
import { offsetRegions } from '../geom/clip.js';
import { pointInEx, distanceToExBoundary } from '../geom/region.js';
import { polygonBounds } from '../bridge/editorBridge.js';
// Reachability analysis. The verdict "can an actor get from A to B" is NEVER "same ExPolygon" (two lobes joined by a
// single pinch vertex bake into ONE ExPolygon but are not walkable): it is "same connected component of the walkable
// area eroded by 0.5 world unit". The server rounds waypoints to whole units and its triangulation cannot cross a
// zero-width bridge, so a corridor narrower than ~1 unit is, effectively, a wall.
//
//   comps        components of walkable (-) 0.5, each with area / bounds
//   compOf(p)    component containing p, else the nearest one within SNAP of its boundary (a point standing on the nav
//                edge, or a rounding error away from it), else -1
//   spawnRegion  Spawn's component grown back by 0.5: the part of the walkable area reachable from Spawn
//
// An analysis is a plain object built once per MapContext (ctx.reach).


/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

/** Erosion that separates "connected" from "pinched": corridors narrower than 2 * REACH_EPS are walls. */
export const REACH_EPS = 0.5;
/** A point this close to a component boundary still belongs to it (mirrors the server's destination clamp). */
export const SNAP = 1.5;
/** A point this close to the walkable area counts as standing on it (rounding of authored coordinates). */
export const POINT_TOLERANCE = 1.0;

/**
 * @typedef {object} Component
 * @property {ExPolygon} ex the eroded component
 * @property {number} area
 * @property {{ minX: number, minY: number, maxX: number, maxY: number }} bounds
 */

/**
 * @param {import('./context.js').MapContext} ctx
 */
export function analyzeReach(ctx) {
  const W = ctx.walkable;
  const E = offsetRegions(W, -REACH_EPS);
  /** @type {Component[]} */
  const comps = E.map((ex) => ({ ex, area: exPolygonArea(ex), bounds: polygonBounds(ex.points) }));
  const compsArea = comps.reduce((s, c) => s + c.area, 0);
  const compBounds = comps.map((c) => c.bounds);

  /** True when `p` stands on walkable ground (inside it, or within POINT_TOLERANCE of its edge). */
  const walkableAt = (p) => ctx.isWalkable(p, { tolerance: POINT_TOLERANCE });

  /** Index of the eroded component containing `p` (or within SNAP of one), else -1. */
  const compOf = (p) => {
    const i = pointInEx(E, p, 0, compBounds);
    if (i >= 0) return i;
    let best = -1, bestD = Infinity;
    for (let k = 0; k < comps.length; k++) {
      const b = comps[k].bounds;
      if (p.x < b.minX - SNAP || p.x > b.maxX + SNAP || p.y < b.minY - SNAP || p.y > b.maxY + SNAP) continue;
      const d = distanceToExBoundary(comps[k].ex, p);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    }
    return bestD <= SNAP ? best : -1;
  };

  const spawn = ctx.spawn;
  const spawnComp = spawn ? compOf(spawn) : -1;
  let spawnRegion = null;
  return {
    eps: REACH_EPS,
    comps,
    totalArea: compsArea,
    walkableArea: totalArea(W),
    walkableAt,
    compOf,
    spawn,
    spawnComp,
    /** The walkable part reachable from Spawn (Spawn's component grown back by the erosion). @returns {ExPolygon[]} */
    get spawnRegion() {
      if (spawnRegion === null) spawnRegion = spawnComp >= 0 ? offsetRegions([comps[spawnComp].ex], REACH_EPS) : [];
      return spawnRegion;
    },
    /** Area of one eroded component as a fraction of all components, 0..1. */
    areaFraction: (k) => (compsArea > 0 && k >= 0 ? comps[k].area / compsArea : 0),
    /** The walkable area eroded by r (round joins). */
    erode: (r) => (r === REACH_EPS ? E : offsetRegions(W, -r)),
  };
}

/**
 * Why a point is not on walkable ground.
 * @param {import('./context.js').MapContext} ctx
 * @param {Point} p
 * @returns {{ cause: 'outside_territory'|'in_obstacle'|'in_padding'|'territory_margin', nearestWalkable: { x: number, y: number, distance: number }|null }}
 */
export function classifyUnwalkable(ctx, p) {
  const nearest = ctx.walkable.length > 0 ? ctx.walkableDomain.nearestBoundary(p) : null;
  const nearestWalkable = nearest ? { x: Math.round(nearest.x * 10) / 10, y: Math.round(nearest.y * 10) / 10, distance: Math.round(nearest.distance * 10) / 10 } : null;
  if (ctx.territory && !ctx.territory.contains(p)) return { cause: 'outside_territory', nearestWalkable };
  if (pointInEx(ctx.movementUnion, p) >= 0) return { cause: 'in_obstacle', nearestWalkable };
  const dTerritory = ctx.territory ? ctx.territory.distanceToBoundary(p) : Infinity;
  const dObstacle = ctx.movementUnion.length > 0 ? ctx.movementDomain.nearestBoundary(p)?.distance ?? Infinity : Infinity;
  if (dTerritory < ctx.padding && dObstacle >= ctx.padding) return { cause: 'territory_margin', nearestWalkable };
  return { cause: 'in_padding', nearestWalkable };
}
