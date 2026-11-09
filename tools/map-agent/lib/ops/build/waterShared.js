// Helpers shared by the water ops (lake.add, river.add, barrier.add): territory clipping of paint and of the barrier, straight strips, hole-free
// vertex-limited paint, crossing names and part labels, the optional-object parameters (`false` or `{...}`) of the water ops.
//
// Water is GROUND PAINT only (colour zones with a role: shore / water / deep / bank / island / ford / bridge); the only thing that blocks is the
// separate barrier op. A crossing (ford, bridge) is a strip of paint that ALSO tells a barrier where to stay open: barrier.add subtracts the
// outlines of the shapes whose role is ford / bridge.

import { offsetRegions, simplifyRegions, booleanRegions, chunkByVertices } from '../../geom/clip.js';
import { toRegion, totalArea } from '../../geom/poly.js';
import { rectAround } from '../../geom/path.js';
import { WATER_CODES } from '../codes.water.js';
import { shiftLightness } from '../../kernel/color.js';
import { partLabel } from '../feature.js';

/** Simplification tolerance of derived outlines (offsets, strokes) in world units. */
export const DERIVED_TOLERANCE = 1.2;
/** The two crossing kinds and the point kind each one makes. */
const CROSSING_POINT_KIND = Object.freeze({ ford: 'Ford', bridge: 'Bridge' });
const DEFAULT_DECK_COLOR = '#8a6a3f';
export const DEFAULT_SHORE_COLOR = '#cdbb8a';
export const DEFAULT_LAKE_COLOR = '#3f7fb0';
export const DEFAULT_RIVER_COLOR = '#3f6f9a';
export const DEFAULT_BANK_COLOR = '#b9a878';

// ---- strips and paint -----------------------------------------------------------------------------------------------------

/** The exact rectangle of the straight strip a-b, `width` wide (butt ends: the ends are perpendicular to a-b). */
export function stripRegion(a, b, width) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  return [toRegion(rectAround((a.x + b.x) / 2, (a.y + b.y) / 2, (b.x - a.x) / len, (b.y - a.y) / len, len, width))];
}

/**
 * The rectangle across a path at (x, y) with unit tangent (tx, ty): `along` long in the flow direction, `across` wide. The paint that is stored and the opening a
 * barrier cuts are the very same ring: the barrier selects the stored paint of role ford / bridge.
 */
export function crossingRegion(x, y, tx, ty, along, across) {
  return [toRegion(rectAround(x, y, tx, ty, along, across))];
}

/** Offsets and simplifies: the derived outline of a shore / ring / strip. */
export function derive(regions, delta, join = 'round') {
  return simplifyRegions(offsetRegions(regions, delta, { join }), DERIVED_TOLERANCE);
}

/**
 * Emits paint (colour zones, hole-free, at most PIECE_VERTICES vertices each) for `regions`, clipped to the territory.
 * @param {import('../context.js').OpContext} ctx
 * @param {import('../../geom/poly.js').ExPolygon[]} regions
 * @param {{ name: string, color: string, role: string, extra?: object, rel: string }} spec
 * @returns {object[]} the created colour zones
 */
export function paint(ctx, regions, { name, color, role, extra, rel }) {
  const clipped = ctx.territory ? ctx.territory.clipRegions(regions) : regions;
  if (clipped.length === 0) return [];
  return ctx.emit.polygons(chunkByVertices(clipped).pieces, { as: 'colorZone', name, color, extra: { ...(extra ?? {}), role }, rel });
}

// ---- colours --------------------------------------------------------------------------------------------------------------

/** OKLab lightness per unit of the `darken` option of the depth rings (0.14 per ring = deltaE 5.6: a step the eye reads as depth, not as a stripe). */
const DEEP_L_PER_DARKEN = 0.4;
/** A ford is the water colour this much lighter (OKLab lightness units). */
const FORD_LIGHTER = 0.16;

/** The water colour made deeper by `darken` (the option of the depth rings: 0 = the water colour, 0.6 = very dark). */
export const deeper = (color, darken) => shiftLightness(color, -darken * DEEP_L_PER_DARKEN);

/** The colour of a ford: the water seen through, lighter. */
export const fordColor = (waterColor) => shiftLightness(waterColor, FORD_LIGHTER);

// ---- crossings: what a lake and a river do the same way ------------------------------------------------------------------------

/** The narrow-crossing warning (the opening a barrier cuts is as wide as the paint: under the minimum corridor it is a squeeze). */
export function warnNarrowCrossing(ctx, rel, width) {
  if (width < ctx.minCorridor) ctx.warn(WATER_CODES.W_CROSSING_NARROW, `${rel}: a crossing ${width} wide leaves a gap under the minimum corridor ${ctx.minCorridor}`, { rank: ctx.minCorridor - width });
}

/**
 * Paints one crossing (a ford in the lighter water colour, a bridge deck) and makes its marker point at `mid`. Returns false, with a warning and nothing made,
 * when the strip lies outside the territory. Call it inside the part of the crossing.
 * @param {import('../context.js').OpContext} ctx
 * @param {{ kind: 'ford'|'bridge', color?: string, marker?: boolean }} c the crossing as given
 * @param {{ rel: string, paintRel: string, name: string, region: import('../../geom/poly.js').ExPolygon[], mid: { x: number, y: number }, waterColor: string, extra?: object, at?: { x: number, y: number } }} o `at` names the place in the dry warning
 * @returns {boolean} whether the crossing exists
 */
export function emitCrossing(ctx, c, { rel, paintRel, name, region, mid, waterColor, extra, at }) {
  const color = c.color ?? (c.kind === 'ford' ? fordColor(waterColor) : DEFAULT_DECK_COLOR);
  const made = paint(ctx, region, { name, color, role: c.kind, extra, rel: paintRel });
  if (made.length === 0) {
    ctx.warn(WATER_CODES.W_CROSSING_DRY, `${rel}: the crossing${at ? ` at ${Math.round(at.x)},${Math.round(at.y)}` : ''} lies outside the territory: no paint, no opening and no marker were made`, { rank: 1 });
    return false;
  }
  if (c.marker !== false) ctx.emit.point({ x: mid.x, y: mid.y, name, kind: CROSSING_POINT_KIND[c.kind], extra: { ...(extra ?? {}), role: 'crossing' } });
  return true;
}

/** Two openings that overlap are one wide opening: say so. @param {{ name: string, region: import('../../geom/poly.js').ExPolygon[] }[]} placed */
export function warnCloseCrossings(ctx, placed) {
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      if (totalArea(booleanRegions('intersect', placed[i].region, placed[j].region)) > 1) {
        ctx.warn(WATER_CODES.W_CROSSING_CLOSE, `crossings "${placed[i].name}" and "${placed[j].name}" overlap: their openings are one wider opening`, { rank: 1 });
      }
    }
  }
}

// ---- crossings: labels and names -------------------------------------------------------------------------------------------

/**
 * Part labels and point names of a list of crossings. A named crossing keeps its name and gets the label slug(name); an unnamed one gets
 * `<Base> Ford` / `<Base> Ford 2` ... (numbered among the unnamed ones of its kind) and the label `ford1`, `ford2` ... Labels are unique.
 * @param {{ kind: 'ford'|'bridge', name?: string }[]} crossings
 * @param {string} base the feature name ("Ashen River")
 * @returns {{ label: string, name: string }[]}
 */
export function planCrossingNames(crossings, base) {
  const counters = { ford: 0, bridge: 0 };
  const used = new Set();
  return crossings.map((c) => {
    let name = c.name;
    let text = name;
    if (!name) {
      counters[c.kind] += 1;
      const kindWord = c.kind === 'ford' ? 'Ford' : 'Bridge';
      name = counters[c.kind] === 1 ? `${base} ${kindWord}` : `${base} ${kindWord} ${counters[c.kind]}`;
      text = `${c.kind}${counters[c.kind]}`;
    }
    return { label: partLabel(text, { fallback: `${c.kind}x`, used }), name };
  });
}

