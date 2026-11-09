// query `list`, `names` and `summary`: what is in the map.

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import './codes.js';
import { shapeBounds, countShapes, obstacleFlagsOf, decorFieldsOf, lookFieldsOf } from '../doc/shapes.js';
import { polygonInfo, mapStats } from '../validation/stats.js';
import { findShapes } from './lookup.js';
import { boundsOfRegions, totalArea } from '../geom/poly.js';
import { VEGETATION_KINDS, compileVegetationKind, polygonsOfKind, unionPolygons } from '../bridge/editorBridge.js';

const round = (v, d = 0) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

const boxOut = (b) => ({ minX: round(b.minX), minY: round(b.minY), maxX: round(b.maxX), maxY: round(b.maxY) });

/** Parses "minX,minY,maxX,maxY" (or an array) into a box; throws QRY-001. */
export function parseBbox(value) {
  const parts = Array.isArray(value) ? value : String(value).split(',').map((s) => Number(s.trim()));
  if (parts.length !== 4 || !parts.every(Number.isFinite) || parts[2] <= parts[0] || parts[3] <= parts[1]) {
    throw new AgentError('QRY-001', `bbox must be "minX,minY,maxX,maxY" with max > min, got ${asciiSafe(JSON.stringify(value))}`, { where: { kind: 'param', name: 'bbox' }, hint: 'two corners, a negative number needs the = form: --bbox=-100,-100,100,100; for x,y,w,h (corner + size, like preview --crop) use --rect=x,y,w,h' });
  }
  return { minX: parts[0], minY: parts[1], maxX: parts[2], maxY: parts[3] };
}

const countBy = (items, f) => Object.fromEntries(Object.entries(items.reduce((m, it) => ((m[f(it)] = (m[f(it)] ?? 0) + 1), m), {})).sort(([a], [b]) => (a < b ? -1 : 1)));

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ kind?: string, nameLike?: string, bbox?: string|number[], limit?: number, offset?: number }} [args]
 */
export function list(ctx, { kind = 'all', nameLike, bbox, limit = 200, offset = 0 } = {}) {
  const box = bbox !== undefined ? parseBbox(bbox) : null;
  const all = findShapes(ctx, { kind, nameLike });
  const items = [];
  for (const s of all) {
    let b = null;
    try {
      b = s.polygon && s.polygon.length >= 3 ? shapeBounds(s) : s.point ? shapeBounds(s) : null;
    } catch {
      b = null;
    }
    if (box && (!b || b.maxX < box.minX || b.minX > box.maxX || b.maxY < box.minY || b.minY > box.maxY)) continue;
    const item = { id: s.id, kind: s.kind, ...(s.name ? { name: s.name } : {}) };
    if (s.kind === 'zone' || s.kind === 'point') item.subkind = s.raw.kind ?? '';
    if ((s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'grid') && typeof s.raw.kind === 'string' && s.raw.kind !== '') item.subkind = s.raw.kind; // the free-text label of an obstacle ("Forest" and "Bushes" are the ones that mean something)
    if (s.color) item.color = s.color;
    if (b) item.bbox = boxOut(b);
    if (s.kind === 'rect' || s.kind === 'grid') item.area = round(Math.abs(s.raw.width * s.raw.height));
    if (s.kind === 'rect' || s.kind === 'polygon' || s.kind === 'grid') Object.assign(item, obstacleFlagsOf(s.raw), lookFieldsOf(s.raw)); // invisible / passable / shootThrough, when true; heightCm / depthCm as stored and drawnOnly (the parchment look)
    if (s.kind === 'decor') Object.assign(item, decorFieldsOf(s.raw)); // type, and the scale / flip / explicit flags when the instance has them
    items.push(item);
  }
  const zones = ctx.model.zones, points = ctx.model.points;
  const dupe = (list2) => {
    const n = new Map();
    for (const x of list2) if (typeof x.name === 'string' && x.name !== '') n.set(x.name, (n.get(x.name) ?? 0) + 1);
    return [...n.entries()].filter(([, c]) => c > 1).map(([name]) => name).sort();
  };
  const obstacles = [...ctx.model.obstacleRects, ...ctx.model.obstaclePolygons, ...ctx.model.grids];
  const { bakedObstacles, groups, ...counted } = countShapes(ctx.model);
  return {
    total: items.length,
    counts: { ...counted, baked: bakedObstacles },
    facets: { zoneKinds: countBy(zones, (z) => z.kind ?? ''), pointKinds: countBy(points, (p) => p.kind ?? ''), ...(obstacles.some((o) => typeof o.kind === 'string' && o.kind !== '') ? { obstacleKinds: countBy(obstacles, (o) => o.kind ?? '') } : {}), ...(ctx.model.decor.length > 0 ? { decorTypes: countBy(ctx.model.decor, (d) => d.type ?? '') } : {}), duplicateNames: { zones: dupe(zones), points: dupe(points) } },
    offset,
    limit,
    items: items.slice(offset, offset + limit),
  };
}

/**
 * Every zone and point name exactly as written, with kind and position (zones: centroid): what to report back as the
 * contract names (Google Sheet rows, tests).
 * @param {import('../validation/context.js').MapContext} ctx
 */
export function names(ctx) {
  const zones = ctx.model.zones.map((z, index) => {
    const info = polygonInfo(ctx, `zone:${index}`, z.points);
    return { name: z.name, kind: z.kind ?? '', x: info.centroid ? round(info.centroid.x) : null, y: info.centroid ? round(info.centroid.y) : null, area: round(info.area), id: z.id, index };
  });
  const points = ctx.model.points.map((p, index) => ({ name: p.name, kind: p.kind ?? '', x: p.x, y: p.y, id: p.id, index }));
  const by = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.index - b.index);
  const dupes = (items) => {
    const n = new Map();
    for (const x of items) n.set(x.name, (n.get(x.name) ?? 0) + 1);
    return [...n.entries()].filter(([name, c]) => c > 1 && name !== '').map(([name]) => name).sort();
  };
  return { counts: { zones: zones.length, points: points.length }, zones: zones.sort(by), points: points.sort(by), duplicates: { zones: dupes(zones), points: dupes(points) } };
}

/**
 * The vegetation of the map, one block per kind (the rows of the editor core table VEGETATION_KINDS), each in two numbers and a few more: `count` polygons with the exact label of the
 * kind ("Forest", "Bushes"), `area` of their union in square units (overlaps counted once), `massifs` the merged pieces the client file lists under the key of the kind (visible ones,
 * holes filled; what the game lays the plants out on), `invisible` how many are not drawn. A block only for a kind that has a polygon: `{}` for a map without vegetation
 * (the summary then has neither a `forests` nor a `bushes` key).
 * @param {import('../validation/context.js').MapContext} ctx
 * @returns {Record<string, { count: number, area: number, massifs: number, invisible?: number }>} keyed by the client file key (`forests`, `bushes`)
 */
export function vegetationFigures(ctx) {
  const out = {};
  for (const row of Object.values(VEGETATION_KINDS)) {
    const polygons = polygonsOfKind(ctx.model, row);
    if (polygons.length === 0) continue;
    const invisible = polygons.filter((p) => p.invisible === true).length;
    out[row.key] = { count: polygons.length, area: round(totalArea(unionPolygons(polygons.map((p) => p.points)))), massifs: compileVegetationKind(ctx.model, row.kind).length, ...(invisible > 0 ? { invisible } : {}) };
  }
  return out;
}

/**
 * Map overview: counts, kinds, extents, obstacle cover, walkable figures, Spawn.
 * @param {import('../validation/context.js').MapContext} ctx
 */
export function summary(ctx) {
  const m = ctx.model;
  const shapes = ctx.shapes.filter((s) => s.layer !== 'baked');
  let content = null;
  for (const s of shapes) {
    let b = null;
    try {
      b = shapeBounds(s);
    } catch {
      b = null;
    }
    if (!b || ![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
    content = content ? { minX: Math.min(content.minX, b.minX), minY: Math.min(content.minY, b.minY), maxX: Math.max(content.maxX, b.maxX), maxY: Math.max(content.maxY, b.maxY) } : { ...b };
  }
  const out = {
    mapId: m.mapId,
    name: m.name,
    padding: m.navMeshPadding,
    territory: ctx.territory ? ctx.territory.describe() : null,
    counts: (({ rects, polygons, grids, ...rest }) => ({ rects, polygons, grids, gridWallCells: m.grids.reduce((n, g) => n + (g.walls ?? []).filter(Boolean).length, 0), ...rest }))(countShapes(m)),
    kinds: { zones: countBy(m.zones, (z) => z.kind ?? ''), points: countBy(m.points, (p) => p.kind ?? ''), ...(m.decor.length > 0 ? { decor: countBy(m.decor, (d) => d.type ?? '') } : {}) },
    extent: { authoredContentBbox: content ? boxOut(content) : null, walkableBbox: null },
  };
  if (ctx.built.ok) {
    const wb = boundsOfRegions(ctx.walkable);
    out.extent.walkableBbox = wb ? boxOut(wb) : null;
    Object.assign(out, mapStats(ctx)); // walkable + obstacles: the same figures as the validation report
  } else {
    out.compile = { ok: false, reason: String(ctx.built.error?.message ?? ctx.built.error) };
  }
  Object.assign(out, vegetationFigures(ctx)); // forests, bushes: a block only for a kind the map has
  const s = ctx.spawn;
  out.spawn = s ? { x: s.x, y: s.y, walkable: ctx.built.ok ? ctx.reach.walkableAt(s) : null } : null;
  return out;
}
