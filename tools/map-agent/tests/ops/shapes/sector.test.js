// ShapeSpec type `sector`: a filled wedge or an annular sector.

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, RECT } from './shapeHelpers.js';
import { staticCheck, makeCtx, emptyModel } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { totalArea } from '../../../lib/geom/poly.js';
import { pointInEx } from '../../../lib/geom/region.js';

const wedge = (extra = {}) => ({ type: 'sector', cx: 100, cy: -50, r1: 900, from: 20, to: 80, ...extra });
const resolve = (spec) => resolveShape(makeCtx(emptyModel(), { territory: RECT }), spec, 'shape');
const inside = (region, x, y) => pointInEx(region, { x, y }) >= 0;
const polar = (c, r, deg) => ({ x: c.x + r * Math.cos((deg * Math.PI) / 180), y: c.y + r * Math.sin((deg * Math.PI) / 180) });

shapeContract('sector', { make: (extra) => wedge(extra), seedable: false });

describe('sector', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toContain('sector');
  });

  it('static checks: from, to and r1 are required, r0 must be smaller than r1', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    expect(bad({ type: 'sector', cx: 0, cy: 0, r1: 100, from: 0 })).toMatch(/to/);
    expect(bad({ type: 'sector', cx: 0, cy: 0, from: 0, to: 90 })).toMatch(/r1/);
    expect(bad({ type: 'sector', cx: 0, cy: 0, r1: 100, from: 0, to: 90 })).toBe('');
    expect(bad({ type: 'sector', cx: 0, cy: 0, r0: 100, r1: 100, from: 0, to: 90 })).toMatch(/r0.*smaller than/);
    expect(bad({ type: 'sector', cx: 0, cy: 0, r1: 100, from: 0, to: 90, rx: 4 })).toMatch(/rx/);
  });

  it('is a wedge: the area is half r^2 times the angle, clockwise on screen (0 = east, 90 = south), the apex is the centre', () => {
    const region = resolve(wedge());
    const expected = 0.5 * 900 * 900 * ((60 * Math.PI) / 180);
    expect(totalArea(region) / expected).toBeGreaterThan(0.995);
    expect(totalArea(region) / expected).toBeLessThan(1.001);
    const c = { x: 100, y: -50 };
    expect(inside(region, polar(c, 500, 50).x, polar(c, 500, 50).y)).toBe(true);
    expect(inside(region, polar(c, 500, 10).x, polar(c, 500, 10).y)).toBe(false);
    expect(inside(region, polar(c, 500, 90).x, polar(c, 500, 90).y)).toBe(false);
    expect(inside(region, polar(c, 950, 50).x, polar(c, 950, 50).y)).toBe(false);
    expect(inside(region, 100 + 400, -50 + 400)).toBe(true); // south-east of the centre is 45 degrees
    expect(inside(region, 100 + 400, -50 - 400)).toBe(false); // north-east is 315
  });

  it('an annular sector has an inner radius; `to` at or below `from` wraps around; compass north is 270', () => {
    const ring = resolve(wedge({ r0: 400, from: 225, to: 315, cx: 0, cy: 0 }));
    expect(inside(ring, 0, -600)).toBe(true); // straight north
    expect(inside(ring, 0, -300)).toBe(false); // inside r0
    expect(inside(ring, 0, 600)).toBe(false);
    const expected = 0.5 * (900 * 900 - 400 * 400) * (Math.PI / 2);
    expect(totalArea(ring) / expected).toBeGreaterThan(0.99);
    const across = resolve({ type: 'sector', cx: 0, cy: 0, r1: 500, from: 350, to: 10 });
    expect(inside(across, 400, 0)).toBe(true);
    expect(inside(across, -400, 0)).toBe(false);
    expect(totalArea(across) / (0.5 * 500 * 500 * ((20 * Math.PI) / 180))).toBeGreaterThan(0.99);
  });

  it('a span of 360 or more is the full disc, or a ring with a hole when r0 > 0', () => {
    const disc = resolve({ type: 'sector', cx: 0, cy: 0, r1: 300, from: 0, to: 360 });
    expect(disc).toHaveLength(1);
    expect(disc[0].holes).toHaveLength(0);
    expect(totalArea(disc) / (Math.PI * 300 * 300)).toBeGreaterThan(0.99);
    const ring = resolve({ type: 'sector', cx: 0, cy: 0, r0: 100, r1: 300, from: 10, to: 400 });
    expect(ring[0].holes).toHaveLength(1);
    expect(inside(ring, 0, 0)).toBe(false);
    expect(inside(ring, 200, 0)).toBe(true);
  });

  it('keeps a huge radius within the vertex budget', () => {
    const big = resolve({ type: 'sector', cx: 0, cy: 0, r0: 1000, r1: 9000, from: 0, to: 360 });
    expect(big[0].points.length).toBeLessThanOrEqual(120);
    const out = run([polygonOp({ type: 'sector', cx: 0, cy: 0, r1: 1900, from: 200, to: 340 })]);
    expectCleanRings(out.model);
    for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(250);
  });

  it('takes @refs as its centre and works wherever a ShapeSpec goes (boolean intersect with the territory: a compass quarter)', () => {
    const out = run([
      { op: 'spawn.set', as: 'spawn', at: [0, 800] },
      { op: 'colorZone.add', as: 'quarter', color: '#778899', shape: { type: 'boolean', op: 'intersect', a: [{ type: 'territory' }], b: [{ type: 'sector', at: '@spawn', r1: 5000, from: 225, to: 315 }] } },
    ]);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
    const all = out.model.colorZones.flatMap((z) => z.points);
    expect(Math.min(...all.map((p) => p.y))).toBeLessThan(-1500);
    expect(Math.max(...all.map((p) => p.y))).toBeLessThan(801); // nothing south of the apex
  });
});
