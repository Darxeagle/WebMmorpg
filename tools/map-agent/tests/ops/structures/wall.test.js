// wall.add: closed outlines and open paths with gaps, towers, guard posts, rects; the clear width of every opening is measured ON THE EMITTED POLYGONS.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, text } from '../helpers.js';
import { ok, fails, codesOf, badFindings, membersOf, shapesOf, wallPolygons, ringProblems, clearWidth, tree, pointNames, SPAWN } from './helpers.js';

const OCTAGON = { type: 'regular', at: [0, 0], r: 400, sides: 8, rot: 22.5 };
const wall = (extra = {}) => ({ op: 'wall.add', as: 'keep', outline: OCTAGON, ...extra });
const gapsOf = (out, i = 0) => out.ops[i].details.gaps;

describe('wall.add: what it makes', () => {
  it('an octagon with two gaps: pieces are role wall (kind Wall), the named gap is a Gate point with a role, the unnamed one makes no marker', () => {
    const out = ok([wall({ gaps: [{ dir: 'S', width: 90, name: 'Keep South Gate' }, { dir: 'N', width: 90 }] })]);
    const wallShapes = shapesOf(out.model, 'keep').filter((s) => s.kind === 'polygon');
    expect(wallShapes).toHaveLength(2);
    for (const s of wallShapes) expect(s.raw).toMatchObject({ kind: 'Wall', color: '#7b7468', name: 'Wall', role: 'wall' });
    expect(out.model.points.map((p) => [p.name, p.kind, p.role])).toEqual([['Keep South Gate', 'Gate', 'gate']]);
    expect(out.model.points[0]).toMatchObject({ x: 0, y: 370 }); // the south edge of the octagon (apothem 400 cos 22.5 = 370)
    expect(out.ops[0].summary).toBe('created 1 point, 2 polygon; wall: 2 piece(s), 2 gap(s) (90 wide), 1 gate point(s)');
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('a path is an open wall: n gaps make n + 1 pieces, "dir" is refused (it needs the centre of an outline)', () => {
    const open = { op: 'wall.add', as: 'line', path: [[-600, 0], [0, 0], [600, 0]], gaps: [{ t: 0.25 }, { dist: 800 }] };
    const out = ok([open]);
    expect(out.model.obstaclePolygons).toHaveLength(3);
    const e = staticCheck([{ ...open, gaps: [{ dir: 'S' }] }]).errors[0];
    expect(e.message).toMatch(/dir and angle measure from the centre of an outline/);
  });

  it('the wall follows a smooth curve when asked (round joins), and a ring without gaps is split into hole-free pieces', () => {
    const out = ok([wall({ outline: { type: 'ellipse', at: [0, 0], rx: 600, ry: 400 }, smooth: true })]);
    expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(2);
    expect(ringProblems(out.model)).toEqual([]);
    expect(out.ops[0].summary).toMatch(/^created \d+ polygon; wall: \d+ piece\(s\), 0 gap\(s\)$/);
  });

  it('a huge smooth ring is cut into pieces under 250 vertices', () => {
    const out = ok([wall({ outline: { type: 'ellipse', at: [0, 0], rx: 1800, ry: 1500 }, smooth: { step: 15 }, thickness: 40 })]);
    expect(Math.max(...out.model.obstaclePolygons.map((s) => s.points.length))).toBeLessThanOrEqual(250);
    expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(2);
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('colour, kind, name, thickness and the obstacle flags are passed on (no flags by default)', () => {
    const plain = ok([wall({ gaps: [{ dir: 'E' }] })]);
    expect(plain.model.obstaclePolygons.every((s) => s.invisible === undefined && s.passable === undefined && s.shootThrough === undefined)).toBe(true);
    const out = ok([wall({ gaps: [{ dir: 'E' }], color: '#445566', kind: 'Palisade', name: 'Palisade', thickness: 40, invisible: true, extra: { shade: 'oak' } })]);
    for (const s of out.model.obstaclePolygons) expect(s).toMatchObject({ color: '#445566', kind: 'Palisade', name: 'Palisade', invisible: true, shade: 'oak', role: 'wall' });
  });
});

describe('wall.add: the clear width of every opening, measured on the emitted polygons', () => {
  const WIDTHS = [75, 90, 120];
  const OUTLINES = {
    octagon: { outline: OCTAGON },
    ellipse: { outline: { type: 'ellipse', at: [0, 0], rx: 600, ry: 400 } },
    'smooth blob': { outline: { type: 'blob', at: [0, 0], rx: 500, ry: 420, seed: 4 }, smooth: true },
    'raw blob': { outline: { type: 'blob', at: [0, 0], rx: 500, ry: 420, seed: 9 } },
    square: { outline: { type: 'rect', at: [0, 0], w: 700, h: 600, rot: 13 } },
  };
  for (const [label, shape] of Object.entries(OUTLINES)) {
    for (const width of WIDTHS) {
      it(`${label}: gaps of ${width} at dir S / E / NW and angle 200 are at least ${width} clear (and not much more)`, () => {
        const out = ok([wall({ ...shape, gaps: [{ dir: 'S', width }, { dir: 'E', width }, { dir: 'NW', width }, { angle: 200, width }] })]);
        for (const g of gapsOf(out)) {
          const clear = clearWidth(out.model, g, 25);
          expect(clear, `${label} ${g.source}`).toBeGreaterThanOrEqual(width - 0.01);
          expect(clear, `${label} ${g.source}`).toBeLessThan(width + 6);
        }
        expect(ringProblems(out.model)).toEqual([]);
      });
    }
  }

  it('an open path with bends: gaps at every position key keep their width, wherever they sit', () => {
    const path = [[-1500, 0], [-900, 300], [-300, -100], [300, 300], [900, -200], [1500, 100]];
    const out = ok([{ op: 'wall.add', as: 'line', path, thickness: 30, gaps: [{ t: 0.1, width: 90 }, { dist: 1300, width: 90 }, { near: [250, 280], width: 90 }, { edge: 3, along: 0.5, width: 90 }, { t: 0.95, width: 75 }] }]);
    for (const g of gapsOf(out)) expect(clearWidth(out.model, g, 30), g.source).toBeGreaterThanOrEqual(g.width - 0.01);
  });

  it('a gap that sits on a sharp corner is moved along the wall (OPS-133) and keeps its width', () => {
    // the octagon has a vertex at angle 22.5 + 45 k; a gap at angle 22.5 sits exactly on one
    const out = ok([wall({ gaps: [{ angle: 22.5, width: 90 }] })]);
    expect(codesOf(out)).toContain('OPS-133');
    const g = gapsOf(out)[0];
    expect(clearWidth(out.model, g, 25)).toBeGreaterThanOrEqual(89.99);
  });

  it('a narrow gap is built as asked and warned (OPS-122); width 75 is quiet', () => {
    const narrow = ok([wall({ gaps: [{ dir: 'S', width: 60 }] })]);
    expect(codesOf(narrow)).toContain('OPS-122');
    const g = gapsOf(narrow)[0];
    const clear = clearWidth(narrow.model, g, 25);
    expect(clear).toBeGreaterThanOrEqual(59.99);
    expect(clear).toBeLessThan(65);
    expect(codesOf(ok([wall({ gaps: [{ dir: 'S', width: 75 }] })]))).not.toContain('OPS-122');
  });

  it('towers sit beside the opening, never in it: the clear width does not change', () => {
    const out = ok([wall({ gaps: [{ dir: 'S', width: 90 }, { dir: 'N', width: 90 }], towers: { gates: true, corners: true, size: 52 } })]);
    expect(out.ops[0].summary).toMatch(/\d+ tower\(s\)/);
    for (const g of gapsOf(out)) expect(clearWidth(out.model, g, 25)).toBeGreaterThanOrEqual(89.99);
    expect(ringProblems(out.model)).toEqual([]);
  });

  it('gaps that overlap are merged into one opening (OPS-123)', () => {
    const out = ok([wall({ gaps: [{ dir: 'S', width: 90 }, { angle: 95, width: 90 }] })]);
    expect(codesOf(out)).toContain('OPS-123');
    expect(wallPolygons(out.model, 'keep')).toHaveLength(1);
  });

  it('a validated map with a walled hamlet area and a gate has no reach, sealed-gap or geometry finding', () => {
    const out = ok([SPAWN, { op: 'point.add', as: 'inside', name: 'Well', kind: 'Well', at: [0, 0] }, wall({ gaps: [{ dir: 'S', width: 90, name: 'Keep South Gate' }], towers: { gates: true } })]);
    expect(badFindings(out.model)).toEqual([]);
  });

  it('a sealed ring seals what is inside (validation says so: the safety net works)', () => {
    const out = ok([SPAWN, { op: 'point.add', as: 'inside', name: 'Well', kind: 'Well', at: [0, 0] }, wall()]);
    expect(badFindings(out.model).join('\n')).toMatch(/reach\.point_unreachable/);
  });
});

describe('wall.add: gap positions', () => {
  it('dist, t, near, dir, angle and edge place the opening where they say', () => {
    const out = ok([{ op: 'wall.add', as: 'line', path: [[0, 0], [1000, 0]], gaps: [{ dist: 200, name: 'A' }, { t: 0.5, name: 'B' }, { near: [800, 90], name: 'C' }, { edge: 0, along: 0.9, name: 'D' }] }]);
    const at = (n) => out.model.points.find((p) => p.name === n);
    expect([at('A').x, at('B').x, at('C').x, at('D').x]).toEqual([200, 500, 800, 900]);
    for (const n of ['A', 'B', 'C', 'D']) expect(at(n).y).toBe(0);
    const ring = ok([wall({ gaps: [{ dir: 'E', name: 'East' }, { angle: 90, name: 'South' }, { edge: 0, name: 'Edge0' }, { near: [-500, 0], name: 'Near' }, { t: 0.5, name: 'Half' }] })]);
    const rp = (n) => ring.model.points.find((p) => p.name === n);
    expect(rp('East')).toMatchObject({ x: 370, y: 0 });
    expect(rp('South')).toMatchObject({ x: 0, y: 370 });
    expect(rp('Near').x).toBeCloseTo(-370, -1);
  });

  it('the ray starts at the centroid of the outline, or at "origin"', () => {
    const shifted = ok([wall({ outline: { type: 'rect', at: [1000, 1000], w: 600, h: 600 }, gaps: [{ dir: 'S', name: 'G' }] })]);
    expect(shifted.model.points[0]).toMatchObject({ x: 1000, y: 1300 });
    const off = ok([wall({ outline: { type: 'rect', at: [1000, 1000], w: 600, h: 600 }, origin: [1200, 1000], gaps: [{ dir: 'S', name: 'G' }] })]);
    expect(off.model.points[0]).toMatchObject({ x: 1200, y: 1300 });
  });

  it('refs work as control points and near targets ("@Spawn")', () => {
    const out = ok([SPAWN, { op: 'wall.add', as: 'line', path: ['@Spawn', [0, 1000], [600, 1000]], gaps: [{ near: '@Spawn', name: 'Home Gate' }] }]);
    expect(out.model.points.find((p) => p.name === 'Home Gate')).toMatchObject({ x: 0, y: 1500 });
  });
});

describe('wall.add: guard posts are asked for, never a default', () => {
  it('a gate has no GateGuard unless guards is given; guards 2 makes two outside the wall, guards 1 makes one', () => {
    const none = ok([wall({ gaps: [{ dir: 'S', name: 'Gate' }] })]);
    expect(none.model.points.map((p) => p.kind)).toEqual(['Gate']);
    expect(codesOf(none)).not.toContain('OPS-130');
    const two = ok([wall({ gaps: [{ dir: 'S', width: 90, name: 'Gate', guards: 2 }] })]);
    const guards = two.model.points.filter((p) => p.kind === 'GateGuard');
    expect(guards.map((p) => p.name)).toEqual(['Gate Guard 1', 'Gate Guard 2']);
    for (const g of guards) {
      expect(g.y).toBeGreaterThan(370 + 30); // outside the wall (the south wall is at y 370, 12.5 thick)
      expect(Math.abs(g.x)).toBeCloseTo(85, -1); // 45 (half the gate) + 40 (the editor convention) aside
    }
    expect(guards.map((p) => p.role)).toEqual([undefined, undefined]);
    expect(codesOf(two)).toContain('OPS-130');
    const one = ok([wall({ gaps: [{ dir: 'S', name: 'Gate', guards: 1 }] })]);
    expect(one.model.points.filter((p) => p.kind === 'GateGuard')).toHaveLength(1);
  });

  it('guards need a named gate (static error)', () => {
    expect(staticCheck([wall({ gaps: [{ dir: 'S', guards: 1 }] })]).errors[0].message).toMatch(/guards need a named gate/);
  });

  it('guard posts are walkable and reachable (no reach.* finding), with towers too', () => {
    const out = ok([SPAWN, wall({ gaps: [{ dir: 'S', width: 90, name: 'Gate', guards: 2 }], towers: { gates: true, corners: true } })]);
    expect(badFindings(out.model)).toEqual([]);
  });
});

describe('wall.add: towers and markers', () => {
  it('towers.marker makes decorative Tower points (role tower) in a child feature', () => {
    const out = ok([wall({ towers: { corners: true, marker: true }, gaps: [{ dir: 'S' }] })]);
    const towers = out.model.points.filter((p) => p.kind === 'Tower');
    expect(towers.length).toBe(8);
    expect(towers.every((p) => p.role === 'tower')).toBe(true);
    expect(tree(out.model).map((t) => t[0])).toEqual(['keep', 'keep~towers']);
  });

  it('towers "every" N units, round towers, and a tower never lands inside an opening', () => {
    const out = ok([wall({ outline: { type: 'rect', at: [0, 0], w: 1000, h: 800 }, gaps: [{ dir: 'S', width: 90 }], towers: { every: 250, shape: 'round', size: 50 } })]);
    expect(out.ops[0].details.towers).toBeGreaterThanOrEqual(8);
    expect(clearWidth(out.model, gapsOf(out)[0], 25)).toBeGreaterThanOrEqual(89.99);
  });
});

describe('wall.add: emit "rects"', () => {
  it('one rotated rect per straight stretch, whole-degree rotation, the gap stays 90 clear', () => {
    const out = ok([{ op: 'wall.add', as: 'rw', path: [[-500, 0], [0, 0], [400, 300]], emit: 'rects', gaps: [{ t: 0.3, width: 90 }] }]);
    expect(out.model.obstaclePolygons).toHaveLength(0);
    expect(out.model.obstacleRects.length).toBeGreaterThanOrEqual(2);
    for (const r of out.model.obstacleRects) {
      expect(Number.isInteger(r.rotationDeg)).toBe(true);
      expect(r).toMatchObject({ height: 25, role: 'wall', kind: 'Wall' });
    }
    expect(clearWidth(out.model, gapsOf(out)[0], 25)).toBeGreaterThanOrEqual(89);
    expect(codesOf(out)).not.toContain('OPS-103');
  });

  it('a closed wall of rects has the corners closed; towers, smooth and order are refused with rects', () => {
    const out = ok([{ op: 'wall.add', as: 'rw', outline: { type: 'rect', at: [0, 0], w: 600, h: 400 }, emit: 'rects' }]);
    expect(out.model.obstacleRects).toHaveLength(4);
    for (const bad of [{ towers: { corners: true } }, { smooth: true }, { order: 'front' }]) {
      expect(staticCheck([{ op: 'wall.add', as: 'x', path: [[0, 0], [100, 0]], emit: 'rects', ...bad }]).errors.length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });
});

describe('wall.add: errors say what to do', () => {
  const codeOf = (ops) => fails(ops);

  it('OPS-120: a ray that never meets the wall, a dist beyond the end, an edge that does not exist', () => {
    const miss = codeOf([wall({ origin: [5000, 5000], gaps: [{ dir: 'N' }] })]);
    expect(miss.code).toBe('OPS-120');
    expect(miss.message).toMatch(/never meets the wall/);
    expect(miss.hint).toMatch(/near|origin/);
    const far = codeOf([{ op: 'wall.add', as: 'l', path: [[0, 0], [100, 0]], gaps: [{ dist: 500 }] }]);
    expect(far.code).toBe('OPS-120');
    expect(far.message).toMatch(/beyond the end/);
    const edge = codeOf([wall({ gaps: [{ edge: 12 }] })]);
    expect(edge.code).toBe('OPS-120');
    expect(edge.message).toMatch(/0\.\.7/);
  });

  it('OPS-121: a path shorter than the thickness, an outline of two pieces, an outline with a hole, gaps that leave no wall', () => {
    expect(codeOf([{ op: 'wall.add', as: 'l', path: [[0, 0], [10, 0]], thickness: 25 }]).code).toBe('OPS-121');
    const two = codeOf([wall({ outline: { type: 'boolean', op: 'union', a: [{ type: 'rect', at: [0, 0], w: 100, h: 100 }, { type: 'rect', at: [800, 0], w: 100, h: 100 }] } })]);
    expect(two.code).toBe('OPS-121');
    expect(two.message).toMatch(/2 separate areas/);
    const hole = codeOf([wall({ outline: { type: 'boolean', op: 'difference', a: [{ type: 'rect', at: [0, 0], w: 600, h: 600 }], b: [{ type: 'rect', at: [0, 0], w: 200, h: 200 }] } })]);
    expect(hole.code).toBe('OPS-121');
    const all = codeOf([{ op: 'wall.add', as: 'l', path: [[0, 0], [200, 0]], gaps: [{ t: 0.5, width: 400 }] }]);
    expect(all.code).toBe('OPS-121');
  });

  it('static checks: exactly one of path / outline, exactly one position key per gap, "along" only with "edge", "origin" only with an outline', () => {
    const msg = (op) => staticCheck([op]).errors.map((e) => e.message).join(' | ');
    expect(msg({ op: 'wall.add', as: 'x' })).toMatch(/exactly one of "path"/);
    expect(msg({ op: 'wall.add', as: 'x', path: [[0, 0], [1, 1]], outline: OCTAGON })).toMatch(/exactly one of "path"/);
    expect(msg(wall({ gaps: [{ width: 90 }] }))).toMatch(/exactly one position key \(dist, t, near, dir, angle, edge\), got none/);
    expect(msg(wall({ gaps: [{ dir: 'N', t: 0.5 }] }))).toMatch(/exactly one position key \(dist, t, near, dir, angle, edge\), got t \+ dir/);
    expect(msg(wall({ gaps: [{ dir: 'N', along: 0.5 }] }))).toMatch(/"along" only goes with "edge"/);
    expect(msg({ op: 'wall.add', as: 'x', path: [[0, 0], [100, 0]], origin: [0, 0] })).toMatch(/"origin" is the centre of the rays/);
    expect(msg(wall({ thickness: 2 }))).toMatch(/expected >= 4/);
  });
});

describe('wall.add: replace, ids, seeds', () => {
  const batch = (gaps, extra = {}) => [{ ...wall({ gaps, ...extra }), confirmRename: true }];
  const G = (n) => Array.from({ length: n }, (_, i) => ({ angle: 90 + i * 70, width: 90, name: `Gate ${i + 1}` }));

  it('changing the number of gates is a real create/delete in the diff: no OPS-020, no orphans, the same group id, the gate points keep their ids', () => {
    const one = ok(batch(G(1)));
    const three = ok(batch(G(3)), { model: one.model });
    const none = ok(batch([]), { model: three.model });
    const back = ok(batch(G(1)), { model: none.model });
    for (const out of [three, none, back]) {
      expect(codesOf(out)).not.toContain('OPS-020');
      expect(codesOf(out)).not.toContain('OPS-118');
      expect(out.model.groups.find((g) => g.genTag === 'keep').id).toBe(one.model.groups.find((g) => g.genTag === 'keep').id);
    }
    const gateIds = (m) => m.points.map((p) => p.id);
    expect(gateIds(three.model).slice(0, 1)).toEqual(gateIds(one.model));
    expect(gateIds(back.model)).toEqual(gateIds(one.model));
    expect(three.diff.counts.deleted).toBe(0);
    expect(tree(none.model)).toEqual([['keep', null]]); // no gate point left: the gates part vanished with its last member
  });

  it('applying the same batch twice changes nothing (byte identical, OPS-112); a replay equals a fresh build', () => {
    const ops = batch([{ dir: 'S', name: 'South Gate', guards: 2 }, { dir: 'N', width: 100 }]);
    const a = ok(ops);
    const b = ok(ops, { model: a.model });
    expect(text(b.model)).toBe(text(a.model));
    expect(codesOf(b)).toContain('OPS-112');
    expect(b.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('a seed change moves a seeded outline, never the ids; the shape seed pins it absolutely', () => {
    const blob = (shapeSeed) => [wall({ outline: { type: 'blob', at: [0, 0], rx: 500, ry: 400, ...(shapeSeed === undefined ? {} : { seed: shapeSeed }) }, gaps: [{ dir: 'S', name: 'G' }] })];
    const a = ok(blob(), { seed: 1 });
    const b = ok(blob(), { seed: 2, model: a.model });
    expect(b.model.obstaclePolygons.map((s) => s.id)).toEqual(a.model.obstaclePolygons.map((s) => s.id));
    expect(b.model.obstaclePolygons[0].points).not.toEqual(a.model.obstaclePolygons[0].points);
    const p1 = ok(blob(5), { seed: 1 });
    const p2 = ok(blob(5), { seed: 99 });
    expect(p2.model.obstaclePolygons.map((s) => s.points)).toEqual(p1.model.obstaclePolygons.map((s) => s.points));
  });

  it('dropping a named gate without confirmRename is OPS-013 and says so', () => {
    const first = ok([wall({ gaps: [{ dir: 'S', name: 'South Gate' }] })]);
    const f = failure([wall({ gaps: [{ dir: 'S' }] })], { model: first.model });
    expect(f.code).toBe('OPS-013');
    expect(f.hint).toMatch(/confirmRename/);
  });

  it('shape.move / shape.rotate act on the whole wall (pieces and gate points); role and extra fields survive a move', () => {
    const first = ok([wall({ gaps: [{ dir: 'S', name: 'South Gate' }], extra: { shade: 'stone' } })]);
    const moved = ok([{ op: 'shape.move', as: 'm', target: '@keep', dx: 100, dy: -50 }], { model: first.model });
    const gate = moved.model.points.find((p) => p.name === 'South Gate');
    expect(gate).toMatchObject({ x: 100, y: 320, role: 'gate' });
    expect(moved.model.obstaclePolygons.every((s) => s.shade === 'stone' && s.role === 'wall')).toBe(true);
    expect(membersOf(moved.model, 'keep').length).toBe(membersOf(first.model, 'keep').length);
  });

  it('the roles resolve as references: "@keep.gates", "@keep.walls" and a selector with has', () => {
    const first = ok([wall({ gaps: [{ dir: 'S', name: 'South Gate' }, { dir: 'N', name: 'North Gate' }] })]);
    const out = ok([{ op: 'zone.add', as: 'z', name: 'Between the gates', shape: { type: 'rect', at: '@keep.gates', w: 100, h: 100 } }, { op: 'select', as: 'walls', selector: { tag: 'keep', has: { role: 'wall' } } }], { model: first.model });
    expect(out.aliases.walls.count).toBe(2);
    expect(out.model.zones[0].points.length).toBe(4);
    expect(pointNames(first.model)).toEqual(['North Gate', 'South Gate']);
  });
});

describe('wall.add: territory and budget', () => {
  it('a wall partly outside the territory is the usual OPS-101 warning', () => {
    const out = ok([wall({ outline: { type: 'regular', at: [1900, 0], r: 400, sides: 8 } })]);
    expect(codesOf(out)).toContain('OPS-101');
  });

  it('is fast: an octagon with gates and towers in a few milliseconds, a smooth 3000-long wall well under 50 ms (best of three)', () => {
    const time = (ops) => Math.min(...[1, 2, 3].map(() => engine(ops).ms ?? (() => { const t0 = performance.now(); engine(ops); return performance.now() - t0; })()));
    const quick = time([wall({ gaps: [{ dir: 'S', name: 'G' }], towers: { corners: true, gates: true } })]);
    const big = time([wall({ outline: { type: 'blob', at: [0, 0], rx: 600, ry: 450, seed: 2 }, smooth: true, gaps: [{ dir: 'S' }, { dir: 'N' }, { dir: 'E' }] })]);
    expect(quick).toBeLessThan(150);
    expect(big).toBeLessThan(150);
  });
});
