// placement/masks.js: the clearance fields (and why the outlines are marked) and the region index (the grid: tests/geom.raster.test.js, the exact gaps: tests/geom.segment.test.js).

import { describe, it, expect } from 'vitest';
import { regionsOfShapes, distanceToRegions, distanceToEdge, sampleField, markOutlines, RegionIndex, FAR, clearFieldCache, fieldStats } from '../../../lib/ops/placement/masks.js';
import { regionGap } from '../../../lib/geom/segment.js';
import { rasterizeEx, makeGrid } from '../../../lib/geom/raster.js';
import { rectPoints, regularPolygon } from '../../../lib/geom/poly.js';
import { iterShapes } from '../../../lib/doc/shapes.js';
import { createRng } from '../../../lib/kernel/rng.js';
import { engine } from '../helpers.js';

const sq = (cx, cy, w, h = w) => [
  { x: cx - w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy + h / 2 },
  { x: cx - w / 2, y: cy + h / 2 },
];
const ex = (points, holes = []) => ({ points, holes });

describe('regionsOfShapes', () => {
  it('takes the real outlines of obstacles, grid walls, roads, zones and points, and leaves baked obstacles out', () => {
    const out = engine([
      { op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 100, h: 20, rot: 30 },
      { op: 'polygon.add', as: 'p', shape: { type: 'regular', cx: 500, cy: 0, r: 60, sides: 6 } },
      { op: 'grid.add', as: 'g', cx: 900, cy: 0, w: 100, h: 75, cellSize: 25, walls: [[0, 0], [1, 1]] },
      { op: 'road.add', as: 'rd', path: [[-300, 300], [300, 300]], width: 40, color: '#b59b6a' },
      { op: 'zone.add', as: 'z', name: 'Z', shape: { type: 'regular', cx: 0, cy: 700, r: 100, sides: 8 } },
      { op: 'point.add', as: 'pt', name: 'Pt', kind: 'Gate', at: [0, -700] },
    ]);
    const model = out.model;
    model.bakedObstacles.push({ id: 'baked-x', name: '', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }], holes: [], color: '#5a463a' });
    const shapes = [...iterShapes(model)];
    const regions = regionsOfShapes(shapes);
    // rect 1 + polygon 1 + grid 2 wall cells + road 1 + zone 1 + point 1 = 7 (no baked one, no ground wash here)
    expect(regions).toHaveLength(7);
    const point = regions.find((r) => r.points.length === 6 && Math.abs(r.points[0].y + 700) < 2 && Math.abs(r.points[0].x) < 2);
    expect(point).toBeDefined(); // the point is a hexagon of radius 0.5 around its position
    expect(regionsOfShapes([])).toEqual([]);
  });
});

describe('distance fields', () => {
  const grid = makeGrid({ minX: -500, minY: -500, maxX: 500, maxY: 500 }, { cell: 10, margin: 100 });

  it('distanceToRegions: the value at a cell is the distance to the nearest covered cell, FAR with nothing, FAR beyond the grid', () => {
    const f = distanceToRegions([ex(sq(0, 0, 100))], grid);
    expect(sampleField(f, 0, 0)).toBe(0); // inside the obstacle
    expect(sampleField(f, 200, 0)).toBeGreaterThan(130);
    expect(sampleField(f, 200, 0)).toBeLessThan(160); // true distance 150, +-1 cell
    expect(sampleField(f, 9999, 0)).toBe(FAR);
    const none = distanceToRegions([], grid);
    expect(sampleField(none, 0, 0)).toBe(FAR);
    expect(none.dist.every((v) => v === FAR)).toBe(true);
  });

  it('a field is the distance to the REAL outline within about two cells, and never over-estimates it by more than ~one cell', () => {
    const f = distanceToRegions([ex(sq(0, 0, 100))], grid);
    const at = (x, y) => sampleField(f, x, y);
    const trueDist = (x, y) => Math.hypot(Math.max(0, Math.abs(x) - 50), Math.max(0, Math.abs(y) - 50));
    const rng = createRng('field-vs-true');
    for (let i = 0; i < 300; i++) {
      const x = rng.range(-400, 400);
      const y = rng.range(-400, 400);
      const f2 = at(x, y);
      const t = trueDist(x, y);
      expect(f2 - t, `over-estimate at ${x},${y}`).toBeLessThan(10.5); // a field value is at most ~one cell above the truth
      expect(t - f2, `under-estimate at ${x},${y}`).toBeLessThan(20); // and (diagonals, corner cells) at most two cells below it
    }
  });

  it('markOutlines: a 3 unit rail that the scanline fill would miss still blocks its cells', () => {
    const rail = [ex(sq(0, 0.4, 400, 3))];
    const plain = rasterizeEx(rail, grid);
    const marked = rasterizeEx(rail, grid);
    markOutlines(marked, rail);
    const count = (r) => r.mask.reduce((n, v) => n + v, 0);
    expect(count(plain)).toBe(0); // the fill alone sees nothing of it: no cell centre lies inside a 3 unit strip
    expect(count(marked)).toBeGreaterThan(count(plain));
    expect(count(marked)).toBeGreaterThanOrEqual(38); // 400 / 10 cells along the rail, at least one row
    const f = distanceToRegions(rail, grid);
    for (const x of [-190, -100, 0, 90, 190]) expect(sampleField(f, x, 0), `x=${x}`).toBe(0);
    // 75 above the rail the field reads about 70 (true distance 73, one cell of slack); with the rail missed it would read FAR
    expect(sampleField(f, 0, 75)).toBeGreaterThanOrEqual(60);
    expect(sampleField(f, 0, 75)).toBeLessThanOrEqual(80);
  });

  it('distanceToEdge: an inside cell reads the distance to the edge, an outside cell and beyond-the-grid read 0', () => {
    const f = distanceToEdge([ex(sq(0, 0, 600))], grid);
    expect(sampleField(f, 0, 0)).toBeGreaterThan(280);
    expect(sampleField(f, 0, 0)).toBeLessThan(310);
    expect(sampleField(f, 250, 0)).toBeGreaterThan(40);
    expect(sampleField(f, 250, 0)).toBeLessThan(60);
    expect(sampleField(f, 400, 0)).toBe(0);
    expect(sampleField(f, 99999, 0)).toBe(0);
  });
});

describe('RegionIndex', () => {
  it('RegionIndex agrees with a brute-force scan on random worlds and says Infinity beyond the limit', () => {
    const rng = createRng('region-index');
    const regions = [];
    for (let i = 0; i < 150; i++) regions.push(ex(regularPolygon({ cx: rng.range(-1500, 1500), cy: rng.range(-1500, 1500), r: rng.range(10, 80), sides: rng.int(3, 9), rotDeg: rng.range(0, 90) })));
    regions.push(ex(sq(0, 0, 3000), [sq(0, 0, 2800)])); // a big frame whose bbox covers everything
    const index = new RegionIndex(regions, 150);
    for (let i = 0; i < 120; i++) {
      const probe = regularPolygon({ cx: rng.range(-1400, 1400), cy: rng.range(-1400, 1400), r: rng.range(5, 40), sides: 5, rotDeg: rng.range(0, 60) });
      const limit = 75;
      const brute = Math.min(...regions.map((r) => regionGap(probe, r)));
      const got = index.gap(probe, limit);
      if (brute >= limit) expect(got).toBe(Infinity);
      else {
        expect(got).toBeLessThan(limit);
        expect(got).toBeGreaterThanOrEqual(brute - 1e-9);
      }
    }
    expect(new RegionIndex([]).gap(sq(0, 0, 10), 50)).toBe(Infinity);
    expect(rectPoints(10, 10)).toHaveLength(4);
  });
});

describe('the field cache (H4 F8): the same exact input is computed once, any difference is computed again', () => {
  const grid = makeGrid({ minX: -400, minY: -400, maxX: 400, maxY: 400 }, { cell: 10, margin: 100 });
  const base = () => [ex(sq(0, 0, 200), [sq(0, 0, 60)])];

  it('a repeated call returns the cached field (the same object, no new computation); both kinds', () => {
    clearFieldCache();
    const before = { ...fieldStats };
    const a = distanceToRegions(base(), grid);
    const b = distanceToRegions(base(), grid); // an equal but different region object
    expect(b).toBe(a);
    const e1 = distanceToEdge(base(), grid);
    const e2 = distanceToEdge(base(), grid);
    expect(e2).toBe(e1);
    expect(fieldStats.computed - before.computed).toBe(2);
    expect(fieldStats.hits - before.hits).toBe(2);
    expect(e1).not.toBe(a); // a different kind of field of the same regions is not the same field
  });

  it('never a stale field: one moved vertex, a changed hole, another grid or another region count each give their own numbers', () => {
    clearFieldCache();
    const a = distanceToRegions(base(), grid);
    const moved = base();
    moved[0].points[2] = { x: 101, y: 100 }; // one vertex, one unit
    const b = distanceToRegions(moved, grid);
    expect(b).not.toBe(a);
    const noHole = [ex(sq(0, 0, 200))];
    const c = distanceToRegions(noHole, grid);
    expect(c).not.toBe(a);
    expect(Buffer.from(c.dist.buffer).equals(Buffer.from(a.dist.buffer))).toBe(false);
    const finer = makeGrid({ minX: -400, minY: -400, maxX: 400, maxY: 400 }, { cell: 8, margin: 100 });
    expect(distanceToRegions(base(), finer)).not.toBe(a);
    // each computed field equals a fresh computation with an empty cache
    clearFieldCache();
    const fresh = distanceToRegions(moved, grid);
    expect(Buffer.from(fresh.dist.buffer).equals(Buffer.from(b.dist.buffer))).toBe(true);
  });

  it('a region mutated AFTER it was cached does not poison the entry: the key holds a copy of the coordinates', () => {
    clearFieldCache();
    const regions = base();
    const a = distanceToRegions(regions, grid);
    regions[0].points[0] = { x: -300, y: -300 }; // the caller edits its own list in place
    const b = distanceToRegions(regions, grid);
    expect(b).not.toBe(a);
    expect(distanceToRegions(base(), grid)).toBe(a); // the original input still finds its own field
  });

  it('is bounded: filling it with many different fields never grows without limit and always answers correctly', () => {
    clearFieldCache();
    const big = makeGrid({ minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 }, { cell: 10, margin: 100 }); // ~170k cells
    const first = distanceToRegions([ex(sq(0, 0, 100))], big);
    for (let i = 1; i <= 80; i++) distanceToRegions([ex(sq(i * 3, 0, 100))], big);
    const again = distanceToRegions([ex(sq(0, 0, 100))], big); // evicted by now (80 x 170k cells > the bound): recomputed, the same numbers
    expect(Buffer.from(again.dist.buffer).equals(Buffer.from(first.dist.buffer))).toBe(true);
  });
});
