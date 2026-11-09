// Helpers shared by the paint and camp tests (G2): shape facts of an engine result, ring invariants, the full validator on a model.

import { expect } from 'vitest';
import { Territory } from '../../../lib/territory/Territory.js';
import { validateMap } from '../../../lib/validation/validate.js';
import { signedArea } from '../../../lib/bridge/editorBridge.js';
import { polygonProblems, totalArea, toRegion } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { VERTEX_LIMIT } from '../../../lib/kernel/limits.js';
import { parseColor, rgbToOklab, deltaE } from '../../../lib/kernel/color.js';
import { subtreeMemberIds } from '../../../lib/ops/feature.js';

export { engine, failure, text, emptyModel, richModel, staticCheck, batchOf } from '../helpers.js';

/** The ids of a feature (tag) and its subtree. */
export const memberIds = (model, tag) => new Set(subtreeMemberIds(model, tag));

/** The colour zones of a feature (and its children), painter order. */
export const zonesOf = (model, tag) => {
  const ids = memberIds(model, tag);
  return model.colorZones.filter((z) => ids.has(z.id));
};

/** Every ring is simple, clockwise on screen, made of whole numbers and within the vertex budget. */
export function expectCleanRings(shapes, label = 'shape') {
  for (const s of shapes) {
    expect(s.points.length, `${label} ${s.id} vertices`).toBeLessThanOrEqual(VERTEX_LIMIT);
    expect(polygonProblems(s.points), `${label} ${s.id}`).toEqual([]);
    expect(signedArea(s.points), `${label} ${s.id} winding`).toBeGreaterThan(0);
    for (const p of s.points) {
      expect(Number.isInteger(p.x) && Number.isInteger(p.y), `${label} ${s.id} integer`).toBe(true);
    }
  }
}

/** Union area of a list of rings (plain polygons). */
export const unionArea = (shapes) => totalArea(booleanRegions('union', shapes.map((s) => toRegion(s.points))));
export const sumArea = (shapes) => shapes.reduce((n, s) => n + totalArea([toRegion(s.points)]), 0);

/** Findings of the FULL validator for a model on the default 4000x4000 rect territory. */
export function findingsOf(model, { territory = Territory.fromSpec('rect:4000x4000'), ...options } = {}) {
  return validateMap(model, territory, { level: 'full', ...options }).findings;
}

/** The finding ids that must never appear on a generated fixture. */
export const BAD_FINDINGS = (id) => /^(reach\.|zone\.(?!free_room)|geom\.|cz\.(fully_shadowed|sliver)|obst\.sealed_gap|schema\.)/.test(id);

/** OKLab lightness of a colour. */
export const lightness = (hex) => rgbToOklab(parseColor(hex))[0];
export { deltaE };
