// query `at`: everything the map knows about one world position.

import { AgentError } from '../kernel/errors.js';
import './codes.js';
import { pointInPolygon, groundPaintOrder, isGroundHeight, isGroundOrder } from '../bridge/editorBridge.js';
import { relationToShape, round1 } from './geometry.js';
import { pointInEx, nearestOnEx } from '../geom/region.js';
import { obstacleFlagsOf, decorFieldsOf, lookFieldsOf } from '../doc/shapes.js';

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ x: number, y: number, radius?: number }} args
 */
export function at(ctx, { x, y, radius = 20 }) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new AgentError('QRY-001', 'at needs finite x and y', { where: { kind: 'param', name: 'x' } });
  const p = { x, y };
  const out = { point: p, radius };
  out.inTerritory = ctx.territory ? ctx.territory.contains(p) : null;
  // the raw territory edge (the padding is NOT subtracted: distToWalkableBoundary below is the one that includes padding and obstacles)
  const edge = ctx.territory ? nearestOnEx(ctx.territoryEx, p) : null;
  out.distToTerritoryEdge = edge ? round1(edge.distance) : null;
  out.nearestTerritoryEdge = edge ? { x: round1(edge.x), y: round1(edge.y) } : null;

  // obstacles: the raw shapes (rect / polygon / grid wall cell) that contain the position
  const obstacles = [];
  const seen = new Set();
  for (const ob of ctx.obstaclePolygons) {
    if (!pointInPolygon(p, ob.polygon)) continue;
    const key = `${ob.kind}:${ob.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    obstacles.push({ id: ob.id, kind: ob.kind, ...(ob.name ? { name: ob.name } : {}), ...(ob.cell ? { cell: [ob.cell.row, ob.cell.col] } : {}), ...obstacleFlagsOf(ob.raw), ...lookFieldsOf(ob.raw) });
  }
  out.obstacles = obstacles;

  // decor: the props whose footprint contains the position (standing on one), then the ones within `radius` of it by their foot point, nearest first
  const decorHere = [];
  const decorNear = [];
  for (const s of ctx.shapes) {
    if (s.kind !== 'decor') continue;
    const d = relationToShape(s, p).distance;
    const entry = { id: s.id, ...(s.name ? { name: s.name } : {}), ...decorFieldsOf(s.raw), ...(s.effective ? { stopsWalking: !s.effective.passable, stopsShots: !s.effective.shootThrough } : {}), x: s.raw.x, y: s.raw.y, distance: round1(d) };
    if (s.footprint && pointInPolygon(p, s.footprint)) decorHere.push(entry);
    else if (d <= radius) decorNear.push(entry);
  }
  if (ctx.model.decor.length > 0) {
    out.decor = decorHere;
    out.decorNear = decorNear.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : 1));
  }

  if (ctx.built.ok) {
    const reach = ctx.reach;
    const walkable = ctx.isWalkable(p);
    out.walkable = walkable;
    const k = walkable || reach.walkableAt(p) ? reach.compOf(p) : -1;
    out.component = k >= 0 ? k : null;
    out.reachableFromSpawn = reach.spawnComp >= 0 ? k === reach.spawnComp : null;
    const inObstacle = pointInEx(ctx.movementUnion, p) >= 0;
    out.inObstacle = inObstacle;
    out.inPadding = !walkable && !inObstacle && out.inTerritory === true;
    const dObst = ctx.movementUnion.length > 0 ? ctx.movementDomain.nearestBoundary(p) : null;
    out.distToNearestObstacle = dObst ? round1(dObst.distance) : null;
    const dWalk = ctx.walkable.length > 0 ? ctx.walkableDomain.nearestBoundary(p) : null;
    out.distToWalkableBoundary = dWalk ? round1(dWalk.distance) : null;
    out.nearestWalkable = !walkable && dWalk ? { x: round1(dWalk.x), y: round1(dWalk.y), distance: round1(dWalk.distance) } : null;
  } else {
    Object.assign(out, { walkable: null, component: null, reachableFromSpawn: null, inObstacle: null, inPadding: null, distToNearestObstacle: null, distToWalkableBoundary: null, nearestWalkable: null });
  }

  out.zones = ctx.model.zones.filter((z) => z.points.length >= 3 && pointInPolygon(p, z.points)).map((z) => ({ id: z.id, name: z.name, kind: z.kind ?? '' }));

  // top colour zone = the last one in paint order (height, then order, then array position) that contains the position; height / order are reported when non-zero
  const hits = [];
  ctx.model.colorZones.forEach((z, index) => {
    if (z.points.length >= 3 && pointInPolygon(p, z.points)) hits.push({ z, index });
  });
  if (hits.length > 0) {
    const { z, index } = groundPaintOrder(hits, (h) => h.z)[hits.length - 1];
    out.colorZoneTop = { id: z.id, index, kind: z.road ? 'road' : 'colorZone', ...(z.name ? { name: z.name } : {}), color: z.color ?? null, ...(isGroundHeight(z.height) && z.height !== 0 ? { height: z.height } : {}), ...(isGroundOrder(z.order) && z.order !== 0 ? { order: z.order } : {}), stackDepth: hits.length };
  } else out.colorZoneTop = null;

  out.points = ctx.shapes
    .filter((s) => s.kind === 'point')
    .map((s) => ({ s, d: relationToShape(s, p).distance }))
    .filter(({ d }) => d <= radius)
    .sort((a, b) => a.d - b.d || (a.s.name < b.s.name ? -1 : 1))
    .map(({ s, d }) => ({ id: s.id, name: s.name, kind: s.raw.kind ?? '', distance: round1(d) }));
  return out;
}
