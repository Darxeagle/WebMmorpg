// lake.add: ground paint only (shore, water, depth rings, islands, crossings), parts and ids, names, diagnostics, replay == fresh.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, text, richModel } from '../helpers.js';
import { LAKE, LAKE_BARRIER, SPAWN, expectCleanRings, findings, BAD_IDS, membersOf, TERRITORY } from './fixtures.js';
import { boundsOfRegions, toRegion } from '../../../lib/geom/poly.js';

const ok = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const names = (list) => list.map((s) => s.name);
const bounds = (shape) => boundsOfRegions([toRegion(shape.points)]);
/** A bridge from shore to shore across the whole lake (and over its island). */
const BRIDGE = { kind: 'bridge', from: [-1500, 500], to: [-500, 500], width: 90 };

describe('lake.add: static checks', () => {
  const err = (patch) => staticCheck([{ ...LAKE, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('accepts the documented forms', () => {
    expect(err({})).toEqual([]);
    expect(err({ shore: false, water: { deep: false } })).toEqual([]);
    expect(err({ shore: { width: 120, color: '#aabbcc' }, water: { color: '#223344', deep: { steps: 2, step: 80, darken: 0.2 } } })).toEqual([]);
    expect(err({ crossings: [{ kind: 'ford', from: [0, 0], to: [10, 0] }] })).toEqual([]);
  });

  it('refuses unknown properties, bad values and malformed crossings with a path', () => {
    expect(err({ shore: { depth: 3 } })[0]).toMatch(/ops\[0\]\.shore\.depth: unknown property/);
    expect(err({ shore: { width: 1 } })[0]).toMatch(/shore\.width/);
    expect(err({ water: { deep: { steps: 9 } } })[0]).toMatch(/water\.deep\.steps/);
    expect(err({ water: { deep: { steps: 2.5 } } })[0]).toMatch(/whole number/);
    expect(err({ water: { color: 'blue' } })[0]).toMatch(/water\.color/);
    expect(err({ shore: 'wide' })[0]).toMatch(/expected false, true or an object/);
    expect(err({ crossings: [{ kind: 'ferry', from: [0, 0], to: [1, 1] }] })[0]).toMatch(/crossings\[0\]\.kind/);
    expect(err({ crossings: [{ kind: 'ford', from: [0, 0] }] })[0]).toMatch(/crossings\[0\]\.to: required/);
    expect(err({ crossings: [{ kind: 'ford', from: [0, 0], to: [1, 1], width: 5 }] })[0]).toMatch(/width/);
    expect(err({ shape: undefined })[0]).toMatch(/shape: required/);
    expect(err({ islands: [{ color: '#112233' }] })[0]).toMatch(/islands\[0\]\.shape: required/);
  });
});

describe('lake.add: what it makes', () => {
  const out = ok([LAKE]);
  const model = out.model;

  it('paints shore, water, three depth rings and the island, bottom to top, and creates no obstacle at all', () => {
    expect(names(model.colorZones)).toEqual(['Mirror Lake Shore', 'Mirror Lake Water', 'Mirror Lake Deep 1', 'Mirror Lake Deep 2', 'Mirror Lake Deep 3', 'Mirror Lake Island']);
    expect(model.colorZones.map((z) => z.role)).toEqual(['shore', 'water', 'deep', 'deep', 'deep', 'island']);
    expect(model.obstaclePolygons).toEqual([]);
    expect(model.obstacleRects).toEqual([]);
    expect(model.grids).toEqual([]);
    expect(model.points).toEqual([]);
    expect(model.colorZones.every((z) => !z.road)).toBe(true);
    expect(out.ops[0].summary).toBe('created 6 colorZone; lake: water, 3 depth ring(s), shore, 1 island(s); ground paint only (barrier.add makes it block)');
  });

  it('each ring is inside the previous one (shore > water > deep 1 > deep 2 > deep 3) and every ring is clean', () => {
    const [shore, water, d1, d2, d3] = model.colorZones;
    const w = (z) => bounds(z);
    for (const [outer, inner] of [[shore, water], [water, d1], [d1, d2], [d2, d3]]) {
      expect(w(inner).minX).toBeGreaterThan(w(outer).minX);
      expect(w(inner).maxX).toBeLessThan(w(outer).maxX);
      expect(w(inner).minY).toBeGreaterThan(w(outer).minY);
      expect(w(inner).maxY).toBeLessThan(w(outer).maxY);
    }
    expectCleanRings(model, 'lake');
  });

  it('the deeper the ring the darker the colour (monotone brightness) and the shore is its own colour', () => {
    const brightness = (hex) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16) + parseInt(hex.slice(5, 7), 16);
    const [shore, water, d1, d2, d3] = model.colorZones;
    expect(brightness(water.color)).toBeGreaterThan(brightness(d1.color));
    expect(brightness(d1.color)).toBeGreaterThan(brightness(d2.color));
    expect(brightness(d2.color)).toBeGreaterThan(brightness(d3.color));
    expect(shore.color).toBe('#cdbb8a');
    expect(water.color).toBe('#3f7fb0');
  });

  it('is a tree of parts: shore, water, islands under the feature', () => {
    expect(model.groups.map((g) => [g.genTag, g.genParent ?? null, g.memberIds.length])).toEqual([
      ['mirror-lake', null, 0],
      ['mirror-lake~shore', 'mirror-lake', 1],
      ['mirror-lake~water', 'mirror-lake', 4],
      ['mirror-lake~islands', 'mirror-lake', 1],
    ]);
  });

  it('the roles answer references: @lake.water is the water outline, @lake.island the island', () => {
    const more = ok([LAKE, { op: 'polygon.add', as: 'copy', shape: '@mirror-lake.water', color: '#111111' }, { op: 'polygon.add', as: 'isl', shape: '@mirror-lake.island', color: '#222222' }]);
    expect(more.model.obstaclePolygons).toHaveLength(2);
    expect(bounds(more.model.obstaclePolygons[0])).toEqual(bounds(model.colorZones[1]));
    expect(bounds(more.model.obstaclePolygons[1])).toEqual(bounds(model.colorZones[5]));
  });
});

describe('lake.add: options', () => {
  it('shore: false and deep: false leave only the water; steps and step decide the rings', () => {
    const flat = ok([{ ...LAKE, islands: undefined, shore: false, water: { deep: false } }]).model;
    expect(names(flat.colorZones)).toEqual(['Mirror Lake Water']);
    const two = ok([{ ...LAKE, islands: undefined, water: { deep: { steps: 2, step: 40, darken: 0.3 } } }]).model;
    expect(names(two.colorZones)).toEqual(['Mirror Lake Shore', 'Mirror Lake Water', 'Mirror Lake Deep 1', 'Mirror Lake Deep 2']);
    const wide = ok([{ ...LAKE, islands: undefined, shore: { width: 150, color: '#aa8855' } }]).model;
    expect(bounds(wide.colorZones[0]).maxX - bounds(wide.colorZones[0]).minX).toBeGreaterThan(bounds(two.colorZones[0]).maxX - bounds(two.colorZones[0]).minX + 150);
    expect(wide.colorZones[0].color).toBe('#aa8855');
  });

  it('a small lake simply has fewer rings: the sequence stops where the shape is gone', () => {
    const small = ok([{ ...LAKE, islands: undefined, shape: { type: 'ellipse', at: [0, 0], rx: 90, ry: 70 }, water: { deep: { steps: 8, step: 40 } } }]).model;
    const rings = small.colorZones.filter((z) => z.role === 'deep');
    expect(rings.length).toBeGreaterThanOrEqual(1);
    expect(rings.length).toBeLessThan(8);
  });

  it('islands are painted above the water; several islands are numbered, a named one keeps its name', () => {
    const model = ok([{ ...LAKE, islands: [{ shape: { type: 'ellipse', at: [-1000, 450], rx: 40, ry: 30 } }, { shape: { type: 'ellipse', at: [-900, 560], rx: 40, ry: 30 }, color: '#443322', name: 'Gull Rock' }] }]).model;
    const islands = model.colorZones.filter((z) => z.role === 'island');
    expect(names(islands)).toEqual(['Mirror Lake Island 1', 'Gull Rock']);
    expect(islands.map((z) => z.color)).toEqual(['#8a9a5a', '#443322']);
    expect(model.colorZones.indexOf(islands[0])).toBeGreaterThan(model.colorZones.findIndex((z) => z.role === 'deep'));
  });

  it('a shape with a hole (a lake with an island cut out) is split into hole-free pieces', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'ellipse', at: [0, 0], rx: 400, ry: 300 }], b: [{ type: 'ellipse', at: [0, 0], rx: 90, ry: 70 }] };
    const out = ok([{ ...LAKE, islands: undefined, shape: ring }]);
    expectCleanRings(out.model, 'ring lake');
    expect(out.model.colorZones.filter((z) => z.role === 'water').length).toBeGreaterThan(1);
  });

  it('the name is the base of every derived name, and extra fields land on every shape', () => {
    const model = ok([{ ...LAKE, name: 'Tarn', extra: { shade: 'water' } }]).model;
    expect(model.colorZones.every((z) => z.name.startsWith('Tarn ') && z.shade === 'water')).toBe(true);
    expect(names(ok([{ ...LAKE, name: undefined, islands: undefined, shore: false }]).model.colorZones)).toContain('Lake Water');
  });
});

describe('lake.add: crossings', () => {
  const CROSS = [{ kind: 'bridge', from: [-1500, 500], to: [-1100, 500] }, { kind: 'ford', from: [-1000, 150], to: [-1000, 380], width: 80 }, { kind: 'ford', from: [-800, 150], to: [-800, 380], name: 'Reed Ford' }];

  it('a crossing is a strip of paint with a marker point; names are generated, numbered per kind, or given', () => {
    const out = ok([{ ...LAKE, crossings: [...CROSS, { kind: 'bridge', from: [-1500, 600], to: [-1100, 600] }] }]);
    const m = out.model;
    expect(names(m.points)).toEqual(['Mirror Lake Bridge', 'Mirror Lake Ford', 'Reed Ford', 'Mirror Lake Bridge 2']);
    expect(m.points.map((p) => p.kind)).toEqual(['Bridge', 'Ford', 'Ford', 'Bridge']);
    expect(m.points.every((p) => p.role === 'crossing')).toBe(true);
    expect(m.points[0]).toMatchObject({ x: -1300, y: 500 });
    const paint = m.colorZones.filter((z) => z.role === 'ford' || z.role === 'bridge');
    expect(paint.map((z) => z.role)).toEqual(['bridge', 'ford', 'ford', 'bridge']);
    expect(paint[0].color).toBe('#8a6a3f'); // deck
    expect(paint[1].color).not.toBe(m.colorZones.find((z) => z.role === 'water').color); // lighter shallows
    expect(m.colorZones.indexOf(paint[0])).toBeGreaterThan(m.colorZones.findIndex((z) => z.role === 'island')); // crossings are painted last
    expect(out.ops[0].details.crossings.map((c) => [c.name, c.kind, c.width])).toEqual([['Mirror Lake Bridge', 'bridge', 90], ['Mirror Lake Ford', 'ford', 80], ['Reed Ford', 'ford', 90], ['Mirror Lake Bridge 2', 'bridge', 90]]);
  });

  it('the strip is the opening: width + 1 across, exactly as long as from-to', () => {
    const m = ok([{ ...LAKE, crossings: [{ kind: 'bridge', from: [-1500, 500], to: [-1100, 500], width: 90 }] }]).model;
    const deck = m.colorZones.find((z) => z.role === 'bridge');
    expect([bounds(deck).minX, bounds(deck).maxX]).toEqual([-1500, -1100]);
    expect(bounds(deck).maxY - bounds(deck).minY).toBeGreaterThanOrEqual(91);
    expect(bounds(deck).maxY - bounds(deck).minY).toBeLessThanOrEqual(92);
  });

  it('marker: false makes the paint without a point; colour overrides the default', () => {
    const m = ok([{ ...LAKE, crossings: [{ kind: 'ford', from: [-1000, 150], to: [-1000, 380], marker: false, color: '#ffffff' }] }]).model;
    expect(m.points).toEqual([]);
    expect(m.colorZones.find((z) => z.role === 'ford').color).toBe('#ffffff');
  });

  it('from = to is OPS-140 with the hint about the two points', () => {
    const f = failure([{ ...LAKE, crossings: [{ kind: 'ford', from: [10, 10], to: [10, 10] }] }]);
    expect(f.code).toBe('OPS-140');
    expect(f.message).toMatch(/crossings\[0\]: from and to are the same point/);
    expect(f.hint).toMatch(/from and to/);
  });

  it('a crossing under the minimum corridor warns (OPS-144), overlapping crossings warn (OPS-145), one outside the map warns (OPS-153)', () => {
    const narrow = ok([{ ...LAKE, crossings: [{ kind: 'ford', from: [-1000, 150], to: [-1000, 380], width: 40 }] }]);
    expect(codesOf(narrow)).toContain('OPS-144');
    expect(narrow.diagnostics.find((d) => d.code === 'OPS-144').hint).toMatch(/at least 75/);
    const twin = ok([{ ...LAKE, crossings: [{ kind: 'ford', from: [-1000, 150], to: [-1000, 380] }, { kind: 'bridge', from: [-1020, 150], to: [-1020, 380] }] }]);
    expect(codesOf(twin)).toContain('OPS-145');
    const away = ok([{ ...LAKE, crossings: [{ kind: 'ford', from: [5000, 150], to: [5100, 380] }] }]);
    expect(codesOf(away)).toContain('OPS-153');
    expect(away.model.points).toEqual([]);
  });

  it('a lake outside the territory creates nothing (the generic warning) and does not fail', () => {
    const out = ok([{ ...LAKE, shape: { type: 'ellipse', at: [9000, 9000], rx: 200, ry: 100 }, islands: undefined }]);
    expect(codesOf(out)).toContain('OPS-108');
    expect(out.model.colorZones).toEqual([]);
  });
});

describe('lake.add: replace in place', () => {
  const withCrossings = (n) => ({ ...LAKE, confirmRename: true, crossings: [{ kind: 'bridge', from: [-1500, 500], to: [-1100, 500] }, { kind: 'ford', from: [-1000, 150], to: [-1000, 380] }, { kind: 'ford', from: [-800, 150], to: [-800, 380] }].slice(0, n) });
  const idsOf = (m, pred) => m.colorZones.filter(pred).map((z) => z.id);

  it('crossings 1 -> 3 -> 0 -> 1: no OPS-020, no orphans, the group id stays, the water keeps its ids, the diff shows real creations and deletions', () => {
    const one = ok([withCrossings(1)]);
    const three = ok([withCrossings(3)], { model: one.model });
    const none = ok([withCrossings(0)], { model: three.model });
    const back = ok([withCrossings(1)], { model: none.model });
    for (const o of [three, none, back]) expect(codesOf(o)).not.toEqual(expect.arrayContaining(['OPS-020', 'OPS-118']));
    const water = (m) => idsOf(m, (z) => ['shore', 'water', 'deep', 'island'].includes(z.role));
    expect(water(three.model)).toEqual(water(one.model));
    expect(water(none.model)).toEqual(water(one.model));
    expect(water(back.model)).toEqual(water(one.model));
    const gid = (m) => m.groups.find((g) => g.genTag === 'mirror-lake').id;
    expect(gid(three.model)).toBe(gid(one.model));
    expect(three.diff.counts).toMatchObject({ created: 4, changed: 0, deleted: 0 }); // 2 more strips + 2 more markers
    expect(none.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 6 }); // 3 strips + 3 markers
    expect(back.diff.counts).toMatchObject({ created: 2, changed: 0, deleted: 0 });
    expect(back.model.groups.map((g) => g.genTag)).toEqual(['mirror-lake', 'mirror-lake~shore', 'mirror-lake~water', 'mirror-lake~islands', 'mirror-lake~crossings', 'mirror-lake~crossings~bridge1']);
  });

  it('dropping a crossing marker needs confirmRename (OPS-013, with the hint); a rename of the lake needs it too', () => {
    const one = ok([{ ...withCrossings(1), confirmRename: false }]);
    const f = failure([{ ...withCrossings(0), confirmRename: false }], { model: one.model });
    expect(f.code).toBe('OPS-013');
    expect(f.message).toContain('Mirror Lake Bridge');
    expect(f.hint).toMatch(/confirmRename/);
    const renamed = failure([{ ...withCrossings(1), name: 'Glass Lake', confirmRename: false }], { model: one.model });
    expect(renamed.code).toBe('OPS-013');
  });

  it('applying the batch again is a byte-identical no-op (OPS-112), also when the batch has a barrier', () => {
    const ops = [SPAWN, withCrossings(2), LAKE_BARRIER];
    const first = ok(ops);
    const again = ok(ops, { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codesOf(again)).toContain('OPS-112');
  });

  it('is deterministic; a seed change moves the geometry of an unseeded blob but never an id; a shape seed pins it', () => {
    const open = { ...LAKE, shape: { type: 'blob', at: [-1000, 500], rx: 420, ry: 300, roughness: 0.3 }, islands: undefined };
    const a = ok([open], { seed: 1 });
    const b = ok([open], { seed: 1 });
    const c = ok([open], { seed: 2 });
    expect(text(a.model)).toBe(text(b.model));
    expect(JSON.stringify(a.model.colorZones.map((z) => z.points))).not.toBe(JSON.stringify(c.model.colorZones.map((z) => z.points)));
    expect(a.model.colorZones.map((z) => z.id)).toEqual(c.model.colorZones.map((z) => z.id));
    const pinned = ok([LAKE], { seed: 1 });
    const pinned2 = ok([LAKE], { seed: 99 });
    expect(text(pinned.model)).toBe(text(pinned2.model));
  });

  it('shape.move / shape.delete on the feature act on the whole lake (subtree)', () => {
    const base = ok([{ ...LAKE, crossings: [{ kind: 'bridge', from: [-1500, 500], to: [-1100, 500] }] }]);
    const moved = ok([{ op: 'shape.move', target: '@mirror-lake', dx: 100, dy: 50 }], { model: base.model });
    expect(moved.model.colorZones.every((z, i) => z.points.every((p, k) => p.x === base.model.colorZones[i].points[k].x + 100))).toBe(true);
    expect(moved.model.points[0].x).toBe(base.model.points[0].x + 100);
    const gone = ok([{ op: 'shape.delete', target: '@mirror-lake', force: true }], { model: base.model });
    expect(gone.model.colorZones).toEqual([]);
    expect(gone.model.points).toEqual([]);
  });
});

describe('lake.add: against the rest of the map', () => {
  it('works on a varied map (names, zones, obstacles around) and stays out of the way of its names', () => {
    const base = richModel('base-', ' Base');
    const out = ok([{ ...LAKE, shape: { type: 'blob', at: [-1300, -1300], rx: 300, ry: 220, seed: 3 }, islands: undefined, crossings: [{ kind: 'ford', from: [-1700, -1300], to: [-900, -1300] }] }], { model: base });
    expect(out.model.points.some((p) => p.name === 'Mirror Lake Ford')).toBe(true);
    expect(out.model.obstacleRects).toEqual(base.obstacleRects);
  });

  it('the shape can be any ShapeSpec, a reference included (a zone outline becomes a lake)', () => {
    const out = ok([{ op: 'zone.add', as: 'marsh', name: 'Marsh', shape: { type: 'blob', at: [500, 500], rx: 300, ry: 200, seed: 5 } }, { ...LAKE, shape: '@marsh', islands: undefined, shore: false, water: { deep: false } }]);
    expect(out.model.colorZones).toHaveLength(1);
    expect(bounds(out.model.colorZones[0])).toEqual(bounds(out.model.zones[0]));
  });

  it('a lake with its barrier and an open crossing makes a map validation finds nothing wrong with (no reach, sealed gap or geometry finding)', () => {
    const out = ok([SPAWN, { ...LAKE, crossings: [BRIDGE] }, { ...LAKE_BARRIER, crossings: '@mirror-lake' }, { op: 'point.add', as: 'cabin', name: 'Cabin', kind: 'POI', at: [-1000, 900] }]);
    const bad = findings(out.model).filter((f) => BAD_IDS(f.id));
    expect(bad.map((f) => `${f.id}: ${f.message}`)).toEqual([]);
    expect(membersOf(out.model, 'mirror-lake').length).toBe(out.model.colorZones.length + 1); // every paint zone and the bridge marker, nothing else
  });

  it('the apply result of the whole batch is clean: no error, no warning', () => {
    const out = ok([SPAWN, { ...LAKE, crossings: [BRIDGE] }, { ...LAKE_BARRIER, crossings: '@mirror-lake' }]);
    expect(out.diagnostics.filter((d) => d.level !== 'info')).toEqual([]);
    expect(TERRITORY().contains({ x: 0, y: 0 })).toBe(true);
  });
});
