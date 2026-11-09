import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapModel, signedArea, polygonBounds } from '../lib/bridge/editorBridge.js';
import { Territory } from '../lib/territory/Territory.js';
import { parseTerritorySpec } from '../lib/territory/specs.js';
import { shapesOutside, coverageOf, classifyCoverage } from '../lib/territory/coverage.js';
import { iterShapes } from '../lib/doc/shapes.js';
import { rectPoints, polygonProblems, toRegions } from '../lib/geom/poly.js';
import { totalArea } from '../lib/geom/poly.js';
import { AgentError } from '../lib/kernel/errors.js';
import { withSeededIds } from '../lib/doc/ids.js';
import { tempDir } from './helpers/tmp.js';

function code(fn) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AgentError);
    return e.code;
  }
  return null;
}

describe('spec parsing', () => {
  it('parses rect, rect@, blob, blob@ and polygon', () => {
    expect(parseTerritorySpec('rect:4000x4000')).toEqual({ kind: 'rect', width: 4000, height: 4000, cx: 0, cy: 0 });
    expect(parseTerritorySpec('rect:3000x2000@500,-250')).toEqual({ kind: 'rect', width: 3000, height: 2000, cx: 500, cy: -250 });
    expect(parseTerritorySpec('  rect:300X200  ')).toEqual({ kind: 'rect', width: 300, height: 200, cx: 0, cy: 0 });
    expect(parseTerritorySpec('blob:4000x3000:seed=7')).toEqual({ kind: 'blob', width: 4000, height: 3000, seed: 7, cx: 0, cy: 0 });
    expect(parseTerritorySpec('blob:4000x3000:seed=7@-10,20')).toEqual({ kind: 'blob', width: 4000, height: 3000, seed: 7, cx: -10, cy: 20 });
    expect(parseTerritorySpec('polygon:shapes/outline.json')).toEqual({ kind: 'polygon', file: 'shapes/outline.json' });
  });

  it('rejects malformed specs with TERR-001', () => {
    for (const bad of ['', '   ', 'rect', 'rect:', 'rect:400', 'rect:400x', 'rect:4.5x3', 'rect:-4x3', 'rect:4000x4000@1', 'rect:4000x4000@a,b', 'blob:4000x4000', 'blob:4000x4000:seed=', 'blob:4000x4000:seed=-1', 'blob:4000x4000:seed=1.5', 'blob:4000x4000:seed=99999999999', 'circle:100', 'polygon:', 'nonsense']) {
      expect(code(() => parseTerritorySpec(bad)), bad).toBe('TERR-001');
    }
    expect(code(() => parseTerritorySpec(5))).toBe('TERR-001');
    expect(code(() => parseTerritorySpec(undefined))).toBe('TERR-001');
  });

  it('rejects sizes out of range with TERR-006', () => {
    expect(code(() => parseTerritorySpec('rect:0x100'))).toBe('TERR-006');
    expect(code(() => parseTerritorySpec('rect:300000x100'))).toBe('TERR-006');
    expect(code(() => parseTerritorySpec('blob:50x500:seed=1'))).toBe('TERR-006');
  });
});

describe('Territory.fromSpec', () => {
  it('rect: exact integer rectangle, clockwise, centred on 0,0 or on @cx,cy', () => {
    const t = Territory.fromSpec('rect:4000x4000');
    expect(t.kind).toBe('rect');
    expect(t.spec).toBe('rect:4000x4000');
    expect(t.polygons).toEqual([rectPoints(4000, 4000)]);
    expect(t.bounds).toEqual({ minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 });
    expect(t.area).toBe(16_000_000);
    expect(t.center).toEqual({ x: 0, y: 0 });
    expect(signedArea(t.polygons[0])).toBeGreaterThan(0);
    const off = Territory.fromSpec('rect:3000x2000@500,-250');
    expect(off.bounds).toEqual({ minX: -1000, minY: -1250, maxX: 2000, maxY: 750 });
    expect(off.center).toEqual({ x: 500, y: -250 });
  });

  it('blob: deterministic, integer, 24..48 vertices, simple, area below the bounding box', () => {
    const a = Territory.fromSpec('blob:4000x4000:seed=7');
    const b = Territory.fromSpec('blob:4000x4000:seed=7');
    expect(a.polygons).toEqual(b.polygons);
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(Territory.fromSpec('blob:4000x4000:seed=8').fingerprint).not.toBe(a.fingerprint);
    const poly = a.polygons[0];
    expect(poly.length).toBeGreaterThanOrEqual(24);
    expect(poly.length).toBeLessThanOrEqual(48);
    expect(poly.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(polygonProblems(poly)).toEqual([]);
    expect(a.area).toBeLessThan(16_000_000);
    expect(a.area).toBeGreaterThan(5_000_000);
    expect(a.kind).toBe('blob');
  });

  describe('polygon:<file>', () => {
    const outline = [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1200, y: 800 }, { x: 300, y: 1100 }];
    const write = (name, value) => {
      const dir = tempDir();
      fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
      return dir;
    };

    it('reads [{x,y}], [[x,y]], {points} and {polygons}, relative to cwd, and also absolute paths', () => {
      for (const [name, value] of [['a.json', outline], ['b.json', outline.map((p) => [p.x, p.y])], ['c.json', { points: outline }], ['d.json', { polygons: [outline] }]]) {
        const dir = write(name, value);
        const t = Territory.fromSpec(`polygon:${name}`, { cwd: dir });
        expect(t.kind).toBe('polygon');
        expect(t.polygons).toHaveLength(1);
        expect(t.polygons[0]).toHaveLength(4);
        expect(Territory.fromSpec(`polygon:${path.join(dir, name)}`).fingerprint).toBe(t.fingerprint);
      }
    });

    it('accepts a BOM, rounds floats, drops a repeated closing vertex and winds clockwise', () => {
      const dir = write('p.json', `﻿${JSON.stringify([{ x: 0.4, y: 0 }, { x: 0, y: 99.6 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 0 }])}`);
      const t = Territory.fromSpec('polygon:p.json', { cwd: dir });
      expect(t.polygons[0]).toHaveLength(4);
      expect(t.polygons[0].every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
      expect(signedArea(t.polygons[0])).toBeGreaterThan(0);
    });

    it('TERR-002 for a missing or malformed file, TERR-003 for an unusable polygon', () => {
      const dir = write('bad.json', '{ nope');
      expect(code(() => Territory.fromSpec('polygon:missing.json', { cwd: dir }))).toBe('TERR-002');
      expect(code(() => Territory.fromSpec('polygon:bad.json', { cwd: dir }))).toBe('TERR-002');
      expect(code(() => Territory.fromSpec('polygon:bad.json', { cwd: write('o.json', { foo: 1 }) }))).toBe('TERR-002');
      expect(code(() => Territory.fromSpec('polygon:t.json', { cwd: write('t.json', [{ x: 0, y: 0 }, { x: 5, y: 5 }]) }))).toBe('TERR-003');
      expect(code(() => Territory.fromSpec('polygon:b.json', { cwd: write('b.json', [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }]) }))).toBe('TERR-003');
      expect(code(() => Territory.fromSpec('polygon:n.json', { cwd: write('n.json', [{ x: 0, y: 0 }, { x: 'a', y: 5 }, { x: 5, y: 9 }]) }))).toBe('TERR-003');
    });
  });
});

describe('Territory API form and construction', () => {
  it('fromPolygon / fromPolygons validate and normalise', () => {
    const t = Territory.fromPolygon([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]);
    expect(t.spec).toBe('polygon:inline');
    expect(t.kind).toBe('polygon');
    expect(code(() => Territory.fromPolygon([{ x: 0, y: 0 }]))).toBe('TERR-003');
    expect(code(() => Territory.fromPolygons([]))).toBe('TERR-003');
    const two = Territory.fromPolygons([rectPoints(100, 100, 0, 0), rectPoints(100, 100, 500, 0)]);
    expect(two.polygons).toHaveLength(2);
    expect(two.area).toBe(20_000);
    expect(two.bounds).toEqual({ minX: -50, minY: -50, maxX: 550, maxY: 50 });
  });

  it('fingerprint depends only on the geometry, not on how it was specified', () => {
    const fromSpec = Territory.fromSpec('rect:200x100');
    const fromPoints = Territory.fromPolygon(rectPoints(200, 100).reverse()); // reversed input is normalised
    expect(fromPoints.fingerprint).toBe(fromSpec.fingerprint);
    expect(fromSpec.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    const moved = rectPoints(200, 100);
    moved[2] = { x: moved[2].x + 1, y: moved[2].y };
    expect(Territory.fromPolygon(moved).fingerprint).not.toBe(fromSpec.fingerprint);
  });

  it('fingerprint is stable across processes (pinned value for rect:4000x4000)', () => {
    expect(Territory.fromSpec('rect:4000x4000').fingerprint).toBe('d9ed8f4a1432972c');
  });
});

describe('geometry queries', () => {
  const t = Territory.fromSpec('rect:1000x1000');

  it('contains', () => {
    expect(t.contains({ x: 0, y: 0 })).toBe(true);
    expect(t.contains({ x: 499, y: -499 })).toBe(true);
    expect(t.contains({ x: 501, y: 0 })).toBe(false);
    expect(t.contains({ x: 0, y: -600 })).toBe(false);
  });

  it('contains understands several polygons and concave outlines', () => {
    const two = Territory.fromPolygons([rectPoints(100, 100, 0, 0), rectPoints(100, 100, 500, 0)]);
    expect(two.contains({ x: 500, y: 0 })).toBe(true);
    expect(two.contains({ x: 250, y: 0 })).toBe(false);
    const l = Territory.fromPolygon([{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 200 }, { x: 0, y: 200 }]);
    expect(l.contains({ x: 50, y: 150 })).toBe(true);
    expect(l.contains({ x: 150, y: 150 })).toBe(false);
  });

  it('distanceToBoundary: inside, outside, on the edge, and nearest of several polygons', () => {
    expect(t.distanceToBoundary({ x: 0, y: 0 })).toBe(500);
    expect(t.distanceToBoundary({ x: 450, y: 0 })).toBe(50);
    expect(t.distanceToBoundary({ x: 530, y: 0 })).toBe(30);
    expect(t.distanceToBoundary({ x: 500, y: 100 })).toBe(0);
    const two = Territory.fromPolygons([rectPoints(100, 100, 0, 0), rectPoints(100, 100, 500, 0)]);
    expect(two.distanceToBoundary({ x: 250, y: 0 })).toBe(200);
  });

  it('clipRegions returns the part inside; [] when completely outside; the region when completely inside', () => {
    const half = t.clipRegions(toRegions([rectPoints(400, 400, 500, 0)])); // straddles the right edge
    expect(half).toHaveLength(1);
    expect(totalArea(half)).toBeCloseTo(200 * 400, 4);
    expect(polygonBounds(half[0].points)).toEqual({ minX: 300, minY: -200, maxX: 500, maxY: 200 });
    expect(t.clipRegions(toRegions([rectPoints(100, 100, 5000, 5000)]))).toEqual([]);
    expect(totalArea(t.clipRegions(toRegions([rectPoints(100, 100, 0, 0)])))).toBeCloseTo(10_000, 4);
  });

  it('clipRegions with an inset cuts at the edge moved inwards; insetRegion is cached per inset and join', () => {
    const cut = t.clipRegions(toRegions([rectPoints(400, 400, 500, 0)]), { inset: 40 }); // the edge sits at x = 460 now
    expect(polygonBounds(cut[0].points)).toEqual({ minX: 300, minY: -200, maxX: 460, maxY: 200 });
    expect(polygonBounds(t.insetRegion(100)[0].points)).toEqual({ minX: -400, minY: -400, maxX: 400, maxY: 400 });
    expect(t.insetRegion(100)).toBe(t.insetRegion(100)); // the same array: the next op of a batch does not offset again
    expect(t.insetRegion(100, 'round')).not.toBe(t.insetRegion(100));
    expect(t.insetRegion(0)).toBe(t.region);
    expect(t.insetRegion(2000)).toEqual([]); // shrunk past the inradius
  });

  it('insetRegion shrinks the UNION: polygons that overlap or touch are one territory, there is no seam along the shared part', () => {
    const two = Territory.fromPolygons([rectPoints(1000, 400, -250, 0), rectPoints(1000, 400, 250, 0)]); // overlap in x = -250..250
    const inset = two.insetRegion(20);
    expect(inset).toHaveLength(1);
    expect(polygonBounds(inset[0].points)).toEqual({ minX: -730, minY: -180, maxX: 730, maxY: 180 });
    expect(totalArea(inset)).toBeCloseTo(1460 * 360, 4); // one rectangle: the shrunk union
    expect(two.unionRegion).toHaveLength(1);
    expect(two.unionRegion).toBe(two.unionRegion);
    expect(t.unionRegion).toBe(t.region); // a single polygon never goes through Clipper
  });

  it('edges() lists every boundary segment', () => {
    const edges = t.edges();
    expect(edges).toHaveLength(4);
    expect(edges[0]).toMatchObject({ a: { x: -500, y: -500 }, b: { x: 500, y: -500 }, polygon: 0, index: 0 });
    expect(edges[3].b).toEqual(edges[0].a);
  });

  it('describe() summarises', () => {
    expect(t.describe()).toMatchObject({ kind: 'rect', spec: 'rect:1000x1000', polygons: 1, vertices: 4, width: 1000, height: 1000, area: 1_000_000 });
  });
});

describe('persistence', () => {
  it('toJSON has exactly { version, kind, spec, polygons, fingerprint }; save/load round-trips', () => {
    const dir = tempDir();
    const file = path.join(dir, 'territory.json');
    const t = Territory.fromSpec('blob:2000x2000:seed=3');
    expect(Object.keys(t.toJSON())).toEqual(['version', 'kind', 'spec', 'polygons', 'fingerprint']);
    expect(t.toJSON().version).toBe(1);
    t.save(file);
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(t.toJSON(), null, 2));
    expect(fs.readFileSync(file, 'utf8').endsWith('\n')).toBe(false);
    const back = Territory.load(file);
    expect(back.polygons).toEqual(t.polygons);
    expect(back.fingerprint).toBe(t.fingerprint);
    expect(back.spec).toBe('blob:2000x2000:seed=3');
  });

  it('load: missing file is TERR-005; invalid JSON, bad version, empty polygons and tampering are TERR-004', () => {
    const dir = tempDir();
    const file = path.join(dir, 'territory.json');
    expect(code(() => Territory.load(file))).toBe('TERR-005');
    fs.writeFileSync(file, '{ nope');
    expect(code(() => Territory.load(file))).toBe('TERR-004');
    const good = Territory.fromSpec('rect:100x100').toJSON();
    expect(code(() => Territory.fromJSON({ ...good, version: 2 }))).toBe('TERR-004');
    expect(code(() => Territory.fromJSON({ ...good, polygons: [] }))).toBe('TERR-004');
    expect(code(() => Territory.fromJSON({ ...good, kind: 'circle' }))).toBe('TERR-004');
    expect(code(() => Territory.fromJSON({ ...good, fingerprint: '0000000000000000' }))).toBe('TERR-004');
    const moved = JSON.parse(JSON.stringify(good));
    moved.polygons[0][2].x += 10; // hand edit without refreshing the fingerprint
    expect(code(() => Territory.fromJSON(moved))).toBe('TERR-004');
    expect(code(() => Territory.fromJSON(null))).toBe('TERR-004');
    expect(Territory.fromJSON(good).fingerprint).toBe(good.fingerprint);
  });

  it('the constructor itself refuses invalid input', () => {
    expect(code(() => new Territory({ kind: 'hex', spec: 'x', polygons: [rectPoints(10, 10)] }))).toBe('TERR-004');
    expect(code(() => new Territory({ kind: 'rect', spec: 'x', polygons: [] }))).toBe('TERR-003');
  });
});

describe('coverageOf / classifyCoverage: the measured entries every consumer reads', () => {
  const t = Territory.fromSpec('rect:1000x1000');
  const shapesOf = (fill) => {
    const m = new MapModel();
    withSeededIds('cov2', () => fill(m));
    return [...iterShapes(m)];
  };

  it('every checked shape carries its area, the part inside the territory and the exact fraction', () => {
    const entries = coverageOf(t, shapesOf((m) => {
      m.addRect({ centerX: 500, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // half outside
      m.addPoint({ x: 700, y: 0 }, 'Out', 'K');
    }));
    const rect = entries.find((e) => e.kind === 'rect');
    expect(rect).toMatchObject({ area: 10000, insideArea: 5000, inside: 0.5, exact: 0.5 });
    expect(rect.region).toHaveLength(1);
    expect(rect.shape.kind).toBe('rect');
    expect(entries.find((e) => e.kind === 'point')).toMatchObject({ area: 0, insideArea: 0, inside: 0, exact: 0, region: [] });
  });

  it('a grid counts by its wall cells (an open floor that sticks out is not an obstacle outside), a wall-less grid by its footprint', () => {
    const entries = coverageOf(t, shapesOf((m) => {
      // 400x200 grid centred at x=300: footprint x 100..500 (inside), walls only on the left column
      const g = m.addGrid({ centerX: 300, centerY: 0, width: 400, height: 200, rotationDeg: 0 }, 100);
      g.walls = g.walls.map((_, i) => i % 4 === 0);
      const open = m.addGrid({ centerX: 500, centerY: 0, width: 400, height: 200, rotationDeg: 0 }, 100); // footprint x 300..700: half outside
      open.walls = open.walls.map(() => false);
    }));
    const [walled, empty] = entries;
    expect(walled.kind).toBe('grid');
    expect(walled.area).toBe(2 * 100 * 100);
    expect(walled.exact).toBe(1);
    expect(empty.exact).toBeCloseTo(0.5, 3); // no wall cells: measured by its footprint
  });

  it('a self-overlapping outline counts once, an unusable one is judged by its first vertex and never reaches Clipper, a shape beyond its range does not throw', () => {
    const bow = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
    const entries = coverageOf(t, shapesOf((m) => {
      m.addPolygon(bow);
      m.zones.push({ id: 'z-bad', name: 'Bad', kind: 'Camp', points: [{ x: 10, y: 10 }, { x: NaN, y: 3 }, { x: 5, y: 5 }] });
      m.addRect({ centerX: 1e17, centerY: 0, width: 100, height: 100, rotationDeg: 0 });
    }));
    const of = (kind) => entries.find((e) => e.kind === kind);
    expect(of('polygon').area).toBeGreaterThan(4000);
    expect(of('polygon').exact).toBe(1);
    expect(of('zone')).toMatchObject({ area: 0, exact: 1 }); // first vertex (10,10) is inside
    expect(of('rect')).toMatchObject({ area: 0, insideArea: 0, exact: 0 });
  });

  it('classifyCoverage splits the entries exactly like shapesOutside (completely outside: <= 1e-6, partly: below 0.999)', () => {
    const wide = Territory.fromSpec('rect:10000x1000'); // x -5000..5000
    const shapes = shapesOf((m) => {
      m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // inside
      m.addRect({ centerX: 5000, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // half
      m.addRect({ centerX: 9000, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // outside
      m.addRect({ centerX: 4001, centerY: 0, width: 2000, height: 100, rotationDeg: 0 }); // x 3001..5001: 99.95% inside, not partial
    });
    const cov = classifyCoverage(coverageOf(wide, shapes));
    expect(cov.checked).toBe(4);
    expect(cov.outside.map((e) => e.inside)).toEqual([0]);
    expect(cov.partial.map((e) => e.inside)).toEqual([0.5]);
    expect(Object.keys(cov.outside[0])).toEqual(['kind', 'id', 'name', 'inside']);
  });
});

describe('shapesOutside', () => {
  const t = Territory.fromSpec('rect:1000x1000');

  function model() {
    const m = new MapModel();
    withSeededIds('cov', () => {
      m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // inside
      m.addRect({ centerX: 500, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // straddles the edge
      m.addRect({ centerX: 3000, centerY: 0, width: 100, height: 100, rotationDeg: 0 }); // outside
      m.addPoint({ x: 10, y: 10 }, 'In', 'K');
      m.addPoint({ x: 700, y: 0 }, 'Out', 'K');
      m.addColorZone([{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 2000 }, { x: -2000, y: 2000 }], '#123456'); // wash bigger than the territory
    });
    m.bakedObstacles.push({ id: 'b', name: '', points: rectPoints(10, 10, 9000, 9000), holes: [], color: '#5a463a' });
    return m;
  }

  it('classifies inside / partial / outside and skips derived baked obstacles', () => {
    const cov = shapesOutside(t, model());
    expect(cov.checked).toBe(6);
    expect(cov.outside.map((e) => [e.kind, e.name])).toEqual([['rect', ''], ['point', 'Out']]);
    expect(cov.partial.map((e) => e.kind).sort()).toEqual(['colorZone', 'rect']);
    expect(cov.partial.find((e) => e.kind === 'rect').inside).toBe(0.5);
    expect(cov.outside.every((e) => e.inside === 0)).toBe(true);
  });

  it('an empty model has nothing outside', () => {
    expect(shapesOutside(t, new MapModel())).toEqual({ checked: 0, outside: [], partial: [] });
  });
});
