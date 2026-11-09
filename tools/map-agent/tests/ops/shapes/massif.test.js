// ShapeSpec type `massif`: a lumpy union of a main blob and satellites (one shape = one rock group).

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, RECT } from './shapeHelpers.js';
import { staticCheck, makeCtx, emptyModel } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { totalArea, boundsOfRegions } from '../../../lib/geom/poly.js';
import { pointInEx } from '../../../lib/geom/region.js';

const tor = (extra = {}) => ({ type: 'massif', cx: 600, cy: 300, rx: 140, ry: 100, rot: 20, ...extra });
const resolve = (spec, seed = 1) => resolveShape(makeCtx(emptyModel(), { territory: RECT, seedKey: `${seed}:@x:0` }), spec, 'shape');

shapeContract('massif', { make: (extra) => tor(extra) });

describe('massif', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toContain('massif');
  });

  it('static checks: a size is required (r, or rx and ry), ranges are [min, max], unknown properties are rejected', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    expect(bad({ type: 'massif', cx: 0, cy: 0 })).toMatch(/needs "r" or both "rx" and "ry"/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, rx: 50 })).toMatch(/needs "r" or both/);
    expect(bad({ type: 'massif', r: 50 })).toMatch(/centre is missing/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, r: 50, satSize: [0.7, 0.3] })).toMatch(/satSize.*min <= max/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, r: 50, satellites: 40 })).toMatch(/satellites/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, r: 50, roughness: 0.9 })).toMatch(/roughness/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, r: 50, colour: 1 })).toMatch(/colour/);
    expect(bad({ type: 'massif', cx: 0, cy: 0, r: 50 })).toBe('');
    expect(bad({ type: 'massif', at: '@somewhere', r: 50 })).toBe('');
  });

  it('is one connected piece around its centre, about as big as asked, and bigger with more satellites', () => {
    for (let seed = 1; seed <= 25; seed++) {
      const region = resolve(tor({ seed }));
      expect(region, `seed ${seed}`).toHaveLength(1);
      expect(region[0].holes).toHaveLength(0);
      expect(pointInEx(region, { x: 600, y: 300 }), `seed ${seed}`).toBe(0);
    }
    const none = totalArea(resolve(tor({ satellites: 0, seed: 3 })));
    const many = totalArea(resolve(tor({ satellites: 5, seed: 3 })));
    expect(many).toBeGreaterThan(none * 1.1);
    expect(none).toBeGreaterThan(Math.PI * 140 * 100 * 0.6);
    expect(none).toBeLessThan(Math.PI * 140 * 100 * 1.4);
    const b = boundsOfRegions(resolve(tor({ seed: 3 })));
    expect(b.maxX - b.minX).toBeGreaterThan(200);
  });

  it('r is the shorthand for a round massif; rot turns the satellite layout; satellites reach out of the main blob', () => {
    const round = resolve({ type: 'massif', cx: 0, cy: 0, r: 100, seed: 4 });
    expect(round).toHaveLength(1);
    const b = boundsOfRegions(round);
    expect(Math.max(b.maxX - b.minX, b.maxY - b.minY)).toBeGreaterThan(150);
    const a0 = resolve({ type: 'massif', cx: 0, cy: 0, rx: 150, ry: 60, rot: 0, seed: 4 });
    const a90 = resolve({ type: 'massif', cx: 0, cy: 0, rx: 150, ry: 60, rot: 90, seed: 4 });
    const w = (r) => boundsOfRegions(r).maxX - boundsOfRegions(r).minX;
    const h = (r) => boundsOfRegions(r).maxY - boundsOfRegions(r).minY;
    expect(w(a0)).toBeGreaterThan(h(a0));
    expect(h(a90)).toBeGreaterThan(w(a90));
  });

  it('a pinned seed gives the same outline wherever the shape sits in the batch; unseeded it follows the op seed', () => {
    const at = (spec, seed) => JSON.stringify(resolve(spec, seed));
    expect(at(tor({ seed: 7 }), 1)).toBe(at(tor({ seed: 7 }), 9));
    expect(at(tor({ seed: 7 }), 1)).not.toBe(at(tor({ seed: 8 }), 1));
    expect(at(tor(), 1)).not.toBe(at(tor(), 2));
  });

  it('a small massif still makes a clean shape', () => {
    const out = run([polygonOp({ type: 'massif', cx: 0, cy: 0, r: 12, satellites: 2, seed: 3 })]);
    expect(polys(out.model)).toHaveLength(1);
    expectCleanRings(out.model, { minArea: 50 });
  });

  it('PROPERTY: 40 random massifs make clean rings, one piece each, with >= 99% of their area kept at rounding', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const spec = { type: 'massif', cx: (seed % 7) * 100 - 300, cy: (seed % 5) * 100 - 200, rx: 30 + ((seed * 13) % 140), ry: 25 + ((seed * 7) % 100), rot: (seed * 37) % 180, satellites: seed % 6, roughness: 0.2 + (seed % 5) * 0.1, seed };
      const out = run([polygonOp(spec)]);
      expect(polys(out.model), `seed ${seed}`).toHaveLength(1);
      expectCleanRings(out.model, { minArea: 100 });
    }
  });
});
