// placement/masks.js - raster clearance fields (a candidate FILTER) and exact polygon gaps (the VERDICT) for the placement ops
// (scatter, camp.place ...). OWNER: G1. The API below is FROZEN for the other areas; extend it with new exports, never change a signature.
//
// WHY two layers. A raster is cheap (one lookup per attempt) but only approximate: it samples cell CENTRES, so a thin wall can be
// missed (markOutlines fixes that) and every answer is off by up to ~0.9 cell. The exact functions below measure the real polygons.
// The contract of a placement op is therefore: the field test only DISCARDS candidates (conservatively, it may reject a candidate that
// would have been fine), and the exact test is what ACCEPTS one. Measured in the spike: gaps of 74.4..75.5 for a requested 75
// (the 0.6 below is the rounding of the new outline to whole numbers: ROUND_SLACK covers it).
//
// (the raster window of a run, makeGrid, lives in geom/raster.js)
//   regionsOfShapes(shapeViews)                        the real outlines of shape views (obstacles, roads, zones, points as tiny discs ...)
//   distanceToRegions(regions, grid)  -> Field         distance in world units from every cell to the nearest cell touched by `regions`
//   distanceToEdge(regions, grid)     -> Field         distance from every INSIDE cell to the nearest outside cell (the territory edge)
//   (both fields are CACHED by their exact input within the process: a batch of 40 ops asks for the same obstacle field again and again; clearFieldCache() empties it)
//   sampleField(field, x, y)          -> number        the field value at a world position (field.outside beyond the grid)
//   markOutlines(raster, regions)                      marks every cell an outline passes through (thin rails would be missed otherwise)
//   RegionIndex                                        spatial hash of regions: gap(ring, limit) = the gap to a region closer than limit, Infinity if none is
// (the exact gaps between two rings, ringGap / boundaryGap / regionGap, live in geom/segment.js)
//
// A Field is { grid, dist: Float32Array, outside }: `dist[row * grid.cols + col]`, cell (0,0) has its top-left corner at (grid.minX,
// grid.minY), the sample point of a cell is its centre. `outside` is what sampleField returns beyond the grid (1e9 = nothing near
// for item fields, 0 = "blocked" for the edge field).

import { rasterizeEx, clearanceField } from '../../geom/raster.js';
import { toRegion, regularPolygon, boundsOfRegions } from '../../geom/poly.js';
import { polygonBounds } from '../../bridge/editorBridge.js';
import { regionGap } from '../../geom/segment.js';
import { SpatialHash } from '../../geom/spatialhash.js';

/** @typedef {import('../../geom/poly.js').Point} Point */
/** @typedef {import('../../geom/poly.js').Bounds} Bounds */
/** @typedef {import('../../geom/poly.js').ExPolygon} ExPolygon */
/** @typedef {{ minX: number, minY: number, cols: number, rows: number, cell: number }} Grid */
/** @typedef {{ grid: Grid, dist: Float32Array, outside: number }} Field */

/** Distance value that means "nothing near" in an item field. */
export const FAR = 1e9;

// ---- the field cache -----------------------------------------------------------------------------------------------------------
// A distance field costs 30 to 100 ms on a 4000 x 4000 map and a batch asks for the same one again and again (the obstacles of four scatters in a row, the territory edge of
// every op). The cache key is the EXACT input: the grid and every coordinate of every region (the hash only finds the entry, the coordinates are compared before a hit
// is believed), so a hit is the same numbers the computation would give, never a stale field. Fields are read-only for every consumer. Bounded by the cells held.

/** At most this many raster cells of cached fields (4 bytes each + the key): about 32 MB. */
const FIELD_CACHE_CELLS = 8_000_000;
/** @type {Map<string, { coords: Float64Array, field: Field }[]>} */
const fieldCache = new Map();
let fieldCacheCells = 0;
/** Counts of this process (a test hook): computed fields and cache hits. */
export const fieldStats = { computed: 0, hits: 0 };

/** Every coordinate of the regions, with the ring lengths between them: the exact content of a region list. */
function regionCoords(regions) {
  let n = 1;
  for (const ex of regions) {
    n += 2 + ex.points.length * 2;
    for (const h of ex.holes ?? []) n += 1 + h.length * 2;
  }
  const out = new Float64Array(n);
  let i = 0;
  out[i++] = regions.length;
  for (const ex of regions) {
    out[i++] = ex.points.length;
    for (const q of ex.points) {
      out[i++] = q.x;
      out[i++] = q.y;
    }
    out[i++] = (ex.holes ?? []).length;
    for (const h of ex.holes ?? []) {
      out[i++] = h.length;
      for (const q of h) {
        out[i++] = q.x;
        out[i++] = q.y;
      }
    }
  }
  return out;
}

/** 32-bit FNV-1a over the bits of the numbers. */
function hashCoords(coords) {
  const bits = new Uint32Array(coords.buffer, coords.byteOffset, coords.length * 2);
  let h = 0x811c9dc5;
  for (let i = 0; i < bits.length; i++) h = Math.imul(h ^ bits[i], 0x01000193);
  return (h >>> 0).toString(16);
}

const sameCoords = (a, b) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/** The field `compute()` gives for (`kind`, `regions`, `grid`), computed once per exact input. */
function cachedField(kind, regions, grid, compute) {
  const coords = regionCoords(regions);
  const key = `${kind}|${grid.minX},${grid.minY},${grid.cols},${grid.rows},${grid.cell}|${coords.length}|${hashCoords(coords)}`;
  const bucket = fieldCache.get(key);
  const hit = bucket?.find((e) => sameCoords(e.coords, coords));
  if (hit) {
    fieldStats.hits += 1;
    fieldCache.delete(key); // most recently used last
    fieldCache.set(key, bucket);
    return hit.field;
  }
  fieldStats.computed += 1;
  const field = compute();
  const cells = grid.cols * grid.rows;
  if (cells <= FIELD_CACHE_CELLS / 2) {
    fieldCache.set(key, [...(bucket ?? []), { coords, field }]);
    fieldCacheCells += cells;
    while (fieldCacheCells > FIELD_CACHE_CELLS && fieldCache.size > 1) {
      const oldest = fieldCache.keys().next().value;
      for (const e of fieldCache.get(oldest)) fieldCacheCells -= e.field.grid.cols * e.field.grid.rows;
      fieldCache.delete(oldest);
    }
  }
  return field;
}

/** Empties the field cache (tests; memory). */
export function clearFieldCache() {
  fieldCache.clear();
  fieldCacheCells = 0;
}

/**
 * The real outlines of shape views (ctx.shapeViews() entries): obstacle rects/polygons as their outline, a grid by its wall cells, roads,
 * zones and colour zones by their polygon, a point as a tiny hexagon (radius 0.5). Baked obstacles are DERIVED data (compile
 * regenerates them from the raw ones) and are left out.
 * @param {Iterable<import('../../doc/shapes.js').Shape>} shapes
 * @returns {ExPolygon[]}
 */
export function regionsOfShapes(shapes) {
  const out = [];
  for (const s of shapes) {
    if (s.footprint) out.push(toRegion(s.footprint)); // a decor object occupies its footprint
    else if (s.point) out.push(toRegion(regularPolygon({ cx: s.point.x, cy: s.point.y, r: 0.5, sides: 6 })));
    else if (s.kind === 'grid') for (const w of s.wallPolygons ?? []) out.push(toRegion(w));
    else if (s.kind === 'bakedObstacle') continue;
    else if (s.polygon && s.polygon.length >= 3) out.push({ points: s.polygon, holes: s.holes ?? [] });
  }
  return out;
}

/**
 * Marks every cell an outline passes through (dense sampling every cell/4). The scanline fill samples cell centres, so a 3 unit rail is
 * marked in only some cells and a clearance field built from it under-estimates the distance (measured: real gaps of 27 where 75 was
 * asked); with the outlines marked the same worlds audit at 74.4..75.5.
 * @param {{ cols: number, rows: number, cell: number, minX: number, minY: number, mask: Uint8Array }} raster
 * @param {ExPolygon[]} regions
 */
export function markOutlines(raster, regions) {
  const { cols, rows, cell, minX, minY, mask } = raster;
  const step = cell / 4;
  const mark = (x, y) => {
    const c = Math.floor((x - minX) / cell);
    const r = Math.floor((y - minY) / cell);
    if (c >= 0 && r >= 0 && c < cols && r < rows) mask[r * cols + c] = 1;
  };
  for (const ex of regions) {
    for (const ring of [ex.points, ...(ex.holes ?? [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
        for (let k = 0; k <= n; k++) mark(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n);
      }
    }
  }
}

/**
 * Distance field to the nearest cell covered by `regions` (outlines marked). Cells beyond the grid are far (FAR). With no regions every
 * cell is FAR.
 * @param {ExPolygon[]} regions
 * @param {Grid} grid
 * @returns {Field}
 */
export function distanceToRegions(regions, grid) {
  const size = grid.cols * grid.rows;
  if (regions.length === 0) return { grid, dist: new Float32Array(size).fill(FAR), outside: FAR };
  return cachedField('regions', regions, grid, () => {
    const raster = rasterizeEx(regions, grid);
    markOutlines(raster, regions);
    const free = new Uint8Array(size);
    for (let i = 0; i < size; i++) free[i] = raster.mask[i] ? 0 : 1;
    return { grid, dist: clearanceField({ ...raster, mask: free }), outside: FAR };
  });
}

/**
 * Distance field to the OUTSIDE of `regions` (the territory edge): an inside cell gets the distance to the nearest outside cell, an outside
 * cell 0 ("reject"), and a sample beyond the grid is 0 too.
 * @param {ExPolygon[]} regions
 * @param {Grid} grid
 * @returns {Field}
 */
export function distanceToEdge(regions, grid) {
  return cachedField('edge', regions, grid, () => ({ grid, dist: clearanceField(rasterizeEx(regions, grid)), outside: 0 }));
}

/**
 * The value of `field` at a world position (the cell the position falls in; no interpolation, so callers add a slack of ~0.75 cell).
 * @param {Field} field
 * @param {number} x
 * @param {number} y
 * @returns {number}
 */
export function sampleField(field, x, y) {
  const g = field.grid;
  const col = Math.floor((x - g.minX) / g.cell);
  const row = Math.floor((y - g.minY) / g.cell);
  if (col < 0 || row < 0 || col >= g.cols || row >= g.rows) return field.outside;
  return field.dist[row * g.cols + col];
}

/**
 * A spatial hash over regions for repeated exact "how close is this ring to anything in there" questions (an avoid item with
 * hundreds of outlines, 1500 obstacles). Build once, query per accepted candidate.
 */
export class RegionIndex {
  /**
   * @param {ExPolygon[]} regions
   * @param {number} [bucket] bucket edge in world units
   */
  constructor(regions, bucket = 200) {
    this.regions = regions;
    this.bucket = bucket;
    this.boxes = regions.map((ex) => polygonBounds(ex.points));
    this.hash = new SpatialHash(bucket);
    this.stamp = new Uint32Array(regions.length);
    this.tick = 0;
    this.bounds = boundsOfRegions(regions);
    this.boxes.forEach((b, i) => this.hash.addBox(i, b.minX, b.minY, b.maxX, b.maxY));
  }

  /**
   * Whether anything is closer than `limit`: the exact gap to the FIRST region found closer than `limit` (0 = overlap; not necessarily the
   * nearest one, the search stops there), Infinity when every region is `limit` or farther away.
   * @param {Point[]} ring
   * @param {number} limit
   * @returns {number}
   */
  gap(ring, limit) {
    if (this.regions.length === 0) return Infinity;
    const b = polygonBounds(ring);
    this.tick = (this.tick + 1) >>> 0;
    if (this.tick === 0) {
      this.stamp.fill(0);
      this.tick = 1;
    }
    let best = Infinity;
    const found = this.hash.some(b.minX - limit, b.minY - limit, b.maxX + limit, b.maxY + limit, (i) => {
      if (this.stamp[i] === this.tick) return false; // offered by an earlier cell already
      this.stamp[i] = this.tick;
      const box = this.boxes[i];
      if (box.minX > b.maxX + limit || box.maxX < b.minX - limit || box.minY > b.maxY + limit || box.maxY < b.minY - limit) return false;
      const d = regionGap(ring, this.regions[i], limit);
      if (d < best) best = d;
      return best < limit;
    });
    return found || best < limit ? best : Infinity;
  }
}
