// ShapeSpec type `ragged`: the organic version of any shape.

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, storedArea, RECT } from './shapeHelpers.js';
import { staticCheck, failure, makeCtx, emptyModel } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { distanceToBoundary, totalArea, ellipsePolygon, toRegion } from '../../../lib/geom/poly.js';
import { pointInEx } from '../../../lib/geom/region.js';

const OVAL = { type: 'ellipse', cx: 300, cy: 200, rx: 260, ry: 160 };
const rag = (extra = {}, of = OVAL) => ({ type: 'ragged', of, amp: 40, scale: 160, ...extra });

shapeContract('ragged', { make: (extra) => rag(extra) });

describe('ragged', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toContain('ragged');
  });

  it('static checks: `of` is a shape (errors name shape.of...), amp is required, unknown properties are rejected', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`);
    expect(bad({ type: 'ragged', amp: 10 }).join()).toMatch(/of/);
    expect(bad({ type: 'ragged', of: OVAL }).join()).toMatch(/amp/);
    expect(bad(rag({ amp: 0 })).join()).toMatch(/amp/);
    expect(bad(rag({ octaves: 9 })).join()).toMatch(/octaves/);
    expect(bad(rag({ wobble: 1 })).join()).toMatch(/wobble/);
    expect(bad(rag({}, { type: 'ellipse', cx: 0, cy: 0, rx: -5, ry: 3 })).join()).toMatch(/shape\.of/);
    expect(bad(rag({}, { type: 'nope' })).join()).toMatch(/unknown shape type/);
    expect(bad(rag())).toEqual([]);
    expect(bad(rag({ of: '@somewhere' }))).toEqual([]);
  });

  it('keeps the shape recognisable: every boundary point stays within about amp of the source, the area within 25%', () => {
    const ctx = makeCtx(emptyModel(), { territory: RECT, seedKey: '1:@x:0' });
    const source = resolveShape(ctx, OVAL, 'shape')[0].points;
    const region = resolveShape(ctx, rag({ seed: 3 }), 'shape');
    expect(region).toHaveLength(1);
    let far = 0;
    for (const p of region[0].points) far = Math.max(far, distanceToBoundary(p, source));
    expect(far).toBeLessThan(40 * 1.25 + 3);
    expect(far).toBeGreaterThan(10); // it really is ragged
    expect(totalArea(region) / totalArea([toRegion(source)])).toBeGreaterThan(0.75);
    expect(totalArea(region) / totalArea([toRegion(source)])).toBeLessThan(1.25);
  });

  it('can take any shape: a ring (holes stay holes), a boolean, an offset of a reference', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'ellipse', cx: 0, cy: 0, rx: 400, ry: 400 }], b: [{ type: 'ellipse', cx: 0, cy: 0, rx: 200, ry: 200 }] };
    const region = resolveShape(makeCtx(emptyModel(), { territory: RECT, seedKey: '1:@x:0' }), rag({ seed: 2 }, ring), 'shape');
    expect(region).toHaveLength(1);
    expect(region[0].holes).toHaveLength(1);
    expect(pointInEx(region, { x: 0, y: 0 })).toBe(-1); // the courtyard is still open
    expect(pointInEx(region, { x: 300, y: 0 })).toBe(0);
    const out = run([
      { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 150, ry: 120 } },
      { op: 'colorZone.add', as: 'halo', shape: { type: 'ragged', of: { type: 'offset', of: '@camp.outline', delta: 70 }, amp: 20, seed: 4 }, color: '#7a502c' },
    ]);
    expect(out.model.colorZones).toHaveLength(1);
  });

  it('the same seed deforms the same way, a different seed differently', () => {
    const at = (seed) => resolveShape(makeCtx(emptyModel(), { territory: RECT }), rag({ seed }), 'shape')[0].points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
    expect(at(5)).toBe(at(5));
    expect(at(5)).not.toBe(at(6));
  });

  it('a small source shape is not thrown away as dust', () => {
    const out = run([polygonOp({ type: 'ragged', of: { type: 'rect', cx: 0, cy: 0, w: 14, h: 14 }, amp: 1.5, scale: 20, seed: 1 })]);
    expect(polys(out.model)).toHaveLength(1);
    expect(storedArea(out.model)).toBeGreaterThan(100);
  });

  it('maxVertices keeps even a long outline within the vertex budget', () => {
    const out = run([polygonOp({ type: 'ragged', of: { type: 'territory' }, amp: 30, scale: 200, maxVertices: 60, seed: 1 })], { territory: RECT });
    for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(60);
    expectCleanRings(out.model);
  });

  it('a source that is too thin to survive is an error with a hint, never a silent nothing', () => {
    const err = failure([polygonOp({ type: 'ragged', of: { type: 'strip', path: [[0, 0], [300, 0]], width: 2 }, amp: 1, scale: 20, seed: 1 })]);
    expect(err.code).toBe('OPS-008');
    expect(err.hint).toMatch(/too thin/);
  });

  it('works on shapes of the ellipse helper too (no hidden dependency on the type)', () => {
    const base = ellipsePolygon({ cx: 0, cy: 0, rx: 100, ry: 100, n: 32 });
    expect(base).toHaveLength(32);
    const region = resolveShape(makeCtx(emptyModel(), { territory: RECT }), rag({ seed: 1 }, { type: 'points', points: base }), 'shape');
    expect(region.length).toBeGreaterThan(0);
  });
});
