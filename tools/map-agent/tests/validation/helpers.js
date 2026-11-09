// Fixtures for the validation / query tests: small synthetic maps built with MapModel (seeded ids, so every run is
// byte-stable) and thin wrappers around the library entry points.

import { MapModel } from '../../lib/bridge/editorBridge.js';
import { withSeededIds, collectIds } from '../../lib/doc/ids.js';
import { Territory } from '../../lib/territory/Territory.js';
import { bakeByColor } from '../../lib/compile/bakeByColor.js';
import { validateMap } from '../../lib/validation/validate.js';
import { contextFor } from '../../lib/validation/context.js';

/** Axis-aligned rect obstacle spec helper: centre + size. */
export const rect = (cx, cy, w, h, rot = 0, extra = {}) => ({ centerX: cx, centerY: cy, width: w, height: h, rotationDeg: rot, ...extra });

/** Square polygon points around a centre. */
export const square = (cx, cy, half) => [
  { x: cx - half, y: cy - half },
  { x: cx + half, y: cy - half },
  { x: cx + half, y: cy + half },
  { x: cx - half, y: cy + half },
];

/**
 * A MapModel with padding 10, mapId "demo" and whatever `fill(model)` adds (inside withSeededIds, so ids are stable).
 * @param {(model: MapModel) => void} [fill]
 * @param {{ padding?: number, mapId?: string, seed?: string }} [opts]
 */
export function buildModel(fill, { padding = 10, mapId = 'demo', seed = 'validation-fixture' } = {}) {
  const model = new MapModel();
  model.mapId = mapId;
  model.name = 'Demo';
  model.navMeshPadding = padding;
  if (fill) withSeededIds(seed, () => fill(model), { taken: collectIds(model) });
  return model;
}

export const territoryOf = (spec = 'rect:4000x4000') => Territory.fromSpec(spec);

/**
 * The CLEAN baseline: rect:4000x4000 territory (walkable +-1990), Spawn at the centre, a Home point, a 600x600 camp zone
 * on open ground, one house, a base ground colour exactly over the territory and baked obstacles that match the raw ones. A full
 * strict validation of it reports NOTHING; every failing fixture mutates exactly one thing in it.
 * @param {(model: MapModel) => void} [mutate] runs after the baseline content is added (seeded ids too)
 */
export function cleanModel(mutate) {
  const model = buildModel((m) => {
    m.addColorZone(square(0, 0, 2000), '#3a4a30'); // exactly the territory
    m.addRect(rect(-800, 600, 200, 200, 30));
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 200, y: 0 }, 'Elder Maren Home', 'Home');
    m.addZone(square(800, -800, 300), 'Camp A', 'Camp');
  });
  model.bakedObstacles = bakeByColor(model);
  if (mutate) withSeededIds('validation-mutate', () => mutate(model), { taken: collectIds(model) });
  return model;
}

/** validateMap with the demo map id and a rect territory by default. */
export function validate(model, options = {}, territory = territoryOf()) {
  return validateMap(model, territory, { mapId: 'demo', ...options });
}

/** The MapContext of a model (cached by content). */
export function ctxOf(model, territory = territoryOf(), mapId = 'demo') {
  return contextFor(model, territory, { mapId });
}

/** Findings of one check id (or several) from a validation result. */
export const only = (result, ...ids) => result.findings.filter((f) => ids.includes(f.id));
