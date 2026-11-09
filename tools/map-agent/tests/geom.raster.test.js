// geom/raster.js: makeGrid, the one raster window planner of the placement ops and the free-position search.

import { describe, it, expect } from 'vitest';
import { makeGrid, clearanceField } from '../lib/geom/raster.js';

describe('makeGrid', () => {
  it('covers the bounds plus the margin with whole cells', () => {
    const g = makeGrid({ minX: -2000, minY: -1000, maxX: 2000, maxY: 1000 }, { cell: 10, margin: 40 });
    expect(g.cell).toBe(10);
    expect(g.minX).toBeLessThanOrEqual(-2040);
    expect(g.minY).toBeLessThanOrEqual(-1040);
    expect(g.minX + g.cols * g.cell).toBeGreaterThanOrEqual(2040);
    expect(g.minY + g.rows * g.cell).toBeGreaterThanOrEqual(1040);
    expect(Math.abs(g.minX % 10)).toBe(0);
  });

  it('snaps the origin down to a multiple of the cell, so rasters of the same cell size line up, whatever the bounds and the margin', () => {
    const a = makeGrid({ minX: -1003, minY: 17, maxX: 500, maxY: 777 }, { cell: 25, margin: 60 });
    const b = makeGrid({ minX: -1100, minY: -3, maxX: 900, maxY: 900 }, { cell: 25, margin: 45 });
    for (const g of [a, b]) {
      expect(Math.abs(g.minX % 25)).toBe(0);
      expect(Math.abs(g.minY % 25)).toBe(0);
    }
    expect(a.minX).toBe(-1075);
    expect(a.minY).toBe(-50);
    // the last column / row cover the far edge plus the margin
    expect(a.minX + a.cols * a.cell).toBeGreaterThanOrEqual(500 + 60);
    expect(a.minY + a.rows * a.cell).toBeGreaterThanOrEqual(777 + 60);
  });

  it('coarsens a huge map instead of allocating more than maxCells', () => {
    const huge = { minX: -9000, minY: -9000, maxX: 9000, maxY: 9000 };
    const g = makeGrid(huge, { cell: 10, margin: 40, maxCells: 3_000_000 });
    expect(g.cols * g.rows).toBeLessThanOrEqual(3_000_000);
    expect(g.cell).toBeGreaterThan(10);
    expect(g.cell).toBeLessThan(15);
    expect(makeGrid(huge, { cell: 10, margin: 40, maxCells: 3_000_000 })).toEqual(g); // deterministic
  });
});

// H4 (F8): the distance transform was rewritten without a closure call per cell (about twice as fast). It must give the SAME numbers, bit for bit: the reference below is the
// previous implementation, kept verbatim.
function referenceClearanceField(raster) {
  const { cols, rows, mask, cell } = raster;
  const INF = 1e20;
  const size = Math.max(cols, rows);
  const f = new Float64Array(size), v = new Int32Array(size), z = new Float64Array(size + 1);
  const out = new Float64Array(cols * rows);
  for (let i = 0; i < out.length; i++) out[i] = mask[i] ? INF : 0;
  const pass = (n, get, set) => {
    for (let q = 0; q < n; q++) f[q] = get(q);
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
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      set(q, (q - v[k]) * (q - v[k]) + f[v[k]]);
    }
  };
  for (let c = 0; c < cols; c++) pass(rows, (r) => out[r * cols + c], (r, val) => { out[r * cols + c] = val; });
  for (let r = 0; r < rows; r++) pass(cols, (c) => out[r * cols + c], (c, val) => { out[r * cols + c] = val; });
  const res = new Float32Array(cols * rows);
  for (let i = 0; i < res.length; i++) {
    if (!mask[i]) continue;
    const d = Math.sqrt(out[i]) * cell;
    res[i] = Number.isFinite(d) && d < 1e9 ? Math.max(0, d - cell / 2) : 1e9;
  }
  return res;
}

describe('clearanceField (H4: same numbers as before, faster)', () => {
  const mulberry = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const raster = (cols, rows, density, seed, cell = 10) => {
    const rnd = mulberry(seed);
    const mask = new Uint8Array(cols * rows);
    for (let i = 0; i < mask.length; i++) mask[i] = rnd() < density ? 1 : 0;
    return { cols, rows, cell, minX: 0, minY: 0, mask };
  };

  it('is bit-identical to the previous implementation on random masks of several shapes and densities', () => {
    let n = 0;
    for (const [cols, rows] of [[1, 1], [7, 3], [3, 7], [40, 25], [64, 64], [150, 90]]) {
      for (const density of [0, 0.02, 0.3, 0.9, 1]) {
        const r = raster(cols, rows, density, cols * 1000 + rows + Math.round(density * 100));
        const a = clearanceField(r);
        const b = referenceClearanceField(r);
        expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer)), `${cols}x${rows} density ${density}`).toBe(true);
        n++;
      }
    }
    expect(n).toBe(30);
  });

  it('a lone blocked cell in a free raster: the distance grows with the Euclidean distance to it, minus half a cell', () => {
    const r = raster(21, 21, 1, 1);
    r.mask[10 * 21 + 10] = 0;
    const field = clearanceField(r);
    expect(field[10 * 21 + 10]).toBe(0);
    expect(field[10 * 21 + 13]).toBeCloseTo(3 * 10 - 5, 4);
    expect(field[14 * 21 + 13]).toBeCloseTo(5 * 10 - 5, 4); // a 3-4-5 triangle
  });
});
