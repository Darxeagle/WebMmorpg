// An INDEPENDENT audit of camps: every rule of camp.place is recomputed from the finished map with the toolkit's own geometry and the validator's
// own queries (never with the placer's code path), so a bug in the placer cannot hide behind itself.

import { expect } from 'vitest';
import { contextFor } from '../../../lib/validation/context.js';
import { findFreePositions, isFree } from '../../../lib/query/free.js';
import { across, radialSignature, silhouetteDistance } from '../../../lib/geom/silhouette.js';
import { centroid, area, polygonProblems, toRegion, exPolygonArea } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { ringGap } from '../../../lib/geom/segment.js';
import { pointInPolygon } from '../../../lib/bridge/editorBridge.js';
import { iterObstacles } from '../../../lib/doc/shapes.js';
import { Territory } from '../../../lib/territory/Territory.js';

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** The silhouette distance of two rings (what camp.place enforces per pair), from the signatures. */
export const silhouetteDistanceOf = (a, b) => silhouetteDistance(radialSignature(a), radialSignature(b));

/** Min distance between a ring and the outline of every obstacle of the model that passes `pick` (default: all obstacles). */
export function obstacleGap(model, ring, pick = () => true) {
  let best = Infinity;
  for (const o of iterObstacles(model)) {
    if (!pick(o)) continue;
    best = Math.min(best, ringGap(ring, o.polygon));
  }
  return best;
}

/**
 * Recomputes every rule of the request for the camps named `names` and asserts it.
 * @param {import('../../../lib/bridge/editorBridge.js').MapModel} model
 * @param {string[]} names
 * @param {{ territory?: Territory, size?: [number, number], spacing?: number, minDistance?: number, maxCover?: number, edgeMargin?: number, room?: {radius:number,count:number,spacing:number}, avoid?: { name: string, pick: (o: any) => boolean, margin: number }[] }} [rules]
 * @returns {{ camps: { name: string, ring: any[], c: {x:number,y:number}, across: number, area: number, cover: number, free: number }[] }}
 */
export function auditCamps(model, names, { territory = Territory.fromSpec('rect:4000x4000'), size = [300, 450], spacing = 600, minDistance = 0.12, maxCover = 0.15, edgeMargin = 150, room = { radius: 40, count: 8, spacing: 90 }, avoid = [] } = {}) {
  const mctx = contextFor(model, territory);
  expect(mctx.built.ok).toBe(true);
  const camps = names.map((name) => {
    const zone = model.zones.find((z) => z.name === name);
    expect(zone, `zone ${name}`).toBeDefined();
    const ring = zone.points;
    expect(polygonProblems(ring), name).toEqual([]);
    const c = centroid(ring);
    const local = mctx.obstacleUnion;
    const cover = booleanRegions('intersect', [toRegion(ring)], local).reduce((n, ex) => n + exPolygonArea(ex), 0) / area(ring);
    const free = findFreePositions(mctx, { within: { polygon: ring }, radius: room.radius, count: room.count, spacing: room.spacing, mustBeReachable: true, cell: 10 }).found;
    return { name, ring, c, across: across(ring), area: area(ring), cover, free, zone };
  });
  for (const camp of camps) {
    expect(camp.across, `${camp.name} across`).toBeGreaterThanOrEqual(size[0]);
    expect(camp.across, `${camp.name} across`).toBeLessThanOrEqual(size[1]);
    expect(camp.area, `${camp.name} area`).toBeGreaterThanOrEqual(40000);
    expect(pointInPolygon(camp.c, camp.ring), `${camp.name} centroid inside`).toBe(true);
    expect(isFree(mctx, { x: Math.round(camp.c.x), y: Math.round(camp.c.y) }, 30).free, `${camp.name} centroid on free ground`).toBe(true);
    expect(camp.cover, `${camp.name} cover`).toBeLessThanOrEqual(maxCover);
    expect(camp.free, `${camp.name} free room`).toBeGreaterThanOrEqual(room.count);
    if (mctx.reach.spawnComp >= 0) expect(mctx.reach.compOf({ x: Math.round(camp.c.x), y: Math.round(camp.c.y) }), `${camp.name} reachable from Spawn`).toBe(mctx.reach.spawnComp);
    expect(Math.min(...camp.ring.map((p) => territory.distanceToBoundary(p))), `${camp.name} edge margin`).toBeGreaterThanOrEqual(edgeMargin - 1);
    for (const item of avoid) expect(obstacleGap(model, camp.ring, item.pick), `${camp.name} clear of ${item.name}`).toBeGreaterThanOrEqual(item.margin - 1);
  }
  for (let i = 0; i < camps.length; i++) {
    for (let j = i + 1; j < camps.length; j++) {
      expect(dist(camps[i].c, camps[j].c), `${camps[i].name} / ${camps[j].name} centre to centre`).toBeGreaterThanOrEqual(spacing);
      expect(silhouetteDistanceOf(camps[i].ring, camps[j].ring), `${camps[i].name} / ${camps[j].name} silhouette`).toBeGreaterThanOrEqual(minDistance);
    }
  }
  return { camps };
}
