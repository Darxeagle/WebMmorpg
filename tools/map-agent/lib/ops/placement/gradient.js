// A gradient of ground colour as a stack of colour-zone bands: the one implementation behind `paint.rings` and the halo / clearing paint of
// `camp.place`. Plan the colours (planGradient below), build the bands (fillRings / rimBands), make them organic (ragged contour),
// finish them (rounding safe, at most PIECE_VERTICES per piece) and emit them as colour zones.
//
//   GRADIENT_PROPS / checkGradient(p, path, errors)   the schema fragment and the static cross-field check of a gradient spec
//   buildGradient(ctx, base, spec, opts)              -> { plan, bands: [{ k, color, pieces }], ... } (no emitting)
//   emitGradient(ctx, built, opts)                    creates the colour zones; returns what the op reports
//   clipToTerritory(ctx, region, { inset })           paint outside the territory is never seen: the region cut at the edge (moved `inset` inwards)
//
// A gradient spec: { palette: [hex x2..8], steps: "auto" | n, depth | step, maxDeltaE, ragged: { amp, scale, octaves, seed } }
// `depth` is the total width of the gradient measured from the outline inwards; `step` the width of one band; at most one of them.

import { fillRings, rimBands, MIN_BAND_WIDTH, MIN_BAND_AREA } from '../../geom/rings.js';
import { rampPalette, deltaE } from '../../kernel/color.js';
import { chunkByVertices } from '../../geom/clip.js';
import { totalArea, exPolygonArea } from '../../geom/poly.js';
import { roughenRegions, finish } from '../../geom/finish.js';
import { CAMP_CODES as C } from '../codes.camps.js';
import * as P from '../params.js';

export const DEFAULT_STEP = 30;

/** Auto mode never picks fewer / more bands than this (a smooth gradient is 6 to 12 bands; a tiny colour span needs fewer). */
const AUTO_MIN_STEPS = 4;
const AUTO_MAX_STEPS = 12;

/**
 * Largest colour step between two neighbouring colours of a list, in deltaE (100 x OKLab distance; about 1 = just noticeable).
 * @param {string[]} colors
 */
export function maxStepDeltaE(colors) {
  let worst = 0;
  for (let i = 0; i + 1 < colors.length; i++) worst = Math.max(worst, deltaE(colors[i], colors[i + 1]));
  return worst;
}

/**
 * The colours of a gradient. `steps: 'auto'` picks the fewest bands (AUTO_MIN_STEPS..AUTO_MAX_STEPS) whose largest neighbour step stays
 * below `maxDeltaE`; an explicit count is used as it is. `maxBands` caps the count (a gradient that is narrow in the world cannot hold
 * many bands). The result says whether the colour step still exceeds `maxDeltaE` (visible banding: the caller warns).
 * @param {string[]} anchors two or more colours in painter order
 * @param {{ steps?: 'auto'|number, maxDeltaE?: number, maxBands?: number }} [opts]
 * @returns {{ steps: number, colors: string[], maxStep: number, auto: boolean, exceeds: boolean, wanted: number }}
 */
export function planGradient(anchors, { steps = 'auto', maxDeltaE = 4, maxBands = Infinity } = {}) {
  if (!Array.isArray(anchors) || anchors.length < 2) throw new RangeError('planGradient needs two or more anchor colours');
  const auto = steps === 'auto';
  let wanted;
  if (auto) {
    // the colour distance along the whole OKLab polyline of the anchors, then the number of bands that keeps each step at about 3/4 of the limit
    const span = anchors.slice(1).reduce((sum, c, i) => sum + deltaE(anchors[i], c), 0);
    wanted = Math.max(AUTO_MIN_STEPS, Math.min(AUTO_MAX_STEPS, Math.ceil(span / (maxDeltaE * 0.75)) + 1));
  } else wanted = steps;
  const n = Math.max(2, Math.min(wanted, Math.floor(maxBands)));
  const colors = rampPalette(anchors, n);
  const maxStep = maxStepDeltaE(colors);
  return { steps: n, colors, maxStep, auto, exceeds: maxStep > maxDeltaE, wanted };
}

/** A piece smaller than this (square units) after cutting is a shard, not ground. */
const MIN_PIECE = 150;

const RAGGED = {
  type: 'object',
  properties: {
    amp: { type: 'number', required: true, min: 1, max: 200, description: 'How far the contour of each band wanders, in world units (keep it below half the band width).' },
    scale: { type: 'number', min: 8, max: 2000, description: 'Wavelength of the wandering in world units (default 5 x amp).' },
    octaves: { type: 'integer', min: 1, max: 4, description: 'Noise layers (default 2).' },
    seed: { type: 'integer', description: 'Pins the contour noise absolutely (the same seed gives the same contour on every gradient that uses it).' },
  },
  description: 'Organic contour lines: every band boundary is displaced by the same seeded noise, so the contours of neighbouring bands run side by side.',
};

/** The schema nodes of a gradient (shared by paint.rings and the paint options of camp.place). */
export const GRADIENT_PROPS = {
  palette: { type: 'array', items: P.color(), minItems: 2, maxItems: 8, required: true, description: 'Anchor colours in painter order (two to eight hex colours): the first is painted first (the widest band, at the outline for a fill, the inner side for a rim), the last is painted last. The tool ramps between them in OKLab.' },
  steps: { type: 'any', description: '"auto" (default): the fewest bands (4 to 12) whose colour steps stay smooth; or a whole number of bands from 2 to 24.' },
  depth: { type: 'number', min: 24, max: 2000, description: 'Total width of the gradient from the outline inwards, in world units; the band width is depth / bands. Give depth OR step.' },
  step: { type: 'number', min: 12, max: 500, description: `Width of one band in world units (at least ${MIN_BAND_WIDTH}: narrower bands are slivers). Default ${DEFAULT_STEP} when neither depth nor step is given.` },
  maxDeltaE: { type: 'number', min: 1, max: 16, default: 4, description: 'Largest colour step between two neighbouring bands (100 x OKLab distance; about 1 is just visible, 4 reads as one gradient). Above it a warning OPS-170 says the bands will show.' },
  ragged: RAGGED,
};

/** Static check of a gradient spec (after schema validation). @param {any} g @param {string} path @param {{ path: string, message: string }[]} errors */
export function checkGradient(g, path, errors) {
  if (g.steps !== undefined && g.steps !== 'auto' && !(Number.isInteger(g.steps) && g.steps >= 2 && g.steps <= 24)) errors.push({ path: `${path}.steps`, message: 'expected "auto" or a whole number from 2 to 24' });
  if (g.depth !== undefined && g.step !== undefined) errors.push({ path, message: 'give either "depth" (the whole gradient) or "step" (one band), not both' });
}

/**
 * Paint outside the territory is never seen (and VAL-122 says so): the region cut at the edge (or at the edge moved `inset` units inwards).
 * @param {import('../context.js').OpContext} ctx
 * @param {import('../../geom/poly.js').ExPolygon[]} region
 * @param {{ inset?: number }} [opts]
 * @returns {{ region: import('../../geom/poly.js').ExPolygon[], share: number }} `share`: the fraction that was cut away
 */
export function clipToTerritory(ctx, region, { inset = 0 } = {}) {
  if (!ctx.territory) return { region, share: 0 };
  const before = totalArea(region);
  const out = ctx.territory.clipRegions(region, { inset });
  return { region: out, share: before > 0 ? Math.max(0, 1 - totalArea(out) / before) : 0 };
}

/**
 * Plans and builds the bands of one gradient over `base`.
 * @param {import('../context.js').OpContext} ctx
 * @param {import('../../geom/poly.js').ExPolygon[]} base the area (already clipped by the caller when it should be)
 * @param {object} g a gradient spec (see the header)
 * @param {{ mode: 'fill'|'rim', rel: string, noiseKey: string }} opts `noiseKey`: names the noise of the contour inside the op (a different key gives a different contour)
 */
export function buildGradient(ctx, base, g, { mode, rel, noiseKey }) {
  const maxDeltaE = g.maxDeltaE ?? 4;
  const maxBands = g.depth !== undefined ? Math.floor(g.depth / MIN_BAND_WIDTH) : Infinity;
  const plan = planGradient(g.palette, { steps: g.steps ?? 'auto', maxDeltaE, maxBands });
  const step = g.depth !== undefined ? g.depth / plan.steps : (g.step ?? DEFAULT_STEP);
  const depth = step * plan.steps;

  if (plan.exceeds) {
    ctx.warn(C.W_BANDING, `${rel}: the largest colour step is ${plan.maxStep.toFixed(1)} (limit ${maxDeltaE}) with ${plan.steps} band(s): the bands will show as stripes`, { rank: plan.maxStep });
  }
  if (plan.steps < plan.wanted) {
    ctx.warn(C.I_GRADIENT_SHORT, `${rel}: ${plan.steps} band(s) instead of ${plan.wanted}: a depth of ${Math.round(g.depth)} leaves bands of at least ${MIN_BAND_WIDTH} units only for ${plan.steps}`, { level: 'info' });
  }
  const amp = g.ragged?.amp ?? 0;
  if (amp > 0 && amp >= step * 0.8) {
    ctx.warn(C.W_CONTOUR_BIG, `${rel}: ragged amp ${amp} against bands ${Math.round(step)} wide: neighbouring contours may pinch or touch`, { rank: amp / step });
  }

  // a rough contour carries far more vertices than the eye can see (a territory-sized rim is thousands): thin them by a fraction of the roughness, never below 0.8 units
  const tolerance = amp > 0 ? Math.min(3, Math.max(0.8, amp * 0.18)) : 0.8;
  let tweak;
  if (amp > 0) {
    const noise = ctx.pinnedNoise('rings', g.ragged.seed, noiseKey);
    const scale = g.ragged.scale ?? Math.max(20, amp * 5);
    tweak = (region) => roughenRegions(region, { amp, scale, octaves: g.ragged.octaves ?? 2, noise });
  }

  let raw;
  let form = 'annuli';
  let stoppedAt = null;
  let skipped = 0;
  if (mode === 'rim') {
    const r = rimBands(base, { steps: plan.steps, step, tweak });
    raw = r.bands;
    skipped = r.skipped;
  } else {
    const r = fillRings(base, { steps: plan.steps, step, tweak });
    raw = r.rings;
    stoppedAt = r.stoppedAt;
    form = r.form;
  }
  if (stoppedAt !== null && raw.length > 0) {
    ctx.warn(C.I_GRADIENT_SHORT, `${rel}: only ${raw.length} of ${plan.steps} rings fit (the shape is too small for a ${Math.round(depth)} deep gradient)`, { level: 'info' });
  } else if (skipped > 0) {
    ctx.warn(C.I_GRADIENT_SHORT, `${rel}: ${skipped} band(s) were left out (the shape is narrower than the gradient is deep)`, { level: 'info' });
  }

  const bands = [];
  for (const { k, region } of raw) {
    // rounding safe (spikes and slits under 2.4 units go), then cut into pieces the vertex budget accepts; a shard under MIN_PIECE is not ground
    const cleaned = finish(region, { tolerance, max: 4000, minArea: MIN_BAND_AREA });
    if (cleaned.length === 0) continue;
    const { pieces, over } = chunkByVertices(cleaned);
    const kept = pieces.filter((ex) => exPolygonArea(ex) >= MIN_PIECE);
    if (kept.length === 0) continue;
    bands.push({ k, color: plan.colors[k], pieces: kept, over, area: Math.round(totalArea(kept)) });
  }
  return { plan, mode, form, step, depth, bands, stoppedAt, skipped };
}

/**
 * Creates the colour zones of a built gradient (painter order = band order).
 * @param {import('../context.js').OpContext} ctx
 * @param {ReturnType<typeof buildGradient>} built
 * @param {{ name?: string, role: string, rel: string, extra?: object, feather?: number, edge?: number, height?: number, zoneOrder?: number }} opts `name` may contain {n} (the band number, from 1); `extra`: inert fields copied onto every band (the role wins);
 *   `feather` / `edge` / `height` / `zoneOrder`: the optional watercolour-edge tuning and relief of every band (paint.rings gives them; the camp halo / clearing do not)
 * @returns {{ zones: number, bands: object[] }} zones created and the per-band report
 */
export function emitGradient(ctx, built, { name, role, rel, extra, feather, edge, height, zoneOrder }) {
  const report = [];
  let zones = 0;
  for (const band of built.bands) {
    const made = ctx.emit.polygons(band.pieces, { as: 'colorZone', name: name ? P.applyName(name, band.k + 1) : undefined, color: band.color, feather, edge, height, zoneOrder, extra: { ...extra, role }, rel });
    zones += made.length;
    report.push({ band: band.k + 1, color: band.color, zones: made.length, area: band.area });
  }
  return { zones, bands: report };
}

/**
 * The numbers every gradient op reports: colours, the worst colour step, the band geometry, the colour-zone budget.
 * @param {import('../context.js').OpContext} ctx
 * @param {ReturnType<typeof buildGradient>} built
 * @param {number} zones colour zones this gradient created
 */
export function gradientDetails(ctx, built, zones) {
  const colors = built.bands.map((b) => b.color);
  return {
    mode: built.mode,
    form: built.form,
    bands: built.bands.length,
    bandWidth: Math.round(built.step * 10) / 10,
    depth: Math.round(built.depth),
    auto: built.plan.auto,
    colors,
    maxStepDeltaE: Math.round(built.plan.maxStep * 10) / 10,
    colorZonesCreated: zones,
    colorZonesOnMap: ctx.visibleModel().colorZones.length,
  };
}
