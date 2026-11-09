// lake.add: a lake as GROUND PAINT only (shore, water, depth rings, islands, crossings). It adds no obstacle: lay a barrier over `@<as>.water`
// with barrier.add if the lake must block, and pass `crossings: "@<as>"` there so the fords and bridges stay open.
//
// Painter order inside the feature: shore (widest) -> water -> depth rings (darker towards the middle) -> islands -> crossing paint. The pieces are
// parts of the feature: <as>~shore, <as>~water, <as>~islands, <as>~crossings~<label>, so changing the number of crossings never re-labels the ids of
// the rest.

import { simplifyRegions } from '../../geom/clip.js';
import { fillRings } from '../../geom/rings.js';
import { WATER_CODES } from '../codes.water.js';
import { optional, checkOptional } from '../params.js';
import {
  paint, derive, stripRegion, deeper, planCrossingNames, warnNarrowCrossing, emitCrossing, warnCloseCrossings,
  DEFAULT_SHORE_COLOR, DEFAULT_LAKE_COLOR, DERIVED_TOLERANCE,
} from './waterShared.js';

export const SHORE_DEFAULTS = Object.freeze({ width: 60, color: DEFAULT_SHORE_COLOR });
export const DEEP_DEFAULTS = Object.freeze({ steps: 3, step: 55, darken: 0.14 });
const ISLAND_COLOR = '#8a9a5a';

/** Static cross-field check of the optional objects of a lake. */
export function checkLake(p, path, errors) {
  checkOptional(p.shore, `${path}.shore`, errors, { width: { min: 5, max: 400 }, color: { color: true } });
  checkOptional(p.water?.deep, `${path}.water.deep`, errors, { steps: { min: 1, max: 8, integer: true }, step: { min: 8, max: 400 }, darken: { min: 0, max: 0.6 } });
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of lake.add
 * @returns {{ summary: string, details: object }}
 */
export function buildLake(ctx, p) {
  const name = p.name ?? 'Lake';
  const waterColor = p.water?.color ?? DEFAULT_LAKE_COLOR;
  const shore = optional(p.shore, SHORE_DEFAULTS);
  const deep = optional(p.water?.deep, DEEP_DEFAULTS);
  const extra = p.extra;
  const base = ctx.shape(p.shape, 'shape');
  let deepRings = 0;

  if (shore) {
    ctx.part('shore', () => {
      paint(ctx, derive(base, shore.width), { name: `${name} Shore`, color: shore.color, role: 'shore', extra, rel: 'shore' });
    });
  }

  ctx.part('water', () => {
    paint(ctx, base, { name: `${name} Water`, color: waterColor, role: 'water', extra, rel: 'shape' });
    if (deep) {
      // ring 0 is the outline itself (the water just painted); the deeper rings are the same shape shrunk by k x step, each darker. form 'nested': every ring
      // is a whole disc painted over by the next one (no hole, one colour zone each)
      const { rings } = fillRings(base, { steps: deep.steps + 1, step: deep.step, form: 'nested' });
      for (const { k, region } of rings) {
        if (k === 0) continue;
        deepRings += 1;
        paint(ctx, simplifyRegions(region, DERIVED_TOLERANCE), { name: `${name} Deep ${k}`, color: deeper(waterColor, deep.darken * k), role: 'deep', extra, rel: 'water.deep' });
      }
    }
  });

  const islands = p.islands ?? [];
  if (islands.length > 0) {
    ctx.part('islands', () => {
      islands.forEach((isl, i) => {
        const region = ctx.shape(isl.shape, `islands[${i}].shape`);
        const label = isl.name ?? (islands.length === 1 ? `${name} Island` : `${name} Island ${i + 1}`);
        paint(ctx, region, { name: label, color: isl.color ?? ISLAND_COLOR, role: 'island', extra, rel: `islands[${i}].shape` });
      });
    });
  }

  const crossings = p.crossings ?? [];
  const placed = [];
  if (crossings.length > 0) {
    const plan = planCrossingNames(crossings, name);
    ctx.part('crossings', () => {
      crossings.forEach((c, i) => {
        ctx.part(plan[i].label, () => {
          const rel = `crossings[${i}]`;
          const a = ctx.point(c.from, `${rel}.from`);
          const b = ctx.point(c.to, `${rel}.to`);
          if (Math.hypot(b.x - a.x, b.y - a.y) < 1) ctx.fail(WATER_CODES.E_CROSSING, `${rel}: from and to are the same point`);
          const width = c.width ?? 90;
          warnNarrowCrossing(ctx, rel, width);
          const region = stripRegion(a, b, width + 1); // +1: rounding to whole numbers can never leave the opening under the request
          const mid = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) };
          if (!emitCrossing(ctx, c, { rel, paintRel: `${rel}.from`, name: plan[i].name, region, mid, waterColor, extra })) return;
          placed.push({ name: plan[i].name, kind: c.kind, x: mid.x, y: mid.y, width, from: { x: Math.round(a.x), y: Math.round(a.y) }, to: { x: Math.round(b.x), y: Math.round(b.y) }, marker: c.marker !== false, region });
        });
      });
    });
    warnCloseCrossings(ctx, placed);
  }

  const parts = ['water', deep ? `${deepRings} depth ring(s)` : null, shore ? 'shore' : null, islands.length > 0 ? `${islands.length} island(s)` : null, placed.length > 0 ? `${placed.length} crossing(s)` : null].filter(Boolean);
  return {
    summary: `lake: ${parts.join(', ')}; ground paint only (barrier.add makes it block)`,
    details: { crossings: placed.map(({ region, ...rest }) => rest) },
  };
}
