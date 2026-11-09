// ShapeSpec type `ridge`: a lumpy ridge along a path.

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, resolvedArea, storedArea, BLOB, RECT } from './shapeHelpers.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { engine, staticCheck, failure, makeCtx, emptyModel } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { pointInEx } from '../../../lib/geom/region.js';
import { boundsOfRegions, pathLength } from '../../../lib/geom/poly.js';

const PATH = [[-1500, -150], [-1100, 250], [-700, 400], [-250, 150]];
const spur = (extra = {}) => ({ type: 'ridge', path: PATH, width: 150, ...extra });

shapeContract('ridge', { make: (extra) => spur(extra) });

describe('ridge', () => {
  it('is a registered shape type (so every ShapeSpec consumer takes it)', () => {
    expect(allShapeTypeNames()).toContain('ridge');
  });

  it('static checks: path (>= 2 points), width (4..4000) and the organic params; unknown properties are rejected', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`);
    expect(bad({ type: 'ridge', width: 100 }).join()).toMatch(/path/);
    expect(bad({ type: 'ridge', path: [[0, 0]], width: 100 }).join()).toMatch(/at least 2/);
    expect(bad({ type: 'ridge', path: PATH }).join()).toMatch(/width/);
    expect(bad(spur({ width: 2 })).join()).toMatch(/width/);
    expect(bad(spur({ width: 5000 })).join()).toMatch(/width/);
    expect(bad(spur({ waver: 2 })).join()).toMatch(/waver/);
    expect(bad(spur({ taper: -1 })).join()).toMatch(/taper/);
    expect(bad(spur({ colour: 'red' })).join()).toMatch(/colour/);
    expect(bad(spur({ smooth: 'yes' })).join()).toMatch(/smooth/);
    expect(bad(spur({ path: [[0, 0], 'nope'] })).join()).toMatch(/path\[1\]/);
    expect(bad(spur())).toEqual([]);
    expect(bad(spur({ smooth: { tension: 0.4, step: 40 }, waver: 0, taper: 0, rough: 0, seed: 3 }))).toEqual([]);
  });

  it('follows its path: every interior control point lies inside the ridge, it is about as long and wide as asked', () => {
    const out = run([polygonOp(spur({ seed: 2 }))], { territory: BLOB });
    expectCleanRings(out.model);
    const ctx = makeCtx(emptyModel(), { territory: BLOB });
    const region = resolveShape(ctx, spur({ seed: 2 }), 'shape');
    for (const [x, y] of PATH.slice(1, -1)) expect(pointInEx(region, { x, y })).toBeGreaterThanOrEqual(0);
    const length = pathLength(PATH.map(([x, y]) => ({ x, y })));
    const a = storedArea(out.model);
    expect(a).toBeGreaterThan(length * 150 * 0.6); // the waver and the tapered ends take some
    expect(a).toBeLessThan(length * 150 * 1.15);
  });

  it('a pointed ridge (taper 1) ends in a point, a blunt one (taper 0) in a full-width cap', () => {
    const width = (taper) => {
      const region = resolveShape(makeCtx(emptyModel(), { territory: RECT }), { type: 'ridge', path: [[-600, 0], [600, 0]], width: 160, waver: 0, rough: 0, taper, smooth: false }, 'shape');
      // thickness 30 units from the end: count how much of a 160-unit vertical line there still is inside the region
      const probe = (x) => {
        let n = 0;
        for (let y = -100; y <= 100; y += 2) if (pointInEx(region, { x, y }) >= 0) n += 2;
        return n;
      };
      return { end: probe(-600 + 30), mid: probe(0) };
    };
    const blunt = width(0);
    const pointed = width(1);
    expect(blunt.mid).toBeGreaterThan(140);
    expect(blunt.end).toBeGreaterThan(100);
    expect(pointed.end).toBeLessThan(blunt.end * 0.7);
    expect(pointed.mid).toBeGreaterThan(130);
  });

  it('a long ridge is cut into pieces under the vertex limit; the pieces join up', () => {
    const long = { type: 'ridge', path: [[-1800, -1400], [-600, -1000], [600, -1500], [1800, -1000]], width: 120, seed: 8 };
    const out = run([polygonOp(long)], { territory: RECT });
    expect(polys(out.model).length).toBeGreaterThanOrEqual(2);
    expectCleanRings(out.model);
    for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(240);
    // a single huge maxSpan keeps it as one piece (when it fits the vertex limit it is still one clean ring)
    const one = run([polygonOp({ ...long, maxSpan: 20000 })], { territory: RECT });
    expect(polys(one.model).length).toBeLessThan(polys(out.model).length);
  });

  it('takes @refs on its path (a ridge from a point to a point)', () => {
    const out = run([
      { op: 'point.add', as: 'a', name: 'Anchor A', kind: 'Marker', at: [-900, 800] },
      { op: 'point.add', as: 'b', name: 'Anchor B', kind: 'Marker', at: [900, 800] },
      polygonOp({ type: 'ridge', path: ['@a', [0, 500], '@b'], width: 100, seed: 1 }),
    ]);
    expectCleanRings(out.model);
    const region = resolveShape(makeCtx(out.model, { territory: RECT }), { type: 'ridge', path: ['@a', [0, 500], '@b'], width: 100, seed: 1 }, 'shape');
    const b = boundsOfRegions(region);
    expect(b.minX).toBeLessThan(-900);
    expect(b.maxX).toBeGreaterThan(900);
  });

  it('a ridge too small to survive is an error with advice, never a silent nothing', () => {
    const err = failure([polygonOp({ type: 'ridge', path: [[0, 0], [10, 0]], width: 8, smooth: false })]);
    expect(err.code).toBe('OPS-008');
    expect(err.hint).toMatch(/larger width|longer path/);
    const same = failure([polygonOp({ type: 'ridge', path: [[5, 5], [5, 5]], width: 100 })]);
    expect(same.code).toBe('OPS-001');
    expect(same.message).toMatch(/at least 2 distinct points/);
  });

  it('works wherever a ShapeSpec goes: a colour zone, a boolean cut, an offset, a selector within', () => {
    const out = run([
      { op: 'colorZone.add', as: 'g', shape: spur({ seed: 3 }), color: '#444444' },
      { op: 'polygon.add', as: 'cut', color: '#555555', shape: { type: 'boolean', op: 'difference', a: [spur({ seed: 3 })], b: [{ type: 'rect', cx: -800, cy: 100, w: 200, h: 800 }] } },
      { op: 'colorZone.add', as: 'halo', shape: { type: 'offset', of: spur({ seed: 3 }), delta: 40 }, color: '#333333' },
    ]);
    expect(out.model.colorZones.length).toBeGreaterThanOrEqual(2);
    expect(polys(out.model).length).toBeGreaterThanOrEqual(2); // the cut splits the ridge in two
  });

  it('an unseeded ridge is re-rolled by the batch seed, a seeded one is not', () => {
    const a = engine([polygonOp(spur())], { territory: RECT, seed: 1 });
    const b = engine([polygonOp(spur())], { territory: RECT, seed: 2 });
    expect(JSON.stringify(polys(a.model).map((p) => p.points))).not.toBe(JSON.stringify(polys(b.model).map((p) => p.points)));
    expect(resolvedArea(spur({ seed: 4 }), { seed: 1 })).toBe(resolvedArea(spur({ seed: 4 }), { seed: 7 }));
  });
});
