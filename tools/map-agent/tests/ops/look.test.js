// The parchment look vocabulary (piece 1 of the source plan): the obstacleLook params (heightCm / depthCm / drawnOnly) on the shape ops, hole.add, look.set,
// shape.set validation, the predicates of doc/shapes.js and the codes OPS-190..194. The compile round trip is in look.compile.test.js, the README in lookReadme.test.js.

import { describe, it, expect } from 'vitest';
import { listOps } from '../../lib/ops/library.js';
import { ROLE_WORDS } from '../../lib/ops/roles.js';
import { isDrawnOnly, effectiveHeightCm, lookFieldsOf, isVisualCut } from '../../lib/doc/shapes.js';
import { snapshotModel, diffSnapshots } from '../../lib/doc/diff.js';
import { LOOK_CODES } from '../../lib/ops/codes.look.js';
import { engine, failure, staticCheck, setup, batchOf } from './helpers.js';

const ok = (out) => {
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const RECT = { type: 'rect', cx: 0, cy: 0, w: 200, h: 120 };
const polys = (out) => out.model.obstaclePolygons;
/** A 400-gon (over the limit of 250 vertices per shape). */
const BIG = { type: 'points', points: Array.from({ length: 400 }, (_, i) => [Math.round(400 * Math.cos((i / 400) * 2 * Math.PI)), Math.round(400 * Math.sin((i / 400) * 2 * Math.PI))]) };
const codesOf = (out) => out.diagnostics.map((d) => d.code);

describe('heightCm / drawnOnly on polygon.add, rect.add, grid.add', () => {
  it('a height is stored only when the author gives one; no flag is stored for it', () => {
    const out = ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'Building', color: '#b4846a', heightCm: 700 }]));
    const [p] = polys(out);
    expect(p).toMatchObject({ kind: 'Building', color: '#b4846a', heightCm: 700 });
    expect(p.passable).toBeUndefined();
    expect(p.shootThrough).toBeUndefined();
    expect(p.height).toBeUndefined(); // the client key is made by the compile
    const plain = polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'Building' }])))[0];
    expect('heightCm' in plain).toBe(false); // the client default by kind applies: nothing is written
  });

  it('drawnOnly stores passable AND shootThrough; false stores nothing', () => {
    expect(polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, drawnOnly: true }])))[0]).toMatchObject({ passable: true, shootThrough: true });
    const off = polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, drawnOnly: false }])))[0];
    expect(off.passable).toBeUndefined();
    expect('drawnOnly' in off).toBe(false); // the param is never stored itself
  });

  it('rect.add and grid.add take a height; a rect keeps its own geometry key `height`', () => {
    const out = ok(engine([
      { op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 100, h: 60, kind: 'Wall', heightCm: 400, drawnOnly: true },
      { op: 'grid.add', as: 'g', cx: 500, cy: 0, w: 100, h: 75, walls: [[0, 0], [0, 1]], heightCm: 450 },
    ]));
    expect(out.model.obstacleRects[0]).toMatchObject({ width: 100, height: 60, heightCm: 400, passable: true, shootThrough: true });
    expect(out.model.grids[0]).toMatchObject({ heightCm: 450 });
  });

  it('the existing flags still work next to the look params', () => {
    const p = polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, invisible: true, heightCm: 300 }])))[0];
    expect(p).toMatchObject({ invisible: true, heightCm: 300 });
  });

  it('static schema: heightCm is a whole number 1..5000, depthCm -2000..2000, drawnOnly a boolean', () => {
    for (const bad of [0, 5001, 1.5, '600']) expect(staticCheck([{ op: 'polygon.add', as: 'a', shape: RECT, heightCm: bad }]).ok, `heightCm ${bad}`).toBe(false);
    for (const bad of [-2001, 2001, 0.5]) expect(staticCheck([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'Hole', depthCm: bad }]).ok, `depthCm ${bad}`).toBe(false);
    expect(staticCheck([{ op: 'polygon.add', as: 'a', shape: RECT, drawnOnly: 'yes' }]).ok).toBe(false);
    for (const good of [1, 5000]) expect(staticCheck([{ op: 'polygon.add', as: 'a', shape: RECT, heightCm: good }]).ok, `heightCm ${good}`).toBe(true);
  });

  it('OPS-190: a depth on a shape that is not a Hole, a height on a Hole', () => {
    const e1 = failure([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'Building', depthCm: -50 }]);
    expect(e1.code).toBe(LOOK_CODES.E_RANGE);
    expect(e1.message).toMatch(/only a Hole/);
    expect(failure([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'Hole', heightCm: 300 }]).code).toBe(LOOK_CODES.E_RANGE);
    expect(failure([{ op: 'polygon.add', as: 'a', shape: RECT, depthCm: 10 }]).code).toBe(LOOK_CODES.E_RANGE); // no kind is not a Hole
    // a polygon of kind Hole may carry a depth (hole.add is the usual way)
    expect(polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, kind: 'hole', depthCm: -50, drawnOnly: true }])))[0]).toMatchObject({ depthCm: -50, passable: true, shootThrough: true });
  });

  it('OPS-191: drawnOnly against an explicit flag', () => {
    for (const flag of [{ passable: false }, { shootThrough: false }, { invisible: true }]) {
      expect(failure([{ op: 'polygon.add', as: 'a', shape: RECT, drawnOnly: true, ...flag }]).code, JSON.stringify(flag)).toBe(LOOK_CODES.E_DRAWN_FLAGS);
    }
    expect(polys(ok(engine([{ op: 'polygon.add', as: 'a', shape: RECT, drawnOnly: true, passable: true }]))).length).toBe(1);
  });

  it('OPS-194: a drawn polygon over the vertex limit is refused; a plain one only warns as before', () => {
    const err = failure([{ op: 'polygon.add', as: 'a', shape: BIG, heightCm: 500 }]);
    expect(err.code).toBe(LOOK_CODES.E_VERTEX_BUDGET);
    const plain = engine([{ op: 'polygon.add', as: 'a', shape: BIG }]);
    expect(plain.ok).toBe(true);
    expect(codesOf(plain)).toContain('OPS-106');
  });
});

describe('structure ops carry heightCm / drawnOnly', () => {
  const heights = (out, role) => polys(out).filter((p) => p.role === role).map((p) => p.heightCm);

  it('wall.add: every piece gets the height; kind and colour stay', () => {
    const out = ok(engine([{ op: 'wall.add', as: 'w', path: [[-500, 0], [500, 0]], thickness: 30, heightCm: 600, gaps: [{ t: 0.5, width: 100 }] }]));
    expect(polys(out).length).toBe(2);
    expect(polys(out).every((p) => p.heightCm === 600 && p.kind === 'Wall')).toBe(true);
    const rects = ok(engine([{ op: 'wall.add', as: 'w', path: [[-500, 0], [500, 0]], thickness: 30, heightCm: 600, emit: 'rects' }]));
    expect(rects.model.obstacleRects.every((r) => r.heightCm === 600)).toBe(true);
    expect('heightCm' in polys(ok(engine([{ op: 'wall.add', as: 'w', path: [[-500, 0], [500, 0]] }])))[0]).toBe(false); // none given, none written
  });

  it('wall.add towers with a height of their own are separate taller masses; without it they stay part of the wall', () => {
    const base = { op: 'wall.add', as: 'w', outline: { type: 'regular', at: [0, 0], r: 600, sides: 8 }, thickness: 30, heightCm: 600, gaps: [{ dir: 'S', width: 100 }] };
    const tall = ok(engine([{ ...base, towers: { corners: true, gates: true, heightCm: 900 } }]));
    expect(heights(tall, 'wall').every((h) => h === 600)).toBe(true);
    const towers = polys(tall).filter((p) => p.role === 'tower');
    expect(towers.length).toBeGreaterThan(0);
    expect(towers.every((p) => p.heightCm === 900 && /Tower$/.test(p.name))).toBe(true);
    const merged = ok(engine([{ ...base, towers: { corners: true, gates: true } }]));
    expect(polys(merged).filter((p) => p.role === 'tower')).toEqual([]);
    expect(heights(merged, 'wall').every((h) => h === 600)).toBe(true);
    // the same mass is blocking: the tall towers are obstacles like the wall
    expect(towers.every((p) => p.passable === undefined)).toBe(true);
  });

  it('fence.add: height, drawnOnly with its default shootThrough, posts of their own height', () => {
    const out = ok(engine([{ op: 'fence.add', as: 'f', path: [[-500, 0], [500, 0]], heightCm: 130, posts: { heightCm: 160 } }]));
    expect(polys(out).filter((p) => p.role === 'fence').every((p) => p.heightCm === 130 && p.shootThrough === true)).toBe(true);
    expect(polys(out).filter((p) => p.role === 'post').every((p) => p.heightCm === 160)).toBe(true);
    expect(polys(out).filter((p) => p.role === 'post').length).toBeGreaterThan(0);
    const drawn = ok(engine([{ op: 'fence.add', as: 'f', path: [[-500, 0], [500, 0]], drawnOnly: true }]));
    expect(polys(drawn).every((p) => p.passable === true && p.shootThrough === true)).toBe(true);
    expect(failure([{ op: 'fence.add', as: 'f', path: [[-500, 0], [500, 0]], drawnOnly: true, shootThrough: false }]).code).toBe(LOOK_CODES.E_DRAWN_FLAGS);
    expect(staticCheck([{ op: 'fence.add', as: 'f', path: [[-500, 0], [500, 0]], posts: { heightCm: 0 } }]).ok).toBe(false);
  });

  it('room.add and corridor.add: the wall pieces get the height', () => {
    const room = ok(engine([{ op: 'room.add', as: 'r', at: [0, 0], w: 300, h: 220, heightCm: 450, doors: [{ side: 'S' }] }]));
    expect(polys(room).length).toBeGreaterThan(0);
    expect(polys(room).every((p) => p.heightCm === 450)).toBe(true);
    const lane = ok(engine([{ op: 'corridor.add', as: 'c', path: [[-400, 0], [400, 0]], heightCm: 350, drawnOnly: true }]));
    expect(polys(lane).every((p) => p.heightCm === 350 && p.passable === true && p.shootThrough === true)).toBe(true);
  });
});

describe('scatter templates: heightCm may be a range', () => {
  const tpl = (extra = {}) => ({ kind: 'polygon', obstacleKind: 'Rock', shape: { type: 'blob', rx: [40, 60], ryK: [0.6, 0.9], rot: 'any', roughness: 0.3 }, color: '#8a8478', ...extra });
  const scatter = (template) => ({ op: 'scatter', as: 'rocks', count: 6, name: 'Rock {n}', area: { type: 'ellipse', cx: 0, cy: 0, rx: 1500, ry: 1500 }, template });

  it('a [min, max] range draws a whole number per instance; Cliff and Rock are plain kinds; the placement does not move', () => {
    const plain = ok(engine([scatter(tpl())]));
    const out = ok(engine([scatter(tpl({ heightCm: [300, 500] }))]));
    expect(polys(out).length).toBe(6);
    const hs = polys(out).map((p) => p.heightCm);
    expect(hs.every((h) => Number.isInteger(h) && h >= 300 && h <= 500)).toBe(true);
    expect(new Set(hs).size).toBeGreaterThan(1);
    expect(polys(out).map((p) => p.points)).toEqual(polys(plain).map((p) => p.points)); // the height has a stream of its own
    expect(polys(plain).every((p) => !('heightCm' in p))).toBe(true);
    expect(ok(engine([scatter(tpl({ heightCm: 450, obstacleKind: 'Cliff', drawnOnly: true }))])).model.obstaclePolygons.every((p) => p.heightCm === 450 && p.kind === 'Cliff' && p.passable === true)).toBe(true);
    // rect templates too
    const rects = ok(engine([scatter({ kind: 'rect', obstacleKind: 'Rock', w: 60, h: 40, heightCm: [100, 200] })]));
    expect(rects.model.obstacleRects.every((r) => r.heightCm >= 100 && r.heightCm <= 200)).toBe(true);
    // deterministic
    expect(polys(ok(engine([scatter(tpl({ heightCm: [300, 500] }))]))).map((p) => p.heightCm)).toEqual(hs);
  });

  it('static checks: a bad range, a Hole, a non-obstacle template', () => {
    expect(staticCheck([scatter(tpl({ heightCm: [500, 300] }))]).ok).toBe(false);
    expect(staticCheck([scatter(tpl({ heightCm: [0, 300] }))]).ok).toBe(false);
    expect(staticCheck([scatter(tpl({ heightCm: 5001 }))]).ok).toBe(false);
    expect(staticCheck([scatter(tpl({ heightCm: 300, obstacleKind: 'Hole' }))]).ok).toBe(false);
    expect(staticCheck([{ op: 'scatter', as: 's', count: 2, template: { kind: 'point', pointKind: 'Marker', heightCm: 100 } }]).ok).toBe(false);
  });
});

describe('hole.add', () => {
  it('makes obstacle polygon(s) of kind Hole that are drawn-only, with the depth (0 written too), colour, name and role', () => {
    const out = ok(engine([{ op: 'hole.add', as: 'h', shape: RECT, name: 'Yard', color: '#c9b98f', role: 'yard' }]));
    const [h] = polys(out);
    expect(h).toMatchObject({ kind: 'Hole', passable: true, shootThrough: true, depthCm: 0, color: '#c9b98f', name: 'Yard', role: 'yard' });
    expect('heightCm' in h).toBe(false);
    expect(isVisualCut(h)).toBe(true);
    expect(polys(ok(engine([{ op: 'hole.add', as: 'h', shape: RECT, depthCm: -120 }])))[0].depthCm).toBe(-120);
    expect('role' in polys(ok(engine([{ op: 'hole.add', as: 'h', shape: RECT }])))[0]).toBe(false);
  });

  it('a shape with holes is split into hole-free pieces; a re-run replaces in place', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 400, h: 400 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }] };
    const first = ok(engine([{ op: 'hole.add', as: 'h', shape: ring }]));
    expect(polys(first).length).toBeGreaterThan(1);
    const again = ok(engine([{ op: 'hole.add', as: 'h', shape: ring }], { model: first.model }));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('the Hole is invisible to everything that regards walking and sight, and a role makes it a reference', () => {
    const out = ok(engine([
      { op: 'polygon.add', as: 'roof', shape: { type: 'rect', cx: 0, cy: 0, w: 400, h: 300 }, kind: 'Building', heightCm: 600, drawnOnly: true },
      { op: 'hole.add', as: 'door', shape: { type: 'rect', cx: 0, cy: 150, w: 90, h: 60 }, role: 'door' },
      { op: 'point.add', as: 'marker', name: 'Door Marker', kind: 'Marker', at: '@door.door' },
    ]));
    expect(out.model.points.find((p) => p.name === 'Door Marker')).toMatchObject({ x: 0, y: 150 });
  });

  it('OPS-192 (info): a hole over no drawn mass says so; over a drawn mass it does not; an invisible collision wall is no mass', () => {
    const hole = { op: 'hole.add', as: 'h', shape: RECT };
    expect(codesOf(ok(engine([hole])))).toContain(LOOK_CODES.I_HOLE_NO_MASS);
    const over = ok(engine([{ op: 'polygon.add', as: 'm', shape: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 }, kind: 'Building', heightCm: 500 }, hole]));
    expect(codesOf(over)).not.toContain(LOOK_CODES.I_HOLE_NO_MASS);
    const invisible = ok(engine([{ op: 'polygon.add', as: 'm', shape: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 }, invisible: true }, hole]));
    expect(codesOf(invisible)).toContain(LOOK_CODES.I_HOLE_NO_MASS);
    // a Room floor is flat and never cut: it is no mass either (the same rule as look.door_no_mass: doc/shapes.js isDrawnMass)
    const floor = ok(engine([{ op: 'polygon.add', as: 'm', shape: { type: 'rect', cx: 0, cy: 0, w: 300, h: 300 }, kind: 'Room' }, hole]));
    expect(codesOf(floor)).toContain(LOOK_CODES.I_HOLE_NO_MASS);
    const info = ok(engine([hole])).diagnostics.find((d) => d.code === LOOK_CODES.I_HOLE_NO_MASS);
    expect(info.level).toBe('info');
  });

  it('the params: no heightCm and no flags; depth range and role enum are checked', () => {
    const entry = listOps({ name: 'hole.add' })[0];
    expect(entry.params.map((p) => p.name)).toEqual(['as', 'seed', 'shape', 'depthCm', 'color', 'name', 'role', 'extra', 'order', 'parent']);
    expect(entry.roles).toEqual(['door', 'room', 'recess', 'window', 'yard']);
    for (const r of entry.roles) expect(ROLE_WORDS).toContain(r);
    for (const bad of [{ depthCm: 2001 }, { depthCm: -2001 }, { depthCm: 1.5 }, { role: 'gate' }, { heightCm: 100 }, { drawnOnly: true }]) {
      expect(staticCheck([{ op: 'hole.add', as: 'h', shape: RECT, ...bad }]).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('OPS-194: a hole over the vertex limit', () => {
    expect(failure([{ op: 'hole.add', as: 'h', shape: BIG }]).code).toBe(LOOK_CODES.E_VERTEX_BUDGET);
  });
});

describe('look.set', () => {
  it('sets, replaces and removes the map-level look; the outcome carries it and the diff names it', () => {
    const first = ok(engine([{ op: 'look.set', look: 'parchment' }]));
    expect(first.model.look).toBe('parchment');
    expect(first.diff.map).toEqual(['look']);
    expect(first.diff.counts.map).toBe(1);
    expect(first.ops[0].summary).toBe('look set to "parchment"');
    expect(codesOf(first)).not.toContain('OPS-112'); // the batch changed something
    const again = ok(engine([{ op: 'look.set', look: 'parchment' }], { model: first.model }));
    expect(again.diff.map).toBeUndefined();
    expect(again.ops[0].summary).toMatch(/unchanged/);
    expect(codesOf(again)).toContain('OPS-112'); // "the batch changed nothing"
    const removed = ok(engine([{ op: 'look.set', look: '' }], { model: first.model }));
    expect(removed.model.look).toBe('');
    expect(removed.diff.map).toEqual(['look']);
    expect(removed.ops[0].summary).toMatch(/removed/);
  });

  it('OPS-193: an unknown look', () => {
    const err = failure([{ op: 'look.set', look: 'sepia' }]);
    expect(err.code).toBe(LOOK_CODES.E_UNKNOWN_LOOK);
    expect(err.hint).toMatch(/parchment/);
    expect(failure([{ op: 'look.set', look: 'Parchment' }]).code).toBe(LOOK_CODES.E_UNKNOWN_LOOK);
  });

  it('is part of the model: it survives the canonical round trip and the snapshot diff sees it', () => {
    const out = ok(engine([{ op: 'look.set', look: 'parchment' }]));
    expect(JSON.parse(JSON.stringify(out.model.toJSON())).look).toBe('parchment');
    const a = snapshotModel(engine([{ op: 'note', text: 'x' }]).model);
    const b = snapshotModel(out.model);
    expect(diffSnapshots(a, b).map).toEqual(['look']);
    expect(diffSnapshots(a, a).map).toBeUndefined();
  });

  it('through the CLI: dry run reports it and writes nothing; apply writes it; undo and redo step it', async () => {
    const t = await setup();
    const before = t.mapText();
    const batch = batchOf([{ op: 'look.set', look: 'parchment' }]);
    const dry = await t.apply(batch, '--dry-run');
    expect(dry.exitCode).toBe(0);
    expect(dry.envelope.result).toMatchObject({ applied: false, dryRun: true, changed: true });
    expect(dry.envelope.result.diff.map).toEqual(['look']);
    expect(t.mapText()).toBe(before);
    const real = await t.apply(batch);
    expect(real.exitCode).toBe(0);
    expect(real.envelope.result).toMatchObject({ applied: true, changed: true });
    expect(t.readMap().look).toBe('parchment');
    const after = t.mapText();
    expect((await t.apply(batch)).envelope.result.changed).toBe(false); // idempotent
    expect((await t.cli('undo', 'demo')).exitCode).toBe(0);
    expect(t.mapText()).toBe(before);
    expect('look' in t.readMap()).toBe(false);
    expect((await t.cli('redo', 'demo')).exitCode).toBe(0);
    expect(t.mapText()).toBe(after);
    expect(t.readMap().look).toBe('parchment');
  });
});

describe('shape.set: heightCm / depthCm / drawnOnly', () => {
  const base = () => ok(engine([
    { op: 'polygon.add', as: 'mass', shape: RECT, kind: 'Building' },
    { op: 'hole.add', as: 'cut', shape: { type: 'rect', cx: 500, cy: 0, w: 80, h: 80 } },
    { op: 'zone.add', as: 'z', name: 'Z', shape: { type: 'rect', cx: -800, cy: 0, w: 100, h: 100 } },
  ])).model;
  const set = (fields, target = '@mass', model = base()) => engine([{ op: 'shape.set', target, fields }], { model });

  it('sets and removes a height; drawnOnly true / false / null', () => {
    const m1 = ok(set({ heightCm: 800 })).model;
    expect(m1.obstaclePolygons.find((p) => p.kind === 'Building').heightCm).toBe(800);
    const m2 = ok(engine([{ op: 'shape.set', target: '@mass', fields: { heightCm: null } }], { model: m1 })).model;
    expect('heightCm' in m2.obstaclePolygons.find((p) => p.kind === 'Building')).toBe(false);
    const d = ok(set({ drawnOnly: true })).model.obstaclePolygons.find((p) => p.kind === 'Building');
    expect(d).toMatchObject({ passable: true, shootThrough: true });
    expect('drawnOnly' in d).toBe(false);
    const back = ok(engine([{ op: 'shape.set', target: '@mass', fields: { drawnOnly: false } }], { model: ok(set({ drawnOnly: true })).model })).model.obstaclePolygons.find((p) => p.kind === 'Building');
    expect(back.passable).toBeUndefined();
    expect(back.shootThrough).toBeUndefined();
  });

  it('the depth belongs to a Hole; a kind set in the same call counts', () => {
    expect(ok(set({ depthCm: -80 }, '@cut')).model.obstaclePolygons.find((p) => p.kind === 'Hole').depthCm).toBe(-80);
    expect(set({ depthCm: -80 }).diagnostics.find((d) => d.level === 'error').code).toBe(LOOK_CODES.E_RANGE);
    expect(ok(set({ kind: 'Hole', depthCm: -80 })).model.obstaclePolygons.find((p) => p.kind === 'Hole').depthCm).toBe(-80);
    expect(set({ heightCm: 400 }, '@cut').diagnostics.find((d) => d.level === 'error').code).toBe(LOOK_CODES.E_RANGE); // a Hole has no height
  });

  it('OPS-190 for a value out of range and for a shape that is no obstacle; OPS-191 against an explicit flag', () => {
    for (const heightCm of [0, 5001]) expect(set({ heightCm }).diagnostics.find((d) => d.level === 'error').code, `height ${heightCm}`).toBe(LOOK_CODES.E_RANGE);
    expect(set({ depthCm: 9999 }, '@cut').diagnostics.find((d) => d.level === 'error').code).toBe(LOOK_CODES.E_RANGE);
    expect(set({ heightCm: 400 }, '@z').diagnostics.find((d) => d.level === 'error').code).toBe(LOOK_CODES.E_RANGE);
    expect(set({ drawnOnly: true, passable: false }).diagnostics.find((d) => d.level === 'error').code).toBe(LOOK_CODES.E_DRAWN_FLAGS);
    expect(staticCheck([{ op: 'shape.set', target: '@mass', fields: { heightCm: 'tall' } }]).ok).toBe(false);
    expect(staticCheck([{ op: 'shape.set', target: '@mass', fields: { drawnOnly: 'yes' } }]).ok).toBe(false);
  });

  it('`height` stays protected, and the hint names heightCm', () => {
    const out = set({ height: 500 });
    const err = out.diagnostics.find((d) => d.level === 'error');
    expect(err.code).toBe('OPS-015');
    expect(err.hint).toMatch(/heightCm/);
  });
});

describe('the predicates of doc/shapes.js', () => {
  it('isDrawnOnly: both flags, and never a plant', () => {
    expect(isDrawnOnly({ passable: true, shootThrough: true })).toBe(true);
    expect(isDrawnOnly({ passable: true })).toBe(false);
    expect(isDrawnOnly({ shootThrough: true })).toBe(false);
    expect(isDrawnOnly({ kind: 'Bushes', points: [], passable: true, shootThrough: true })).toBe(false);
    expect(isDrawnOnly({ kind: 'Hole', passable: true, shootThrough: true })).toBe(true);
    expect(isDrawnOnly(undefined)).toBe(false);
  });

  it('effectiveHeightCm: the own valid height, else the default of the kind', () => {
    expect(effectiveHeightCm({ kind: 'Wall', heightCm: 700 })).toBe(700);
    expect(effectiveHeightCm({ kind: 'Wall' })).toBe(350);
    expect(effectiveHeightCm({ kind: 'Fence' })).toBe(120);
    expect(effectiveHeightCm({})).toBe(500);
    expect(effectiveHeightCm({ kind: 'Hole' })).toBe(0);
    expect(effectiveHeightCm({ kind: 'Rock', heightCm: 0 })).toBe(400); // an invalid height does not count
  });

  it('lookFieldsOf: what a listing shows', () => {
    expect(lookFieldsOf({ kind: 'Hole', depthCm: -50, passable: true, shootThrough: true })).toEqual({ depthCm: -50, drawnOnly: true });
    expect(lookFieldsOf({ heightCm: 600 })).toEqual({ heightCm: 600 });
    expect(lookFieldsOf({ kind: 'Wall' })).toEqual({});
  });
});
