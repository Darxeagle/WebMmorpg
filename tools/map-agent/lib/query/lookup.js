// Finding objects by id / exact name / kind, and turning a "where" description into a region. Shared by every query
// function and by the validation checks that need the same notions (library: nothing here prints anything).

import { AgentError } from '../kernel/errors.js';
import { asciiSafe } from '../kernel/diagnostics.js';
import { toRegion, ellipsePolygon } from '../geom/poly.js';
import { union } from '../geom/clip.js';
import { VEGETATION_KINDS, vegetationKind } from '../bridge/editorBridge.js';
import './codes.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

/** Shape kinds accepted by --kind in `list` / `nearest`. */
export const KIND_ALIASES = Object.freeze({
  rect: ['rect'],
  polygon: ['polygon'],
  grid: ['grid'],
  obstacle: ['rect', 'polygon', 'grid'],
  ...Object.fromEntries(Object.values(VEGETATION_KINDS).map((row) => [row.word, ['polygon']])), // forest, bushes: the obstacle polygons with the exact label of the kind (see LABEL_FILTERS)
  zone: ['zone'],
  point: ['point'],
  decor: ['decor'],
  colorzone: ['colorZone', 'road'],
  road: ['road'],
  baked: ['bakedObstacle'],
  all: ['rect', 'polygon', 'grid', 'zone', 'point', 'decor', 'colorZone', 'road', 'bakedObstacle'],
});

/** Aliases that also read the label of the obstacle: a forest is an obstacle polygon whose kind is exactly "Forest", a thicket one whose kind is exactly "Bushes". */
const LABEL_FILTERS = Object.freeze(Object.fromEntries(Object.values(VEGETATION_KINDS).map((row) => [row.word, (shape) => vegetationKind(shape.raw) === row])));

/**
 * Shapes of the context matching an id and/or an exact name and/or a kind alias.
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ id?: string, name?: string, kind?: string, nameLike?: string }} filter
 * @returns {import('../doc/shapes.js').Shape[]}
 */
export function findShapes(ctx, { id, name, kind, nameLike } = {}) {
  const kinds = kind ? KIND_ALIASES[String(kind).toLowerCase()] : null;
  if (kind && !kinds) {
    throw new AgentError('QRY-001', `unknown kind ${asciiSafe(JSON.stringify(kind))}`, { where: { kind: 'param', name: 'kind' }, hint: `use one of: ${Object.keys(KIND_ALIASES).join(', ')}` });
  }
  const byLabel = kind ? LABEL_FILTERS[String(kind).toLowerCase()] : undefined;
  const like = nameLike ? String(nameLike).toLowerCase() : null;
  return ctx.shapes.filter((s) => {
    if (id !== undefined && s.id !== id) return false;
    if (name !== undefined && s.name !== name) return false;
    if (kinds && !kinds.includes(s.kind)) return false;
    if (byLabel && !byLabel(s)) return false;
    if (like && !s.name.toLowerCase().includes(like)) return false;
    return true;
  });
}

/**
 * The zone a query points at: by exact name (first match wins, like the server), by id, or by a `{ zone }` object.
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {string | { id?: string, name?: string }} ref
 * @returns {{ zone: object, index: number }}
 * @throws {AgentError} QRY-002
 */
export function findZone(ctx, ref) {
  const byId = typeof ref === 'object' && ref !== null && ref.id !== undefined;
  const key = typeof ref === 'string' ? ref : byId ? ref.id : ref?.name;
  const index = ctx.model.zones.findIndex((z) => (byId ? z.id === key : z.name === key));
  if (index < 0) throw new AgentError('QRY-002', `no zone ${byId ? 'with id' : 'named'} ${asciiSafe(JSON.stringify(key))}`, { where: { kind: 'zone', ...(byId ? { id: key } : { name: key }) }, hint: 'list the zones with: query <map> names' });
  return { zone: ctx.model.zones[index], index };
}

/**
 * @typedef {{ zone: string | { id?: string, name?: string } } | { polygon: Point[] } | { bbox: [number, number, number, number] } | { circle: { x: number, y: number, r: number } }} Within
 */

/**
 * A `within` description as a region (ExPolygons) plus a short label.
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {Within|undefined} within undefined = the whole walkable area
 * @returns {{ region: ExPolygon[], label: string }}
 */
export function resolveWithin(ctx, within) {
  if (within === undefined || within === null) return { region: ctx.walkable, label: 'walkable area' };
  if (within.zone !== undefined) {
    const { zone, index } = findZone(ctx, within.zone);
    const region = union([zone.points]);
    if (region.length === 0) throw new AgentError('QRY-001', `zone ${asciiSafe(JSON.stringify(zone.name))} has no area`, { where: { kind: 'zone', id: zone.id, name: zone.name, index } });
    return { region, label: `zone "${zone.name}"` };
  }
  if (Array.isArray(within.polygon)) {
    if (within.polygon.length < 3) throw new AgentError('QRY-001', 'a polygon region needs at least 3 points', { where: { kind: 'param', name: 'polygon' } });
    return { region: union([within.polygon]), label: 'polygon' };
  }
  if (Array.isArray(within.bbox) && within.bbox.length === 4) {
    const [x0, y0, x1, y1] = within.bbox;
    if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) throw new AgentError('QRY-001', 'bbox must be minX,minY,maxX,maxY with maxX > minX and maxY > minY', { where: { kind: 'param', name: 'bbox' } });
    return { region: [toRegion([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }])], label: 'bbox' };
  }
  if (within.circle) {
    const { x, y, r } = within.circle;
    if (![x, y, r].every(Number.isFinite) || r <= 0) throw new AgentError('QRY-001', 'a circle region needs finite x, y and r > 0', { where: { kind: 'param', name: 'circle' } });
    const n = Math.max(16, Math.min(96, Math.ceil(r / 4)));
    return { region: union([ellipsePolygon({ cx: x, cy: y, rx: r, ry: r, n })]), label: 'circle' };
  }
  throw new AgentError('QRY-001', 'within must be one of { zone }, { polygon }, { bbox }, { circle }', { where: { kind: 'param', name: 'within' } });
}
