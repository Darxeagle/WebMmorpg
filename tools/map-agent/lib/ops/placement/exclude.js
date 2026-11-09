// placement/exclude.js - the `exclude` param of the area ops (`colorZone.add`, `polygon.add`, `paint.patches`): cut things OUT of the area before anything is made.
//
// The items are the grammar of `avoid` (placement/avoid.js, README.scatter.md): a class word ("roads", "zones", "points", "spawn", "obstacles"), an "@ref" (an alias,
// a feature tag with its subtree, a zone or point name, "@x.outline" ...), or an object { ref | select | shape | class, margin }. Everything resolves through the
// context, so an op excludes only what exists ABOVE it in the batch (R2_PLUMBING 3.1). The one difference from `avoid`: the margin GROWS the excluded item before it is
// subtracted, and it defaults to 0 for every kind of item (a class word included), so `"exclude": ["@hamlet"]` removes exactly the hamlet's outlines from the area.
//
//   excludeParam(description)                        the schema node of the param (a list of avoid items)
//   subtractExcluded(ctx, region, exclude, rel)      -> { region, cut: null | { items, removed } }: the region minus the items; `removed` in square units

import { registerFormat } from '../formats.js';
import { checkAvoidItem, resolveAvoidItems } from './avoid.js';
import { booleanRegions, offsetRegions } from '../../geom/clip.js';
import { totalArea } from '../../geom/poly.js';
import { OPS_CODES } from '../codes.js';

/** An exclude item is an avoid item whose margin may also be negative (it shrinks the item: the area runs that far under it). */
export const MIN_EXCLUDE_MARGIN = -200;
registerFormat('exclude', (value, path, errors) => checkAvoidItem(value, path, errors, { minMargin: MIN_EXCLUDE_MARGIN }));

/** The schema node of an `exclude` param: a list of avoid items, each cut out of the area (a margin grows the item first). */
export const excludeParam = (what = 'the area') => ({
  type: 'array',
  items: { type: 'any', format: 'exclude' },
  description:
    `Cut these out of ${what} before anything is made (the grammar of "avoid": "@ref", a class word, or { ref | select | shape | class, margin }). They are subtracted from the area, e.g. ["@hamlet", { "ref": "@camps", "margin": 40 }] ` +
    `leaves a hole where the hamlet and a 40 unit ring around every camp are. A margin GROWS the item (default 0; a negative margin down to ${MIN_EXCLUDE_MARGIN} shrinks it, so the area runs that far under it and no hairline of the ground below shows along the edge). Only things ABOVE this op in the batch can be excluded.`,
});

/**
 * The region minus everything the `exclude` list names. Fails with OPS-008 when nothing of the area is left (the excluded things cover all of it).
 * @param {import('../context.js').OpContext} ctx
 * @param {import('../../geom/poly.js').ExPolygon[]} region
 * @param {unknown[]|undefined} exclude
 * @param {string} [rel] param path for messages
 * @returns {{ region: import('../../geom/poly.js').ExPolygon[], cut: { items: number, removed: number }|null }}
 */
export function subtractExcluded(ctx, region, exclude, rel = 'exclude') {
  if (!Array.isArray(exclude) || exclude.length === 0) return { region, cut: null };
  const items = resolveAvoidItems(ctx, exclude, { rel, defaultMargin: 0, classMargin: () => 0 });
  const parts = items.flatMap((item) => (item.margin !== 0 && item.regions.length > 0 ? offsetRegions(item.regions, item.margin, { join: 'round' }) : item.regions));
  if (parts.length === 0) return { region, cut: { items: items.length, removed: 0 } };
  const before = totalArea(region);
  const out = booleanRegions('difference', region, parts);
  if (out.length === 0 && region.length > 0) {
    ctx.fail(OPS_CODES.E_EMPTY_GEOMETRY, `${rel}: the excluded shapes cover the whole area, so nothing is left`, { hint: 'check the exclude items (a margin grows them), or make the area larger' });
  }
  return { region: out, cut: { items: items.length, removed: Math.round(before - totalArea(out)) } };
}
