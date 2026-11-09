// THE predicate "the saved baked obstacles no longer match the raw obstacles". The client draws the plain obstacles; `bakedObstacles`
// are still compiled into client.json by this toolkit but no client reads them any more, so a stale bake no longer misleads a player (it only
// leaves the saved file out of date). The preview (PRV-101) and the validation (obst.baked_stale, VAL-180) both ask this function.

import { exPolygonArea, totalArea } from '../geom/poly.js';
import { booleanRegions } from '../geom/clip.js';
import { stableStringify } from '../kernel/hash.js';
import { normalizeColor } from '../kernel/color.js';
import { bakeByColor } from './bakeByColor.js';
import { peekBuilt } from './compileWorking.js';

/** The symmetric difference may be this share of the fresh area before the bake counts as stale (another baker, another vertex order). */
export const STALE_AREA_FRACTION = 0.001;

/**
 * @typedef {{ polygons: number, area: number, colors: Record<string, number> }} BakedSummary
 *
 * @typedef {object} StaleCheck
 * @property {boolean} stale
 * @property {'none-saved'|'obstacles-removed'|'differs'|null} reason
 *   none-saved: nothing is saved but obstacles exist (not compiled yet: the clients fall back to the raw polygons in the default brown);
 *   obstacles-removed: baked polygons are saved but no obstacle is left; differs: geometry or colours moved
 * @property {number} differingArea area covered by exactly one of the two sets (0 when they are identical)
 * @property {boolean} colorsDiffer the per-colour polygon counts disagree
 * @property {import('../geom/poly.js').ExPolygon[]} diff the region covered by exactly one of the two sets (for a marker position)
 * @property {BakedSummary} saved
 * @property {BakedSummary} fresh
 */

const regionsOf = (list) => list.filter((b) => Array.isArray(b?.points) && b.points.length >= 3).map((b) => ({ points: b.points, holes: b.holes ?? [] }));

function summarizeBaked(list) {
  let area = 0;
  const colors = {};
  for (const b of list) {
    area += exPolygonArea({ points: b.points ?? [], holes: b.holes ?? [] });
    const c = normalizeColor(b.color);
    colors[c] = (colors[c] ?? 0) + 1;
  }
  return { polygons: list.length, area: Math.round(area), colors };
}

const signature = (list) => stableStringify(list.map((b) => ({ p: b.points, h: b.holes ?? [], c: normalizeColor(b.color) })));

/**
 * Compares the saved `bakedObstacles` with the set the raw obstacles bake to now.
 * Identical geometry and colours (ignoring ids) is fresh; otherwise it is fresh only when the per-colour polygon counts
 * agree and the area covered by exactly one of the two sets (symmetric difference, Clipper) is below 0.1% of the fresh
 * area; anything else is stale.
 * @param {{ bakedObstacles?: any[] }} model
 * @param {{ points: any[], holes?: any[], color?: string }[]} freshBaked what the raw obstacles bake to today (bakeByColor)
 * @returns {StaleCheck}
 */
export function checkBakedStale(model, freshBaked) {
  const saved = Array.isArray(model.bakedObstacles) ? model.bakedObstacles : [];
  const base = { saved: summarizeBaked(saved), fresh: summarizeBaked(freshBaked) };
  const result = (stale, reason, diff, colorsDiffer = false) => ({ stale, reason, differingArea: totalArea(diff), colorsDiffer, diff, ...base });
  if (saved.length === 0 && freshBaked.length === 0) return result(false, null, []);
  if (saved.length === 0) return result(true, 'none-saved', regionsOf(freshBaked));
  if (freshBaked.length === 0) return result(true, 'obstacles-removed', regionsOf(saved));
  if (signature(saved) === signature(freshBaked)) return result(false, null, []);
  const colorsDiffer = stableStringify(base.saved.colors) !== stableStringify(base.fresh.colors);
  const diff = booleanRegions('xor', regionsOf(saved), regionsOf(freshBaked));
  const stale = colorsDiffer || totalArea(diff) > Math.max(1, base.fresh.area * STALE_AREA_FRACTION);
  return result(stale, stale ? 'differs' : null, diff, colorsDiffer);
}

/**
 * Whether the saved baked obstacles of `model` are stale against its raw obstacles, asked cheaply: it reuses the bake the
 * validation just made when the shared cache has it (buildOutputsCached), else unions the obstacles per colour alone (no navmesh).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../geom/poly.js').Point[][]|null} polygons the territory polygons (null: no cached bake can be matched)
 * @param {import('../decor/registry.js').DecorRegistry|string|null} [decorRegistry] the decor registry the cached bake of a map with decor was made with
 * @returns {boolean}
 */
export function modelBakeStale(model, polygons, decorRegistry = null) {
  const cached = polygons ? peekBuilt(model, polygons, decorRegistry) : null;
  return checkBakedStale(model, cached ? cached.baked : bakeByColor(model)).stale;
}
