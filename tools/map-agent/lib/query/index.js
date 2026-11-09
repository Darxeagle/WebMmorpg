// Library surface of the query track. Every function takes a MapContext (validation/context.js: one cached bake of the
// map + territory) and plain arguments, returns plain JSON in world units (Y down), deterministic ordering, and throws
// AgentError QRY-NNN for bad input. The later composites round reuses findFreePositions / largestEmptyCircle /
// isFree / lineOfSight / path.
//
//   import { createMapQuery } from '../query/index.js';
//   const q = createMapQuery(contextFor(model, territory));
//   q.findFreePositions({ within: { zone: 'Camp A' }, radius: 40, count: 6 });

import { contextFor } from '../validation/context.js';
import { travelFieldOfContext, fieldSummary } from '../validation/field.js';
import { at } from './at.js';
import { nearest } from './nearest.js';
import { measure } from './measure.js';
import { list, names, summary, parseBbox } from './inventory.js';
import { lineOfSight, path } from './route.js';
import { findFreePositions, largestEmptyCircle, isFree } from './free.js';
import { findShapes, findZone, resolveWithin, KIND_ALIASES } from './lookup.js';
import { tags } from './tags.js';

export { at, nearest, measure, list, names, summary, tags, parseBbox, lineOfSight, path, findFreePositions, largestEmptyCircle, isFree, findShapes, findZone, resolveWithin, KIND_ALIASES };
export { QUERY_CODES } from './codes.js';

/**
 * Summary of the travel field from `from` (default Spawn): reachable fraction, farthest distance (world units and seconds
 * at the base player speed) and the unreachable regions with bounding boxes.
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {{ x?: number, y?: number, cell?: number }} [args]
 */
export function queryField(ctx, { x, y, cell = 25 } = {}) {
  const from = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
  return fieldSummary(travelFieldOfContext(ctx, from, { cell }));
}

/**
 * Query functions bound to one context.
 * @param {import('../validation/context.js').MapContext} ctx
 */
export function createMapQuery(ctx) {
  return {
    ctx,
    summary: () => summary(ctx),
    names: () => names(ctx),
    tags: (args) => tags(ctx, args),
    list: (args) => list(ctx, args),
    at: (args) => at(ctx, args),
    nearest: (args) => nearest(ctx, args),
    measure: (args) => measure(ctx, args),
    findFreePositions: (args) => findFreePositions(ctx, args),
    largestEmptyCircle: (args) => largestEmptyCircle(ctx, args),
    isFree: (p, r) => isFree(ctx, p, r),
    lineOfSight: (a, b) => lineOfSight(ctx, a, b),
    path: (a, b, opts) => path(ctx, a, b, opts),
    travelField: (from, opts) => travelFieldOfContext(ctx, from, opts),
    field: (args) => queryField(ctx, args),
  };
}

/**
 * Convenience: a query object for a MapModel + Territory (the cached context is built or reused).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../territory/Territory.js').Territory|null} territory
 * @param {{ extras?: Record<string, unknown>, mapId?: string|null }} [opts]
 */
export function queryMap(model, territory, opts = {}) {
  return createMapQuery(contextFor(model, territory, opts));
}
