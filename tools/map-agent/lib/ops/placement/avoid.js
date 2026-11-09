// placement/avoid.js - the "avoid" grammar and the clearance fields behind it. Shared by `scatter` and `camp.place`.
// OWNER: G1. The API below is FROZEN for the other areas (G2's camp search reads it): extend with new exports, never change a signature.
//
// What a placement op says in its `avoid` list (checkAvoid is the static check, registered as the format 'avoid'):
//
//   "roads" | "zones" | "points" | "spawn" | "obstacles"      the class words; default margins roads 60, zones 60, points 80, spawn 250 (the Spawn point:
//                                                             people arrive there), obstacles = the `obstacleMargin` option of buildAvoidSet (scatter: its `gap`)
//   "@ref"                                                    an alias / feature tag / zone or point name (the whole feature, subtree included)
//   { "class": "roads", "margin": 110 }                       a class word with its own margin
//   { "ref": "@hamlet-walls" | "select": {selector} | "shape": ShapeSpec, "margin": 160 }
//                                                             exactly one of ref / select / shape; margin defaults to `defaultMargin`
//
// A margin is the CLEAR DISTANCE (edge to edge) the placed thing must keep from the item. Everything is resolved through the context, so an
// op sees only what is above it in the batch (R2_PLUMBING 3.1): ctx.shapeViews(), ctx.refShapes, ctx.select, ctx.shape.
//
// buildAvoidSet(ctx, opts) -> AvoidSet
//   opts.avoid           the list above (default [])
//   opts.bounds          Bounds where candidates may lie (default: the territory bounds; OPS-017 without territory)
//   opts.cell            raster cell in world units (default 10; coarser above ~3M cells)
//   opts.defaultMargin   margin of ref / select / shape items and of an "obstacles" item that gives none (default 75)
//   opts.obstacleMargin  margin of the class word "obstacles" (default: defaultMargin)
//   opts.autoObstacles   > 0: add the "obstacles" class with this margin even when the list does not name it (an obstacle template does)
//   opts.edgeMargin      > 0: add the territory edge as an item "edge" (candidates must keep this far INSIDE it); skipped without a territory
//   opts.reach           largest candidate radius you will test (widens the raster window so far-away items still count; default 0)
//   opts.rel             param path for messages (default "avoid")
//
// AvoidSet
//   .items               [{ label, kind, margin, shapes, regions, inside }] in test order (obstacles, the listed items, edge); kind is
//                        'obstacles' | 'roads' | 'zones' | 'points' | 'ref' | 'select' | 'shape' | 'edge' | the `kind` of an item you add
//   .grid / .slack       the raster window and the extra distance (0.75 cell) every field test adds
//   .test(x, y, R = 0)   -> null | item        CHEAP: does a disc of radius R around (x, y) keep item.margin from every item, judged on the rasters.
//                        Mostly conservative (it adds 0.75 cell) but a raster is only good to ~0.3 cell either way: use it to DISCARD
//   .exact(rings, { slack = ROUND_SLACK })  -> null | { item, gap }    the VERDICT on real polygons: `rings` is one ring (Point[]) or several; each must
//                        keep item.margin + slack from every item (0 overlap counts). Pass slack 0 for rings that are already whole numbers
//   .clearanceAt(x, y)   -> { clearance, item }   the smallest (field value - margin) over the items: >= 0 means room (Infinity without items)
//   .addItem({ label, kind, margin, regions, inside? })  -> item      add a rasterised item later (a camp placed a moment ago)
//   .describe()          -> [{ label, kind, margin, shapes }]         for `details`
//
// "Why two tests": see masks.js. test() is one array lookup per item, exact() runs only for the few candidates that passed.

import { registerFormat } from '../formats.js';
import { checkTarget } from '../selectors.js';
import { checkShapeSpec } from '../shapeSpec.js';
import { refProblem } from '../refs.js';
import { childPath, exactlyOne } from '../params.js';
import { OPS_CODES } from '../codes.js';
import { SPAWN_NAME } from '../../kernel/contract.js';
import { pointInEx } from '../../geom/region.js';
import { regionsOfShapes, distanceToRegions, distanceToEdge, sampleField, RegionIndex } from './masks.js';
import { makeGrid } from '../../geom/raster.js';
import { boundaryGap } from '../../geom/segment.js';

/** The class words of an avoid list. */
export const AVOID_CLASSES = Object.freeze(['roads', 'zones', 'points', 'spawn', 'obstacles']);
/** Default margin of the class words that have one of their own (obstacles take the caller's obstacleMargin). */
export const DEFAULT_MARGINS = Object.freeze({ roads: 60, zones: 60, points: 80, spawn: 250 });
/** An outline that is rounded to whole numbers afterwards moves by at most 0.71 per axis: an exact test of the UNROUNDED outline adds this. */
export const ROUND_SLACK = 0.75;
/** Share of a cell added to every field test (the sample is a cell value, the true position is anywhere in the cell). */
export const FIELD_SLACK_CELLS = 0.75;
const MAX_MARGIN = 3000;

const brief = (v) => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v)?.slice(0, 40));

// ---- static check ----------------------------------------------------------------------------------------

/** Static check of one avoid item (registered as the format 'avoid'). `minMargin`: the smallest margin accepted (0; `exclude` accepts a negative one: it shrinks the item). */
export function checkAvoidItem(value, path, errors, { minMargin = 0 } = {}) {
  if (typeof value === 'string') {
    if (AVOID_CLASSES.includes(value)) return;
    if (value.startsWith('@')) {
      const problem = refProblem(value);
      if (problem) errors.push({ path, message: problem });
      return;
    }
    errors.push({ path, message: `expected a class word (${AVOID_CLASSES.join(', ')}), an "@ref" or an object { ref | select | shape | class, margin }, got ${brief(value)}` });
    return;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push({ path, message: `expected a class word, an "@ref" or an object { ref | select | shape | class, margin }, got ${brief(value)}` });
    return;
  }
  for (const key of Object.keys(value)) {
    if (!['ref', 'select', 'shape', 'class', 'margin'].includes(key)) errors.push({ path: childPath(path, key), message: 'unknown property (use ref, select, shape, class, margin)' });
  }
  if (exactlyOne(value, ['ref', 'select', 'shape', 'class'], path, errors).length !== 1) return;
  if (value.margin !== undefined && !(Number.isFinite(value.margin) && value.margin >= minMargin && value.margin <= MAX_MARGIN)) {
    errors.push({ path: childPath(path, 'margin'), message: `expected a number from ${minMargin} to ${MAX_MARGIN}, got ${brief(value.margin)}` });
  }
  if (value.class !== undefined && !AVOID_CLASSES.includes(value.class)) errors.push({ path: childPath(path, 'class'), message: `expected one of ${AVOID_CLASSES.join(', ')}, got ${brief(value.class)}` });
  if (value.ref !== undefined) {
    const problem = typeof value.ref === 'string' ? refProblem(value.ref) : 'expected an "@ref" string';
    if (problem) errors.push({ path: childPath(path, 'ref'), message: problem });
  }
  if (value.select !== undefined) checkTarget(value.select, childPath(path, 'select'), errors);
  if (value.shape !== undefined) checkShapeSpec(value.shape, childPath(path, 'shape'), errors);
}

registerFormat('avoid', (value, path, errors) => checkAvoidItem(value, path, errors));

/** The schema node of an `avoid` param: a list of items. */
export const avoidParam = (description) => ({ type: 'array', items: { type: 'any', format: 'avoid' }, description });

// ---- the set ---------------------------------------------------------------------------------------------

/**
 * @typedef {object} AvoidItem
 * @property {string} label unique within the set; the key of rejection statistics
 * @property {string} kind
 * @property {number} margin
 * @property {number} shapes how many shapes / outlines the item stands for
 * @property {import('../../geom/poly.js').ExPolygon[]} regions
 * @property {boolean} inside true for the territory edge: candidates must lie INSIDE the regions and keep the margin from their boundary
 * @property {import('./masks.js').Field|null} field
 */

export class AvoidSet {
  /** @param {import('./masks.js').Grid} grid */
  constructor(grid) {
    this.grid = grid;
    this.slack = FIELD_SLACK_CELLS * grid.cell;
    /** @type {AvoidItem[]} */
    this.items = [];
    this._indexes = new Map();
  }

  /**
   * Adds an item and rasterises it now.
   * @param {{ label: string, kind?: string, margin: number, regions: import('../../geom/poly.js').ExPolygon[], inside?: boolean, shapes?: number }} spec
   * @returns {AvoidItem}
   */
  addItem({ label, kind = 'shape', margin, regions, inside = false, shapes }) {
    let unique = label;
    for (let n = 2; this.items.some((it) => it.label === unique); n++) unique = `${label}#${n}`;
    const field = regions.length === 0 ? null : inside ? distanceToEdge(regions, this.grid) : distanceToRegions(regions, this.grid);
    /** @type {AvoidItem} */
    const item = { label: unique, kind, margin, shapes: shapes ?? regions.length, regions, inside, field };
    this.items.push(item);
    return item;
  }

  /**
   * Conservative field test for a disc of radius R around (x, y).
   * @param {number} x
   * @param {number} y
   * @param {number} [R]
   * @returns {AvoidItem|null} the first item that is too close, else null
   */
  test(x, y, R = 0) {
    const k = R + this.slack;
    for (const it of this.items) if (it.field !== null && sampleField(it.field, x, y) < it.margin + k) return it;
    return null;
  }

  /**
   * The verdict on real polygons.
   * @param {import('../../geom/poly.js').Point[]|import('../../geom/poly.js').Point[][]} rings one ring or a list of rings
   * @param {{ slack?: number }} [opts]
   * @returns {{ item: AvoidItem, gap: number }|null}
   */
  exact(rings, { slack = ROUND_SLACK } = {}) {
    const list = Array.isArray(rings[0]) ? rings : [rings];
    for (const it of this.items) {
      if (it.regions.length === 0) continue;
      const need = it.margin + slack;
      for (const ring of list) {
        if (it.inside) {
          if (pointInEx(it.regions, ring[0]) < 0) return { item: it, gap: 0 };
          for (const ex of it.regions) {
            const d = boundaryGap(ring, ex.points, need);
            if (d < need) return { item: it, gap: d };
          }
        } else {
          let index = this._indexes.get(it);
          if (!index) {
            index = new RegionIndex(it.regions);
            this._indexes.set(it, index);
          }
          const d = index.gap(ring, need);
          if (d < need) return { item: it, gap: d };
        }
      }
    }
    return null;
  }

  /**
   * How much room a point has: the smallest (field value - margin) over the items (negative = inside some item's margin).
   * @param {number} x
   * @param {number} y
   * @returns {{ clearance: number, item: AvoidItem|null }}
   */
  clearanceAt(x, y) {
    let best = { clearance: Infinity, item: null };
    for (const it of this.items) {
      if (it.field === null) continue;
      const c = sampleField(it.field, x, y) - it.margin;
      if (c < best.clearance) best = { clearance: c, item: it };
    }
    return best;
  }

  /** @returns {{ label: string, kind: string, margin: number, shapes: number }[]} */
  describe() {
    return this.items.map(({ label, kind, margin, shapes }) => ({ label, kind, margin, shapes }));
  }
}

function normalise(item) {
  if (typeof item === 'string') return AVOID_CLASSES.includes(item) ? { form: 'class', value: item } : { form: 'ref', value: item };
  if (item.class !== undefined) return { form: 'class', value: item.class, margin: item.margin };
  if (item.ref !== undefined) return { form: 'ref', value: item.ref, margin: item.margin };
  if (item.select !== undefined) return { form: 'select', value: item.select, margin: item.margin };
  return { form: 'shape', value: item.shape, margin: item.margin };
}

const CLASS_FILTER = {
  roads: (s) => s.kind === 'road',
  zones: (s) => s.kind === 'zone',
  points: (s) => s.kind === 'point',
  spawn: (s) => s.kind === 'point' && s.name === SPAWN_NAME,
  obstacles: (s) => s.layer === 'obstacle' || (s.kind === 'decor' && s.effective !== undefined && !s.effective.passable), // decor that stops walking is an obstacle for whatever is placed later
};

/**
 * Resolves the LISTED items of an avoid-grammar list (class words, "@ref", { ref | select | shape | class, margin }) against the world as the calling op sees it into
 * plain regions: [{ label, kind, margin, regions, shapes }] in list order. THE resolver of the grammar: `buildAvoidSet` rasterises the result, and `exclude`
 * (placement/exclude.js) subtracts it from an area.
 * @param {import('../context.js').OpContext} ctx
 * @param {unknown[]} avoid
 * @param {{ rel?: string, defaultMargin?: number, classMargin?: (cls: string) => number }} [opts] margin of a ref / select / shape item that gives none; margin of a class word that gives none
 * @returns {{ label: string, kind: string, margin: number, regions: import('../../geom/poly.js').ExPolygon[], shapes: number }[]}
 */
export function resolveAvoidItems(ctx, avoid, { rel = 'avoid', defaultMargin = 75, classMargin = (cls) => DEFAULT_MARGINS[cls] } = {}) {
  const shapes = ctx.shapeViews();
  const pending = [];
  avoid.map(normalise).forEach((w, i) => {
    const at = `${rel}[${i}]`;
    if (w.form === 'class') {
      const hit = shapes.filter(CLASS_FILTER[w.value]);
      pending.push({ label: w.value, kind: w.value, margin: w.margin ?? classMargin(w.value), regions: regionsOfShapes(hit), shapes: hit.length });
      return;
    }
    const margin = w.margin ?? defaultMargin;
    if (w.form === 'ref') {
      const hit = ctx.refShapes(w.value, `${at}.ref`, 'shape');
      pending.push({ label: w.value, kind: 'ref', margin, regions: regionsOfShapes(hit), shapes: hit.length });
    } else if (w.form === 'select') {
      const hit = ctx.select(w.value, `${at}.select`);
      if (hit.length === 0) ctx.warn(OPS_CODES.W_EMPTY_SELECTION, `${at}.select matches no shape, so nothing is avoided there`, { hint: 'check kind / name / tag of the selector' });
      pending.push({ label: `select ${brief(w.value)}`, kind: 'select', margin, regions: regionsOfShapes(hit), shapes: hit.length });
    } else {
      const regions = ctx.shape(w.value, `${at}.shape`);
      pending.push({ label: 'shape', kind: 'shape', margin, regions, shapes: regions.length });
    }
  });
  return pending;
}

/**
 * Resolves an avoid list (and the automatic obstacle / edge items) against the world as the calling op sees it, rasterises every item and
 * returns the set. See the header for the options.
 * @param {import('../context.js').OpContext} ctx
 * @param {object} [opts]
 * @returns {AvoidSet}
 */
export function buildAvoidSet(ctx, opts = {}) {
  const { avoid = [], cell = 10, defaultMargin = 75, autoObstacles = 0, edgeMargin = 0, reach = 0, rel = 'avoid' } = opts;
  const obstacleMargin = opts.obstacleMargin ?? defaultMargin;
  /** @type {{ label: string, kind: string, margin: number, regions: any[], shapes: number }[]} */
  const pending = [];
  const listsObstacles = avoid.map(normalise).some((w) => w.form === 'class' && w.value === 'obstacles');
  if (autoObstacles > 0 && !listsObstacles) {
    const hit = ctx.shapeViews().filter(CLASS_FILTER.obstacles);
    pending.push({ label: 'obstacles', kind: 'obstacles', margin: autoObstacles, regions: regionsOfShapes(hit), shapes: hit.length });
  }
  pending.push(...resolveAvoidItems(ctx, avoid, { rel, defaultMargin, classMargin: (cls) => (cls === 'obstacles' ? obstacleMargin : DEFAULT_MARGINS[cls]) }));

  const territory = ctx.territory;
  const edge = edgeMargin > 0 && territory ? { label: 'edge', kind: 'edge', margin: edgeMargin, regions: territory.unionRegion, inside: true } : null;
  if (edge) edge.shapes = edge.regions.length;

  let bounds = opts.bounds;
  if (!bounds) {
    bounds = ctx.requireTerritory(rel).bounds;
  }
  const widest = Math.max(0, ...pending.map((p) => p.margin), edge ? edge.margin : 0);
  const grid = makeGrid(bounds, { cell, margin: widest + reach + 3 * cell });
  const set = new AvoidSet(grid);
  for (const p of pending) set.addItem(p);
  if (edge) set.addItem(edge);
  return set;
}
