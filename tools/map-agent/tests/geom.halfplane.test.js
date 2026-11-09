// geom/halfplane.js: half-plane clipping, exact Voronoi cells, canonical edge densification for the patchwork.

import { describe, it, expect } from 'vitest';
import { clipHalfPlane, voronoiCells, warpedCell } from '../lib/geom/halfplane.js';
import { area } from '../lib/geom/poly.js';
import { pointInPolygon, signedArea } from '../lib/bridge/editorBridge.js';
import { createRng } from '../lib/kernel/rng.js';

const BOX = { minX: -500, minY: -400, maxX: 600, maxY: 500 };
const boxArea = (BOX.maxX - BOX.minX) * (BOX.maxY - BOX.minY);

const randomSites = (n, seed) => {
  const rng = createRng(seed);
  return Array.from({ length: n }, () => ({ x: rng.range(BOX.minX, BOX.maxX), y: rng.range(BOX.minY, BOX.maxY) }));
};

describe('clipHalfPlane', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

  it('keeps the side a*x + b*y <= c and cuts exactly on the line', () => {
    const left = clipHalfPlane(sq, 1, 0, 4); // x <= 4
    expect(area(left)).toBeCloseTo(40, 9);
    const diag = clipHalfPlane(sq, 1, 1, 10); // x + y <= 10
    expect(area(diag)).toBeCloseTo(50, 9);
  });

  it('returns the polygon when it is wholly inside and [] when it is wholly outside or degenerate', () => {
    expect(area(clipHalfPlane(sq, 1, 0, 100))).toBe(100);
    expect(clipHalfPlane(sq, 1, 0, -1)).toEqual([]);
    expect(clipHalfPlane(sq, 1, 0, 0)).toEqual([]); // only an edge survives
  });

  it('keeps the winding of its input', () => {
    const cw = clipHalfPlane(sq, 1, 1, 12);
    expect(Math.sign(signedArea(cw))).toBe(Math.sign(signedArea(sq)));
  });
});

describe('voronoiCells', () => {
  it('the cells partition the box: their areas add up to the box and every site lies in its own cell', () => {
    for (const seed of [1, 2, 3]) {
      const sites = randomSites(60, seed);
      const cells = voronoiCells(sites, BOX);
      expect(cells).toHaveLength(60);
      const total = cells.reduce((n, c) => n + area(c), 0);
      expect(total).toBeCloseTo(boxArea, 3);
      cells.forEach((c, i) => {
        expect(c.length).toBeGreaterThanOrEqual(3);
        expect(pointInPolygon(sites[i], c)).toBe(true);
      });
    }
  });

  it('is EXACT: every probe point belongs to the cell of its nearest site (checked against brute force)', () => {
    const sites = randomSites(120, 7);
    const cells = voronoiCells(sites, BOX);
    const rng = createRng(99);
    for (let n = 0; n < 1500; n++) {
      const p = { x: rng.range(BOX.minX + 1, BOX.maxX - 1), y: rng.range(BOX.minY + 1, BOX.maxY - 1) };
      let nearest = 0;
      let best = Infinity;
      sites.forEach((s, i) => {
        const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
        if (d < best) {
          best = d;
          nearest = i;
        }
      });
      expect(pointInPolygon(p, cells[nearest]), `probe ${n}`).toBe(true);
    }
  });

  it('every cell is convex and clockwise on screen', () => {
    const cells = voronoiCells(randomSites(40, 4), BOX);
    for (const c of cells) {
      expect(signedArea(c)).toBeGreaterThan(0);
      for (let i = 0; i < c.length; i++) {
        const a = c[i], b = c[(i + 1) % c.length], d = c[(i + 2) % c.length];
        expect((b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x)).toBeGreaterThan(-1e-6);
      }
    }
  });

  it('a single site owns the whole box; two sites split it on the bisector; duplicates give the cell to the first', () => {
    expect(area(voronoiCells([{ x: 0, y: 0 }], BOX)[0])).toBeCloseTo(boxArea, 6);
    const two = voronoiCells([{ x: -100, y: 0 }, { x: 100, y: 0 }], BOX);
    expect(area(two[0])).toBeCloseTo((0 - BOX.minX) * (BOX.maxY - BOX.minY), 6);
    expect(area(two[1])).toBeCloseTo((BOX.maxX - 0) * (BOX.maxY - BOX.minY), 6);
    const dup = voronoiCells([{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 300, y: 5 }], BOX);
    expect(dup[1]).toEqual([]);
    expect(dup[0].length).toBeGreaterThan(2);
    expect(dup.reduce((n, c) => n + (c.length ? area(c) : 0), 0)).toBeCloseTo(boxArea, 3);
  });

  it('is deterministic and handles an empty list', () => {
    const sites = randomSites(30, 5);
    expect(JSON.stringify(voronoiCells(sites, BOX))).toBe(JSON.stringify(voronoiCells(sites, BOX)));
    expect(voronoiCells([], BOX)).toEqual([]);
  });

  it('runs 400 cells quickly', () => {
    const sites = randomSites(400, 11);
    const t0 = performance.now();
    const cells = voronoiCells(sites, BOX);
    const ms = performance.now() - t0;
    expect(cells.reduce((n, c) => n + area(c), 0)).toBeCloseTo(boxArea, 2);
    expect(ms).toBeLessThan(2000);
  });
});

describe('warpedCell', () => {
  const warp = (p) => ({ x: p.x + 12 * Math.sin(p.y / 37), y: p.y + 12 * Math.cos(p.x / 41) });

  it('two cells that share an edge get the same warped points on it (the border stays shared)', () => {
    const sites = [{ x: -120, y: 10 }, { x: 140, y: -30 }, { x: 10, y: 260 }];
    const cells = voronoiCells(sites, BOX);
    const a = warpedCell(cells[0], warp, 25);
    const b = warpedCell(cells[1], warp, 25);
    const key = (p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`;
    const inB = new Set(b.map(key));
    const shared = a.filter((p) => inB.has(key(p)));
    expect(shared.length).toBeGreaterThan(8); // the common edge is long: many points, not just its corners
  });

  it('densifies every edge to about the spacing and keeps the corners', () => {
    const cell = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const out = warpedCell(cell, (p) => p, 25);
    expect(out).toHaveLength(16);
    for (const corner of cell) expect(out.some((p) => p.x === corner.x && p.y === corner.y)).toBe(true);
  });

  it('an edge walked in either direction yields the same points', () => {
    const a = { x: 3, y: 7 }, b = { x: 211, y: 90 };
    const fwd = warpedCell([a, b, { x: 100, y: 300 }], (p) => p, 20);
    const rev = warpedCell([{ x: 100, y: 300 }, b, a], (p) => p, 20);
    const key = (p) => `${p.x.toFixed(9)},${p.y.toFixed(9)}`;
    expect(new Set(fwd.map(key))).toEqual(new Set(rev.map(key)));
  });
});
