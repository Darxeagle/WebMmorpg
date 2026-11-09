// Territory policy: the defaults (ground paint may overhang), the strings warn / error / clip / ignore, and the per-kind object.

import { describe, it, expect } from 'vitest';
import { Territory } from '../../lib/territory/Territory.js';
import { area, totalArea } from '../../lib/geom/poly.js';
import { insidePercent } from '../../lib/ops/util.js';
import { engine, failure, richModel, emptyModel, staticCheck } from './helpers.js';

const codesOf = (out) => out.diagnostics.map((d) => d.code);
const rect = (as, cx, cy, w = 200, h = 200, extra = {}) => ({ op: 'rect.add', as, cx, cy, w, h, ...extra });

describe('territory policy "warn" (default)', () => {
  it('a shape partly outside warns OPS-101 with where.x/y and the percentage inside', () => {
    const out = engine([rect('edge', 2000, 0)]); // half of it lies beyond x = 2000
    expect(out.ok).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-101');
    expect(d.level).toBe('warn');
    expect(d.where).toEqual({ kind: 'rect', id: out.model.obstacleRects[0].id, name: '', x: 2000, y: 0 });
    expect(d.message).toMatch(/50% inside/);
    expect(d.hint).toMatch(/clip/);
  });

  it('a shape completely outside warns OPS-102 (unreachable) unless it is contract-named', () => {
    const rectOut = engine([rect('far', 9000, 0)]);
    expect(rectOut.ok).toBe(true);
    expect(codesOf(rectOut)).toContain('OPS-102');
    const pointOut = engine([{ op: 'point.add', as: 'p', name: 'Far Marker', kind: 'Marker', at: [9000, 0] }]);
    expect(pointOut.ok).toBe(true);
    expect(codesOf(pointOut)).toContain('OPS-102');
  });

  it('a contract-named zone, Spawn or Home completely outside is an error (OPS-016) with where.x/y', () => {
    const zone = failure([{ op: 'zone.add', as: 'z', name: 'Far Camp', shape: { type: 'regular', cx: 9000, cy: 0, r: 100, sides: 5 } }]);
    expect(zone).toMatchObject({ code: 'OPS-016', where: { kind: 'zone', name: 'Far Camp', x: 9000, y: 0 } });
    expect(failure([{ op: 'spawn.set', at: [9000, 0] }])).toMatchObject({ code: 'OPS-016', where: { kind: 'point', name: 'Spawn', x: 9000, y: 0 } });
    expect(failure([{ op: 'home.set', npc: 'Lost Soul', at: [-9000, 5] }]).code).toBe('OPS-016');
  });

  it('a zone only partly outside is a warning, not an error', () => {
    const out = engine([{ op: 'zone.add', as: 'z', name: 'Border Camp', shape: { type: 'regular', cx: 2000, cy: 0, r: 150, sides: 8 } }]);
    expect(out.ok).toBe(true);
    expect(codesOf(out)).toContain('OPS-101');
  });

  it('moving a shape out of the territory is checked too; unrelated edits of an outside shape are not nagged', () => {
    const model = richModel();
    const moved = engine([{ op: 'shape.move', target: { name: 'Wall A' }, dx: 5000, dy: 0 }], { model });
    expect(codesOf(moved)).toContain('OPS-102');
    const bad = failure([{ op: 'shape.move', target: { name: 'Camp A' }, dx: 5000, dy: 0 }], { model });
    expect(bad.code).toBe('OPS-016');
    const m2 = emptyModel();
    m2.addRect({ centerX: 9000, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    const recolour = engine([{ op: 'shape.set', target: { kind: 'rect' }, fields: { color: '#111111' } }], { model: m2 });
    expect(codesOf(recolour)).not.toContain('OPS-102');
  });

  it('repeated findings of one apply are ONE diagnostic per code: count, the worst where, a few examples', () => {
    const ops = Array.from({ length: 14 }, (_, i) => rect(`r${i}`, 9000 + i * 300, 0, 50, 50));
    const out = engine(ops);
    expect(out.ok).toBe(true);
    const outside = out.diagnostics.filter((d) => d.code === 'OPS-102');
    expect(outside).toHaveLength(1);
    expect(outside[0]).toMatchObject({ level: 'warn', count: 14, where: { kind: 'rect' } });
    expect(outside[0].examples).toHaveLength(3);
    expect(outside[0].message).toMatch(/14 findings of this kind/);
    const one = engine([{ op: 'colorZone.add', as: 'many', shape: { type: 'boolean', op: 'union', a: Array.from({ length: 13 }, (_, i) => ({ type: 'rect', cx: 9000 + i * 300, cy: 0, w: 50, h: 50 })) }, color: '#111111' }]);
    expect(one.diagnostics.filter((d) => d.code === 'OPS-102')).toMatchObject([{ count: 13 }]);
  });

  it('the aggregate shows the WORST instance: the partly-outside shape with the least inside', () => {
    const out = engine([rect('half', 2000, 0), rect('mostlyOut', 2080, 0), rect('barely', 1950, 0)]); // 50%, 10%, 75% inside (200 wide)
    const d = out.diagnostics.find((x) => x.code === 'OPS-101');
    expect(d.count).toBe(3);
    expect(d.where).toMatchObject({ x: 2080, y: 0 });
    expect(d.message).toMatch(/\(10% inside\)/);
    expect(d.examples.map((e) => e.x).sort((a, b) => a - b)).toEqual([1950, 2000]);
  });

  it('a percentage never rounds up to a contradiction: 99.6% stays 99.6%, 99.97% is ">99.9%"', () => {
    expect(insidePercent(0.996)).toBe('99.6%');
    expect(insidePercent(0.9997)).toBe('>99.9%');
    expect(insidePercent(0.9999999)).toBe('>99.9%');
    expect(insidePercent(0.0004)).toBe('<0.1%');
    expect(insidePercent(0.5)).toBe('50%');
    expect(insidePercent(0.57)).toBe('57%');
    // bug B2: a shape 99.6% inside used to say "(100% inside)" in the same line as "partly outside"
    const out = engine([rect('edge', 1504, 0, 1000, 200)]); // spans x 1004..2004: 996 of 1000 units inside
    expect(out.diagnostics.find((x) => x.code === 'OPS-101').message).toMatch(/\(99\.6% inside\)/);
    const sliver = engine([rect('thin', 1900.02, 0, 200, 200)]); // 0.02 units out: still reported partly outside, never as 100%
    for (const d of sliver.diagnostics.filter((x) => x.code === 'OPS-101')) expect(d.message).not.toMatch(/\(100% inside\)/);
  });
});

describe('territory policy per shape kind', () => {
  const wash = (cx = 2000) => ({ op: 'colorZone.add', as: 'rim', shape: { type: 'ellipse', cx, cy: 0, rx: 300, ry: 300 }, color: '#222222' });
  const road = { op: 'road.add', as: 'trail', path: [[1500, 0], [2600, 0]], width: 40, color: '#b59b6a' };

  it('by default ground paint (colorZone, road) may overhang the edge silently; everything else still warns', () => {
    const out = engine([wash(), road, rect('wall', 2000, 0)]);
    expect(out.ok).toBe(true);
    expect(codesOf(out).filter((c) => c === 'OPS-101')).toEqual(['OPS-101']);
    expect(out.diagnostics.find((d) => d.code === 'OPS-101').where.kind).toBe('rect');
    expect(out.stats.territoryPolicy).toBe('default');
  });

  it('ground paint completely outside is still reported (nothing of it is usable), also by default', () => {
    expect(codesOf(engine([wash(9000)]))).toContain('OPS-102');
  });

  it('an explicit string applies to every kind: "warn" warns about ground paint too, "ignore" silences the overhang of all', () => {
    expect(codesOf(engine([wash(), road], { policy: 'warn' })).filter((c) => c === 'OPS-101')).toHaveLength(1); // aggregated: wash + road
    expect(engine([wash(), road], { policy: 'warn' }).diagnostics.find((d) => d.code === 'OPS-101').count).toBe(2);
    expect(codesOf(engine([wash(), road, rect('wall', 2000, 0)], { policy: 'ignore' }))).not.toContain('OPS-101');
  });

  it('an object sets the policy per kind; kinds it leaves out use "default", else the defaults', () => {
    const out = engine([wash(), rect('wall', 2000, 0)], { policy: { colorZone: 'warn', rect: 'ignore' } });
    expect(out.diagnostics.filter((d) => d.code === 'OPS-101').map((d) => d.where.kind)).toEqual(['colorZone']);
    expect(failure([wash(), rect('wall', 2000, 0)], { policy: { default: 'error' } })).toMatchObject({ code: 'OPS-016' });
    expect(engine([wash(), road], { policy: { default: 'error' } }).ok).toBe(false);
    expect(failure([rect('wall', 2000, 0)], { policy: { rect: 'error' } }).message).toMatch(/territory policy "error"/);
    expect(engine([wash(), road], { policy: { rect: 'error' } }).ok).toBe(true); // ground paint keeps its default
    const stats = engine([rect('in', 0, 0)], { policy: { zone: 'error' } }).stats.territoryPolicy;
    expect(stats).toEqual({ zone: 'error' });
  });

  it('clip is per kind too: only the kinds that ask for it are cut', () => {
    const out = engine([{ op: 'polygon.add', as: 'cliff', shape: { type: 'rect', cx: 2000, cy: 0, w: 400, h: 400 }, color: '#555555' }, wash()], { policy: { polygon: 'clip' } });
    expect(Math.max(...out.model.obstaclePolygons[0].points.map((p) => p.x))).toBe(2000);
    expect(Math.max(...out.model.colorZones[0].points.map((p) => p.x))).toBeGreaterThan(2000); // colour zones were not asked to clip
    expect(engine([wash()], { policy: { colorZone: 'clip' }, territory: null }).diagnostics[0].code).toBe('OPS-017');
  });

  it('a contract-named zone completely outside is an error whatever its policy says', () => {
    const far = { op: 'zone.add', as: 'z', name: 'Far Camp', shape: { type: 'regular', cx: 9000, cy: 0, r: 100, sides: 5 } };
    expect(failure([far], { policy: { zone: 'ignore' } }).code).toBe('OPS-016');
  });

  it('the header is checked: unknown kinds and policies are CLI-005 with the path', () => {
    expect(staticCheck([{ op: 'note', text: 'x' }], { territory: { widget: 'warn' } }).errors[0]).toMatchObject({ path: 'territory.widget' });
    expect(staticCheck([{ op: 'note', text: 'x' }], { territory: { zone: 'maybe' } }).errors[0]).toMatchObject({ path: 'territory.zone' });
    expect(staticCheck([{ op: 'note', text: 'x' }], { territory: 5 }).errors[0]).toMatchObject({ path: 'territory' });
    expect(staticCheck([{ op: 'note', text: 'x' }], { territory: { colorZone: 'ignore', default: 'clip' } }).ok).toBe(true);
  });
});

describe('territory policy "error"', () => {
  it('any shape partly or completely outside is an error', () => {
    expect(failure([rect('edge', 2000, 0)], { policy: 'error' })).toMatchObject({ code: 'OPS-016' });
    expect(failure([rect('far', 9000, 0)], { policy: 'error' }).message).toMatch(/completely outside the territory \(territory policy "error"\)/);
    expect(engine([rect('inside', 0, 0)], { policy: 'error' }).ok).toBe(true);
  });
});

describe('territory policy "clip"', () => {
  it('polygons and colour zones are intersected with the territory before they are created', () => {
    const out = engine(
      [
        { op: 'polygon.add', as: 'cliff', shape: { type: 'rect', cx: 2000, cy: 0, w: 400, h: 400 }, color: '#555555' },
        { op: 'colorZone.add', as: 'sand', shape: { type: 'ellipse', cx: -2000, cy: 0, rx: 500, ry: 300 }, color: '#ddcc99' },
      ],
      { policy: 'clip' },
    );
    expect(out.ok).toBe(true);
    const cliff = out.model.obstaclePolygons[0];
    expect(Math.max(...cliff.points.map((p) => p.x))).toBe(2000);
    expect(area(cliff.points)).toBe(200 * 400);
    const sand = out.model.colorZones[0];
    expect(Math.min(...sand.points.map((p) => p.x))).toBe(-2000);
    expect(codesOf(out)).not.toContain('OPS-101');
  });

  it('a shape completely outside is dropped (info OPS-114, warning OPS-108); a contract-named zone there is an error', () => {
    const out = engine([{ op: 'polygon.add', as: 'gone', shape: { type: 'rect', cx: 9000, cy: 0, w: 100, h: 100 } }], { policy: 'clip' });
    expect(out.ok).toBe(true);
    expect(out.model.obstaclePolygons).toEqual([]);
    expect(codesOf(out)).toEqual(expect.arrayContaining(['OPS-114', 'OPS-108']));
    const zone = failure([{ op: 'zone.add', as: 'z', name: 'Far Camp', shape: { type: 'rect', cx: 9000, cy: 0, w: 100, h: 100 } }], { policy: 'clip' });
    expect(zone.code).toBe('OPS-016');
  });

  it('a zone cut by the border stays one polygon; a zone split in two by the border is OPS-018', () => {
    const cut = engine([{ op: 'zone.add', as: 'z', name: 'Edge Camp', shape: { type: 'regular', cx: 2000, cy: 0, r: 200, sides: 8 } }], { policy: 'clip' });
    expect(cut.ok).toBe(true);
    expect(Math.max(...cut.model.zones[0].points.map((p) => p.x))).toBe(2000);
    // an L shaped territory: a bar across the corner is split into two pieces by the notch
    const t = Territory.fromPolygon([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 400 }, { x: 400, y: 400 }, { x: 400, y: 1000 }, { x: 0, y: 1000 }]);
    const split = failure([{ op: 'zone.add', as: 'z', name: 'Bridge', shape: { type: 'rect', cx: 700, cy: 700, w: 1200, h: 200, rot: -45 } }], { policy: 'clip', territory: t });
    expect(['OPS-018', 'OPS-016']).toContain(split.code);
  });

  it('territory-shaped features are exact with clip: a ground wash over the territory equals it', () => {
    const out = engine([{ op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' }], { policy: 'clip' });
    expect(area(out.model.colorZones[0].points)).toBe(4000 * 4000);
    const inset = engine([{ op: 'colorZone.add', as: 'wash', shape: { type: 'territory', inset: 100 }, color: '#6f8a45' }], { policy: 'clip' });
    expect(totalArea([{ points: inset.model.colorZones[0].points, holes: [] }])).toBe(3800 * 3800);
  });

  it('roads and rects are not clipped (only polygons, zones and colour zones): they are reported as partly outside', () => {
    const out = engine([rect('r', 2000, 0), { op: 'road.add', as: 'road', path: [[1500, 0], [2600, 0]], width: 40, color: '#b59b6a' }], { policy: 'clip' });
    expect(out.ok).toBe(true);
    expect(codesOf(out).filter((c) => c === 'OPS-101')).toHaveLength(1); // the repeated warning is aggregated
    expect(out.diagnostics.find((d) => d.code === 'OPS-101').count).toBe(2);
  });

  it('clip without a territory is OPS-017; without a territory the other policies skip the checks (info OPS-115)', () => {
    const none = engine([rect('r', 9000, 0)], { policy: 'clip', territory: null });
    expect(none.ok).toBe(false);
    expect(none.diagnostics[0].code).toBe('OPS-017');
    const warn = engine([rect('r', 9000, 0)], { territory: null });
    expect(warn.ok).toBe(true);
    expect(codesOf(warn)).toContain('OPS-115');
    expect(codesOf(warn)).not.toContain('OPS-102');
  });
});
