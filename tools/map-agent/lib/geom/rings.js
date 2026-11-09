// Concentric gradient geometry: the stack of bands behind `paint.rings` and the dressing of `camp.place`. Pure functions on REGIONS
// (ExPolygon[]: outer ring + holes) built from the Clipper layer (clip.js); no randomness, no ops, no I/O. The client draws flat
// vector fills in painter's order (no blending), so a gradient IS a stack of bands: it is only smooth when the bands are many and
// the colour step between two neighbours is small. This module owns the geometry of the bands (the colour plan, how many bands and which colours, is
// placement/gradient.js planGradient; cutting a band into pieces the vertex budget accepts is clip.js chunkByVertices).
//
//   fillRings(base, opts)         bands shrinking from the outline to the centre (band 0 = at the outline, painted first); nested discs or annuli
//   rimBands(base, opts)          bands growing from the edge inwards (band 0 = the wide inner side, the LAST band is the narrow one at the edge)
//
// Both band builders return the bands in PAINTER order (first = painted first) and take an optional `tweak(region, k)` that
// roughens the inner contour k (an organic line); the outer boundary of the outermost band is never touched, so a rim stays flush with the
// territory edge and a ring never pokes out of its predecessor. A rim is always made of DISJOINT annuli (each reaches BAND_OVERLAP under the next one:
// nothing is painted over, no seam shows); a fill is made of nested discs unless that would hide most of the outer rings (see fillRings).

import { booleanRegions, offsetRegions } from './clip.js';
import { totalArea } from './poly.js';

/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

/** A ring or band smaller than this (square units) is a speck: the sequence stops / the band is skipped. */
export const MIN_BAND_AREA = 200;
/** A band narrower than this is a sliver (validation cz.sliver: thinner than 10 units everywhere) and not worth a colour zone. */
export const MIN_BAND_WIDTH = 12;

const areaOf = (regions) => totalArea(regions);

/** Each band reaches this far (world units) under the NEXT band, so no hairline of the colour below can show between two bands after the pieces are simplified and rounded. */
export const BAND_OVERLAP = 3;

/** A fill whose outermost ring would show less than this share of itself under the next ring is built as annuli (see fillRings). */
const NESTED_MIN_VISIBLE = 0.06;

/**
 * Bands shrinking from the outline to the centre. The rings are `base` shrunk by k x step (ring 0 is `base` itself); palette[0] sits at the outline
 * and the last colour at the centre, painted outermost first. The sequence stops when a ring vanishes (the shape is smaller than the gradient is deep).
 *
 * Two forms of the bands, same look:
 *   nested    each band is the whole ring (a disc, no hole: ONE colour zone), painted over by the next one. The cheapest in colour zones and no seam
 *             can ever show. Used when every ring still shows at least 6% of itself.
 *   annuli    each band is its ring minus the next ring plus a strip of BAND_OVERLAP under the next band: nothing is painted over (a gradient of a huge shape
 *             with a shallow depth would otherwise be reported as "hidden under later zones"), but every band is a ring with a hole, i.e. two pieces.
 * `form: 'auto'` (default) picks nested unless some ring would show less than 6% of itself.
 * @param {ExPolygon[]} base
 * @param {{ steps: number, step: number, join?: 'round'|'miter'|'square', overlap?: number, form?: 'auto'|'nested'|'annuli', tweak?: (region: ExPolygon[], k: number) => ExPolygon[], minArea?: number }} opts
 * @returns {{ rings: { k: number, region: ExPolygon[] }[], stoppedAt: number|null, form: 'nested'|'annuli' }} `stoppedAt`: the index of the first ring that did not exist (null: all `steps` rings exist)
 */
export function fillRings(base, { steps, step, join = 'round', overlap = BAND_OVERLAP, form = 'auto', tweak, minArea = MIN_BAND_AREA }) {
  const nested = [];
  let previous = base;
  let stoppedAt = null;
  for (let k = 0; k < steps; k++) {
    let region = base;
    if (k > 0) {
      region = offsetRegions(base, -k * step, { join });
      if (region.length > 0 && tweak) region = booleanRegions('intersect', tweak(region, k), previous); // a rough contour never leaves the ring outside it
    }
    if (region.length === 0 || areaOf(region) < minArea) {
      stoppedAt = k;
      break;
    }
    nested.push({ k, region });
    previous = region;
  }
  let used = form;
  if (used === 'auto') {
    const areas = nested.map((r) => areaOf(r.region));
    const shallow = areas.some((a, i) => i + 1 < areas.length && (a - areas[i + 1]) / a < NESTED_MIN_VISIBLE);
    used = shallow ? 'annuli' : 'nested';
  }
  if (used === 'nested') return { rings: nested, stoppedAt, form: 'nested' };
  const rings = nested.map(({ k, region }, i) => {
    const next = nested[i + 1];
    if (!next) return { k, region };
    const under = offsetRegions(next.region, -overlap, { join: 'miter' }); // the part of the next ring that stays visible
    return { k, region: under.length === 0 ? region : booleanRegions('difference', region, under) };
  });
  return { rings, stoppedAt, form: 'annuli' };
}

/**
 * Bands growing from the edge inwards: with inner(k) = `base` shrunk by (steps - k) x step, band k is the strip between inner(k) and inner(k + 1)
 * (the last band reaches the edge), plus a strip of BAND_OVERLAP under the next band. Band 0 is the widest side (depth steps x step, painted first),
 * the last band is the narrow one at the edge, and the outer boundary of the last band is the outline of `base`. Bands that would be empty (the
 * shrunk shape vanished) are skipped, so a thin shape keeps only the bands that exist.
 * @param {ExPolygon[]} base
 * @param {{ steps: number, step: number, join?: 'round'|'miter'|'square', overlap?: number, tweak?: (region: ExPolygon[], k: number) => ExPolygon[], minArea?: number }} opts
 * @returns {{ bands: { k: number, region: ExPolygon[] }[], skipped: number }}
 */
export function rimBands(base, { steps, step, join = 'round', overlap = BAND_OVERLAP, tweak, minArea = MIN_BAND_AREA }) {
  const inner = [];
  for (let k = 0; k < steps; k++) {
    let region = offsetRegions(base, -(steps - k) * step, { join });
    if (region.length > 0 && tweak) region = tweak(region, k);
    inner.push(region);
  }
  inner.push(base); // inner(steps) is the whole shape: the last band reaches the edge
  const bands = [];
  let skipped = 0;
  for (let k = 0; k < steps; k++) {
    let outer = inner[k + 1];
    if (k + 1 < steps && outer.length > 0) outer = offsetRegions(outer, overlap, { join: 'miter' }); // under the next band
    if (outer.length === 0) {
      skipped += 1;
      continue;
    }
    outer = booleanRegions('intersect', outer, base);
    const region = inner[k].length === 0 ? outer : booleanRegions('difference', outer, inner[k]);
    if (region.length === 0 || areaOf(region) < minArea) {
      skipped += 1;
      continue;
    }
    bands.push({ k, region });
  }
  return { bands, skipped };
}
