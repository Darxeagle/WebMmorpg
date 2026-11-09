// query `nearest`: the objects closest to a position.

import { AgentError } from '../kernel/errors.js';
import './codes.js';
import { findShapes } from './lookup.js';
import { relationToShape, round1 } from './geometry.js';

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ x: number, y: number, what?: string, kind?: string, nameLike?: string, limit?: number, maxDistance?: number }} args
 *   `what` (alias `kind`): obstacle | rect | polygon | grid | zone | point | colorzone | road | baked | all (default all but baked)
 */
export function nearest(ctx, { x, y, what, kind, nameLike, limit = 3, maxDistance } = {}) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new AgentError('QRY-001', 'nearest needs finite x and y', { where: { kind: 'param', name: 'x' } });
  const p = { x, y };
  const wanted = what ?? kind ?? 'all';
  let shapes = findShapes(ctx, { kind: wanted, nameLike });
  if (wanted === 'all') shapes = shapes.filter((s) => s.kind !== 'bakedObstacle');
  const results = [];
  for (const s of shapes) {
    const rel = relationToShape(s, p);
    if (!Number.isFinite(rel.distance)) continue;
    if (maxDistance !== undefined && rel.distance > maxDistance) continue;
    results.push({ id: s.id, kind: s.kind, ...(s.name ? { name: s.name } : {}), distance: round1(rel.distance), nearestPoint: { x: round1(rel.nearest.x), y: round1(rel.nearest.y) }, inside: rel.inside });
  }
  results.sort((a, b) => a.distance - b.distance || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) || (a.id < b.id ? -1 : 1));
  return { query: { x, y, what: wanted, ...(nameLike ? { nameLike } : {}), limit, ...(maxDistance !== undefined ? { maxDistance } : {}) }, total: results.length, results: results.slice(0, limit) };
}
