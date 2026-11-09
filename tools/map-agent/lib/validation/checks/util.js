// Small helpers shared by the check modules.

import { polygonBounds } from '../../bridge/editorBridge.js';

/** Subject of a finding about zone/point/colorZone `raw` at `index` of its array (a group is reported as kind 'map': where.kind has no 'group'). */
export function subjectOf(kind, raw, index) {
  return { kind: kind === 'group' ? 'map' : kind, id: raw.id, ...(raw.name ? { name: raw.name } : {}), index };
}

/**
 * shape id -> the tag of the ops-owned feature (a group with a `genTag`: `hamlet~houses~elder-marens-house`) that holds the shape, memoized. A shape
 * of a part sits in the part's own group, so the tag is the whole path. Plain editor groups and loose shapes have no entry.
 * @param {import('../context.js').MapContext} ctx
 * @returns {Map<string, string>}
 */
export function featureTags(ctx) {
  return ctx.memo('featureTags', () => {
    const tags = new Map();
    for (const g of ctx.model.groups ?? []) {
      if (typeof g.genTag !== 'string' || !Array.isArray(g.memberIds)) continue;
      for (const id of g.memberIds) if (!tags.has(id)) tags.set(id, g.genTag);
    }
    return tags;
  });
}

/** Bounding box centre of a point list, or null for an unusable list. @param {{x:number,y:number}[]} points */
export function centreOfPoints(points) {
  if (!Array.isArray(points) || points.length === 0 || !points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const b = polygonBounds(points);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/** Points the decorative-kind set exempts. @param {{ kind?: string }} p @param {Set<string>} decorative */
export const isDecorative = (p, decorative) => decorative.has(p.kind);

