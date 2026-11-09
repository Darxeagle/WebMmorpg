// The travel-distance field: path distance from one origin (default: the Spawn point) to every cell of a raster over
// the territory, by first-order fast marching (Eikonal, unit speed). 25-unit cells cost ~30 ms on a 13.5k x 12k world
// and are within ~2% of the exact geodesic on average; the preview paints it as a heat layer and `query field`
// reports numbers from it.
//
// FROZEN INTERFACE (the preview track codes against it):
//
//   travelField(model, territory, from /* {x,y} | undefined = the Spawn point */, opts /* {cell = 25, decorRegistry} */) -> TravelField
//   TravelField = { originX, originY, cell, cols, rows, dist: Float32Array(cols * rows), from: {x,y}, speedUnitsPerSec: 100 }
//     row-major; cell centre = (originX + (col + 0.5) * cell, originY + (row + 0.5) * cell)
//     dist: -1       the cell centre is not walkable
//           Infinity walkable but NOT reachable from `from` (sealed pocket, or a feature narrower than a cell)
//           else     path distance in world units (divide by speedUnitsPerSec for seconds)
//
// A raster can lose features narrower than one cell (a 30-unit door between 25-unit cells usually survives, a 20-unit
// one may not); verdicts about reachability therefore never come from this field (see reach.js), it only paints and
// measures. For territories so large that the raster would exceed MAX_CELLS the cell size is doubled until it fits
// (the returned `cell` says what was used).

import { AgentError } from '../kernel/errors.js';
import '../query/codes.js';
import { rasterizeEx, labelComponents } from '../geom/raster.js';
import { shortestPath } from '../geom/visibility.js';
import { contextFor } from './context.js';

/** @typedef {import('../geom/poly.js').Point} Point */

export const DEFAULT_CELL = 25;
export const SPEED_UNITS_PER_SEC = 100;
export const MAX_CELLS = 6_000_000;

/**
 * @typedef {object} TravelField
 * @property {number} originX world x of the left edge of column 0
 * @property {number} originY world y of the top edge of row 0
 * @property {number} cell world units per cell
 * @property {number} cols
 * @property {number} rows
 * @property {Float32Array} dist row-major path distances (-1 not walkable, Infinity unreachable)
 * @property {{ x: number, y: number }} from the origin that was used
 * @property {number} speedUnitsPerSec 100: base player speed, so seconds = dist / speedUnitsPerSec
 */

/** Binary min-heap on parallel arrays (keys: Float64, values: Int32), grown on demand. */
class CellHeap {
  constructor() {
    this.keys = new Float64Array(1024);
    this.vals = new Int32Array(1024);
    this.n = 0;
  }
  push(key, val) {
    if (this.n === this.keys.length) {
      const k = new Float64Array(this.n * 2), v = new Int32Array(this.n * 2);
      k.set(this.keys);
      v.set(this.vals);
      this.keys = k;
      this.vals = v;
    }
    let i = this.n++;
    const keys = this.keys, vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
  }
  pop() {
    const keys = this.keys, vals = this.vals;
    const topVal = vals[0];
    const n = --this.n;
    if (n > 0) {
      const lk = keys[n], lv = vals[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= lk) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = lk;
      vals[i] = lv;
    }
    return topVal;
  }
}

/**
 * First-order fast marching over a boolean mask from one seed cell (4-neighbour upwind stencil, unit speed).
 * Computed in Float64 (Float32 distances can ping-pong forever on rounding) and returned as Float64.
 * @param {Uint8Array} mask
 * @param {number} cols
 * @param {number} rows
 * @param {number} cell
 * @param {number|number[]} seed cell index (must be inside the mask), or a list of them
 * @param {number|number[]} seedValue initial distance of the seed cell (a list when `seed` is one)
 * @returns {Float64Array} distances, Infinity where unreachable or outside the mask
 */
export function marchMask(mask, cols, rows, cell, seed, seedValue = 0) {
  const T = new Float64Array(cols * rows).fill(Infinity);
  const done = new Uint8Array(cols * rows);
  const heap = new CellHeap();
  // `seed` may also be a LIST of cell indices (with `seedValue` a list of start distances, or one number for all):
  // the bridging of raster gaps (bridgeRasterGaps) starts several cells of a region at their own exact distances
  const seeds = Array.isArray(seed) ? seed : [seed];
  seeds.forEach((s, k) => {
    const v = Array.isArray(seedValue) ? seedValue[k] : seedValue;
    if (v < T[s]) {
      T[s] = v;
      heap.push(v, s);
    }
  });
  const update = (r, c) => {
    const i = r * cols + c;
    if (!mask[i] || done[i]) return;
    const tx = Math.min(c > 0 && mask[i - 1] ? T[i - 1] : Infinity, c < cols - 1 && mask[i + 1] ? T[i + 1] : Infinity);
    const ty = Math.min(r > 0 && mask[i - cols] ? T[i - cols] : Infinity, r < rows - 1 && mask[i + cols] ? T[i + cols] : Infinity);
    const a = Math.min(tx, ty), b = Math.max(tx, ty);
    const t = !Number.isFinite(b) || b - a >= cell ? a + cell : (a + b + Math.sqrt(2 * cell * cell - (a - b) * (a - b))) / 2;
    if (t < T[i]) {
      T[i] = t;
      heap.push(t, i);
    }
  };
  while (heap.n > 0) {
    const u = heap.pop();
    if (done[u]) continue;
    done[u] = 1;
    const r = (u / cols) | 0, c = u - r * cols;
    if (c > 0) update(r, c - 1);
    if (c < cols - 1) update(r, c + 1);
    if (r > 0) update(r - 1, c);
    if (r < rows - 1) update(r + 1, c);
  }
  return T;
}

/**
 * Travel field of a prepared context (see travelField for the public entry point).
 * @param {import('./context.js').MapContext} ctx
 * @param {Point|undefined} from
 * @param {{ cell?: number }} [opts]
 * @returns {TravelField}
 */
export function travelFieldOfContext(ctx, from, { cell = DEFAULT_CELL, maxCells = MAX_CELLS } = {}) {
  const origin = from ?? ctx.spawn;
  if (!origin) {
    throw new AgentError('QRY-004', 'no travel origin: the map has no point named "Spawn" and no origin was given', {
      where: { kind: 'point', name: 'Spawn' },
      hint: 'add a Spawn point or pass an explicit origin',
    });
  }
  if (!ctx.territory) throw new AgentError('TERR-005', 'the map has no territory', { where: { kind: 'territory' } });
  const key = `field:${origin.x},${origin.y}:${cell}:${maxCells}`;
  return ctx.memo(key, () => buildField(ctx, { x: origin.x, y: origin.y }, cell, maxCells));
}

function buildField(ctx, from, cell, maxCells) {
  const bounds = ctx.territory.bounds;
  let c = Math.max(1, cell);
  const dims = (cs) => {
    const originX = Math.floor(bounds.minX / cs) * cs, originY = Math.floor(bounds.minY / cs) * cs;
    return { originX, originY, cols: Math.max(1, Math.ceil((bounds.maxX - originX) / cs)), rows: Math.max(1, Math.ceil((bounds.maxY - originY) / cs)) };
  };
  let g = dims(c);
  while (g.cols * g.rows > maxCells) {
    c *= 2;
    g = dims(c);
  }
  const raster = rasterizeEx(ctx.walkable, { minX: g.originX, minY: g.originY, cols: g.cols, rows: g.rows, cell: c });
  const { mask, cols, rows } = raster;

  // seed: the cell containing `from`, else the nearest walkable cell within 2 cells (a point on the nav boundary)
  const sc = Math.floor((from.x - g.originX) / c), sr = Math.floor((from.y - g.originY) / c);
  let seed = -1, bestD = Infinity;
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const cc = sc + dc, rr = sr + dr;
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows || !mask[rr * cols + cc]) continue;
      const d = Math.hypot(g.originX + (cc + 0.5) * c - from.x, g.originY + (rr + 0.5) * c - from.y);
      if (d < bestD) {
        bestD = d;
        seed = rr * cols + cc;
      }
    }
  }
  const dist = new Float32Array(cols * rows);
  let gaps = { regions: 0, bridgedRegions: 0, bridgedCells: 0, exactSearches: 0 };
  if (seed < 0) {
    for (let i = 0; i < dist.length; i++) dist[i] = mask[i] ? Infinity : -1;
  } else {
    const T = marchMask(mask, cols, rows, c, seed, bestD);
    gaps = bridgeRasterGaps(ctx, { mask, cols, rows, cell: c, minX: g.originX, minY: g.originY }, T, from, { seed, offset: bestD });
    for (let i = 0; i < dist.length; i++) dist[i] = !mask[i] ? -1 : T[i];
  }
  const field = { originX: g.originX, originY: g.originY, cell: c, cols, rows, dist, from, speedUnitsPerSec: SPEED_UNITS_PER_SEC };
  GAPS.set(field, gaps);
  return field;
}

/** What bridgeRasterGaps did for a field (the field object itself stays the frozen shape). */
const GAPS = new WeakMap();

/**
 * How many raster regions the 4-neighbour march left unreachable, and how many of those the exact geometry says ARE
 * reachable (and were therefore given a distance): `{ regions, bridgedRegions, bridgedCells, exactSearches }`.
 * @param {TravelField} field
 */
export function fieldGaps(field) {
  return GAPS.get(field) ?? { regions: 0, bridgedRegions: 0, bridgedCells: 0, exactSearches: 0 };
}

/** Exact path searches one field may spend on bridging raster gaps (each one is a capped visibility-graph A*) ... */
export const GAP_SEARCH_BUDGET = 60;
/** ... and the segment tests all of them together may spend (a deterministic bound on the cost: one search alone is capped at 300000). */
export const GAP_TEST_BUDGET = 600000;
const GAP_SEEDS_PER_REGION = 5;

/**
 * A raster march connects 4-neighbours only, and only cells whose CENTRE is walkable exist: a corridor narrower than a
 * cell that happens to miss every centre, or a cell that touches the main area only diagonally, makes the march
 * call reachable ground "unreachable". Verdicts must come from the exact geometry, so every region the march left
 * unreachable (walkable cells at Infinity) is confirmed here: a region whose cells lie in the same component of the walkable
 * area as the origin (reach.js: eroded components, the one reachability test of the toolkit) IS reachable, and gets
 * distances: the exact shortest path (visibility graph) from the origin to a few cells of the region, then the raster march inside
 * the region from those cells. A region that is not in the origin's component stays Infinity (a real pocket).
 * Mutates `T` (Float64 march distances) in place.
 * @param {import('./context.js').MapContext} ctx
 * @param {{ mask: Uint8Array, cols: number, rows: number, cell: number, minX: number, minY: number }} raster
 * @param {Float64Array} T
 * @param {Point} from
 * @param {{ seed: number, offset: number }} start the cell the march started in and its start distance
 */
function bridgeRasterGaps(ctx, raster, T, from, start) {
  const { mask, cols, rows, cell, minX, minY } = raster;
  const stats = { regions: 0, bridgedRegions: 0, bridgedCells: 0, exactSearches: 0 };
  const labels = labelComponents(cols, rows, (i) => mask[i] === 1 && T[i] === Infinity);
  stats.regions = labels.count;
  if (labels.count === 0) return stats;
  const centre = (i) => {
    const r = (i / cols) | 0;
    return { x: minX + (i - r * cols + 0.5) * cell, y: minY + (r + 0.5) * cell };
  };
  const reach = ctx.reach;
  let fromComp = reach.compOf(from);
  if (fromComp < 0) fromComp = reach.compOf(centre(start.seed));
  if (fromComp < 0) return stats;

  /** @type {number[][]} */
  const members = Array.from({ length: labels.count }, () => []);
  for (let i = 0; i < labels.label.length; i++) if (labels.label[i] >= 0) members[labels.label[i]].push(i);

  // confirm: one region is one component of the walkable area (up to walls thinner than 2 * padding - cell), so a handful
  // of samples decide it
  const confirmed = [];
  for (let k = 0; k < members.length; k++) {
    const m = members[k];
    const n = Math.min(m.length, 6);
    for (let j = 0; j < n; j++) {
      const idx = m[n === m.length ? j : Math.floor((j * (m.length - 1)) / (n - 1))];
      if (reach.compOf(centre(idx)) === fromComp) {
        confirmed.push(k);
        break;
      }
    }
  }
  if (confirmed.length === 0) return stats;
  // the biggest regions get the exact searches first (a tiny region next to the main area is cheap to bridge by estimate)
  confirmed.sort((a, b) => members[b].length - members[a].length || a - b);

  const domain = ctx.walkableDomain;
  const startPoint = domain.contains(from) ? from : centre(start.seed);
  const startOffset = domain.contains(from) ? 0 : start.offset;
  const seedIdx = [], seedVal = [];
  const regionMask = new Uint8Array(cols * rows);
  let budget = GAP_SEARCH_BUDGET;
  let testsLeft = GAP_TEST_BUDGET;
  for (const k of confirmed) {
    const m = members[k];
    for (const i of m) regionMask[i] = 1;
    const wanted = m.length <= 4 ? 1 : GAP_SEEDS_PER_REGION;
    // seeds: the cell nearest to the origin, then farthest-point samples (spread over the region)
    const chosen = [];
    const d2 = new Float64Array(m.length).fill(Infinity);
    let next = 0, best = Infinity;
    m.forEach((i, j) => {
      const p = centre(i);
      const d = Math.hypot(p.x - from.x, p.y - from.y);
      if (d < best) {
        best = d;
        next = j;
      }
    });
    while (chosen.length < Math.min(wanted, m.length)) {
      chosen.push(next);
      const pc = centre(m[next]);
      let far = -1, farD = -1;
      for (let j = 0; j < m.length; j++) {
        const q = centre(m[j]);
        d2[j] = Math.min(d2[j], Math.hypot(q.x - pc.x, q.y - pc.y));
        if (d2[j] > farD) {
          farD = d2[j];
          far = j;
        }
      }
      next = far;
    }
    let found = 0;
    for (const j of chosen) {
      if (budget <= 0 || testsLeft <= 0) break;
      budget--;
      stats.exactSearches++;
      const res = shortestPath(domain, startPoint, centre(m[j]), { maxTests: Math.min(300000, testsLeft) });
      testsLeft -= res.tests;
      if (res.found) {
        seedIdx.push(m[j]);
        seedVal.push(startOffset + res.length);
        found++;
      }
    }
    if (found === 0) {
      // no exact route (search budget spent, or the visibility search hit its cap): the cheapest honest number is a hop from an
      // already reachable neighbour within three cells; failing that the straight-line distance from the origin (a lower bound)
      let bestCell = -1, bestVal = Infinity;
      for (const i of m) {
        const r = (i / cols) | 0, c0 = i - r * cols;
        for (let dr = -3; dr <= 3; dr++) {
          for (let dc = -3; dc <= 3; dc++) {
            const rr = r + dr, cc = c0 + dc;
            if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue;
            const t = T[rr * cols + cc];
            if (!Number.isFinite(t) || regionMask[rr * cols + cc]) continue;
            const v = t + Math.hypot(dr, dc) * cell;
            if (v < bestVal) {
              bestVal = v;
              bestCell = i;
            }
          }
        }
      }
      if (bestCell >= 0) {
        seedIdx.push(bestCell);
        seedVal.push(bestVal);
      } else {
        const p = centre(m[chosen[0]]);
        seedIdx.push(m[chosen[0]]);
        seedVal.push(Math.hypot(p.x - from.x, p.y - from.y));
      }
    }
  }
  const T2 = marchMask(regionMask, cols, rows, cell, seedIdx, seedVal);
  for (const k of confirmed) {
    for (const i of members[k]) {
      if (Number.isFinite(T2[i])) {
        T[i] = T2[i];
        stats.bridgedCells++;
      }
    }
    stats.bridgedRegions++;
  }
  return stats;
}

/**
 * Travel field of a map: path distance from `from` (default: the Spawn point) to every cell of a raster over the
 * territory. The walkable area comes from one cached bake (keyed by the map content and the territory fingerprint).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {import('../territory/Territory.js').Territory} territory
 * @param {Point} [from] defaults to the first point named "Spawn"
 * @param {{ cell?: number, decorRegistry?: import('../decor/registry.js').DecorRegistry|string|null }} [opts]
 *   `decorRegistry`: the decor registry (or its file) a map with decor is baked against; nothing = the default place
 * @returns {TravelField}
 * @throws {AgentError} QRY-004 when there is no origin
 */
export function travelField(model, territory, from, opts = {}) {
  return travelFieldOfContext(contextFor(model, territory, { decorRegistry: opts.decorRegistry }), from, opts);
}

/**
 * Samples a field at a world position: the distance of the cell containing it, or null outside the raster.
 * @param {TravelField} field
 * @param {number} x
 * @param {number} y
 * @returns {number|null} -1 / Infinity / distance like `dist`
 */
export function sampleField(field, x, y) {
  const col = Math.floor((x - field.originX) / field.cell), row = Math.floor((y - field.originY) / field.cell);
  if (col < 0 || row < 0 || col >= field.cols || row >= field.rows) return null;
  return field.dist[row * field.cols + col];
}

/**
 * Cell counts of a field in one pass: walkable (>= 0 or Infinity), reachable (finite), unreachable (Infinity), the farthest
 * reachable distance and the index of its cell (-1 when nothing is reachable). A NaN cell counts as not walkable. Shared by
 * fieldSummary (`query field`) and the preview's heat sidecar.
 * @param {TravelField} field
 */
export function fieldCounts(field) {
  const { dist } = field;
  let reachable = 0, unreachable = 0, maxDist = 0, farthest = -1;
  for (let i = 0; i < dist.length; i++) {
    const d = dist[i];
    if (d < 0 || Number.isNaN(d)) continue;
    if (Number.isFinite(d)) {
      reachable++;
      if (d > maxDist) {
        maxDist = d;
        farthest = i;
      }
    } else unreachable++;
  }
  return { walkable: reachable + unreachable, reachable, unreachable, maxDist, farthest };
}

/**
 * Summary numbers of a field (what `query field` prints): reachable fraction, farthest reachable distance, the
 * unreachable regions (4-connected groups of walkable cells with distance Infinity: confirmed against the exact
 * reachability, see bridgeRasterGaps) with their bounding boxes.
 * @param {TravelField} field
 * @param {{ maxRegions?: number }} [opts]
 */
export function fieldSummary(field, { maxRegions = 20 } = {}) {
  const { dist, cols, rows, cell, originX, originY } = field;
  const { walkable, reachable, maxDist, farthest } = fieldCounts(field);
  const gaps = fieldGaps(field);
  const labels =labelComponents(cols, rows, (i) => dist[i] === Infinity);
  const regions = [];
  for (let k = 0; k < labels.count; k++) {
    const b = labels.boxes[k];
    regions.push({
      cells: labels.sizes[k],
      area: labels.sizes[k] * cell * cell,
      bbox: { minX: originX + b.minCol * cell, minY: originY + b.minRow * cell, maxX: originX + (b.maxCol + 1) * cell, maxY: originY + (b.maxRow + 1) * cell },
    });
  }
  regions.sort((a, b) => b.cells - a.cells || a.bbox.minY - b.bbox.minY || a.bbox.minX - b.bbox.minX);
  const round1 = (v) => Math.round(v * 10) / 10;
  const farRow = farthest >= 0 ? Math.floor(farthest / cols) : 0, farCol = farthest >= 0 ? farthest - farRow * cols : 0;
  return {
    from: field.from,
    cell,
    cols,
    rows,
    walkableCells: walkable,
    reachableCells: reachable,
    reachableFraction: walkable > 0 ? Math.round((reachable / walkable) * 10000) / 10000 : 0,
    maxDistance: round1(maxDist),
    maxSeconds: round1(maxDist / field.speedUnitsPerSec),
    farthest: farthest >= 0 ? { x: Math.round(originX + (farCol + 0.5) * cell), y: Math.round(originY + (farRow + 0.5) * cell) } : null,
    speedUnitsPerSec: field.speedUnitsPerSec,
    unreachableRegions: regions.slice(0, maxRegions).map((r) => ({ ...r, bbox: { minX: Math.round(r.bbox.minX), minY: Math.round(r.bbox.minY), maxX: Math.round(r.bbox.maxX), maxY: Math.round(r.bbox.maxY) } })),
    unreachableRegionCount: regions.length,
    // raster regions the exact geometry proved reachable after all (a gap narrower than a cell, a diagonal touch): bridged, not listed above
    bridged: { regions: gaps.bridgedRegions, cells: gaps.bridgedCells },
  };
}
