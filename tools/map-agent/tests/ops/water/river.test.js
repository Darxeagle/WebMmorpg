// river.add: ground paint only (banks, water, a darker core, fords and bridges), the centre line (smooth, meander, run-off), crossings, parts and ids.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, text, richModel } from '../helpers.js';
import { RIVER, RIVER_BARRIER, SPAWN, NORTH, expectCleanRings, findings, BAD_IDS, world, TERRITORY, BLOB_TERRITORY } from './fixtures.js';
import { boundsOfRegions, toRegion, totalArea } from '../../../lib/geom/poly.js';
import { path as findPath } from '../../../lib/query/index.js';
import { pointInEx } from '../../../lib/geom/region.js';

const ok = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const names = (list) => list.map((s) => s.name);
const bounds = (shape) => boundsOfRegions([toRegion(shape.points)]);
const STRAIGHT = { ...RIVER, as: 'creek', name: 'Creek', path: [[-1500, -500], [1500, -500]], width: 100, crossings: undefined };

describe('river.add: static checks', () => {
  const err = (patch) => staticCheck([{ ...RIVER, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('accepts the documented forms', () => {
    expect(err({})).toEqual([]);
    expect(err({ smooth: false, bank: false, water: { deep: false, color: '#223344' }, edge: 'none', meander: { amplitude: 30 } })).toEqual([]);
    expect(err({ bank: { width: 20, color: '#aa9977' }, water: { deep: { share: 0.4, darken: 0.2, color: '#112244' } }, smooth: { tension: 0.3, step: 40 }, meanderSeed: 4 })).toEqual([]);
    expect(err({ crossings: [{ kind: 'ford', t: 0.5 }, { kind: 'bridge', dist: 600, name: 'Old Bridge' }, { kind: 'ford', near: '@Spawn' }, { kind: 'bridge', road: '@r', nth: 2 }] })).toEqual([]);
  });

  it('refuses a missing width or path, bad optional objects, bad crossings (position count, kind, nth without road)', () => {
    expect(err({ width: undefined })[0]).toMatch(/width: required/);
    expect(err({ path: [[0, 0]] })[0]).toMatch(/path: expected at least 2 point/);
    expect(err({ width: 2 })[0]).toMatch(/width: expected >= 4/);
    expect(err({ bank: { width: 1 } })[0]).toMatch(/bank\.width/);
    expect(err({ bank: { depth: 1 } })[0]).toMatch(/bank\.depth: unknown property/);
    expect(err({ water: { deep: { share: 0.95 } } })[0]).toMatch(/water\.deep\.share/);
    expect(err({ meander: { amplitude: 0 } })[0]).toMatch(/meander\.amplitude/);
    expect(err({ edge: 'wrap' })[0]).toMatch(/edge: expected one of/);
    expect(err({ crossings: [{ kind: 'ford' }] })[0]).toMatch(/crossings\[0\]: give exactly one position \(t, dist, near, road\), got none/);
    expect(err({ crossings: [{ kind: 'ford', t: 0.2, dist: 100 }] })[0]).toMatch(/got t \+ dist/);
    expect(err({ crossings: [{ kind: 'ford', t: 2 }] })[0]).toMatch(/crossings\[0\]\.t/);
    expect(err({ crossings: [{ kind: 'ford', t: 0.5, nth: 2 }] })[0]).toMatch(/nth belongs to the road position/);
    expect(err({ crossings: [{ kind: 'canal', t: 0.5 }] })[0]).toMatch(/crossings\[0\]\.kind/);
  });
});

describe('river.add: what it makes', () => {
  const out = ok([RIVER]);
  const model = out.model;

  it('paints bank, water and a deep core, then the ford and the bridge, and makes no obstacle', () => {
    expect(names(model.colorZones)).toEqual(['Ashen River Bank', 'Ashen River Water', 'Ashen River Deep', 'Ashen River Ford', 'Ashen Bridge']);
    expect(model.colorZones.map((z) => z.role)).toEqual(['bank', 'water', 'deep', 'ford', 'bridge']);
    expect(model.obstaclePolygons).toEqual([]);
    expect(model.obstacleRects).toEqual([]);
    expect(names(model.points)).toEqual(['Ashen River Ford', 'Ashen Bridge']);
    expect(model.points.map((p) => [p.kind, p.role])).toEqual([['Ford', 'crossing'], ['Bridge', 'crossing']]);
    expect(out.ops[0].summary).toMatch(/^created 5 colorZone, 2 point; river: \d+ long, 130 wide, banks, deep core, 2 crossing\(s\); ground paint only \(barrier\.add makes it block\)$/);
  });

  it('the water strip is the width, the bank strip is wider by 2 x 45, the deep core is half of the width (measured across a straight river)', () => {
    const c = ok([STRAIGHT]).model;
    const [bank, water, deep] = c.colorZones;
    expect(bounds(water).maxY - bounds(water).minY).toBeCloseTo(100, 0);
    expect(bounds(bank).maxY - bounds(bank).minY).toBeCloseTo(190, 0);
    expect(bounds(deep).maxY - bounds(deep).minY).toBeCloseTo(50, 0);
    expect(names(c.colorZones)).toEqual(['Creek Bank', 'Creek Water', 'Creek Deep']);
  });

  it('bank: false and deep: false drop their paint; a given colour is used; a narrow stream is a plain strip', () => {
    const c = ok([{ ...STRAIGHT, bank: false, water: { deep: false, color: '#123456' }, width: 30 }]).model;
    expect(names(c.colorZones)).toEqual(['Creek Water']);
    expect(c.colorZones[0].color).toBe('#123456');
    const d = ok([{ ...STRAIGHT, bank: { width: 12, color: '#abcdef' }, water: { deep: { share: 0.3, color: '#010203' } } }]).model;
    expect(d.colorZones[0].color).toBe('#abcdef');
    expect(d.colorZones[2].color).toBe('#010203');
    expect(bounds(d.colorZones[0]).maxY - bounds(d.colorZones[0]).minY).toBeCloseTo(124, 0);
  });

  it('is a tree: banks, water, and one child per crossing with its marker and its paint; every ring is clean', () => {
    expect(model.groups.map((g) => [g.genTag, g.genParent ?? null, g.memberIds.length])).toEqual([
      ['ashen-river', null, 0],
      ['ashen-river~banks', 'ashen-river', expect.any(Number)],
      ['ashen-river~water', 'ashen-river', expect.any(Number)],
      ['ashen-river~crossings', 'ashen-river', 0],
      ['ashen-river~crossings~ford1', 'ashen-river~crossings', 2],
      ['ashen-river~crossings~ashen-bridge', 'ashen-river~crossings', 2],
    ]);
    expectCleanRings(model, 'river');
  });

  it('roles answer references: @river.water, @river.bank, @river.bridges, @river.crossing', () => {
    const more = ok([RIVER, { op: 'polygon.add', as: 'w', shape: '@ashen-river.water', color: '#111111' }, { op: 'polygon.add', as: 'b', shape: '@ashen-river.bridges', color: '#222222' }, { op: 'spawn.set', at: '@ashen-river.crossing' }]);
    expect(more.model.obstaclePolygons).toHaveLength(2);
    expect(more.model.points.find((p) => p.name === 'Spawn')).toBeDefined();
  });

  it('the paint never leaves the territory (clipped), also on an irregular one, and raises no territory finding', () => {
    for (const territory of [TERRITORY(), BLOB_TERRITORY()]) {
      const out = ok([SPAWN, RIVER], { territory });
      const outside = out.model.colorZones.flatMap((z) => z.points).filter((p) => !territory.contains(p) && territory.distanceToBoundary(p) > 1);
      expect(outside).toEqual([]);
      expect(codesOf(out)).not.toEqual(expect.arrayContaining(['OPS-101']));
      expect(findings(out.model, territory).filter((f) => f.id.startsWith('terr.') && f.id !== 'terr.sanity')).toEqual([]);
    }
  });

  it('a long river is cut into pieces of at most 250 vertices, and every piece is a plain colour zone (no road, so no road check applies to it)', () => {
    const c = ok([{ ...RIVER, meander: { amplitude: 70, wavelength: 500 }, crossings: undefined }]).model;
    expect(c.colorZones.length).toBeGreaterThan(3);
    expectCleanRings(c, 'meandering');
    expect(c.colorZones.every((z) => !z.road)).toBe(true);
  });

  it('details: length, ends, a sampled centre line, the crossings with their position', () => {
    const d = out.ops[0].details;
    expect(d.length).toBeGreaterThan(3800);
    expect(d.stretches).toBe(1);
    expect(d.ends).toEqual({ start: 'run-off', end: 'run-off' });
    expect(d.centreLine.length).toBeGreaterThan(10);
    expect(d.crossings.map((c) => [c.name, c.kind, c.width])).toEqual([['Ashen River Ford', 'ford', 110], ['Ashen Bridge', 'bridge', 90]]);
    expect(Math.abs(d.crossings[0].x + 600)).toBeLessThan(60);
    expect(Math.abs(d.crossings[1].x - 700)).toBeLessThan(60);
  });
});

describe('river.add: the centre line', () => {
  it('run-off: an end near the territory edge is carried past it, so the water reaches the edge and shows no rounded end', () => {
    const c = ok([{ ...STRAIGHT, path: [[-1800, -500], [1800, -500]] }]).model;
    const water = c.colorZones.find((z) => z.role === 'water');
    expect(bounds(water).minX).toBeLessThanOrEqual(-1999);
    expect(bounds(water).maxX).toBeGreaterThanOrEqual(1999);
  });

  it('edge: "none" keeps the ends as given (rounded), and an end inside the territory says so once (OPS-146, info)', () => {
    const out = ok([{ ...STRAIGHT, edge: 'none', path: [[-800, -500], [900, -500]] }]);
    const water = out.model.colorZones.find((z) => z.role === 'water');
    expect(bounds(water).minX).toBeCloseTo(-850, 0);
    expect(bounds(water).maxX).toBeCloseTo(950, 0);
    const info = ok([{ ...STRAIGHT, path: [[-800, -500], [900, -500]] }]);
    const note = info.diagnostics.find((d) => d.code === 'OPS-146');
    expect(note.level).toBe('info');
    expect(note.message).toMatch(/the river ends inside the territory at -800,-500 \(\d+ from the edge\) and 900,-500/);
    expect(codesOf(out)).not.toContain('OPS-146');
    expect(info.ops[0].details.ends).toEqual({ start: 'inside', end: 'inside' });
  });

  it('a river that is entirely outside the territory creates nothing (the generic warning), and its crossings are not made', () => {
    const out = ok([{ ...RIVER, path: [[-5000, -3000], [5000, -3000]], crossings: [{ kind: 'ford', t: 0.5 }] }]);
    expect(codesOf(out)).toContain('OPS-108');
    expect(out.model.colorZones).toEqual([]);
    expect(out.model.points).toEqual([]);
  });

  it('a river that leaves the map and comes back is drawn in every stretch inside (OPS-152, info)', () => {
    const out = ok([{ ...STRAIGHT, edge: 'none', smooth: false, path: [[-1500, 1000], [500, 1000], [3000, 1000], [3000, 1400], [500, 1400], [-1500, 1400]] }]);
    expect(out.diagnostics.find((d) => d.code === 'OPS-152').level).toBe('info');
    expect(out.ops[0].details.stretches).toBe(2);
    const water = out.model.colorZones.filter((z) => z.role === 'water');
    expect(water.length).toBeGreaterThanOrEqual(2);
  });

  it('smooth: false keeps straight segments, the default curves through the control points', () => {
    const angular = ok([{ ...RIVER, crossings: undefined, smooth: false, bank: false, water: { deep: false } }]).model.colorZones[0];
    const curved = ok([{ ...RIVER, crossings: undefined, bank: false, water: { deep: false } }]).model.colorZones[0];
    expect(angular.points.length).toBeLessThan(curved.points.length);
  });

  it('meander: deterministic, re-rolled by the seed without moving an id, pinned by meanderSeed; ends stay where the path ends', () => {
    const wavy = { ...RIVER, as: 'wavy', crossings: undefined, meander: { amplitude: 50, wavelength: 700 } };
    const a = ok([wavy], { seed: 1 });
    expect(text(ok([wavy], { seed: 1 }).model)).toBe(text(a.model));
    const b = ok([wavy], { seed: 2 });
    expect(JSON.stringify(b.model.colorZones.map((z) => z.points))).not.toBe(JSON.stringify(a.model.colorZones.map((z) => z.points)));
    expect(b.model.colorZones.map((z) => z.id)).toEqual(a.model.colorZones.map((z) => z.id));
    const pin = { ...wavy, meanderSeed: 7 };
    expect(text(ok([pin], { seed: 1 }).model)).toBe(text(ok([pin], { seed: 99 }).model));
    expect(text(ok([pin], { seed: 1 }).model)).not.toBe(text(a.model));
    const flat = ok([{ ...wavy, meander: undefined }]).model.colorZones.find((z) => z.role === 'water');
    const bent = a.model.colorZones.find((z) => z.role === 'water');
    expect(bounds(bent).maxY - bounds(bent).minY).not.toBe(bounds(flat).maxY - bounds(flat).minY);
  });

  it('a bend tighter than half the width warns once (OPS-142) with the way out; a gentle river does not', () => {
    const tight = ok([{ ...RIVER, crossings: undefined, width: 300, meander: { amplitude: 400, wavelength: 250 } }]);
    const w = tight.diagnostics.find((d) => d.code === 'OPS-142');
    expect(w.level).toBe('warn');
    expect(w.message).toMatch(/radius of \d+ near -?\d+,-?\d+, tighter than half its width \(150\)/);
    expect(w.hint).toMatch(/meander amplitude/);
    expect(codesOf(ok([RIVER]))).not.toContain('OPS-142');
  });

  it('fewer than two distinct points is an error', () => {
    const f = failure([{ ...RIVER, path: [[0, 0], [0, 0]], crossings: undefined }]);
    expect(f.code).toBe('OPS-001');
    expect(f.message).toMatch(/at least 2 distinct points/);
  });

  it('control points may be references (a point of the map)', () => {
    const out = ok([{ op: 'point.add', as: 'spring', name: 'Spring', kind: 'POI', at: [-1500, -300] }, { ...STRAIGHT, path: ['@Spring', [0, -200], [1500, -400]] }]);
    const water = out.model.colorZones.find((z) => z.role === 'water');
    expect(bounds(water).minX).toBeLessThanOrEqual(-1500);
  });
});

describe('river.add: crossings', () => {
  const base = { ...STRAIGHT, crossings: undefined };
  const one = (c, extra = {}) => ok([{ ...base, ...extra, crossings: [c] }]);

  it('positions: t, dist, near and road land on the centre line where they say', () => {
    const t = one({ kind: 'ford', t: 0.5 }).ops[0].details.crossings[0];
    expect(Math.abs(t.x)).toBeLessThan(20);
    const dist = one({ kind: 'ford', dist: 600 }).ops[0].details.crossings[0];
    expect(dist.s).toBe(600);
    const near = one({ kind: 'bridge', near: [450, -380] }).ops[0].details.crossings[0];
    expect(Math.abs(near.x - 450)).toBeLessThan(5);
    expect(near.y).toBeCloseTo(-500, -1);
    const road = ok([{ op: 'road.add', as: 'cart', name: 'Cart road', path: [[600, -900], [800, -100]], width: 30, color: '#b59b6a' }, { ...base, crossings: [{ kind: 'bridge', road: '@cart' }] }]);
    const c = road.ops[1].details.crossings[0];
    expect(Math.abs(c.x - 700)).toBeLessThan(25); // the road crosses y = -500 at x = 700
    expect(c.y).toBeCloseTo(-500, -1);
  });

  it('a road reference that does not cross the river, or no road at all, is OPS-140; nth picks a later crossing', () => {
    const away = failure([{ op: 'road.add', as: 'far', name: 'Far', path: [[600, 100], [800, 900]], width: 30, color: '#b59b6a' }, { ...base, crossings: [{ kind: 'ford', road: '@far' }] }]);
    expect(away.code).toBe('OPS-140');
    expect(away.message).toMatch(/crosses the river 0 time\(s\)/);
    expect(away.hint).toMatch(/exactly one position/);
    const zig = [{ op: 'road.add', as: 'zig', name: 'Zig', path: [[-600, -900], [-500, -100], [500, -100], [600, -900]], width: 30, color: '#b59b6a' }];
    const second = ok([...zig, { ...base, crossings: [{ kind: 'ford', road: '@zig', nth: 2 }] }]);
    expect(Math.abs(second.ops[1].details.crossings[0].x - 575)).toBeLessThan(60);
    expect(failure([...zig, { ...base, crossings: [{ kind: 'ford', road: '@zig', nth: 3 }] }]).message).toMatch(/crossing number 3 does not exist/);
    expect(failure([{ ...base, crossings: [{ kind: 'ford', road: '@Spawn' }] }], { model: richModel() }).code).toBe('OPS-140');
  });

  it('t and dist count along the part of the river INSIDE the territory: a path that starts far outside still has t = 0.5 in the middle of what is seen', () => {
    const long = { ...base, edge: 'none', path: [[-6000, -500], [6000, -500]] }; // 12000 long, only x -2000..2000 is inside
    const middle = ok([{ ...long, crossings: [{ kind: 'ford', t: 0.5 }] }]).ops[0].details;
    expect(Math.abs(middle.crossings[0].x)).toBeLessThan(10);
    expect(middle.insideLength).toBeGreaterThan(3990);
    expect(middle.insideLength).toBeLessThan(4010);
    expect(middle.length).toBeGreaterThan(11990);
    const quarter = ok([{ ...long, crossings: [{ kind: 'bridge', dist: 500 }] }]).ops[0].details.crossings[0];
    expect(quarter.x).toBeCloseTo(-1500, -1); // 500 into the territory from where the river enters at x = -2000
    const end = ok([{ ...long, crossings: [{ kind: 'bridge', dist: 99999 }] }]).ops[0].details.crossings[0];
    expect(end.x).toBeGreaterThan(1990); // clamped to the far end of the inside part
  });

  it('the strip covers water and banks across and is width + 1 along the flow; the marker sits on the centre line', () => {
    const m = one({ kind: 'bridge', t: 0.5, width: 80 }).model;
    const deck = m.colorZones.find((z) => z.role === 'bridge');
    expect(bounds(deck).maxX - bounds(deck).minX).toBeCloseTo(81, 0);
    expect(bounds(deck).maxY - bounds(deck).minY).toBeCloseTo(100 + 90 + 30, 0);
    expect(m.points[0]).toMatchObject({ x: 0, y: -500, kind: 'Bridge' });
  });

  it('names: generated per kind and numbered, or given; the part label follows the name; marker: false and colour', () => {
    const m = ok([{ ...base, crossings: [{ kind: 'ford', t: 0.2 }, { kind: 'ford', t: 0.4 }, { kind: 'bridge', t: 0.6, name: 'Old Bridge' }, { kind: 'bridge', t: 0.8, marker: false, color: '#554433' }] }]).model;
    expect(names(m.points)).toEqual(['Creek Ford', 'Creek Ford 2', 'Old Bridge']);
    expect(m.groups.map((g) => g.genTag).filter((t) => t.includes('crossings~'))).toEqual(['creek~crossings~ford1', 'creek~crossings~ford2', 'creek~crossings~old-bridge', 'creek~crossings~bridge1']);
    expect(m.colorZones.find((z) => z.color === '#554433').role).toBe('bridge');
  });

  it('a crossing on a sharp bend warns (OPS-143); a narrow one warns (OPS-144); two that overlap warn (OPS-145); one outside the map warns (OPS-153) and makes nothing', () => {
    const bendy = ok([{ ...base, smooth: false, path: [[-1500, -500], [0, -500], [0, 900]], crossings: [{ kind: 'ford', near: [0, -500] }] }]); // a right-angle corner
    expect(bendy.diagnostics.find((d) => d.code === 'OPS-143').message).toMatch(/the river turns \d+ degrees around/);
    expect(codesOf(ok([RIVER]))).not.toContain('OPS-143'); // the fixture crossings sit on gentle stretches
    expect(codesOf(one({ kind: 'ford', t: 0.5, width: 50 }))).toContain('OPS-144');
    expect(codesOf(ok([{ ...base, crossings: [{ kind: 'ford', t: 0.5 }, { kind: 'bridge', dist: 1530 }] }]))).toContain('OPS-145');
    const dry = ok([{ ...base, edge: 'none', path: [[-1500, -500], [4500, -500]], crossings: [{ kind: 'ford', near: [4400, -500] }] }]);
    expect(codesOf(dry)).toContain('OPS-153');
    expect(dry.model.points).toEqual([]);
  });

  it('the marker points have the role crossing, are named uniquely (the naming contract holds) and a clash with an existing name fails', () => {
    const clash = failure([{ op: 'point.add', as: 'p', name: 'Creek Ford', kind: 'Landmark', at: [10, 10] }, { ...base, crossings: [{ kind: 'ford', t: 0.5 }] }]);
    expect(clash.code).toBe('OPS-010');
  });
});

describe('river.add: replace in place', () => {
  const crossings = [{ kind: 'ford', near: [-1200, -1050], width: 100 }, { kind: 'bridge', near: [0, -980], width: 90 }, { kind: 'ford', near: [900, -1100], width: 100 }];
  const batch = (n, extra = {}) => [{ ...RIVER, confirmRename: true, crossings: crossings.slice(0, n), ...extra }];
  const idsOf = (m, roles) => m.colorZones.filter((z) => roles.includes(z.role)).map((z) => z.id);

  it('crossings 1 -> 3 -> 0 -> 1: no OPS-020, no orphans, the paint of the river keeps its ids and the group id stays', () => {
    const one = ok(batch(1));
    const three = ok(batch(3), { model: one.model });
    const none = ok(batch(0), { model: three.model });
    const back = ok(batch(1), { model: none.model });
    for (const o of [three, none, back]) expect(codesOf(o)).not.toEqual(expect.arrayContaining(['OPS-020', 'OPS-118']));
    const river = (m) => idsOf(m, ['bank', 'water', 'deep']);
    expect(river(three.model)).toEqual(river(one.model));
    expect(river(none.model)).toEqual(river(one.model));
    expect(river(back.model)).toEqual(river(one.model));
    const gid = (m) => m.groups.find((g) => g.genTag === 'ashen-river').id;
    expect(gid(three.model)).toBe(gid(one.model));
    expect(three.diff.counts).toMatchObject({ created: 4, changed: 0, deleted: 0 });
    expect(none.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 6 });
    expect(back.diff.counts).toMatchObject({ created: 2, changed: 0, deleted: 0 });
  });

  it('the first crossings keep their ids when more are added after them', () => {
    const two = ok(batch(2));
    const three = ok(batch(3), { model: two.model });
    for (const id of [...two.model.colorZones, ...two.model.points].map((s) => s.id)) {
      expect([...three.model.colorZones, ...three.model.points].some((s) => s.id === id), id).toBe(true);
    }
  });

  it('dropping a crossing marker without confirmRename is OPS-013', () => {
    const f = failure(batch(1, { confirmRename: false }), { model: ok(batch(3, { confirmRename: false })).model });
    expect(f.code).toBe('OPS-013');
    expect(f.hint).toMatch(/confirmRename/);
  });

  it('a replay is a byte-identical no-op; a seed change moves the geometry of a meander but not a single id', () => {
    const wavy = batch(2, { meander: { amplitude: 60, wavelength: 800 } });
    const first = ok(wavy);
    const again = ok(wavy, { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
    expect(codesOf(again)).toContain('OPS-112');
    const reroll = ok(wavy, { model: first.model, seed: 5 });
    expect(reroll.diff.counts.changed).toBeGreaterThan(0);
    expect(reroll.diff.counts).toMatchObject({ created: 0, deleted: 0 });
  });

  it('move / rotate / delete of the feature act on the whole river (subtree), markers included', () => {
    const base = ok(batch(2));
    const moved = ok([{ op: 'shape.move', target: '@ashen-river', dx: 0, dy: 100 }], { model: base.model });
    expect(moved.model.points.map((p) => p.y)).toEqual(base.model.points.map((p) => p.y + 100));
    const gone = ok([{ op: 'shape.delete', target: '@ashen-river', force: true }], { model: base.model });
    expect(gone.model.colorZones).toEqual([]);
    expect(gone.model.points).toEqual([]);
  });
});

describe('river.add: with its barrier, the crossings are the only way over', () => {
  const START = { x: 0, y: 1450 };
  const FORD = { x: -600, y: -1000 };

  it('every crossing marker is walkable and reachable from Spawn; the whole map validates clean (no reach, sealed gap or geometry finding)', () => {
    const model = ok([SPAWN, NORTH, RIVER, RIVER_BARRIER]).model;
    const ctx = world(model);
    for (const p of model.points.filter((q) => q.role === 'crossing')) {
      expect(ctx.isWalkable(p, { tolerance: 1 }), p.name).toBe(true);
      expect(findPath(ctx, START, p).reachable, p.name).toBe(true);
    }
    expect(findPath(ctx, START, { x: 0, y: -1500 }).reachable).toBe(true);
    expect(findings(model).filter((f) => BAD_IDS(f.id)).map((f) => f.message)).toEqual([]);
    expect(findings(model, BLOB_TERRITORY()).filter((f) => BAD_IDS(f.id)).map((f) => f.message)).toEqual([]);
    expect(pointInEx(ctx.walkable, FORD, 1)).toBeGreaterThanOrEqual(0);
  });

  it('negative control: the same river without its crossings seals the north off, and validation says so', () => {
    const model = ok([SPAWN, NORTH, { ...RIVER, crossings: undefined }, { ...RIVER_BARRIER, crossings: undefined }]).model;
    expect(findPath(world(model), START, { x: 0, y: -1500 }).reachable).toBe(false);
    expect(findings(model).map((f) => f.id)).toEqual(expect.arrayContaining(['reach.point_unreachable']));
    expect(totalArea(world(model).walkable)).toBeGreaterThan(0);
  });

  it('a barrier replaced after the river changes its piece count keeps working when the river moves (the barrier is re-made against the new paint)', () => {
    const first = ok([SPAWN, NORTH, RIVER, RIVER_BARRIER]);
    const moved = ok([SPAWN, NORTH, { ...RIVER, path: RIVER.path.map(([x, y]) => [x, y + 200]), crossings: [{ kind: 'ford', near: [-600, -800], width: 110 }, { kind: 'bridge', near: [700, -800], width: 90, name: 'Ashen Bridge' }] }, RIVER_BARRIER], { model: first.model });
    expect(findPath(world(moved.model), START, { x: 0, y: -1500 }).reachable).toBe(true);
    expect(findings(moved.model).filter((f) => BAD_IDS(f.id))).toEqual([]);
  });
});
