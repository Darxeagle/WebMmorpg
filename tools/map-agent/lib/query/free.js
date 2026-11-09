// Free-position search: "where can N things of radius r stand inside this region, not overlapping each other, on ground
// that is really walkable (and reachable from Spawn)". The later composites round (camp placer, scatter) reuses
// findFreePositions / largestEmptyCircle / isFree.
//
// Method: rasterise the walkable (or Spawn-reachable) area over the region plus a margin, exact distance transform
// for the clearance to the walkable boundary, candidates = cells inside the region with clearance >= radius, greedy
// by clearance (largest first) with a minimum spacing. Every returned position is then VERIFIED exactly (integer
// coordinates, exact distance to the walkable boundary, inside the region, spacing, avoid circles), so the raster is
// only a candidate generator: results never violate the request, they can only be a little fewer than the optimum.
//
// "Clearance" is measured from the walkable boundary, which already keeps navMeshPadding away from every obstacle:
// radius 0 means "any walkable ground", radius r means "r units of free walkable ground around the position".

import { AgentError } from '../kernel/errors.js';
import './codes.js';
import { rasterizeEx, clearanceField, cellCentre, makeGrid } from '../geom/raster.js';
import { resolveWithin } from './lookup.js';
import { boundsOfRegions } from '../geom/poly.js';
import { pointInEx, interiorPoint } from '../geom/region.js';
import { polygonBounds } from '../bridge/editorBridge.js';

/** @typedef {import('../geom/poly.js').Point} Point */

export const DEFAULT_FREE_CELL = 10;
const MAX_CELLS = 3_000_000;

function needWalkable(ctx) {
  if (!ctx.built.ok) {
    throw new AgentError('QRY-003', `the map cannot be compiled (${ctx.built.error?.message ?? 'unknown reason'}), so there is no walkable area to search`, { where: { kind: 'map' } });
  }
}

/** Exact distance from `p` to the walkable boundary (0 outside / on it) and whether it is inside. */
function exactClearance(ctx, p) {
  if (!ctx.isWalkable(p)) return { inside: false, clearance: 0 };
  const b = ctx.walkableDomain.nearestBoundary(p);
  return { inside: true, clearance: b ? b.distance : Infinity };
}

/**
 * Builds the raster + clearance field over `region`'s bounding box.
 * @returns {{ raster: import('../geom/raster.js').Raster, clearance: Float32Array, regionMask: Uint8Array, cell: number, bounds: object, coarsened: boolean }}
 */
function prepare(ctx, region, { cell, mustBeReachable, margin }) {
  const b = boundsOfRegions(region);
  if (!b) throw new AgentError('QRY-001', 'the region is empty', { where: { kind: 'param', name: 'within' } });
  const wanted = Math.max(1, cell);
  const grid = makeGrid(b, { cell: wanted, margin, maxCells: MAX_CELLS });
  const area = mustBeReachable && ctx.reach.spawnComp >= 0 ? ctx.reach.spawnRegion : ctx.walkable;
  const raster = rasterizeEx(area, grid);
  const clearance = clearanceField(raster);
  const regionMask = rasterizeEx(region, grid).mask;
  return { raster, clearance, regionMask, cell: grid.cell, bounds: b, coarsened: grid.cell > wanted };
}

/**
 * Up to `count` non-overlapping free positions inside `within`.
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ within?: import('./lookup.js').Within, radius?: number, count?: number, spacing?: number, avoid?: Array<{x:number,y:number,r:number}>, mustBeReachable?: boolean, cell?: number }} [opts]
 *   radius: clearance needed around each position (default 20). count: how many (default 1). spacing: minimum distance
 *   between two positions (default 2 * radius, at least 1). avoid: circles {x,y,r} no position may be closer than r
 *   to (centre distance). mustBeReachable (default true): only ground Spawn can reach.
 * @returns {{ positions: Array<{x:number,y:number,clearance:number}>, requested: number, found: number, exhausted: boolean, region: string, radius: number, spacing: number, cell: number, coarsened: boolean, algorithm: string }}
 */
export function findFreePositions(ctx, { within, radius = 20, count = 1, spacing, avoid = [], mustBeReachable = true, cell = DEFAULT_FREE_CELL } = {}) {
  needWalkable(ctx);
  if (!(radius >= 0) || !Number.isFinite(radius)) throw new AgentError('QRY-001', 'radius must be a number >= 0', { where: { kind: 'param', name: 'r' } });
  if (!Number.isInteger(count) || count < 1) throw new AgentError('QRY-001', 'count must be an integer >= 1', { where: { kind: 'param', name: 'count' } });
  const minSpacing = Math.max(1, spacing ?? 2 * radius);
  const { region, label } = resolveWithin(ctx, within);
  // the window reaches `radius` + 2 cells past the region, so every clearance decision up to `radius` is exact
  const { raster, clearance, regionMask, cell: usedCell, coarsened } = prepare(ctx, region, { cell, mustBeReachable, margin: radius + 2 * Math.max(1, cell) });
  const regionBounds = region.map((ex) => polygonBounds(ex.points));
  const reachRegion = mustBeReachable && ctx.reach.spawnComp >= 0 ? ctx.reach.spawnRegion : null;

  // Candidates are ranked by clearance, but only up to a cap (3 x radius): beyond that more room does not make a spot
  // better and the window edge cannot tell the difference anyway. Ties go to the spot nearest the region's interior
  // point, so positions fill the region from the middle outwards in a compact, deterministic pattern.
  const cap = Math.max(radius * 3, radius + 4 * usedCell);
  const anchor = interiorPoint(region) ?? { x: 0, y: 0 };
  const candidates = [];
  for (let row = 0; row < raster.rows; row++) {
    for (let col = 0; col < raster.cols; col++) {
      const i = row * raster.cols + col;
      if (!raster.mask[i] || !regionMask[i] || clearance[i] < radius) continue;
      const centre = cellCentre(raster, col, row);
      candidates.push({ i, row, col, c: Math.min(clearance[i], cap), d: Math.hypot(centre.x - anchor.x, centre.y - anchor.y) });
    }
  }
  candidates.sort((a, b) => b.c - a.c || a.d - b.d || a.row - b.row || a.col - b.col);

  const positions = [];
  const avoidAll = avoid.filter((a) => a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.r));
  for (const cand of candidates) {
    if (positions.length >= count) break;
    const centre = cellCentre(raster, cand.col, cand.row);
    const p = { x: Math.round(centre.x), y: Math.round(centre.y) };
    if (pointInEx(region, p, 0, regionBounds) < 0) continue;
    if (positions.some((q2) => Math.hypot(q2.x - p.x, q2.y - p.y) < minSpacing)) continue;
    if (avoidAll.some((a) => Math.hypot(a.x - p.x, a.y - p.y) < a.r)) continue;
    const exact = exactClearance(ctx, p);
    if (!exact.inside || exact.clearance < radius) continue;
    if (reachRegion && ctx.reach.compOf(p) !== ctx.reach.spawnComp) continue;
    positions.push({ x: p.x, y: p.y, clearance: Math.round(Math.min(exact.clearance, 1e6) * 10) / 10 });
  }
  return { positions, requested: count, found: positions.length, exhausted: positions.length < count, region: label, radius, spacing: minSpacing, cell: usedCell, coarsened, algorithm: 'edt-greedy' };
}

/**
 * The largest empty circle of walkable ground inside `within` (default: the whole walkable area).
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ within?: import('./lookup.js').Within, mustBeReachable?: boolean, cell?: number }} [opts]
 * @returns {{ center: Point, radius: number, accuracy: number, cell: number, region: string, limitedBy: 'obstacle'|'territory-edge'|'region' } | null} null when the region has no walkable ground
 */
export function largestEmptyCircle(ctx, { within, mustBeReachable = false, cell } = {}) {
  needWalkable(ctx);
  const { region, label } = resolveWithin(ctx, within);
  const b = boundsOfRegions(region);
  const span = b ? Math.max(b.maxX - b.minX, b.maxY - b.minY) : 0;
  const useCell = cell ?? Math.max(DEFAULT_FREE_CELL, Math.ceil(span / 600));
  // a circle centred in the region may reach out of it: look half the region's span beyond it (the whole walkable area
  // needs no margin: its own edge limits every circle)
  const lookBeyond = within === undefined || within === null ? 0 : span / 2;
  const { raster, clearance, regionMask, cell: usedCell } = prepare(ctx, region, { cell: useCell, mustBeReachable, margin: lookBeyond + 2 * useCell });
  let best = -1, bestAt = null;
  for (let row = 0; row < raster.rows; row++) {
    for (let col = 0; col < raster.cols; col++) {
      const i = row * raster.cols + col;
      if (!raster.mask[i] || !regionMask[i]) continue;
      if (clearance[i] > best) {
        best = clearance[i];
        bestAt = { col, row };
      }
    }
  }
  if (!bestAt) return null;
  const centre = cellCentre(raster, bestAt.col, bestAt.row);
  const p = { x: Math.round(centre.x), y: Math.round(centre.y) };
  const exact = exactClearance(ctx, p);
  let limitedBy = 'obstacle';
  if (ctx.territory && ctx.territory.distanceToBoundary(p) <= exact.clearance + ctx.padding + 1) limitedBy = 'territory-edge';
  return { center: p, radius: Math.round(Math.min(exact.clearance, 1e6) * 10) / 10, accuracy: usedCell / 2, cell: usedCell, region: label, limitedBy };
}

/**
 * Is a circle of radius `r` around `p` free walkable ground?
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {Point} p
 * @param {number} [r]
 * @returns {{ free: boolean, clearance: number, walkable: boolean }}
 */
export function isFree(ctx, p, r = 0) {
  needWalkable(ctx);
  const e = exactClearance(ctx, p);
  return { free: e.inside && e.clearance >= r, clearance: Math.round(Math.min(e.clearance, 1e6) * 10) / 10, walkable: e.inside };
}
