// vegetationCrowns: the APPROXIMATION of forests and bushes that the preview draws. The real plants are laid out by the game client (the tools never place plants: decision D6 of
// .claude/design/forest/DECISIONS.md), so these discs are only a stand-in that shows where a polygon has body and where it is thin:
//
//   - the EDGE row: a disc every edgeStep units along the border, edgeInset units inside it (a forest thinner than 2 x edgeInset gets none: the game draws no
//     trees there either, validate says forest.thin);
//   - the INSIDE: a lattice of latticeStep units, rows shifted by half a step, anchored to the WORLD (not to the polygon), every point kept that lies at least
//     innerInset inside the border;
//   - for a style with `atLeastOne` (bushes): when neither gives a disc, one disc at an interior point (the client draws at least one bush in any area).
//
// One STYLE per kind of the editor core table VEGETATION_KINDS (CROWN_STYLES, keyed by the label): the forest's crowns are big and keep away from the border, the bushes'
// discs are small and nearly reach it. The constants without a prefix (EDGE_INSET ... INNER_RADIUS) are the forest style, as before.
//
// Pure and deterministic: positions and sizes come from integer hashes of the lattice cell / the arc step, no random state. It takes the pieces of the client file's
// `forests` / `bushes` (merged, hole-filled, clockwise rings), so it never sees a hole.

import { offsetRegions } from '../geom/clip.js';
import { cumulative, pointAt } from '../geom/path.js';
import { interiorPoint } from '../geom/region.js';
import { pointInPolygon, FOREST_KIND, BUSHES_KIND, VEGETATION_KINDS } from '../bridge/editorBridge.js';
import { FOREST_THIN_RADIUS } from '../validation/checks/vegetation.js';

/** How far inside the border the edge crowns sit: the "thin" radius of the check forest.thin, the inset of the client's first tree row (a forest thinner than 2 x this has no crowns). */
export const EDGE_INSET = FOREST_THIN_RADIUS;
/** Arc length between two edge crowns. */
export const EDGE_STEP = 55;
/** The inside lattice: column spacing, row spacing, and how far inside the border an inside crown must lie. */
export const LATTICE_STEP = 90;
export const LATTICE_ROW = 78;
export const INNER_INSET = 42;
/** Crown radius ranges (world units): edge crowns are smaller, inside crowns bigger. */
export const EDGE_RADIUS = [13, 20];
export const INNER_RADIUS = [24, 34];
/** Most crowns one piece produces (a runaway guard: a 200,000 x 200,000 forest does not fill the memory). */
export const MAX_CROWNS_PER_PIECE = 60_000;

/**
 * @typedef {object} CrownStyle
 * @property {number} edgeInset @property {number} edgeStep @property {number} latticeStep @property {number} latticeRow @property {number} innerInset
 * @property {readonly [number, number]} edgeRadius @property {readonly [number, number]} innerRadius
 * @property {boolean} atLeastOne draw one disc even when the polygon is too small for the rows
 */

/** The forest: large crowns on a 90 x 78 lattice, the edge row 15 units inside the border. */
export const FOREST_STYLE = Object.freeze({ edgeInset: EDGE_INSET, edgeStep: EDGE_STEP, latticeStep: LATTICE_STEP, latticeRow: LATTICE_ROW, innerInset: INNER_INSET, edgeRadius: EDGE_RADIUS, innerRadius: INNER_RADIUS, atLeastOne: false });
/** The bushes: small discs on a 34 x 30 lattice, the edge row 5 units inside the border, at least one disc anywhere. */
export const BUSHES_STYLE = Object.freeze({ edgeInset: 5, edgeStep: 24, latticeStep: 34, latticeRow: 30, innerInset: 12, edgeRadius: Object.freeze([6, 10]), innerRadius: Object.freeze([8, 13]), atLeastOne: true });

/** The style of each vegetation kind, keyed by label. */
export const CROWN_STYLES = Object.freeze({ [FOREST_KIND]: FOREST_STYLE, [BUSHES_KIND]: BUSHES_STYLE });
for (const kind of Object.keys(VEGETATION_KINDS)) {
  if (!CROWN_STYLES[kind]) throw new Error(`preview: the vegetation kind "${kind}" has no crown style in vegetationCrowns.js`);
}

/** An integer hash of two cell numbers and a salt, as a number in [0, 1). Deterministic and independent of the order things are asked in. */
export function hash01(a, b, salt = 0) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(salt | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const lerp = (range, t) => range[0] + (range[1] - range[0]) * t;

/**
 * The discs of one piece.
 * @param {{ x: number, y: number }[]} points the ring of a `forests` / `bushes` piece (clockwise, hole-free)
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }|null} [view] only discs that touch this world window are returned (null: all)
 * @param {CrownStyle} [style] the style of the kind (FOREST_STYLE by default)
 * @returns {{ edge: Crown[], inner: Crown[], truncated: boolean }} `edge` are the border row, `inner` the lattice; each is sorted by y (back to front)
 *
 * @typedef {{ x: number, y: number, r: number, tone: number }} Crown `tone` 0..1: a stable per-crown value the painter uses to vary the shade
 */
export function approximateCrowns(points, view = null, style = FOREST_STYLE) {
  const out = { edge: [], inner: [], truncated: false };
  if (!Array.isArray(points) || points.length < 3) return out;
  const near = (x, y, r) => !view || (x + r >= view.minX && x - r <= view.maxX && y + r >= view.minY && y - r <= view.maxY);
  const body = { points, holes: [] };

  // ---- the edge row ---------------------------------------------------------------------------
  for (const ring of offsetRegions([body], -style.edgeInset)) {
    const info = cumulative(ring.points, true);
    if (!(info.total > 0)) continue;
    const steps = Math.max(1, Math.round(info.total / style.edgeStep));
    const step = info.total / steps; // an exact number of crowns per ring: no gap or doubled crown where the walk closes
    for (let k = 0; k < steps; k++) {
      const q = pointAt(ring.points, true, k * step, info);
      const x = Math.round(q.x);
      const y = Math.round(q.y);
      const t = hash01(x, y, 1);
      const r = lerp(style.edgeRadius, hash01(x, y, 2));
      if (near(x, y, r)) out.edge.push({ x, y, r, tone: t });
      if (out.edge.length >= MAX_CROWNS_PER_PIECE) {
        out.truncated = true;
        break;
      }
    }
  }

  // ---- the inside lattice ---------------------------------------------------------------------
  const inner = offsetRegions([body], -style.innerInset);
  if (inner.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ex of inner) {
      for (const p of ex.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (view) {
      minX = Math.max(minX, view.minX - style.innerRadius[1] - style.latticeStep);
      maxX = Math.min(maxX, view.maxX + style.innerRadius[1] + style.latticeStep);
      minY = Math.max(minY, view.minY - style.innerRadius[1] - style.latticeRow);
      maxY = Math.min(maxY, view.maxY + style.innerRadius[1] + style.latticeRow);
    }
    const jitter = 0.32 * style.latticeStep;
    for (let iy = Math.floor(minY / style.latticeRow) - 1; iy <= Math.ceil(maxY / style.latticeRow) + 1 && !out.truncated; iy++) {
      for (let ix = Math.floor(minX / style.latticeStep) - 1; ix <= Math.ceil(maxX / style.latticeStep) + 1; ix++) {
        const x = Math.round(ix * style.latticeStep + (iy & 1) * (style.latticeStep / 2) + (hash01(ix, iy, 3) - 0.5) * jitter);
        const y = Math.round(iy * style.latticeRow + (hash01(ix, iy, 4) - 0.5) * jitter);
        if (x < minX || x > maxX || y < minY || y > maxY) continue;
        if (!inner.some((ex) => pointInPolygon({ x, y }, ex.points))) continue;
        const r = lerp(style.innerRadius, hash01(ix, iy, 5));
        if (!near(x, y, r)) continue;
        out.inner.push({ x, y, r, tone: hash01(ix, iy, 6) });
        if (out.inner.length >= MAX_CROWNS_PER_PIECE) {
          out.truncated = true;
          break;
        }
      }
    }
  }

  // ---- a polygon too small for the rows still gets one disc (the game draws at least one bush in any area) ------------
  if (style.atLeastOne && out.edge.length === 0 && out.inner.length === 0 && !out.truncated) {
    const c = interiorPoint([body]);
    if (c) {
      const x = Math.round(c.x);
      const y = Math.round(c.y);
      const r = lerp(style.innerRadius, hash01(x, y, 5));
      if (near(x, y, r)) out.inner.push({ x, y, r, tone: hash01(x, y, 6) });
    }
  }

  out.edge.sort((a, b) => a.y - b.y || a.x - b.x);
  out.inner.sort((a, b) => a.y - b.y || a.x - b.x);
  return out;
}
