// query `measure`: size, shape and (for zones) gameplay figures of one object, by id or exact name.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';
import { signedArea, polygonBounds, gridDimensions, vegetationKind, FOREST_KIND } from '../bridge/editorBridge.js';
import { findShapes } from './lookup.js';
import { polygonInfo } from '../validation/stats.js';
import { dedupeRing, firstCrossing, compactness } from '../geom/poly.js';
import { touchCountsAsCrossing, lookFieldsOf } from '../doc/shapes.js';
import { round1 } from './geometry.js';
import { totalArea, exPolygonArea } from '../geom/poly.js';
import { offsetRegions, booleanRegions } from '../geom/clip.js';
import { localEx } from '../geom/region.js';
import { FOREST_THIN_RADIUS } from '../validation/checks/vegetation.js'; // a forest thinner than 2 x this is a sliver: the radius of the check forest.thin

const LADDER = [0.5, 2, 5, 10, 15, 20, 25, 30, 40, 50, 75, 100, 150, 200];
const SAMPLES = 50;

const round = (v, d = 0) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

/** Width bracket [lo, hi] of a polygon fill: the largest erosion that still leaves something is half the width. */
function widthBracket(fill) {
  let last = 0;
  for (const r of LADDER) {
    if (offsetRegions(fill, -r).length === 0) return [round(2 * last, 1), round(2 * r, 1)];
    last = r;
  }
  return [round(2 * last, 1), null];
}

/**
 * What `measure` adds for a vegetation polygon (a Forest or a Bushes, the `forest` / `bushes` block): how it blocks and whether the game draws it. `widthBracket` is the width bracket of the polygon
 * (the largest erosion that still leaves something is half the width), `widthEstimate` its middle (the lower bound when the polygon is wider than the ladder). For a forest `drawsTrees`: a forest is
 * `drawsTrees` only where an erosion by FOREST_THIN_RADIUS (18) leaves something, so a forest thinner than 36 units is a sliver (validate: forest.thin; the client draws no trees any more, the field name is the old contract). `blocksWalking` / `blocksShots` are the
 * answer to "can I walk / shoot through it": false for a Bushes that carries the flags its op stores.
 * @param {{ kind: string }} row the VEGETATION_KINDS row of the polygon
 * @param {object} raw the obstacle polygon
 * @param {{ fill: import('../geom/poly.js').ExPolygon[], area: number }} info
 */
function vegetationFigures(row, raw, info) {
  const bracket = info.area > 0 ? widthBracket(info.fill) : [0, 0];
  return {
    widthBracket: bracket,
    widthEstimate: bracket[1] === null ? bracket[0] : round((bracket[0] + bracket[1]) / 2, 1),
    // only a forest has a minimum width (bushes: the client draws at least one bush in any area, so there is nothing to say)
    ...(row.kind === FOREST_KIND ? { drawsTrees: info.area > 0 && offsetRegions(info.fill, -FOREST_THIN_RADIUS).length > 0 && raw.invisible !== true } : {}),
    blocksWalking: raw.passable !== true,
    blocksShots: raw.shootThrough !== true,
    drawn: raw.invisible !== true,
  };
}

function boxOf(b) {
  return { minX: round(b.minX, 1), minY: round(b.minY, 1), maxX: round(b.maxX, 1), maxY: round(b.maxY, 1), width: round(b.maxX - b.minX, 1), height: round(b.maxY - b.minY, 1) };
}

function measureOne(ctx, shape) {
  const base = { id: shape.id, kind: shape.kind, ...(shape.name ? { name: shape.name } : {}), index: shape.orderIndex, layer: shape.layer };
  if (shape.kind === 'point') {
    const p = shape.point;
    const out = { ...base, x: p.x, y: p.y, pointKind: shape.raw.kind ?? '' };
    if (ctx.built.ok) {
      out.walkable = ctx.reach.walkableAt(p);
      out.reachableFromSpawn = ctx.reach.spawnComp >= 0 ? ctx.reach.compOf(p) === ctx.reach.spawnComp : null;
      const n = !out.walkable && ctx.walkable.length > 0 ? ctx.walkableDomain.nearestBoundary(p) : null;
      out.nearestWalkable = n ? { x: round1(n.x), y: round1(n.y), distance: round1(n.distance) } : null;
    }
    out.inTerritory = ctx.territory ? ctx.territory.contains(p) : null;
    return out;
  }
  const poly = shape.polygon;
  if (!Array.isArray(poly) || poly.length < 3) return { ...base, vertexCount: Array.isArray(poly) ? poly.length : 0, note: 'fewer than 3 vertices' };
  const b = polygonBounds(poly);
  const sa = signedArea(poly);
  const out = { ...base, bbox: boxOf(b), vertexCount: poly.length, winding: sa >= 0 ? 'cw' : 'ccw' };
  const info = polygonInfo(ctx, `measure:${shape.kind}:${shape.layer}:${shape.orderIndex}`, poly);
  out.area = round(shape.kind === 'bakedObstacle' ? exPolygonArea({ points: poly, holes: shape.holes ?? [] }) : info.area);
  out.perimeter = round(info.perimeter, 1);
  out.centroid = info.centroid ? { x: round(info.centroid.x, 1), y: round(info.centroid.y, 1) } : null;
  out.compactness = round(compactness(info.area, info.perimeter), 3);
  out.simple = firstCrossing(dedupeRing(poly), { touching: touchCountsAsCrossing(shape.kind) }) === null;
  if (shape.kind === 'rect' || shape.kind === 'grid') {
    const r = shape.raw;
    out.center = { x: r.centerX, y: r.centerY };
    out.size = { width: r.width, height: r.height };
    out.rotationDeg = r.rotationDeg;
    if (shape.kind === 'grid') {
      const { cols, rows } = gridDimensions(r);
      out.grid = { cols, rows, cellSize: r.cellSize, wallCells: (r.walls ?? []).filter(Boolean).length };
    }
  }
  if ((shape.kind === 'rect' || shape.kind === 'polygon' || shape.kind === 'grid') && typeof shape.raw.kind === 'string' && shape.raw.kind !== '') out.obstacleKind = shape.raw.kind;
  if (shape.kind === 'rect' || shape.kind === 'polygon' || shape.kind === 'grid') Object.assign(out, lookFieldsOf(shape.raw)); // heightCm / depthCm as stored, drawnOnly (the parchment look)
  const vegetation = shape.kind === 'polygon' ? vegetationKind(shape.raw) : null;
  if (vegetation) out[vegetation.word] = vegetationFigures(vegetation, shape.raw, info); // `forest` or `bushes`
  if (shape.kind === 'zone' || shape.kind === 'colorZone' || shape.kind === 'road') {
    if (shape.kind === 'zone') out.zoneKind = shape.raw.kind ?? '';
    if (shape.color) out.color = shape.color;
    if (info.area > 0) {
      out.fillRatio = round(info.fillRatio, 4);
      out.fallbackProbability = round(Math.pow(1 - Math.min(1, info.fillRatio), SAMPLES), 4);
      out.minWidthBracket = widthBracket(info.fill);
      if (ctx.territory) out.outsideTerritoryFraction = round(Math.max(0, 1 - ctx.coverageByShape.get(shape).insideArea / info.area), 4);
      if (ctx.built.ok) {
        out.walkableArea = round(info.walkableArea);
        out.walkableFraction = round(info.walkableArea / info.area, 4);
        out.reachableFraction = ctx.reach.spawnComp >= 0 && info.walkableArea > 0 ? round(info.reachableArea / info.walkableArea, 4) : null;
        out.obstacleCoverFraction = round(totalArea(booleanRegions('intersect', info.fill, localEx(ctx.movementIndex, info.bbox))) / info.area, 4);
      }
    }
  }
  return out;
}

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ id?: string, name?: string }} args one of them is required; a name may match several objects
 * @returns {{ matches: number, objects: object[] }}
 */
export function measure(ctx, { id, name } = {}) {
  if (id === undefined && name === undefined) throw new AgentError('QRY-001', 'measure needs --id or --name', { where: { kind: 'param', name: 'id' }, hint: 'list names with: query <map> names' });
  const shapes = findShapes(ctx, { id, name });
  if (shapes.length === 0) throw new AgentError('QRY-002', `no object with ${id !== undefined ? `id ${asciiSafe(JSON.stringify(id))}` : `name ${asciiSafe(JSON.stringify(name))}`}`, { where: { kind: 'param', name: id !== undefined ? 'id' : 'name' }, hint: 'list names with: query <map> names' });
  return { matches: shapes.length, objects: shapes.map((s) => measureOne(ctx, s)) };
}
