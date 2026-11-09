// Raster helpers shared by the travel field, free-position search and lint metrics: a scanline fill of
// ExPolygons into a cell mask and an exact Euclidean distance transform (clearance field).
//
// Conventions: a raster covers `cols x rows` cells of `cell` world units, row-major (index = row * cols + col), cell
// (0,0) has its top-left corner at (minX, minY) (Y down), and the sample point of a cell is its CENTRE. The mask
// therefore says "is the cell centre walkable"; features narrower than one cell can be missed. Reachability verdicts
// never come from a raster (they come from Clipper erosion, see reach.js): a raster only draws and measures.

import { signedArea } from '../bridge/editorBridge.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').Bounds} Bounds */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

/**
 * @typedef {object} Raster
 * @property {number} cols
 * @property {number} rows
 * @property {number} cell world units per cell
 * @property {number} minX world x of the left edge of column 0
 * @property {number} minY world y of the top edge of row 0
 * @property {Uint8Array} mask 1 where the cell centre lies inside the region
 */

/**
 * The raster window over `bounds` grown by `margin` on every side: cells of `cell` world units, the origin snapped down to a multiple of the cell (rasters of the
 * same cell size line up), coarsened (a larger whole cell size) until it has at most `maxCells` cells, so a 12000 x 12000 map stays affordable. Deterministic.
 * @param {Bounds} bounds
 * @param {{ cell?: number, margin?: number, maxCells?: number }} [opts]
 * @returns {{ minX: number, minY: number, cols: number, rows: number, cell: number }}
 */
export function makeGrid(bounds, { cell = 10, margin = 40, maxCells = 3_000_000 } = {}) {
  const w = bounds.maxX - bounds.minX + 2 * margin;
  const h = bounds.maxY - bounds.minY + 2 * margin;
  let c = cell;
  if ((w / c + 2) * (h / c + 2) > maxCells) c = Math.max(cell, Math.ceil(Math.sqrt((w * h) / maxCells) * 1.002));
  for (let tries = 0; ; tries++) {
    const minX = Math.floor((bounds.minX - margin) / c) * c;
    const minY = Math.floor((bounds.minY - margin) / c) * c;
    const cols = Math.ceil((bounds.maxX + margin - minX) / c) + 1;
    const rows = Math.ceil((bounds.maxY + margin - minY) / c) + 1;
    // (not-a-number or infinite bounds never fit: they stop after a few tries instead of coarsening for ever)
    if (!(cols * rows > maxCells) || tries >= 64) return { minX, minY, cols, rows, cell: c };
    c += 1;
  }
}

/** World position of the centre of cell (col,row). @param {{minX:number,minY:number,cell:number}} r */
export function cellCentre(r, col, row) {
  return { x: r.minX + (col + 0.5) * r.cell, y: r.minY + (row + 0.5) * r.cell };
}

/**
 * Scanline-fills a list of ExPolygons (outer rings + holes, any winding) into a cell mask over `bounds`.
 * @param {ExPolygon[]} exs
 * @param {{ minX: number, minY: number, cols: number, rows: number, cell: number }} grid
 * @returns {Raster}
 */
export function rasterizeEx(exs, grid) {
  const { minX, minY, cols, rows, cell } = grid;
  const mask = new Uint8Array(cols * rows);
  /** @type {Array<Array<[number, number]>>} */
  const buckets = Array.from({ length: rows }, () => []);
  const addRing = (ring, weight) => {
    const n = ring.length;
    // normalise so that an outer ring contributes +1 inside it whatever its winding, a hole -1
    const orientation = signedArea(ring) >= 0 ? 1 : -1;
    for (let i = 0; i < n; i++) {
      const a = ring[i], b = ring[(i + 1) % n];
      if (a.y === b.y) continue;
      const y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
      const r0 = Math.max(0, Math.ceil((y0 - minY) / cell - 0.5));
      const r1 = Math.min(rows - 1, Math.floor((y1 - minY) / cell - 0.5));
      for (let r = r0; r <= r1; r++) {
        const y = minY + (r + 0.5) * cell;
        if (y < y0 || y >= y1) continue;
        const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
        buckets[r].push([x, (a.y < b.y ? 1 : -1) * orientation * weight]);
      }
    }
  };
  for (const ex of exs) {
    addRing(ex.points, 1);
    for (const hole of ex.holes ?? []) addRing(hole, -1);
  }
  for (let r = 0; r < rows; r++) {
    const xs = buckets[r].sort((u, v) => u[0] - v[0]);
    let wn = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      wn += xs[i][1];
      if (wn !== 0) {
        const c0 = Math.max(0, Math.ceil((xs[i][0] - minX) / cell - 0.5));
        const c1 = Math.min(cols - 1, Math.floor((xs[i + 1][0] - minX) / cell - 0.5));
        for (let c = c0; c <= c1; c++) mask[r * cols + c] = 1;
      }
    }
  }
  return { cols, rows, cell, minX, minY, mask };
}

/**
 * Exact squared-distance transform (Felzenszwalb-Huttenlocher): for every cell inside the mask, the distance in
 * WORLD units from its centre to the nearest cell centre outside the mask, minus half a cell (the expected offset
 * between a blocked cell centre and the true boundary), floored at 0. Cells outside the mask are 0. Cells beyond the
 * raster window count as free, so the window must extend at least as far as the largest clearance you care about
 * past the region of interest.
 * @param {Raster} raster
 * @returns {Float32Array} clearance per cell
 */
export function clearanceField(raster) {
  const { cols, rows, mask, cell } = raster;
  const INF = 1e20;
  const size = Math.max(cols, rows);
  const f = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1);
  const out = new Float64Array(cols * rows);
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? INF : 0;
  // one pass of the transform along the line of n cells that starts at index `start` and steps by `stride` (a column: stride cols, a row: stride 1), in place
  const pass = (n, start, stride) => {
    for (let q = 0, p = start; q < n; q++, p += stride) f[q] = out[p];
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < n; q++) {
      let s;
      for (;;) {
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        if (s <= z[k] && k > 0) k--;
        else break;
      }
      if (s <= z[k]) {
        v[0] = q;
        z[0] = -INF;
        z[1] = INF;
        k = 0;
      } else {
        k++;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
      }
    }
    k = 0;
    for (let q = 0, p = start; q < n; q++, p += stride) {
      while (z[k + 1] < q) k++;
      const d = q - v[k];
      out[p] = d * d + f[v[k]];
    }
  };
  for (let c = 0; c < cols; c++) pass(rows, c, cols);
  for (let r = 0; r < rows; r++) pass(cols, r * cols, 1);
  const res = new Float32Array(cols * rows);
  for (let i = 0; i < res.length; i++) {
    if (!mask[i]) continue;
    const d = Math.sqrt(out[i]) * cell;
    res[i] = Number.isFinite(d) && d < 1e9 ? Math.max(0, d - cell / 2) : 1e9;
  }
  return res;
}

/**
 * 4-connected components of a boolean cell predicate.
 * @param {number} cols
 * @param {number} rows
 * @param {(index: number) => boolean} inSet
 * @returns {{ label: Int32Array, count: number, sizes: number[], boxes: Array<{ minCol: number, minRow: number, maxCol: number, maxRow: number }> }}
 */
export function labelComponents(cols, rows, inSet) {
  const label = new Int32Array(cols * rows).fill(-1);
  const sizes = [];
  const boxes = [];
  const stack = new Int32Array(cols * rows);
  for (let start = 0; start < label.length; start++) {
    if (label[start] !== -1 || !inSet(start)) continue;
    const id = sizes.length;
    let sp = 0, count = 0;
    stack[sp++] = start;
    label[start] = id;
    const box = { minCol: cols, minRow: rows, maxCol: -1, maxRow: -1 };
    while (sp > 0) {
      const i = stack[--sp];
      count++;
      const r = (i / cols) | 0, c = i - r * cols;
      if (c < box.minCol) box.minCol = c;
      if (c > box.maxCol) box.maxCol = c;
      if (r < box.minRow) box.minRow = r;
      if (r > box.maxRow) box.maxRow = r;
      if (c > 0 && label[i - 1] === -1 && inSet(i - 1)) { label[i - 1] = id; stack[sp++] = i - 1; }
      if (c < cols - 1 && label[i + 1] === -1 && inSet(i + 1)) { label[i + 1] = id; stack[sp++] = i + 1; }
      if (r > 0 && label[i - cols] === -1 && inSet(i - cols)) { label[i - cols] = id; stack[sp++] = i - cols; }
      if (r < rows - 1 && label[i + cols] === -1 && inSet(i + cols)) { label[i + cols] = id; stack[sp++] = i + cols; }
    }
    sizes.push(count);
    boxes.push(box);
  }
  return { label, count: sizes.length, sizes, boxes };
}

