// fence.add, room.add and corridor.add: the same builder as walls with a thin rail and posts, doors on the sides of a rectangle, and a lane between two walls.

import { describe, it, expect } from 'vitest';
import { staticCheck, text } from '../helpers.js';
import { ok, fails, codesOf, badFindings, shapesOf, ringProblems, clearWidth, tree, findings, SPAWN } from './helpers.js';

const gapsOf = (out, i = 0) => out.ops[i].details.gaps;

describe('fence.add', () => {
  const PATH = [[-800, 0], [-300, 80], [200, 40], [700, 0]];
  const fence = (extra = {}) => ({ op: 'fence.add', as: 'paddock', path: PATH, ...extra });

  it('a thin rail with posts: kind Fence, role fence, shootThrough by default (shots and sight pass it), named gate is a Gate point', () => {
    const out = ok([fence({ gaps: [{ t: 0.5, width: 100, name: 'Paddock Gate' }] })]);
    const pieces = out.model.obstaclePolygons;
    expect(pieces).toHaveLength(2);
    for (const s of pieces) expect(s).toMatchObject({ kind: 'Fence', name: 'Fence', color: '#7a5a38', role: 'fence', shootThrough: true });
    expect(out.model.points.map((p) => [p.name, p.kind, p.role])).toEqual([['Paddock Gate', 'Gate', 'gate']]);
    expect(out.ops[0].summary).toMatch(/^created 1 point, 2 polygon; fence: 2 piece\(s\), 1 gap\(s\) \(100 wide\), \d+ post\(s\), 1 gate point\(s\)$|^created 1 point, 2 polygon; fence: 2 piece\(s\), 1 gap\(s\) \(100 wide\), 1 gate point\(s\)$/);
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('the gate is as wide as asked between the flush posts', () => {
    const out = ok([fence({ gaps: [{ t: 0.3, width: 90 }, { t: 0.7, width: 120 }] })]);
    for (const g of gapsOf(out)) expect(clearWidth(out.model, g, 14), g.source).toBeGreaterThanOrEqual(g.width - 0.01);
  });

  it('posts: false is a bare rail (a strip 6 thick), posts { size, spacing } change them; shootThrough: false and invisible are honoured', () => {
    const bare = ok([fence({ posts: false })]);
    const poly = bare.model.obstaclePolygons[0];
    const ys = poly.points.map((p) => p.y);
    expect(poly.points.length).toBeLessThan(40);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(90); // the path rises 80 over its length; the rail itself is thin
    const spaced = ok([fence({ posts: { size: 10, spacing: 120 } })]);
    const dense = ok([fence({ posts: { size: 10, spacing: 40 } })]);
    expect(dense.model.obstaclePolygons.reduce((n, s) => n + s.points.length, 0)).toBeGreaterThan(spaced.model.obstaclePolygons.reduce((n, s) => n + s.points.length, 0));
    const flags = ok([fence({ shootThrough: false, invisible: true, passable: true })]);
    expect(flags.model.obstaclePolygons.every((s) => s.shootThrough === undefined && s.invisible === true && s.passable === true)).toBe(true);
  });

  it('a long fence is cut into pieces under 250 vertices; a fence round an outline with a gate and a guard post validates clean', () => {
    const long = ok([{ op: 'fence.add', as: 'long', path: [[-1800, 0], [-600, 120], [600, -120], [1800, 0]], smooth: true }]);
    expect(Math.max(...long.model.obstaclePolygons.map((s) => s.points.length))).toBeLessThanOrEqual(250);
    expect(ringProblems(long.model)).toEqual([]);
    const pen = ok([SPAWN, { op: 'fence.add', as: 'pen', outline: { type: 'ellipse', at: [0, 800], rx: 300, ry: 200 }, gaps: [{ dir: 'S', width: 90, name: 'Pen Gate', guards: 1 }] }]);
    expect(badFindings(pen.model)).toEqual([]);
    expect(pen.model.points.some((p) => p.kind === 'GateGuard')).toBe(true);
  });

  it('static checks: posts must be false or { size 6..60, spacing 30..400 } with size under spacing', () => {
    const msg = (posts) => staticCheck([fence({ posts })]).errors.map((e) => e.message).join(' | ');
    expect(msg(true)).toMatch(/expected false or/);
    expect(msg({ size: 80 })).toMatch(/6 to 60/);
    expect(msg({ spacing: 10 })).toMatch(/30 to 400/);
    expect(msg({ size: 50, spacing: 40 })).toMatch(/smaller than their spacing/);
    expect(msg({ bogus: 1 })).toMatch(/unknown property/);
    expect(msg({ size: 12, spacing: 70 })).toBe('');
  });

  it('is replaced in place: gates 1 -> 2 -> 0 keep the rail ids, no orphans', () => {
    const run = (gaps, model) => ok([{ ...fence({ gaps }), confirmRename: true }], model ? { model } : {});
    const one = run([{ t: 0.5, name: 'G1' }]);
    const two = run([{ t: 0.3, name: 'G1' }, { t: 0.7, name: 'G2' }], one.model);
    const none = run([], two.model);
    expect(codesOf(none)).not.toContain('OPS-118');
    expect(tree(none.model)).toEqual([['paddock', null]]);
    expect(text(run([{ t: 0.5, name: 'G1' }], none.model).model)).toBe(text(one.model));
  });
});

describe('room.add', () => {
  const ROOM = { op: 'room.add', as: 'hall', at: [600, -300], w: 420, h: 300, rot: 12, doors: [{ side: 'S', width: 90 }, { side: 'E', offset: -40, width: 90, name: 'Hall East Door' }] };

  it('walls role room with the doors cut, a named door is a Door point (role door), the floor is a colour zone of role floor', () => {
    const out = ok([ROOM]);
    const walls = shapesOf(out.model, 'hall').filter((s) => s.kind === 'polygon');
    expect(walls.length).toBe(2);
    for (const s of walls) expect(s.raw).toMatchObject({ kind: 'Wall', name: 'Room', role: 'room' });
    expect(out.model.points.map((p) => [p.name, p.kind, p.role])).toEqual([['Hall East Door', 'Door', 'door']]);
    expect(out.model.colorZones.map((z) => [z.name, z.role])).toEqual([['Room Floor', 'floor']]);
    expect(out.ops[0].summary).toBe('created 1 colorZone, 1 point, 2 polygon; room: 420 x 300 at 600,-300, 2 wall piece(s), 2 door(s) (1 named), floor');
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('the outer size is w x h (any rotation): the bounding box of an unrotated room is exact', () => {
    const out = ok([{ ...ROOM, rot: 0, doors: [{ side: 'N' }] }]);
    const xs = out.model.obstaclePolygons.flatMap((s) => s.points.map((p) => p.x));
    const ys = out.model.obstaclePolygons.flatMap((s) => s.points.map((p) => p.y));
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([390, 810, -450, -150]);
  });

  it('every door is as wide as asked, on every side and at an offset, for any rotation', () => {
    for (const rot of [0, 12, 37.5, 90, 200]) {
      const out = ok([{ ...ROOM, rot, doors: [{ side: 'N', width: 90 }, { side: 'E', width: 100, offset: 30 }, { side: 'S', width: 75, offset: -60 }, { side: 'W', width: 90 }] }]);
      for (const g of out.ops[0].details.doors) expect(clearWidth(out.model, g, 25), `rot ${rot} ${g.source}`).toBeGreaterThanOrEqual(g.width - 0.01);
      expect(ringProblems(out.model)).toEqual([]);
    }
  });

  it('floor: false paints nothing, floor { color } paints that; a room without doors is a sealed box (pieces without holes)', () => {
    expect(ok([{ ...ROOM, floor: false }]).model.colorZones).toHaveLength(0);
    expect(ok([{ ...ROOM, floor: { color: '#112233' } }]).model.colorZones[0].color).toBe('#112233');
    const sealed = ok([{ ...ROOM, doors: undefined }]);
    expect(sealed.model.obstaclePolygons.length).toBeGreaterThanOrEqual(1);
    expect(ringProblems(sealed.model)).toEqual([]);
  });

  it('OPS-128: a door that does not fit its side says how wide it may be; a room smaller than its walls is a static error', () => {
    const f = fails([{ ...ROOM, doors: [{ side: 'N', width: 500 }] }]);
    expect(f.code).toBe('OPS-128');
    expect(f.hint).toMatch(/width of at most \d+/);
    expect(fails([{ ...ROOM, doors: [{ side: 'N', width: 100, offset: 170 }] }]).code).toBe('OPS-128');
    expect(staticCheck([{ ...ROOM, w: 100, thickness: 50 }]).errors[0].message).toMatch(/smaller than its walls/);
    expect(staticCheck([{ ...ROOM, doors: [{ width: 90 }] }]).errors[0]).toMatchObject({ path: 'ops[0].doors[0].side', message: 'required' });
  });

  it('a door narrower than 75 is built as asked and warned (OPS-122)', () => {
    const out = ok([{ ...ROOM, doors: [{ side: 'S', width: 60 }] }]);
    expect(codesOf(out)).toContain('OPS-122');
  });

  it('a room with a point inside and a door validates clean; ids of the walls survive a floor toggle', () => {
    const out = ok([SPAWN, { op: 'point.add', as: 'chest', name: 'Chest', kind: 'Chest', at: [600, -300] }, { ...ROOM, doors: [{ side: 'S', width: 90 }] }]);
    expect(badFindings(out.model)).toEqual([]);
    const without = ok([SPAWN, { op: 'point.add', as: 'chest', name: 'Chest', kind: 'Chest', at: [600, -300] }, { ...ROOM, doors: [{ side: 'S', width: 90 }], floor: false }], { model: out.model });
    expect(without.model.obstaclePolygons.map((s) => s.id)).toEqual(out.model.obstaclePolygons.map((s) => s.id));
    expect(codesOf(without)).not.toContain('OPS-118');
  });
});

describe('corridor.add', () => {
  const COR = (extra = {}) => ({ op: 'corridor.add', as: 'gully', path: [[-600, 0], [0, 0], [600, 0]], ...extra });
  /** A fake gap entry that measures ACROSS a straight lane (along y) at x. */
  const across = (x, width) => ({ x, y: 0, width, outward: { x: 1, y: 0 } });

  it('two side walls around a lane that is exactly as wide as asked; both ends open', () => {
    const out = ok([COR({ width: 110, wall: 25 })]);
    expect(out.model.obstaclePolygons).toHaveLength(2);
    for (const s of out.model.obstaclePolygons) expect(s).toMatchObject({ kind: 'Wall', name: 'Corridor', role: 'corridor' });
    expect(clearWidth(out.model, across(-300, 110), 25)).toBeGreaterThanOrEqual(109.99);
    expect(clearWidth(out.model, across(-300, 110), 25)).toBeLessThan(112);
    expect(out.ops[0].summary).toBe('created 2 polygon; corridor: 2 wall piece(s), lane 110 clear, 1200 long, ends open/open');
  });

  it('closed ends add an end wall: one closed end is one U-shaped piece, two closed ends a ring split into pieces without holes', () => {
    expect(ok([COR({ ends: { start: 'open', end: 'closed' } })]).model.obstaclePolygons).toHaveLength(1);
    expect(ok([COR({ ends: 'open' })]).model.obstaclePolygons).toHaveLength(2);
    const sealed = ok([COR({ ends: 'closed' })]);
    expect(sealed.model.obstaclePolygons.length).toBeGreaterThanOrEqual(1);
    expect(ringProblems(sealed.model)).toEqual([]);
    expect(staticCheck([COR({ ends: 'half' })]).errors[0].message).toMatch(/expected "open", "closed" or/);
    expect(staticCheck([COR({ ends: { start: 'shut' } })]).errors.length).toBe(1);
  });

  it('a bent and a smooth corridor keep the lane open all the way: validation finds nothing, a Spawn at one end reaches the other', () => {
    const out = ok([{ op: 'spawn.set', at: [-1400, 600] }, { op: 'point.add', as: 'end', name: 'Far end', kind: 'Marker', at: [1400, 600] }, COR({ path: [[-1500, 600], [-800, 800], [0, 500], [800, 800], [1500, 600]], smooth: true, wall: 30 })]);
    expect(badFindings(out.model)).toEqual([]);
    const bent = ok([COR({ path: [[-600, 0], [0, 0], [300, 300]], width: 100 })]);
    expect(ringProblems(bent.model)).toEqual([]);
  });

  it('a lane narrower than 75 is built as asked and warned (OPS-122); a path that is too short is OPS-121', () => {
    expect(codesOf(ok([COR({ width: 60 })]))).toContain('OPS-122');
    expect(fails([COR({ path: [[0, 0], [10, 0]], wall: 30 })]).code).toBe('OPS-121');
  });

  it('floor paints the lane (role floor), nothing by default', () => {
    expect(ok([COR()]).model.colorZones).toHaveLength(0);
    const out = ok([COR({ floor: { color: '#8a7a55' } })]);
    expect(out.model.colorZones.map((z) => [z.name, z.color, z.role])).toEqual([['Corridor Floor', '#8a7a55', 'floor']]);
  });

  it('applying twice changes nothing and the walls keep their ids when a floor is added', () => {
    const a = ok([COR()]);
    expect(text(ok([COR()], { model: a.model }).model)).toBe(text(a.model));
    const b = ok([COR({ floor: { color: '#8a7a55' } })], { model: a.model });
    expect(b.model.obstaclePolygons.map((s) => s.id)).toEqual(a.model.obstaclePolygons.map((s) => s.id));
    expect(findings(b.model).filter((f) => /^geom\./.test(f.id))).toEqual([]);
  });
});
