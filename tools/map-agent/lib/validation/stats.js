// Per-polygon facts shared by checks and queries (zones, colour zones): the clean fill area (Clipper union, so a
// self-overlapping outline is counted once and a bow tie is not zero), its bounding box, and lazily the part of it
// that is walkable / reachable from Spawn / inside the territory. Memoised on the MapContext.

import { polygonBounds } from '../bridge/editorBridge.js';
import { centroid, totalArea, pathLength } from '../geom/poly.js';
import { booleanRegions, union } from '../geom/clip.js';
import { localEx } from '../geom/region.js';

/** @typedef {import('../geom/poly.js').Point} Point */

/**
 * @typedef {object} PolygonInfo
 * @property {string} key
 * @property {Point[]} points
 * @property {boolean} valid >= 3 finite vertices
 * @property {import('../geom/poly.js').ExPolygon[]} fill
 * @property {number} area area of the filled region
 * @property {{ minX: number, minY: number, maxX: number, maxY: number }|null} bbox
 * @property {number} bboxArea
 * @property {number} fillRatio area / bboxArea (0 when degenerate)
 * @property {Point|null} centroid area-weighted centroid of the outline (what the server's zone centroid is)
 * @property {number} walkableArea area of fill inside the walkable area
 * @property {number} reachableArea area of fill reachable from Spawn
 */

/**
 * @param {import('./context.js').MapContext} ctx
 * @param {string} key unique key per polygon (e.g. `zone:3`)
 * @param {Point[]} points
 * @returns {PolygonInfo}
 */
export function polygonInfo(ctx, key, points) {
  return ctx.memo(`polygonInfo:${key}`, () => {
    const valid = Array.isArray(points) && points.length >= 3 && points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));
    const fill = valid ? union([points]) : [];
    const area = totalArea(fill);
    const bbox = valid ? polygonBounds(points) : null;
    const bboxArea = bbox ? (bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY) : 0;
    let walk, reach;
    return {
      key,
      points,
      valid,
      fill,
      area,
      bbox,
      bboxArea,
      fillRatio: bboxArea > 0 ? area / bboxArea : 0,
      centroid: valid ? centroid(points) : null,
      perimeter: valid ? pathLength(points, true) : 0,
      get walkableArea() {
        if (walk === undefined) walk = area > 0 ? totalArea(booleanRegions('intersect', fill, localEx(ctx.walkableIndex, bbox))) : 0;
        return walk;
      },
      get reachableArea() {
        if (reach === undefined) reach = area > 0 ? totalArea(booleanRegions('intersect', fill, localEx(ctx.spawnRegionIndex, bbox))) : 0;
        return reach;
      },
    };
  });
}

/**
 * Walkable-area and obstacle figures of a compiled map (null when the map did not compile): the ONE definition behind the
 * validation report's stats and `query summary`. "Obstacles" here is what stops walking (ctx.movementUnion). Percentages are of the territory area, rounded to one decimal.
 * @param {import('./context.js').MapContext} ctx
 */
export function mapStats(ctx) {
  if (!ctx.built.ok) return null;
  const walkableArea = totalArea(ctx.walkable);
  const obstacleArea = totalArea(ctx.movementUnion);
  const territoryArea = ctx.territory ? ctx.territory.area : 0;
  const pct = (a) => (territoryArea > 0 ? Math.round((a / territoryArea) * 1000) / 10 : 0);
  const reach = ctx.reach;
  return {
    walkable: {
      exPolygons: ctx.walkable.length,
      area: Math.round(walkableArea),
      components: reach.comps.length,
      pctOfTerritory: pct(walkableArea),
      spawnComponentAreaPct: reach.spawnComp >= 0 ? Math.round(reach.areaFraction(reach.spawnComp) * 1000) / 10 : null,
    },
    obstacles: { unionPolygons: ctx.movementUnion.length, area: Math.round(obstacleArea), coverPct: pct(obstacleArea) },
  };
}

/**
 * The walkable area that counts as "something" for a zone of `area`: 100 u^2, or half of a zone smaller than 200 u^2. A zone below
 * it has (almost) no walkable ground (reach.zone_no_walkable); a tiny zone that is fully walkable is just tiny (zone.min_area).
 * @param {number} area
 */
export const zoneFloor = (area) => Math.min(100, 0.5 * area);

/** PolygonInfo of zone `index`. @param {import('./context.js').MapContext} ctx @param {number} index */
export function zoneInfo(ctx, index) {
  return polygonInfo(ctx, `zone:${index}`, ctx.model.zones[index].points);
}

/** PolygonInfo of ground colour zone / road `index`. @param {import('./context.js').MapContext} ctx @param {number} index */
export function colorZoneInfo(ctx, index) {
  return polygonInfo(ctx, `cz:${index}`, ctx.model.colorZones[index].points);
}
