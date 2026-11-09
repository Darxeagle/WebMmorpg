// geom/spatialhash.js: the uniform-grid hash behind the dart-throwing samplers and the region index.

import { describe, it, expect } from 'vitest';
import { SpatialHash } from '../lib/geom/spatialhash.js';
import { createRng } from '../lib/kernel/rng.js';

describe('SpatialHash', () => {
  it('points: someAround offers the items of the cells around a position, and only those', () => {
    const h = new SpatialHash(100);
    h.addPoint('a', 10, 10);
    h.addPoint('b', 150, 10);
    h.addPoint('c', 450, 10);
    h.addPoint('d', -50, -50);
    const seen = (x, y, k) => {
      const out = [];
      h.someAround(x, y, k, (item) => {
        out.push(item);
        return false;
      });
      return out.sort();
    };
    expect(seen(10, 10, 0)).toEqual(['a']);
    expect(seen(10, 10, 1)).toEqual(['a', 'b', 'd']);
    expect(seen(10, 10, 5)).toEqual(['a', 'b', 'c', 'd']);
    expect(seen(2000, 2000, 2)).toEqual([]);
  });

  it('boxes: an item is offered in every cell its box touches (once per cell), some() stops at the first true', () => {
    const h = new SpatialHash(100);
    h.addBox('wide', 20, 20, 320, 60); // cells 0..3 in x, 0 in y
    h.addBox('small', 120, 20, 140, 40);
    const offered = [];
    expect(h.some(0, 0, 400, 100, (i) => { offered.push(i); return false; })).toBe(false);
    expect(offered.filter((i) => i === 'wide')).toHaveLength(4);
    expect(offered.filter((i) => i === 'small')).toHaveLength(1);
    const first = [];
    expect(h.some(0, 0, 400, 100, (i) => { first.push(i); return true; })).toBe(true);
    expect(first).toHaveLength(1);
    expect(h.some(500, 500, 600, 600, () => true)).toBe(false); // nothing there
  });

  it('the order is deterministic: rows (y) outer, columns (x) inner, insertion order inside a cell', () => {
    const h = new SpatialHash(10);
    h.addPoint('r1c1', 15, 15);
    h.addPoint('r0c1', 15, 5);
    h.addPoint('r0c0', 5, 5);
    h.addPoint('r0c0b', 6, 6);
    const order = [];
    h.some(0, 0, 20, 20, (i) => { order.push(i); return false; });
    expect(order).toEqual(['r0c0', 'r0c0b', 'r0c1', 'r1c1']);
  });

  it('finds every near neighbour a brute-force scan finds (random points, radius within the cells asked)', () => {
    const rng = createRng('spatial-hash');
    const pts = Array.from({ length: 400 }, (_, i) => ({ i, x: rng.range(-1000, 1000), y: rng.range(-1000, 1000) }));
    const h = new SpatialHash(80);
    for (const p of pts) h.addPoint(p, p.x, p.y);
    for (let probe = 0; probe < 60; probe++) {
      const x = rng.range(-1000, 1000);
      const y = rng.range(-1000, 1000);
      const r = 75;
      const brute = pts.filter((p) => Math.hypot(p.x - x, p.y - y) < r).map((p) => p.i).sort((a, b) => a - b);
      const got = [];
      h.someAround(x, y, Math.ceil(r / 80), (p) => {
        if (Math.hypot(p.x - x, p.y - y) < r) got.push(p.i);
        return false;
      });
      expect(got.sort((a, b) => a - b)).toEqual(brute);
    }
  });
});
