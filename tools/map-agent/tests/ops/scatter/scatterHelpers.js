// Helpers of the scatter tests: worlds, the EXACT clearance audit (polygon to polygon on the stored geometry, never on the rasters that built it).

import { vi } from 'vitest';
import { iterObstacles } from '../../../lib/doc/shapes.js';
import { polygonBounds } from '../../../lib/bridge/editorBridge.js';
import { ringGap, boundaryGap } from '../../../lib/geom/segment.js';
import { union } from '../../../lib/geom/clip.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { validateMap } from '../../../lib/validation/validate.js';
import { clearContextCache } from '../../../lib/validation/context.js';

// scatter runs, audits and validations are heavy: the default 5 s per test is too tight when ~130 test files run in parallel
vi.setConfig({ testTimeout: 60000 });

export const RECT = Territory.fromSpec('rect:4000x4000');
export const BLOB = Territory.fromSpec('blob:4000x4000:seed=7');

/** A simple rock template (an obstacle blob with ranges and a palette). */
export const rock = (extra = {}) => ({
  kind: 'polygon',
  obstacleKind: 'Rock',
  shape: { type: 'blob', rx: [26, 52], ryK: [0.6, 0.9], rot: 'any', roughness: 0.35, octaves: 3, n: 20 },
  color: ['#6a6054', '#5f564b', '#756b5e'],
  ...extra,
});

/** The scatter op the tests build on. */
export const scatterOp = (extra = {}) => ({ op: 'scatter', as: 'rocks', name: 'Rock {n}', count: 60, template: rock(), ...extra });

/** Member ids of a feature (its own members and its descendants'). */
export function featureIds(model, tag) {
  const out = new Set();
  for (const g of model.groups) if (g.genTag === tag || (typeof g.genTag === 'string' && g.genTag.startsWith(`${tag}~`))) for (const id of g.memberIds) out.add(id);
  return out;
}

/**
 * The exact audit of a scatter: for every obstacle of the feature `tag`, the minimum gap to every OTHER obstacle (all rects, polygons and grid walls of the map,
 * measured polygon to polygon) and to the territory edge. Returns { count, minGap, minEdge }.
 */
export function auditClearance(model, territory, tag) {
  const mine = featureIds(model, tag);
  const all = [...iterObstacles(model)];
  const boxes = all.map((o) => polygonBounds(o.polygon));
  const edge = (territory.polygons.length === 1 ? [territory.polygons[0]] : union(territory.polygons).map((ex) => ex.points));
  let minGap = Infinity;
  let minEdge = Infinity;
  let count = 0;
  for (let i = 0; i < all.length; i++) {
    if (!mine.has(all[i].id)) continue;
    count++;
    const b = boxes[i];
    for (let j = 0; j < all.length; j++) {
      if (i === j || all[i].id === all[j].id) continue;
      const c = boxes[j];
      if (c.minX > b.maxX + 200 || c.maxX < b.minX - 200 || c.minY > b.maxY + 200 || c.maxY < b.minY - 200) continue;
      minGap = Math.min(minGap, ringGap(all[i].polygon, all[j].polygon));
    }
    for (const ring of edge) minEdge = Math.min(minEdge, boundaryGap(all[i].polygon, ring));
  }
  return { count, minGap, minEdge };
}

/** Validation findings of a model (full level) by check id. */
export function findings(model, territory) {
  clearContextCache();
  return validateMap(model, territory, { mapId: 'demo', level: 'full' }).findings;
}

/** The findings a clean scatter must not cause. */
export const GAP_FINDINGS = (f) => f.id.startsWith('reach.') || f.id === 'obst.sealed_gap' || f.id.startsWith('geom.');
