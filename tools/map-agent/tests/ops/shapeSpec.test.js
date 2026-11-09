import { describe, it, expect } from 'vitest';
import { signedArea } from '../../lib/bridge/editorBridge.js';
import { totalArea, area, isSimplePolygon, boundsOfAll, boundsOfRegions } from '../../lib/geom/poly.js';
import '../../lib/ops/library.js';
import { checkShapeSpec, resolveShape, normalizeSpec, SHAPE_TYPES } from '../../lib/ops/shapeSpec.js';
import { Territory } from '../../lib/territory/Territory.js';
import { AliasTable } from '../../lib/ops/refs.js';
import { engine, emptyModel, makeCtx, thrown } from './helpers.js';

const check = (spec) => {
  const errors = [];
  checkShapeSpec(spec, 'shape', errors);
  return errors;
};
const near = (a, b, tol) => Math.abs(a - b) <= tol;

describe('ShapeSpec: static checks', () => {
  it('knows every documented type', () => {
    expect([...SHAPE_TYPES].sort()).toEqual(['blob', 'boolean', 'ellipse', 'offset', 'points', 'rect', 'ref', 'regular', 'roundedRect', 'strip', 'territory']);
  });

  it('accepts the shorthands: array of points, "@alias", {ref}, {points}', () => {
    expect(check([[0, 0], [10, 0], [10, 10]])).toEqual([]);
    expect(check('@camp')).toEqual([]);
    expect(check({ ref: '@camp.outline' })).toEqual([]);
    expect(check({ points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] })).toEqual([]);
    expect(normalizeSpec('@a').spec).toEqual({ type: 'ref', ref: '@a' });
    expect(normalizeSpec([[0, 0]]).spec.type).toBe('points');
  });

  it('reports path-qualified errors', () => {
    expect(check({ type: 'ellipse', cx: 0, cy: 0, rx: 'abc', ry: 5 })).toEqual([{ path: 'shape.rx', message: 'expected number, got "abc"' }]);
    expect(check({ type: 'nope' })[0]).toMatchObject({ path: 'shape.type' });
    expect(check({ type: 'rect', cx: 0, cy: 0, w: 10 }).map((e) => e.path)).toContain('shape.h');
    expect(check({ type: 'regular', cx: 0, cy: 0, r: 10, sides: 2 })[0].message).toMatch(/>= 3/);
    expect(check({ type: 'rect', cx: 0, cy: 0, w: 10, h: 10, bogus: 1 })).toEqual([{ path: 'shape.bogus', message: 'unknown property' }]);
    expect(check({})[0].message).toMatch(/missing "type"/);
    expect(check(42)[0].message).toMatch(/expected a ShapeSpec/);
    expect(check('camp')[0].message).toMatch(/expected a ShapeSpec/);
  });

  it('recurses into offset.of, boolean.a/b and strip points with full paths', () => {
    expect(check({ type: 'offset', of: { type: 'rect', cx: 0, cy: 0, w: 'x', h: 5 }, delta: 5 })[0].path).toBe('shape.of.w');
    expect(check({ type: 'boolean', op: 'union', a: [{ type: 'regular', cx: 0, cy: 0, r: 5, sides: 5 }], b: [{ type: 'ellipse' }] })[0].path).toMatch(/^shape\.b\[0\]/);
    expect(check({ type: 'strip', path: [[0, 0], [10, 'a']], width: 5 })[0].path).toBe('shape.path[1]');
    expect(check({ type: 'strip', path: [[0, 0]], width: 5 })[0].message).toMatch(/at least 2/);
    expect(check({ type: 'points', points: [[0, 0], [1, 1]] })[0].message).toMatch(/at least 3/);
  });

  it('needs exactly one centre form and a size for blobs; ref needs exactly one source', () => {
    expect(check({ type: 'rect', w: 10, h: 10 })[0].message).toMatch(/centre is missing/);
    expect(check({ type: 'rect', at: [0, 0], cx: 1, cy: 1, w: 10, h: 10 })[0].message).toMatch(/either "at" or/);
    expect(check({ type: 'blob', cx: 0, cy: 0 })[0].message).toMatch(/"r" or both/);
    expect(check({ type: 'ref' })[0].message).toMatch(/exactly one/);
    expect(check({ type: 'ref', ref: '@a', select: { kind: 'zone' } })[0].message).toMatch(/exactly one/);
    expect(check({ type: 'ref', ref: '@bad.prop' })[0].message).toMatch(/unknown property/);
    expect(check({ type: 'ref', select: { colour: 'x' } })[0].path).toBe('shape.select.colour');
  });
});

describe('ShapeSpec: resolution', () => {
  const ctx = (model) => makeCtx(model ?? emptyModel());

  it('rect: exact area for any rotation, clockwise', () => {
    const [r] = resolveShape(ctx(), { type: 'rect', cx: 100, cy: 50, w: 200, h: 100, rot: 30 });
    expect(area(r.points)).toBeCloseTo(20000, 6);
    expect(signedArea(r.points)).toBeGreaterThan(0);
    expect(r.holes).toEqual([]);
  });

  it('regular, ellipse and roundedRect have the expected areas', () => {
    const hex = resolveShape(ctx(), { type: 'regular', cx: 0, cy: 0, r: 100, sides: 6 });
    expect(area(hex[0].points)).toBeCloseTo((3 * Math.sqrt(3) / 2) * 100 * 100, 4);
    const ell = resolveShape(ctx(), { type: 'ellipse', cx: 0, cy: 0, rx: 200, ry: 100, n: 128 });
    expect(near(area(ell[0].points), Math.PI * 20000, 200)).toBe(true);
    const rr = resolveShape(ctx(), { type: 'roundedRect', cx: 0, cy: 0, w: 200, h: 100, radius: 20 });
    expect(near(area(rr[0].points), 20000 - (4 - Math.PI) * 400, 60)).toBe(true);
  });

  it('the centre may be an @alias reference', () => {
    const model = emptyModel();
    const refs = new AliasTable();
    const c = makeCtx(model, { refs });
    model.addPoint({ x: 300, y: -200 }, 'Marker', 'Marker');
    refs.define('m', [model.points[0].id]);
    const [hex] = resolveShape(c, { type: 'regular', at: '@m', r: 50, sides: 6 });
    const b = boundsOfRegions([hex]);
    expect(near((b.minX + b.maxX) / 2, 300, 1)).toBe(true);
    expect(near((b.minY + b.maxY) / 2, -200, 50)).toBe(true);
  });

  it('blob: simple, deterministic per op seed key, different per seed key, and a "seed" field pins it', () => {
    const spec = { type: 'blob', cx: 0, cy: 0, rx: 300, ry: 200, roughness: 0.4 };
    const a = resolveShape(makeCtx(emptyModel(), { seedKey: 's1' }), spec)[0].points;
    const a2 = resolveShape(makeCtx(emptyModel(), { seedKey: 's1' }), spec)[0].points;
    const b = resolveShape(makeCtx(emptyModel(), { seedKey: 's2' }), spec)[0].points;
    expect(a).toEqual(a2);
    expect(a).not.toEqual(b);
    expect(isSimplePolygon(a)).toBe(true);
    const pinnedA = resolveShape(makeCtx(emptyModel(), { seedKey: 'x' }), { ...spec, seed: 5 })[0].points;
    const pinnedB = resolveShape(makeCtx(emptyModel(), { seedKey: 'y' }), { ...spec, seed: 5 })[0].points;
    expect(pinnedA).toEqual(pinnedB);
  });

  it('blob: always simple across many seeds (also after the emit layer rounds and repairs it)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const out = engine([{ op: 'polygon.add', as: 'b', shape: { type: 'blob', cx: 0, cy: 0, r: 25 + seed * 3, roughness: 0.7, octaves: 5, seed } }]);
      expect(out.ok, `seed ${seed}`).toBe(true);
      expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(1);
      for (const p of out.model.obstaclePolygons) expect(isSimplePolygon(p.points), `seed ${seed}`).toBe(true);
    }
  });

  it('strip: open stroke area ~ length * width; closed stroke is an annulus', () => {
    const [open] = resolveShape(ctx(), { type: 'strip', path: [[0, 0], [400, 0]], width: 40, cap: 'butt' });
    expect(area(open.points)).toBeCloseTo(16000, 0);
    const ring = resolveShape(ctx(), { type: 'strip', path: [[0, 0], [200, 0], [200, 200], [0, 200]], width: 20, closed: true, join: 'miter' });
    expect(ring).toHaveLength(1);
    expect(ring[0].holes).toHaveLength(1);
    expect(totalArea(ring)).toBeCloseTo(220 * 220 - 180 * 180, 0);
    const smooth = resolveShape(ctx(), { type: 'strip', path: [[0, 0], [300, 100], [600, -100], [900, 0]], width: 30, smooth: true });
    expect(smooth).toHaveLength(1);
    expect(smooth[0].points.length).toBeGreaterThan(20);
  });

  it('offset grows, shrinks and refuses an empty result with a hint', () => {
    const square = { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 };
    const grown = resolveShape(ctx(), { type: 'offset', of: square, delta: 20, join: 'miter' });
    expect(totalArea(grown)).toBeCloseTo(140 * 140, 0);
    const shrunk = resolveShape(ctx(), { type: 'offset', of: square, delta: -20, join: 'miter' });
    expect(totalArea(shrunk)).toBeCloseTo(60 * 60, 0);
    const err = thrown(() => resolveShape(ctx(), { type: 'offset', of: square, delta: -80 }));
    expect(err.code).toBe('OPS-008');
    expect(err.message).toMatch(/offset by -80 produced nothing/);
    expect(err.hint).toMatch(/smaller negative delta/);
  });

  it('boolean: union / difference / intersect / xor and an empty intersection is an error', () => {
    const A = { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 };
    const B = { type: 'rect', cx: 50, cy: 50, w: 100, h: 100 };
    const r = (op, a = [A], b = [B]) => resolveShape(ctx(), { type: 'boolean', op, a, b });
    expect(totalArea(r('union'))).toBeCloseTo(17500, 0);
    expect(totalArea(r('intersect'))).toBeCloseTo(2500, 0);
    expect(totalArea(r('difference'))).toBeCloseTo(7500, 0);
    expect(totalArea(r('xor'))).toBeCloseTo(15000, 0);
    const far = { type: 'rect', cx: 1000, cy: 1000, w: 10, h: 10 };
    expect(thrown(() => r('intersect', [A], [far])).code).toBe('OPS-008');
    // a donut: difference of two nested squares has one hole
    const donut = resolveShape(ctx(), { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 200, h: 200 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }] });
    expect(donut).toHaveLength(1);
    expect(donut[0].holes).toHaveLength(1);
  });

  it('ref: the outline of existing shapes (rect, polygon, grid, road); a point has none; unknown alias is OPS-002', () => {
    const model = emptyModel();
    model.addRect({ centerX: 100, centerY: 100, width: 60, height: 40, rotationDeg: 0 });
    model.addPolygon([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }]);
    model.addPoint({ x: 5, y: 5 }, 'P', 'Marker');
    const refs = new AliasTable();
    const c = makeCtx(model, { refs });
    const rect = model.obstacleRects[0];
    const poly = model.obstaclePolygons[0];
    refs.define('both', [rect.id, poly.id]);
    refs.define('pt', [model.points[0].id]);
    const region = resolveShape(c, '@both');
    expect(region).toHaveLength(2);
    expect(area(region[0].points)).toBe(2400);
    // copies, never the live arrays
    region[1].points[0].x = 9999;
    expect(model.obstaclePolygons[0].points[0].x).toBe(0);
    expect(thrown(() => resolveShape(c, '@pt')).code).toBe('OPS-006');
    expect(thrown(() => resolveShape(c, '@missing')).code).toBe('OPS-002');
    const bySelector = resolveShape(c, { type: 'ref', select: { kind: 'rect' } });
    expect(bySelector).toHaveLength(1);
  });

  it('territory: the playable polygons, optionally inset; needs a territory', () => {
    const t = Territory.fromSpec('rect:1000x600');
    const c = makeCtx(emptyModel(), { territory: t });
    const full = resolveShape(c, { type: 'territory' });
    expect(totalArea(full)).toBe(600000);
    const inset = resolveShape(c, { type: 'territory', inset: 50 });
    expect(totalArea(inset)).toBeCloseTo(900 * 500, 0);
    expect(boundsOfRegions(inset)).toEqual({ minX: -450, minY: -250, maxX: 450, maxY: 250 });
    const none = makeCtx(emptyModel(), { territory: null });
    expect(thrown(() => resolveShape(none, { type: 'territory' })).code).toBe('OPS-017');
    expect(thrown(() => resolveShape(c, { type: 'territory', inset: 400 })).code).toBe('OPS-008');
  });

  it('points: a bow tie is refused (OPS-009) with the vertex position; duplicates are tolerated', () => {
    const err = thrown(() => resolveShape(ctx(), [[0, 0], [100, 100], [100, 0], [0, 100]]));
    expect(err.code).toBe('OPS-009');
    expect(err.message).toMatch(/self-intersection/);
    expect(err.where).toMatchObject({ kind: 'polygon', x: 0, y: 0 });
    const ok = resolveShape(ctx(), [[0, 0], [0, 0], [100, 0], [100, 100], [0, 0]]);
    expect(ok[0].points).toHaveLength(3);
  });

  it('never aliases the caller or the model: results are fresh arrays', () => {
    const spec = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const [r] = resolveShape(ctx(), spec);
    r.points[0].x = 55;
    expect(spec[0]).toEqual([0, 0]);
    expect(boundsOfAll([r.points])).toMatchObject({ maxX: 100 });
  });
});
