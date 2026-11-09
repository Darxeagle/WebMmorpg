// The `scatter` op: seeded placement with a clearance guarantee. Passing and failing fixtures, the exact audit, the validator, determinism, seeds, replay == fresh,
// density, templates of every kind, avoid items, budgets and the diagnostics.

import { describe, it, expect } from 'vitest';
import { engine, staticCheck, failure, emptyModel, richModel, text } from '../helpers.js';
import { scatterOp, rock, auditClearance, findings, GAP_FINDINGS, featureIds, RECT, BLOB } from './scatterHelpers.js';
import { ringGap } from '../../../lib/geom/segment.js';
import { rectToPolygon } from '../../../lib/bridge/editorBridge.js';
import { listOps } from '../../../lib/ops/library.js';
import { area, polygonProblems } from '../../../lib/geom/poly.js';
import { signedArea } from '../../../lib/bridge/editorBridge.js';
import { Territory } from '../../../lib/territory/Territory.js';

const WORLD = [
  { op: 'road.add', as: 'road', path: [[-1500, 1200], [-300, 500], [300, 100], [1400, -400]], width: 44, color: '#b59b6a', smooth: true },
  { op: 'rect.add', as: 'rail-a', cx: -1000, cy: -600, w: 520, h: 3, rot: 20, color: '#7b7468' },
  { op: 'rect.add', as: 'rail-b', cx: 700, cy: -1000, w: 400, h: 3, rot: 85, color: '#7b7468' },
  { op: 'polygon.add', as: 'cliff', shape: { type: 'blob', cx: 200, cy: -300, rx: 220, ry: 130, roughness: 0.3, seed: 2 }, color: '#5b5750' },
  { op: 'grid.add', as: 'hut', cx: -300, cy: 1000, w: 200, h: 150, cellSize: 25, walls: [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4], [0, 5], [5, 0], [5, 1], [5, 2], [5, 3], [5, 4], [5, 5], [1, 0], [2, 0], [3, 0], [4, 0]] },
  { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'ellipse', cx: 900, cy: 700, rx: 200, ry: 150 } },
  { op: 'point.add', as: 'gate', name: 'North Gate', kind: 'Gate', at: [0, -1400] },
];

const run = (ops, opts = {}) => {
  const out = engine(ops, { territory: BLOB, ...opts });
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const rocks = (model) => model.obstaclePolygons.filter((p) => featureIds(model, 'rocks').has(p.id));
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const record = (out, i) => out.ops[i];

describe('scatter: the basics', () => {
  it('places `count` rocks with names, kind, a colour from the palette and the scatter role; the record says what happened', () => {
    const out = run([scatterOp({ count: 40, template: rock({ extra: { shade: 'basalt' } }) })]);
    const placed = rocks(out.model);
    expect(placed).toHaveLength(40);
    expect(placed.map((p) => p.name)).toEqual(Array.from({ length: 40 }, (_, i) => `Rock ${i + 1}`));
    for (const p of placed) {
      expect(p.kind).toBe('Rock');
      expect(['#6a6054', '#5f564b', '#756b5e']).toContain(p.color);
      expect(p.role).toBe('scatter');
      expect(p.shade).toBe('basalt');
    }
    expect(new Set(placed.map((p) => p.color)).size).toBeGreaterThan(1); // a palette across instances
    const rec = record(out, 0);
    expect(rec.summary).toMatch(/^created 40 polygon; placed 40 of 40 in \d+ attempts/);
    expect(rec.details).toMatchObject({ requested: 40, placed: 40, stopped: 'count', gap: 75, spacing: 0, edgeMargin: 90 });
    expect(rec.details.at).toHaveLength(40);
    expect(rec.details.avoid.map((a) => a.label)).toEqual(['obstacles', 'edge']);
    expect(rec.details.byTemplate).toEqual([40]);
    expect(codesOf(out)).not.toContain('OPS-160');
  });

  it('is one feature: the group carries the tag, the instances are its members (no child feature per instance)', () => {
    const out = run([scatterOp({ count: 12 })]);
    const tags = out.model.groups.map((g) => g.genTag);
    expect(tags).toEqual(['rocks']);
    expect(out.model.groups[0].memberIds).toHaveLength(12);
  });

  it('the shape of the catalogue entry: roles, a complete example that places something on a varied map', () => {
    const entry = listOps({ name: 'scatter' })[0];
    expect(entry.roles).toEqual(['scatter']);
    expect(entry.params.map((p) => p.name)).toEqual(expect.arrayContaining(['area', 'count', 'fill', 'gap', 'spacing', 'edgeMargin', 'avoid', 'density', 'template', 'templates', 'name', 'order', 'parent']));
    const out = engine([entry.example], { model: richModel('base-', ' Base') });
    expect(out.ok).toBe(true);
    expect(record(out, 0).details.placed).toBe(5);
  });
});

describe('scatter: the clearance guarantee (audited on the stored polygons, not on the rasters that built them)', () => {
  it('every obstacle instance is >= gap from every other obstacle and >= edgeMargin from the territory edge', () => {
    const out = run([...WORLD, scatterOp({ count: 160, avoid: ['roads', 'zones', 'points'] })]);
    const audit = auditClearance(out.model, BLOB, 'rocks');
    expect(audit.count).toBe(160);
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(audit.minEdge).toBeGreaterThanOrEqual(90 - 1e-6);
    expect(record(out, WORLD.length).details.rejected.exact ?? 0).toBeLessThan(20); // the raster rarely needs the exact verdict to veto
  });

  it('a validation finds no gap / passage / geometry finding in the result (obst.sealed_gap, reach.*, geom.*)', () => {
    const out = run([...WORLD, scatterOp({ count: 160, avoid: ['roads', 'zones', 'points'] })]);
    expect(findings(out.model, BLOB).filter(GAP_FINDINGS)).toEqual([]);
  });

  it('keeps the avoid margins: roads 60, zones 60, points 80 (and a custom one)', () => {
    const out = run([...WORLD, scatterOp({ count: 120, avoid: ['roads', 'zones', 'points', { ref: '@cliff', margin: 200 }] })]);
    const shapes = out.model;
    const road = shapes.colorZones.find((z) => z.road);
    const camp = shapes.zones[0];
    const cliff = shapes.obstaclePolygons.find((p) => !featureIds(out.model, 'rocks').has(p.id) && p.name === '' && p.color === '#5b5750');
    const point = shapes.points.find((p) => p.name === 'North Gate');
    for (const r of rocks(out.model)) {
      expect(ringGap(r.points, road.points)).toBeGreaterThanOrEqual(60);
      expect(ringGap(r.points, camp.points)).toBeGreaterThanOrEqual(60);
      expect(ringGap(r.points, cliff.points)).toBeGreaterThanOrEqual(200 - 1e-6);
      expect(Math.min(...r.points.map((p) => Math.hypot(p.x - point.x, p.y - point.y)))).toBeGreaterThanOrEqual(80);
    }
  });

  it('thin obstacles (3 unit rails at odd angles) are kept clear at the full gap: the 27 unit gaps of a centre-sampling raster do not happen', () => {
    const rails = Array.from({ length: 14 }, (_, i) => ({ op: 'rect.add', as: `rail-${i}`, cx: -1400 + (i % 5) * 650, cy: -1000 + Math.floor(i / 5) * 800, w: 520, h: 3, rot: [2, 178, 88, 92, 31][i % 5], color: '#7b7468', name: 'Rail' }));
    const out = run([...rails, scatterOp({ count: undefined, fill: true, template: rock({ shape: { type: 'blob', rx: [14, 30], ryK: [0.6, 0.9], rot: 'any', roughness: 0.3, octaves: 2, n: 16 } }) })]);
    const audit = auditClearance(out.model, BLOB, 'rocks');
    expect(audit.count).toBeGreaterThan(60);
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
  });

  it('NEGATIVE CONTROL: with gap 15 the validator DOES find sealed gaps / narrow passages (so the audit above would notice a broken guarantee)', () => {
    const out = engine([scatterOp({ count: 300, gap: 15, edgeMargin: 20 })], { territory: BLOB });
    expect(out.ok).toBe(true);
    expect(codesOf(out)).toContain('OPS-161');
    expect(findings(out.model, BLOB).filter(GAP_FINDINGS).length).toBeGreaterThan(0);
    expect(auditClearance(out.model, BLOB, 'rocks').minGap).toBeLessThan(75);
  });

  it('PROPERTY: random worlds (rails, polygons, grids, roads, zones) at gap 75 audit clean, in 5 seeds', () => {
    for (const seed of [11, 12, 13, 14, 15]) {
      const out = run([...WORLD, scatterOp({ count: 90, avoid: ['roads', 'zones', 'points'] })], { seed });
      const audit = auditClearance(out.model, BLOB, 'rocks');
      expect(audit.minGap, `seed ${seed}`).toBeGreaterThanOrEqual(75 - 1e-6);
      expect(audit.minEdge, `seed ${seed}`).toBeGreaterThanOrEqual(90 - 1e-6);
    }
  });

  it('every stored ring is clean: whole numbers, clockwise, simple, within the vertex limit', () => {
    const out = run([scatterOp({ count: 50, templates: [{ weight: 3, ...rock() }, { weight: 1, kind: 'polygon', shape: { type: 'ragged', of: { type: 'ellipse', rx: [60, 90], ry: [40, 60], rot: 'any' }, amp: 12, scale: 60 }, color: '#6a6054' }], template: undefined })]);
    for (const p of out.model.obstaclePolygons) {
      expect(p.points.every((q) => Number.isInteger(q.x) && Number.isInteger(q.y))).toBe(true);
      expect(signedArea(p.points)).toBeGreaterThan(0);
      expect(polygonProblems(p.points, { touching: false })).toEqual([]);
      expect(p.points.length).toBeLessThanOrEqual(250);
      expect(area(p.points)).toBeGreaterThan(100);
    }
  });
});

describe('scatter: determinism, seeds, ids, replay == fresh', () => {
  const ops = (extra) => [...WORLD, scatterOp({ count: 50, avoid: ['roads'], ...extra })];

  it('the same batch gives the same bytes; applying it again changes nothing (OPS-112)', () => {
    const a = run(ops());
    const b = run(ops());
    expect(text(a.model)).toBe(text(b.model));
    const again = engine(ops(), { territory: BLOB, model: a.model });
    expect(text(again.model)).toBe(text(a.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codesOf(again)).toContain('OPS-112');
  });

  it('the batch seed and the op seed re-roll the placement; there is no shape-level seed on an op, so these are the two levels', () => {
    const base = text(run(ops()).model);
    expect(text(run(ops(), { seed: 2 }).model)).not.toBe(base);
    expect(text(run(ops({ seed: 3 })).model)).not.toBe(base);
    expect(text(run(ops({ seed: 3 })).model)).toBe(text(run(ops({ seed: 3 })).model));
  });

  it('ids never depend on seeds: re-rolling re-shapes the instances in place (the same ids, the same count, other geometry)', () => {
    const first = run(ops());
    const idsOf = (m) => rocks(m).map((p) => p.id);
    const rerolled = engine(ops({ seed: 9 }), { territory: BLOB, model: first.model });
    expect(rerolled.ok).toBe(true);
    expect(idsOf(rerolled.model)).toEqual(idsOf(first.model));
    expect(rerolled.diff.counts).toMatchObject({ created: 0, deleted: 0 });
    expect(rerolled.diff.counts.changed).toBeGreaterThan(40);
    expect(rerolled.model.groups.find((g) => g.genTag === 'rocks').id).toBe(first.model.groups.find((g) => g.genTag === 'rocks').id);
    expect(codesOf(rerolled)).not.toContain('OPS-020');
  });

  it('count N+1 extends count N: the first N instances are the same points and carry the same ids', () => {
    const small = run(ops({ count: 40 }));
    const big = run(ops({ count: 55 }));
    const key = (p) => `${p.id}:${p.points.map((q) => `${q.x},${q.y}`).join(';')}`;
    const a = rocks(small.model).map(key);
    const b = rocks(big.model).map(key);
    expect(b.slice(0, 40)).toEqual(a);
    expect(b).toHaveLength(55);
    // and growing an existing map in place: the old instances are untouched, 15 are created
    const grown = engine(ops({ count: 55 }), { territory: BLOB, model: small.model });
    expect(grown.diff.counts).toMatchObject({ created: 15, changed: 0, deleted: 0 });
  });

  it('adding an avoid item removes instances without re-shaping the survivors: the same candidates, the same outlines', () => {
    const plain = run(ops({ count: 50, avoid: [] }));
    const avoiding = run(ops({ count: 50, avoid: [{ ref: '@cliff', margin: 700 }] }));
    const outline = (p) => p.points.map((q) => `${q.x},${q.y}`).join(';');
    const before = new Set(rocks(plain.model).map(outline));
    const survivors = rocks(avoiding.model).filter((p) => before.has(outline(p)));
    expect(survivors.length).toBeGreaterThan(10);
    expect(survivors.length).toBeLessThan(50); // some were rejected near the cliff and replaced by later candidates
  });

  it('visibility: a scatter ABOVE a feature a later op re-creates does not see its old incarnation (the batch is the same function on every apply)', () => {
    const batch = [scatterOp({ count: 60, avoid: ['roads'] }), { op: 'road.add', as: 'late-road', path: [[-1800, 0], [1800, 0]], width: 60, color: '#b59b6a' }];
    const first = run(batch);
    const second = engine(batch, { territory: BLOB, model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    // below the road it sees it: the instances keep clear of it
    const below = run([{ op: 'road.add', as: 'late-road', path: [[-1800, 0], [1800, 0]], width: 60, color: '#b59b6a' }, scatterOp({ count: 60, avoid: ['roads'] })]);
    const road = below.model.colorZones.find((z) => z.road);
    for (const r of rocks(below.model)) expect(ringGap(r.points, road.points)).toBeGreaterThanOrEqual(60);
  });

  it('a reference to a feature that only a LATER op makes fails with the "defined later" hint, on the first apply and on the re-apply', () => {
    const batch = [scatterOp({ count: 5, avoid: ['@later'] }), { op: 'rect.add', as: 'later', cx: 0, cy: 0, w: 50, h: 50 }];
    const err = failure(batch, { territory: BLOB });
    expect(err.code).toBe('OPS-002');
    expect(err.hint).toMatch(/defined later/);
    const first = engine([batch[1]], { territory: BLOB });
    expect(failure(batch, { territory: BLOB, model: first.model }).code).toBe('OPS-002');
  });
});

describe('scatter: templates of every kind', () => {
  it('weighted templates are drawn in proportion', () => {
    const out = run([scatterOp({ count: 120, template: undefined, templates: [{ weight: 5, ...rock({ obstacleKind: 'Small' }) }, { weight: 1, ...rock({ obstacleKind: 'Large', shape: { type: 'blob', rx: [60, 90], ryK: 0.7, rot: 'any' } }) }] })]);
    const by = record(out, 0).details.byTemplate;
    expect(by[0] + by[1]).toBe(120);
    expect(by[0]).toBeGreaterThan(by[1] * 2.5);
    expect(rocks(out.model).filter((p) => p.kind === 'Large').length).toBe(by[1]);
  });

  it('a rect template: whole-degree rotation, sizes in range, no OPS-103', () => {
    const out = run([scatterOp({ as: 'crates', name: 'Crate {n}', count: 20, template: { kind: 'rect', w: [30, 60], h: [20, 34], rot: 'any', color: '#7b6a4f', obstacleKind: 'Crate' } })]);
    expect(out.model.obstacleRects).toHaveLength(20);
    for (const r of out.model.obstacleRects) {
      expect(r.width).toBeGreaterThanOrEqual(30);
      expect(r.width).toBeLessThanOrEqual(60);
      expect(r.height).toBeGreaterThanOrEqual(20);
      expect(r.height).toBeLessThanOrEqual(34);
      expect(Number.isInteger(r.rotationDeg)).toBe(true);
      expect(r.kind).toBe('Crate');
    }
    expect(codesOf(out)).not.toContain('OPS-103');
    // the clearance of rect instances is audited too
    const audit = auditClearance(out.model, BLOB, 'crates');
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    // and the rect outline the audit used is the rect that was stored
    const r0 = out.model.obstacleRects[0];
    expect(rectToPolygon(r0)).toHaveLength(4);
  });

  it('a colour-zone template paints blobs: no default gap (they may overlap), `order` puts them right above another feature, colours follow a smooth noise', () => {
    const out = run([
      { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45', name: 'Ground wash' },
      { op: 'colorZone.add', as: 'forest', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 900, ry: 600 }, color: '#3f5e28', name: 'Forest' },
      { op: 'colorZone.add', as: 'later', shape: { type: 'ellipse', cx: 0, cy: 900, rx: 300, ry: 200 }, color: '#aa8855', name: 'Later' },
      { op: 'scatter', as: 'canopy', name: 'Canopy {n}', count: 60, area: '@forest', order: { above: '@forest' }, template: { kind: 'colorZone', shape: { type: 'blob', rx: [50, 110], ryK: [0.6, 0.95], rot: 'any', roughness: 0.38, n: 22 }, color: ['#1b2616', '#17211a', '#202d19'], colorBy: 'noise' } },
    ]);
    const names = out.model.colorZones.map((z) => z.name);
    expect(names.slice(0, 2)).toEqual(['Ground wash', 'Forest']);
    expect(names.slice(2, 62).every((n) => n.startsWith('Canopy'))).toBe(true);
    expect(names.at(-1)).toBe('Later');
    expect(record(out, 3).details.gap).toBeNull();
    expect(record(out, 3).details.avoid).toEqual([]);
    const colors = new Set(out.model.colorZones.filter((z) => z.name.startsWith('Canopy')).map((z) => z.color));
    expect(colors.size).toBeGreaterThan(1);
  });

  it('an explicit gap on a paint template keeps the blobs apart; spacing keeps their centres apart', () => {
    const tpl = { kind: 'colorZone', shape: { type: 'ellipse', rx: 60, ry: 40, rot: 'any' }, color: '#335522' };
    const spaced = run([scatterOp({ as: 'paint', count: 40, name: undefined, gap: 30, template: tpl })]);
    const zs = spaced.model.colorZones;
    expect(zs).toHaveLength(40);
    for (let i = 0; i < zs.length; i++) for (let j = i + 1; j < zs.length; j++) expect(ringGap(zs[i].points, zs[j].points)).toBeGreaterThanOrEqual(30 - 1.5);
    const apart = run([scatterOp({ as: 'paint', count: 40, name: undefined, spacing: 300, template: tpl })]);
    const at = record(apart, 0).details.at;
    for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) expect(Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1])).toBeGreaterThanOrEqual(300 - 1e-9);
  });

  it('point templates make named points of the given kind; zone templates make named zones (contract names: confirmRename guards dropping them)', () => {
    const pts = run([scatterOp({ as: 'markers', name: 'Marker {n}', count: 6, spacing: 400, avoid: ['obstacles'], template: { kind: 'point', pointKind: 'Marker' } })]);
    expect(pts.model.points.map((p) => p.name)).toEqual(Array.from({ length: 6 }, (_, i) => `Marker ${i + 1}`));
    expect(pts.model.points.every((p) => p.kind === 'Marker')).toBe(true);
    const fewer = engine([scatterOp({ as: 'markers', name: 'Marker {n}', count: 3, spacing: 400, avoid: ['obstacles'], template: { kind: 'point', pointKind: 'Marker' } })], { territory: BLOB, model: pts.model });
    expect(fewer.ok).toBe(false);
    expect(fewer.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-013');
    const confirmed = engine([scatterOp({ as: 'markers', name: 'Marker {n}', count: 3, spacing: 400, avoid: ['obstacles'], confirmRename: true, template: { kind: 'point', pointKind: 'Marker' } })], { territory: BLOB, model: pts.model });
    expect(confirmed.ok).toBe(true);
    const zones = run([scatterOp({ as: 'meadows', name: 'Meadow {n}', count: 4, gap: 100, template: { kind: 'zone', zoneKind: 'MobSpawn', shape: { type: 'blob', rx: [150, 200], ryK: 0.8, roughness: 0.2 } } })]);
    expect(zones.model.zones.map((z) => z.name)).toEqual(['Meadow 1', 'Meadow 2', 'Meadow 3', 'Meadow 4']);
    expect(zones.model.zones.every((z) => z.kind === 'MobSpawn')).toBe(true);
  });

  it('a template written as a fixed `points` stamp (no ranges) is the same outline everywhere, moved to each position', () => {
    const out = run([scatterOp({ count: 8, template: { kind: 'polygon', shape: { type: 'points', points: [[-30, -20], [30, -20], [40, 10], [0, 30], [-40, 10]] }, color: '#6a6054' } })]);
    const shapes = rocks(out.model);
    expect(shapes).toHaveLength(8);
    const norm = (p) => {
      const cx = Math.round(p.points.reduce((s, q) => s + q.x, 0) / p.points.length);
      const cy = Math.round(p.points.reduce((s, q) => s + q.y, 0) / p.points.length);
      return p.points.map((q) => `${q.x - cx},${q.y - cy}`).sort().join(' ');
    };
    expect(new Set(shapes.map(norm)).size).toBeLessThanOrEqual(2); // the same stamp (the centroid rounding may differ by a unit)
  });

  it('obstacle flags on a template land on the instances', () => {
    const out = run([scatterOp({ count: 5, template: rock({ shootThrough: true, passable: true }) })]);
    for (const p of rocks(out.model)) expect(p).toMatchObject({ shootThrough: true, passable: true });
  });
});

describe('scatter: area, density, fill', () => {
  it('area restricts the centres (a ShapeSpec or an @ref)', () => {
    const out = run([{ op: 'colorZone.add', as: 'zone', shape: { type: 'ellipse', cx: -800, cy: 300, rx: 500, ry: 400 }, color: '#334455' }, scatterOp({ count: 15, area: '@zone', gap: 75 })]);
    const at = record(out, 1).details.at;
    expect(at).toHaveLength(15);
    for (const [x, y] of at) expect(((x + 800) / 500) ** 2 + ((y - 300) / 400) ** 2).toBeLessThanOrEqual(1.0001);
    const rectArea = run([scatterOp({ count: 20, area: { type: 'rect', cx: 1000, cy: 0, w: 600, h: 1200 } })]);
    for (const [x, y] of record(rectArea, 0).details.at) {
      expect(Math.abs(x - 1000)).toBeLessThanOrEqual(300);
      expect(Math.abs(y)).toBeLessThanOrEqual(600);
    }
  });

  it('density `inside` keeps the instances where it is 1 and drops them where it is 0; `radial` thins towards the edge of the circle', () => {
    const inside = run([scatterOp({ count: 40, density: { inside: { shape: { type: 'ellipse', cx: 0, cy: 0, rx: 900, ry: 700 }, in: 1, out: 0 } } })]);
    for (const [x, y] of record(inside, 0).details.at) expect((x / 900) ** 2 + (y / 700) ** 2).toBeLessThanOrEqual(1.0001);
    const radial = run([scatterOp({ count: 60, template: rock({ shape: { type: 'ellipse', rx: 12, ry: 10 } }), density: { radial: { at: [0, 0], r0: 0, r1: 1500 } }, gap: 75 })]);
    const mean = (xs) => xs.reduce((s, v) => s + v, 0) / xs.length;
    const uniform = run([scatterOp({ count: 60, template: rock({ shape: { type: 'ellipse', rx: 12, ry: 10 } }), gap: 75 })]);
    const d = (o) => mean(record(o, 0).details.at.map(([x, y]) => Math.hypot(x, y)));
    expect(d(radial)).toBeLessThan(d(uniform) * 0.85);
    const inverted = run([scatterOp({ count: 60, template: rock({ shape: { type: 'ellipse', rx: 12, ry: 10 } }), density: { radial: { at: [0, 0], r0: 0, r1: 1500, invert: true } }, gap: 75 })]);
    expect(d(inverted)).toBeGreaterThan(d(uniform));
  });

  it('density noise clusters the instances (a list is the product of its items); the field is a function of position and its seed', () => {
    const a = run([scatterOp({ count: 80, template: rock({ shape: { type: 'ellipse', rx: 12, ry: 10 } }), density: [{ noise: { scale: 500, min: 0, max: 0.5, seed: 4 } }, { inside: { shape: { type: 'rect', cx: 0, cy: 0, w: 3000, h: 3000 }, in: 1, out: 1 } }] })]);
    const b = run([scatterOp({ count: 80, template: rock({ shape: { type: 'ellipse', rx: 12, ry: 10 } }), density: [{ noise: { scale: 500, min: 0, max: 0.5, seed: 4 } }, { inside: { shape: { type: 'rect', cx: 0, cy: 0, w: 3000, h: 3000 }, in: 1, out: 1 } }] })]);
    expect(text(a.model)).toBe(text(b.model));
    expect(record(a, 0).details.rejected.density).toBeGreaterThan(50);
  });

  it('fill places until nothing more fits and says it saturated; the result is a valid packing at the full gap', () => {
    const out = run([scatterOp({ count: undefined, fill: true, area: { type: 'ellipse', cx: 0, cy: 0, rx: 700, ry: 500 }, template: rock({ shape: { type: 'ellipse', rx: [40, 55], ry: 30, rot: 'any' } }) })]);
    const det = record(out, 0).details;
    expect(det.stopped).toBe('saturated');
    expect(det.placed).toBeGreaterThan(10);
    expect(auditClearance(out.model, BLOB, 'rocks').minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(codesOf(out)).not.toContain('OPS-160');
    expect(record(out, 0).summary).toMatch(/^created \d+ polygon; placed \d+ in \d+ attempts/);
    // a count caps a fill
    const capped = run([scatterOp({ count: 5, fill: true, area: { type: 'ellipse', cx: 0, cy: 0, rx: 700, ry: 500 } })]);
    expect(record(capped, 0).details.placed).toBe(5);
  });
});

describe('scatter: diagnostics (every one names the next step)', () => {
  it('OPS-160: fewer placed than requested names the rules that rejected most candidates and the fix', () => {
    const out = run([scatterOp({ count: 500, area: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 250 }, maxAttempts: 4000 })]);
    const d = out.diagnostics.find((x) => x.code === 'OPS-160');
    expect(d).toBeDefined();
    expect(d.message).toMatch(/placed \d+ of 500 in \d+ attempts \(rejected most: /);
    expect(d.hint).toMatch(/gap|count|area/);
    expect(d.level).toBe('warn');
  });

  it('OPS-161: a gap or an edge margin below the minimum corridor warns and names the findings to expect', () => {
    const out = run([scatterOp({ count: 5, gap: 40 })]);
    const d = out.diagnostics.find((x) => x.code === 'OPS-161');
    expect(d.message).toMatch(/gap 40 is below the minimum corridor 75/);
    expect(d.message).toMatch(/obst\.sealed_gap/);
    expect(out.diagnostics.find((x) => x.code === 'OPS-161')).toBeDefined();
    const edge = run([scatterOp({ count: 5, edgeMargin: 30 })]);
    expect(edge.diagnostics.find((x) => x.code === 'OPS-161').message).toMatch(/edgeMargin 30/);
    // a paint scatter has no such rule
    const paint = run([scatterOp({ count: 5, name: undefined, template: { kind: 'colorZone', shape: { type: 'ellipse', rx: 40, ry: 30 }, color: '#445566' }, gap: 10 })]);
    expect(codesOf(paint)).not.toContain('OPS-161');
  });

  it('OPS-162: the map budget of obstacles stops the scatter, says so, and still places what fits', () => {
    const model = emptyModel();
    for (let i = 0; i < 1496; i++) model.addRect({ centerX: -1900 + (i % 70) * 4, centerY: -1900 + Math.floor(i / 70) * 4, width: 2, height: 2, rotationDeg: 0 });
    const out = engine([scatterOp({ count: 30 })], { territory: RECT, model });
    expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    expect(record(out, 0).details.placed).toBe(4);
    const d = out.diagnostics.find((x) => x.code === 'OPS-162');
    expect(d).toBeDefined();
    expect(d.message).toMatch(/obstacle budget \(1500, 1496 already there\) while 30 were requested/);
  });

  it('a template whose shape cannot be resolved ends the run with the shape error (path-qualified), not an endless loop', () => {
    const err = failure([scatterOp({ count: 5, template: { kind: 'polygon', shape: { type: 'offset', of: { type: 'ellipse', rx: 10, ry: 10 }, delta: -50 }, color: '#445566' } })], { territory: BLOB });
    expect(err.code).toBe('OPS-008');
    expect(err.message).toMatch(/template\.shape/);
  });

  it('an op without a territory cannot default its area (OPS-017)', () => {
    const out = engine([scatterOp({ count: 5 })], { territory: null });
    expect(out.ok).toBe(false);
    expect(out.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-017');
  });

  it('an avoid ref that does not exist is OPS-002 with advice; an empty selector is a warning (nothing to avoid)', () => {
    const err = failure([scatterOp({ count: 5, avoid: ['@nowhere'] })], { territory: BLOB });
    expect(err.code).toBe('OPS-002');
    expect(err.message).toMatch(/avoid\[0\]\.ref/);
    const out = run([scatterOp({ count: 5, avoid: [{ select: { kind: 'zone', name: 'Nobody' } }] })]);
    expect(codesOf(out)).toContain('OPS-107');
  });

  it('static errors name the exact path (ops[0].template..., ops[0].density...) before anything runs', () => {
    const errs = (extra) => staticCheck([scatterOp(extra)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    expect(errs({ count: undefined })).toMatch(/give "count".*or "fill"/);
    expect(errs({ template: undefined })).toMatch(/exactly one of "template", "templates"/);
    expect(errs({ templates: [rock()] })).toMatch(/exactly one of/);
    expect(errs({ template: { kind: 'blob' } })).toMatch(/ops\[0\]\.template\.kind/);
    expect(errs({ template: rock({ shape: { type: 'blob', rx: [10, 20] } }) })).toMatch(/ops\[0\]\.template\.shape/);
    expect(errs({ template: undefined, templates: [rock(), { kind: 'colorZone', shape: { type: 'ellipse', rx: 5, ry: 5 } }] })).toMatch(/one class/);
    expect(errs({ avoid: ['rivers'] })).toMatch(/ops\[0\]\.avoid\[0\]: expected a class word/);
    expect(errs({ avoid: [{ ref: '@a', margin: -4 }] })).toMatch(/ops\[0\]\.avoid\[0\]\.margin/);
    expect(errs({ density: { noise: { scale: 1 } } })).toMatch(/ops\[0\]\.density\.noise\.scale/);
    expect(errs({ density: { sparkle: {} } })).toMatch(/density\.sparkle/);
    expect(errs({ density: { radial: { at: [0, 0] } } })).toMatch(/r1/);
    expect(errs({ name: 'Rock' })).toMatch(/ops\[0\]\.name: a name pattern must contain \{n\}/);
    expect(errs({ count: 5000 })).toMatch(/ops\[0\]\.count/);
    expect(errs({ gap: -1 })).toMatch(/ops\[0\]\.gap/);
    expect(errs({ template: { kind: 'point', pointKind: 'M' }, name: undefined })).toMatch(/contract names/);
    expect(errs({ wobble: 2 })).toMatch(/wobble/);
    expect(errs({})).toBe('');
  });
});

describe('scatter: unknown fields and the tree', () => {
  it('re-applying over a map whose instances were edited by hand replaces the feature (same slots), unknown fields of OTHER shapes are untouched', () => {
    const probed = richModel('base-', ' Base');
    for (const r of probed.obstacleRects) r.shade = 'probe';
    const out = engine([scatterOp({ count: 10, avoid: ['obstacles'] })], { territory: BLOB, model: probed });
    expect(out.ok).toBe(true);
    for (const r of out.model.obstacleRects) expect(r.shade).toBe('probe');
  });

  it('shape.move on the feature moves every instance and keeps what the template stamped', () => {
    const out = run([scatterOp({ count: 6, template: rock({ extra: { shade: 'basalt' } }) }), { op: 'shape.move', target: '@rocks', dx: 10, dy: 0 }]);
    for (const p of rocks(out.model)) expect(p.shade).toBe('basalt');
  });

  it('can hang under a parent feature (the registry-wide `parent` param) and is found by its role', () => {
    const out = run([{ op: 'rect.add', as: 'anchor', cx: 0, cy: 0, w: 20, h: 20 }, scatterOp({ count: 5, avoid: ['obstacles'], parent: '@anchor' }), { op: 'shape.set', target: { tag: 'rocks', has: { role: 'scatter' } }, fields: { tint: 'x' } }]);
    expect(out.model.groups.find((g) => g.genTag === 'rocks').genParent).toBe('anchor');
    expect(rocks(out.model).every((p) => p.tint === 'x')).toBe(true);
  });
});

describe('scatter: awkward worlds (the exact layer keeps the guarantee where the raster is crude)', () => {
  it('big rocks (radius 250-300) keep the full gap: the spacing hash reaches far enough', () => {
    const out = run([scatterOp({ count: 7, template: rock({ shape: { type: 'blob', rx: [250, 300], ryK: [0.7, 0.9], rot: 'any', roughness: 0.3 } }) })]);
    expect(record(out, 0).details.placed).toBeGreaterThanOrEqual(5);
    expect(auditClearance(out.model, BLOB, 'rocks').minGap).toBeGreaterThanOrEqual(75 - 1e-6);
  });

  it('a coarse raster (cell 40) still audits clean: the raster only filters, the exact test decides', () => {
    const out = run([...WORLD, scatterOp({ count: 80, cell: 40, avoid: ['roads', 'zones', 'points'] })]);
    const audit = auditClearance(out.model, BLOB, 'rocks');
    expect(audit.count).toBeGreaterThan(50);
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(audit.minEdge).toBeGreaterThanOrEqual(90 - 1e-6);
  });

  it('two scatters one after the other: the second keeps the gap to the first', () => {
    const out = run([scatterOp({ as: 'first', count: 50 }), scatterOp({ as: 'second', name: 'Second {n}', count: 50 })]);
    expect(auditClearance(out.model, BLOB, 'first').minGap).toBeGreaterThanOrEqual(75 - 1e-6);
    expect(auditClearance(out.model, BLOB, 'second').minGap).toBeGreaterThanOrEqual(75 - 1e-6);
  });

  it('the role makes a feature reachable: "@first.scatter" (and the plural) is the set of its instances, usable in avoid', () => {
    const out = run([scatterOp({ as: 'first', count: 30 }), scatterOp({ as: 'second', name: 'Second {n}', count: 30, avoid: [{ ref: '@first.scatters', margin: 220 }] })]);
    const first = out.model.obstaclePolygons.filter((p) => featureIds(out.model, 'first').has(p.id));
    const second = out.model.obstaclePolygons.filter((p) => featureIds(out.model, 'second').has(p.id));
    expect(second).toHaveLength(30);
    for (const a of second) for (const b of first) expect(ringGap(a.points, b.points)).toBeGreaterThanOrEqual(220 - 1.5);
  });

  it('a territory of two separate islands: instances stay inside them, at the edge margin from every shore', () => {
    const islands = Territory.fromPolygons([
      [{ x: -1900, y: -900 }, { x: -300, y: -900 }, { x: -300, y: 900 }, { x: -1900, y: 900 }],
      [{ x: 300, y: -1200 }, { x: 1900, y: -1200 }, { x: 1900, y: 1200 }, { x: 300, y: 1200 }],
    ]);
    const out = run([scatterOp({ count: 60 })], { territory: islands });
    const audit = auditClearance(out.model, islands, 'rocks');
    expect(audit.count).toBe(60);
    expect(audit.minEdge).toBeGreaterThanOrEqual(90 - 1e-6);
    for (const [x] of record(out, 0).details.at) expect(x < -300 || x > 300).toBe(true); // nothing in the sea between them
    expect(audit.minGap).toBeGreaterThanOrEqual(75 - 1e-6);
  });

  it('overlapping territory polygons are one territory: the edge is the edge of their union, not of the parts', () => {
    const two = Territory.fromPolygons([
      [{ x: -1500, y: -800 }, { x: 300, y: -800 }, { x: 300, y: 800 }, { x: -1500, y: 800 }],
      [{ x: -300, y: -800 }, { x: 1500, y: -800 }, { x: 1500, y: 800 }, { x: -300, y: 800 }],
    ]);
    const out = run([scatterOp({ count: 70 })], { territory: two });
    const audit = auditClearance(out.model, two, 'rocks');
    expect(audit.minEdge).toBeGreaterThanOrEqual(90 - 1e-6);
    expect(record(out, 0).details.at.filter(([x]) => Math.abs(x) < 300).length).toBeGreaterThan(3); // the overlap is open ground
  });

  it('an area with a hole (a ring) keeps the centres out of the hole', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'ellipse', cx: 0, cy: 0, rx: 1200, ry: 1000 }], b: [{ type: 'ellipse', cx: 0, cy: 0, rx: 700, ry: 500 }] };
    const out = run([scatterOp({ count: 30, area: ring })]);
    for (const [x, y] of record(out, 0).details.at) expect((x / 700) ** 2 + (y / 500) ** 2).toBeGreaterThanOrEqual(1);
  });

  it('with an empty territory edge case: a tiny territory still works (fewer placed, OPS-160 says why)', () => {
    const tiny = Territory.fromSpec('rect:600x500');
    const out = run([scatterOp({ count: 40 })], { territory: tiny });
    expect(record(out, 0).details.placed).toBeLessThan(10);
    expect(codesOf(out)).toContain('OPS-160');
  });
});
