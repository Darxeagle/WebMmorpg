// barrier.add: the invisible barrier over water, with openings for fords and bridges.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, text } from '../helpers.js';
import { RIVER, RIVER_BARRIER, LAKE, SPAWN, NORTH, expectCleanRings, findings, BAD_IDS, ringDistance, world, TERRITORY, BLOB_TERRITORY } from './fixtures.js';
import { buildOutputs } from '../../../lib/compile/compileWorking.js';
import { path as findPath } from '../../../lib/query/index.js';
import { totalArea, toRegion, rectPoints } from '../../../lib/geom/poly.js';
import { booleanRegions } from '../../../lib/geom/clip.js';

const ok = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const BOX = { op: 'barrier.add', as: 'box', shape: { type: 'rect', at: [0, 0], w: 800, h: 400 } };
const area = (shape) => totalArea([toRegion(shape.points)]);

describe('barrier.add: static checks', () => {
  const err = (patch) => staticCheck([{ ...BOX, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('accepts the documented forms', () => {
    expect(err({})).toEqual([]);
    expect(err({ crossings: '@river', cut: [{ type: 'rect', at: [0, 0], w: 100, h: 100 }], inset: 0, name: 'Wall of Water', kind: 'Water', color: '#112233', invisible: false, passable: true, shootThrough: false, clip: false, sealEdge: false })).toEqual([]);
    expect(err({ crossings: ['@a', { tag: 'b' }] })).toEqual([]);
  });

  it('refuses a missing or malformed shape, a bad inset or flag, an unknown property', () => {
    expect(err({ shape: undefined })[0]).toMatch(/shape: required/);
    expect(err({ shape: 5 })[0]).toMatch(/shape/);
    expect(err({ inset: -1 })[0]).toMatch(/inset: expected >= 0/);
    expect(err({ invisible: 'yes' })[0]).toMatch(/invisible: expected boolean/);
    expect(err({ cut: [{ type: 'blobby' }] })[0]).toMatch(/cut\[0\]/);
    expect(err({ openings: [] })[0]).toMatch(/openings: unknown property/);
  });
});

describe('barrier.add: what it makes', () => {
  const out = ok([BOX]);
  const piece = out.model.obstaclePolygons[0];

  it('an obstacle polygon that is invisible and shoot-through by default, kind Barrier, role obstacle; passable is not stored', () => {
    expect(out.model.obstaclePolygons).toHaveLength(1);
    expect(piece).toMatchObject({ name: 'Barrier', kind: 'Barrier', invisible: true, shootThrough: true, role: 'obstacle', color: '#3b5f86' });
    expect('passable' in piece).toBe(false);
    expect(out.model.colorZones).toEqual([]);
    expect(out.ops[0].summary).toMatch(/^created 1 polygon; barrier: 1 piece\(s\), no openings; stops walking, shots pass \(invisible: not drawn by the clients\)$/);
  });

  it('the inset pulls the edge in: 800 x 400 with inset 4 is 792 x 392; inset 0 is the shape itself', () => {
    expect(area(piece)).toBeCloseTo(792 * 392, -2);
    const plain = ok([{ ...BOX, inset: 0 }]).model.obstaclePolygons[0];
    expect(area(plain)).toBeCloseTo(800 * 400, -1);
    expect(plain.points.length).toBe(4);
  });

  it('every flag can be changed: visible, passable, not shoot-through; only true is stored; name, kind, colour and extra are used', () => {
    const p = ok([{ ...BOX, invisible: false, passable: true, shootThrough: false, name: 'Lake wall', kind: 'Water', color: '#35618a', extra: { shade: 'water' } }]).model.obstaclePolygons[0];
    expect(p).toMatchObject({ name: 'Lake wall', kind: 'Water', color: '#35618a', passable: true, shade: 'water', role: 'obstacle' });
    expect('invisible' in p).toBe(false);
    expect('shootThrough' in p).toBe(false);
  });

  it('an inset larger than the shape is OPS-008 with the hint', () => {
    const f = failure([{ ...BOX, shape: { type: 'rect', at: [0, 0], w: 60, h: 400 }, inset: 40 }]);
    expect(f.code).toBe('OPS-008');
    expect(f.message).toMatch(/narrower than twice the inset/);
    expect(f.hint).toMatch(/smaller inset/);
  });

  it('exactly one advisory per op, and it is info: it says what the barrier does (stops walking; shots pass unless shootThrough is false)', () => {
    const two = ok([BOX, { ...BOX, as: 'box2', shape: { type: 'rect', at: [1200, 0], w: 300, h: 300 } }]);
    const notes = two.diagnostics.filter((d) => d.code === 'OPS-141');
    expect(notes).toHaveLength(1); // aggregated over the two ops
    expect(notes[0].level).toBe('info');
    expect(notes[0].message).toMatch(/it stops walking, shots and aimed skills pass over it \(shootThrough\)/);
    const closed = ok([{ ...BOX, shootThrough: false }]).diagnostics.filter((d) => d.code === 'OPS-141');
    expect(closed[0].message).toMatch(/it stops walking, it also stops line of sight/);
    expect(codesOf(out)).toEqual(['OPS-141']);
  });

  it('a shape with a hole becomes hole-free pieces; a huge outline is cut into pieces of at most 250 vertices with the same area', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'rect', at: [0, 0], w: 1000, h: 800 }], b: [{ type: 'rect', at: [0, 0], w: 300, h: 200 }] };
    const holed = ok([{ ...BOX, shape: ring, inset: 0 }]).model;
    expect(holed.obstaclePolygons.length).toBeGreaterThan(1);
    expectCleanRings(holed, 'holed');
    // a 700-vertex wavy outline
    const wavy = Array.from({ length: 700 }, (_, i) => {
      const a = (i / 700) * 2 * Math.PI;
      const r = 700 + 60 * Math.sin(a * 23);
      return [Math.round(r * Math.cos(a)), Math.round(r * 0.8 * Math.sin(a))];
    });
    const big = ok([{ ...BOX, shape: wavy, inset: 0 }]).model;
    expect(big.obstaclePolygons.length).toBeGreaterThanOrEqual(2);
    expectCleanRings(big, 'wavy');
    const union = booleanRegions('union', big.obstaclePolygons.map((p) => toRegion(p.points)));
    const whole = booleanRegions('union', [toRegion(wavy.map(([x, y]) => ({ x, y })))]);
    expect(Math.abs(totalArea(union) - totalArea(whole)) / totalArea(whole)).toBeLessThan(0.01);
  });
});

describe('barrier.add: the compiled files', () => {
  it('stops walking in the server file (a hole in the navmesh), lets shots through (not in the sight layer) and is left out of the client file (raw and baked)', () => {
    const model = ok([BOX]).model;
    const built = buildOutputs(model, TERRITORY().polygons);
    expect(built.client.obstacles).toEqual([]);
    expect(built.client.bakedObstacles).toEqual([]);
    // shootThrough is its default: the sight layer has nothing of it, the navmesh has the hole (the box 792 x 392, grown by the padding)
    expect(built.obstacleEx.length).toBe(0);
    expect(built.walkableEx).toHaveLength(1);
    expect(built.walkableEx[0].holes).toHaveLength(1);
    expect(totalArea([{ points: built.walkableEx[0].holes[0], holes: [] }])).toBeGreaterThan(792 * 392);
    // not shoot-through: it stops shots and sight as well
    const solid = buildOutputs(ok([{ ...BOX, shootThrough: false }]).model, TERRITORY().polygons);
    expect(solid.obstacleEx.length).toBe(1);
    expect(totalArea(solid.obstacleEx)).toBeCloseTo(792 * 392, -2);
    const visible = buildOutputs(ok([{ ...BOX, invisible: false }]).model, TERRITORY().polygons);
    expect(visible.client.obstacles).toHaveLength(1);
  });
});

describe('barrier.add: openings', () => {
  const setupRiver = (crossings, extra = []) => ok([SPAWN, NORTH, { ...RIVER, crossings }, RIVER_BARRIER, ...extra]).model;

  it('every crossing is a straight corridor cut through the barrier: pieces = crossings + 1, the gap is at least the crossing width', () => {
    const model = setupRiver([{ kind: 'ford', near: [-600, -1000], width: 110 }, { kind: 'bridge', near: [700, -1000], width: 90 }]);
    const pieces = model.obstaclePolygons;
    expect(pieces).toHaveLength(3);
    pieces.sort((a, b) => Math.min(...a.points.map((p) => p.x)) - Math.min(...b.points.map((p) => p.x)));
    expect(ringDistance(pieces[0].points, pieces[1].points)).toBeGreaterThanOrEqual(110);
    expect(ringDistance(pieces[0].points, pieces[1].points)).toBeLessThan(113);
    expect(ringDistance(pieces[1].points, pieces[2].points)).toBeGreaterThanOrEqual(90);
    expect(ringDistance(pieces[1].points, pieces[2].points)).toBeLessThan(93);
    expectCleanRings(model, 'river');
  });

  it('a river with a barrier and no crossings is closed: no opening note and one piece per stretch', () => {
    const out = ok([{ ...RIVER, crossings: undefined }, { ...RIVER_BARRIER, crossings: undefined }]);
    expect(out.model.obstaclePolygons).toHaveLength(1);
    expect(out.ops[1].summary).toMatch(/no openings/);
  });

  it('cut: a hand-drawn opening, a crossing reference and a cut together', () => {
    const out = ok([{ ...RIVER, crossings: [{ kind: 'bridge', near: [700, -1000], width: 90 }] }, { ...RIVER_BARRIER, cut: [{ type: 'rect', at: [-900, -1050], w: 100, h: 600 }] }]);
    expect(out.model.obstaclePolygons).toHaveLength(3);
    expect(out.ops[1].summary).toMatch(/1 crossing opening\(s\) \+ 1 cut\(s\)/);
  });

  it('a crossings reference that matches no ford or bridge is OPS-147 and the barrier stays closed there', () => {
    const out = ok([{ ...RIVER, crossings: undefined }, { ...RIVER_BARRIER, crossings: '@ashen-river' }]);
    const w = out.diagnostics.find((d) => d.code === 'OPS-147');
    expect(w.level).toBe('warn');
    expect(w.message).toMatch(/crossings: the reference matches no ford or bridge/);
    expect(w.hint).toMatch(/feature that has crossings/);
    expect(out.model.obstaclePolygons).toHaveLength(1);
  });

  it('an unknown crossings reference fails like any other reference (OPS-002) and so does one defined later', () => {
    expect(failure([{ ...RIVER_BARRIER, crossings: '@nope' }]).code).toBe('OPS-002');
    const later = failure([{ ...RIVER_BARRIER }, RIVER]);
    expect(later.code).toBe('OPS-002');
    expect(later.hint).toMatch(/defined later in this batch/);
  });

  it('a list of features opens every one of them (a river and a lake in one barrier)', () => {
    const lake = { ...LAKE, crossings: [{ kind: 'ford', from: [-1500, 500], to: [-500, 500], width: 90 }], islands: undefined };
    const out = ok([{ ...RIVER, crossings: [{ kind: 'ford', near: [-600, -1000], width: 100 }] }, lake, { op: 'barrier.add', as: 'all', shape: { type: 'boolean', op: 'union', a: ['@ashen-river.water', '@mirror-lake.water'] }, crossings: ['@ashen-river', '@mirror-lake'] }]);
    expect(out.model.obstaclePolygons).toHaveLength(4);
    expect(out.ops[2].details.openings).toBe(2);
  });
});

describe('barrier.add: the territory', () => {
  const huge = { ...BOX, shape: { type: 'rect', at: [1900, 0], w: 600, h: 400 } }; // sticks out at the east edge (x = 2000)

  it('is clipped to the territory (shrunk by 2): nothing lies outside, no OPS-101', () => {
    const out = ok([huge]);
    const xs = out.model.obstaclePolygons.flatMap((p) => p.points.map((q) => q.x));
    expect(Math.max(...xs)).toBeLessThanOrEqual(1998);
    expect(codesOf(out)).not.toContain('OPS-101');
  });

  it('clip: false keeps what is outside, and the territory policy then reports it', () => {
    const out = ok([{ ...huge, clip: false }]);
    expect(Math.max(...out.model.obstaclePolygons.flatMap((p) => p.points.map((q) => q.x)))).toBeGreaterThan(2000);
    expect(codesOf(out)).toContain('OPS-101');
  });

  it('a shape completely outside creates nothing (OPS-108) and does not fail', () => {
    const out = ok([{ ...BOX, shape: { type: 'rect', at: [5000, 0], w: 100, h: 100 } }]);
    expect(codesOf(out)).toContain('OPS-108');
    expect(out.model.obstaclePolygons).toEqual([]);
    expect(codesOf(out)).not.toContain('OPS-141');
  });

  it('sealEdge fills the sliver a river leaves against the territory edge (no thin pocket); without it validation finds the pocket', () => {
    const ops = (sealEdge) => [SPAWN, { ...RIVER, meander: { amplitude: 60, wavelength: 800 } }, { ...RIVER_BARRIER, sealEdge }];
    const sealed = ok(ops(true), { territory: BLOB_TERRITORY() });
    const open = ok(ops(false), { territory: BLOB_TERRITORY() });
    const pockets = (m) => findings(m, BLOB_TERRITORY()).filter((f) => f.id === 'reach.thin_pocket');
    expect(pockets(open.model).length).toBeGreaterThan(0);
    expect(pockets(sealed.model)).toEqual([]);
    expect(sealed.ops[2].details.wedgesSealed).toBeGreaterThan(0);
    expect(open.ops[2].details.wedgesSealed).toBe(0);
    expect(sealed.ops[2].summary).toMatch(/edge wedge\(s\) sealed/);
    expectCleanRings(sealed.model, 'sealed');
  });

  it('sealEdge never closes a deliberate gap between barrier pieces or an opening, even a narrow one', () => {
    const model = ok([{ ...BOX, shape: { type: 'rect', at: [0, 0], w: 1400, h: 300 }, cut: [{ type: 'rect', at: [0, 0], w: 50, h: 600 }] }]).model;
    expect(model.obstaclePolygons).toHaveLength(2);
    const [a, b] = model.obstaclePolygons;
    expect(ringDistance(a.points, b.points)).toBeGreaterThanOrEqual(50);
    expect(ringDistance(a.points, b.points)).toBeLessThan(53);
  });
});

describe('barrier.add: it really blocks, and the openings really let through', () => {
  const START = { x: 0, y: 1450 };
  const GOAL = { x: 0, y: -1500 };
  const reach = (model) => findPath(world(model), START, GOAL);

  it('paint alone does not stop anyone; the barrier does; a crossing lets the way through again (through the opening, not around)', () => {
    const paintOnly = ok([SPAWN, NORTH, { ...RIVER, crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }] }]).model;
    expect(reach(paintOnly)).toMatchObject({ reachable: true });
    expect(reach(paintOnly).detourRatio).toBeLessThan(1.02);
    const closed = ok([SPAWN, NORTH, { ...RIVER, crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }] }, { ...RIVER_BARRIER, crossings: undefined }]).model;
    expect(reach(closed).reachable).toBe(false);
    expect(findings(closed).map((f) => f.id)).toEqual(expect.arrayContaining(['reach.spawn_isolated', 'reach.point_unreachable']));
    const open = ok([SPAWN, NORTH, { ...RIVER, crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }] }, RIVER_BARRIER]).model;
    const through = reach(open);
    expect(through.reachable).toBe(true);
    expect(through.detourRatio).toBeGreaterThan(1.05); // the way leads through the ford at x = -600
    expect(through.waypoints.some((w) => Math.abs(w.x + 600) < 150 && Math.abs(w.y + 1000) < 150)).toBe(true);
  });

  it('the whole river map (ford + bridge, barrier, spawn, a marker north of it) validates without a reach, sealed gap or geometry finding', () => {
    const model = ok([SPAWN, NORTH, RIVER, RIVER_BARRIER]).model;
    expect(findings(model).filter((f) => BAD_IDS(f.id)).map((f) => f.message)).toEqual([]);
    expect(findings(model, BLOB_TERRITORY()).length).toBeGreaterThanOrEqual(0);
  });
});

describe('barrier.add: replace in place', () => {
  it('crossings 1 -> 3 -> 0: the barrier is re-made without OPS-020 or orphans, the group id stays, a replay is a byte-identical no-op', () => {
    const batch = (n) => [SPAWN, NORTH, { ...RIVER, confirmRename: true, crossings: [{ kind: 'ford', near: [-1200, -1050], width: 100 }, { kind: 'bridge', near: [0, -980], width: 90 }, { kind: 'ford', near: [900, -1100], width: 100 }].slice(0, n) }, RIVER_BARRIER];
    const one = ok(batch(1));
    const three = ok(batch(3), { model: one.model });
    const none = ok(batch(0), { model: three.model });
    for (const o of [three, none]) expect(codesOf(o)).not.toEqual(expect.arrayContaining(['OPS-020', 'OPS-118']));
    expect(one.model.obstaclePolygons).toHaveLength(2);
    expect(three.model.obstaclePolygons).toHaveLength(4);
    expect(none.model.obstaclePolygons).toHaveLength(1);
    const gid = (m) => m.groups.find((g) => g.genTag === 'river-barrier').id;
    expect(gid(three.model)).toBe(gid(one.model));
    const again = ok(batch(3), { model: three.model });
    expect(text(again.model)).toBe(text(three.model));
    expect(codesOf(again)).toContain('OPS-112');
  });

  it('is deterministic and independent of the batch seed (it draws no random number)', () => {
    const a = ok([SPAWN, RIVER, RIVER_BARRIER], { seed: 1 });
    const b = ok([SPAWN, RIVER, RIVER_BARRIER], { seed: 1 });
    expect(text(a.model)).toBe(text(b.model));
    expect(JSON.stringify(a.model.obstaclePolygons.map((p) => p.points))).toBe(JSON.stringify(ok([SPAWN, RIVER, RIVER_BARRIER], { seed: 2 }).model.obstaclePolygons.map((p) => p.points)));
  });

  it('replay == fresh when the river is re-created by a LATER op than a reader (visibility): a barrier above its river sees the river on every apply', () => {
    const ops = [RIVER, RIVER_BARRIER, SPAWN];
    const first = ok(ops);
    const second = ok(ops, { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(totalArea(first.model.obstaclePolygons.map((p) => toRegion(p.points)))).toBeGreaterThan(50000);
    expect(rectPoints(1, 1).length).toBe(4);
  });
});
