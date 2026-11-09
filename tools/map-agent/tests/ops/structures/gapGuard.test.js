// The gap guard (registered with registerOpGuard): after every op that makes or moves obstacles it reports, locally, the gaps the new obstacles leave to their
// neighbours: sealed in the navmesh (OPS-131, warn) or narrower than the minimum corridor (OPS-132, info).

import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { emptyModel } from '../helpers.js';
import { opGuardNames } from '../../../lib/ops/opGuards.js';
import { newGaps, guardGaps } from '../../../lib/ops/build/gapGuard.js';
import { touchedEntries } from '../../../lib/ops/util.js';
import { makeCtx } from '../helpers.js';
import { ok, codesOf } from './helpers.js';

const BLOCK = { op: 'rect.add', as: 'cliff', name: 'Cliff', cx: 0, cy: 0, w: 400, h: 100 };
/** A wall `gap` units above the cliff (the cliff's top edge is at y = -50). */
const wallAbove = (gap, extra = {}) => ({ op: 'rect.add', as: 'wall', name: 'Fresh wall', cx: 0, cy: -50 - gap - 15, w: 400, h: 30, ...extra });
const find = (out, code) => out.diagnostics.find((d) => d.code === code);

describe('the gap guard', () => {
  it('is registered next to the core guards', () => {
    expect(opGuardNames()).toContain('structures-gaps');
  });

  it('a new obstacle that leaves a gap of 12 or 19 units is a sealed gap (OPS-131, warn) with the position and the neighbours', () => {
    for (const gap of [12, 19]) {
      const out = ok([BLOCK, wallAbove(gap)]);
      const d = find(out, 'OPS-131');
      expect(d, `gap ${gap}`).toBeDefined();
      expect(d.level).toBe('warn');
      expect(d.message).toMatch(new RegExp(`a gap of about ${gap}(\\.\\d)? units near -?\\d+,-?\\d+ between`));
      expect(d.message).toMatch(/Cliff/);
      expect(d.message).toMatch(/Fresh wall/);
      expect(d.hint).toMatch(/obst\.sealed_gap/);
      expect(d.where).toMatchObject({ kind: 'op', index: 1, name: 'rect.add' });
      expect(Number.isFinite(d.where.x) && Number.isFinite(d.where.y)).toBe(true);
    }
  });

  it('a gap between 21 and 74 is passable but narrow: OPS-132 (info), not a sealed gap', () => {
    for (const gap of [25, 40, 60, 73]) {
      const out = ok([BLOCK, wallAbove(gap)]);
      expect(find(out, 'OPS-131'), `gap ${gap}`).toBeUndefined();
      const d = find(out, 'OPS-132');
      expect(d, `gap ${gap}`).toBeDefined();
      expect(d.level).toBe('info');
      expect(d.hint).toMatch(/reach\.narrow_passage/);
    }
  });

  it('75 and more is quiet', () => {
    for (const gap of [75, 76, 90, 150]) {
      const out = ok([BLOCK, wallAbove(gap)]);
      expect(codesOf(out), `gap ${gap}`).not.toContain('OPS-131');
      expect(codesOf(out), `gap ${gap}`).not.toContain('OPS-132');
    }
  });

  it('touching or overlapping obstacles are one obstacle: no gap', () => {
    expect(codesOf(ok([BLOCK, wallAbove(0)]))).not.toContain('OPS-131');
    expect(codesOf(ok([BLOCK, wallAbove(-10)]))).not.toContain('OPS-131');
  });

  it('only the gaps the op created are reported: a clumsy pair that was already there is not blamed on a later op nearby', () => {
    const base = ok([BLOCK, wallAbove(12)]);
    const later = ok([{ op: 'rect.add', as: 'far', name: 'Far rock', cx: 300, cy: 400, w: 60, h: 60 }, { op: 'rect.add', as: 'close', name: 'Close rock', cx: 0, cy: 200, w: 60, h: 60 }], { model: base.model });
    expect(codesOf(later)).not.toContain('OPS-131');
  });

  it('shape.move that closes a gap is caught too; a move that does not change a gap stays quiet', () => {
    const base = ok([BLOCK, wallAbove(150)]);
    const moved = ok([{ op: 'shape.move', as: 'm', target: '@wall', dx: 0, dy: 138 }], { model: base.model });
    expect(find(moved, 'OPS-131')).toBeDefined();
    expect(codesOf(ok([{ op: 'shape.move', as: 'm', target: '@wall', dx: 30, dy: 0 }], { model: base.model }))).not.toContain('OPS-131');
  });

  it('a grid counts by its wall cells: a house door of 75 and the ruin breaches are quiet, a house 20 units from a wall is not', () => {
    const house = { op: 'building.add', as: 'h', name: 'House', at: [0, 0], face: 'S' };
    expect(codesOf(ok([house]))).not.toContain('OPS-131');
    expect(codesOf(ok([{ ...house, ruin: { breaches: 2 }, floor: false }]))).not.toContain('OPS-131');
    // the house spans y -87.5 .. 87.5, x -87.5 .. 87.5: a wall whose face is 12 units from its east side
    const near = ok([house, { op: 'rect.add', as: 'w', name: 'Neighbour', cx: 87.5 + 12 + 15, cy: 0, w: 30, h: 300 }]);
    expect(find(near, 'OPS-131')).toBeDefined();
  });

  it('invisible obstacles count (they block): a barrier 15 units from a wall is a sealed gap', () => {
    const out = ok([BLOCK, wallAbove(15, { invisible: true })]);
    expect(find(out, 'OPS-131')).toBeDefined();
  });

  it('a wall.add whose end leaves a 15 unit slit to an existing obstacle is caught on the spot', () => {
    const out = ok([BLOCK, { op: 'wall.add', as: 'w', path: [[-600, -100], [600, -100]], thickness: 25 }]); // the wall face is at y -87.5, the cliff top at -50: 37.5 gap
    expect(find(out, 'OPS-132')).toBeDefined();
    const sealed = ok([BLOCK, { op: 'wall.add', as: 'w', path: [[-600, -77], [600, -77]], thickness: 25 }]); // face at -64.5: 14.5 gap
    expect(find(sealed, 'OPS-131')).toBeDefined();
  });

  it('an op does not see the features a LATER op of the batch re-creates (visibility): a replay that changes only the first op stays quiet about them', () => {
    const ops = (w) => [{ op: 'rect.add', as: 'wall', name: 'Fresh wall', cx: 0, cy: -77, w, h: 30 }, BLOCK];
    const first = ok(ops(400));
    expect(codesOf(first)).toContain('OPS-131'); // the cliff is created above 12 units from the wall: the cliff op sees the wall and warns
    const again = ok(ops(401), { model: first.model });
    expect(codesOf(again)).not.toContain('OPS-131'); // the wall op does not see the cliff that op 1 re-creates
    expect(first.ok && again.ok).toBe(true);
  });

  it('a bulk op (more than 150 obstacle shapes at once) is left to validate: no scan, no warning, no time spent', () => {
    const ops = [{ op: 'rect.add', as: 'seed', name: 'Seed', cx: 0, cy: 0, w: 20, h: 20 }, { op: 'shape.array', as: 'row', target: '@seed', count: 200, step: { dx: 30, dy: 0 } }];
    const out = ok(ops);
    expect(codesOf(out)).not.toContain('OPS-131');
    expect(codesOf(out)).not.toContain('OPS-132');
  });

  it('an op def may declare gapSafe (true, or a function of its params): the guard is then skipped; everything else stays guarded', () => {
    const out = ok([BLOCK, wallAbove(25)]);
    const wall = out.model.obstacleRects.find((r) => r.name === 'Fresh wall');
    const diff = { created: [{ kind: 'rect', id: wall.id, name: 'Fresh wall' }], changed: [], deleted: [], groups: { created: 0, changed: 0, deleted: 0 } };
    const run = (info) => {
      const ctx = makeCtx(out.model);
      guardGaps(ctx, { diff, ...info });
      return [...ctx.diagnostics, ...ctx.late.map((l) => l.d)].map((d) => d.code); // the guard defers its findings to the end of the batch (warnLater)
    };
    expect(run({})).toEqual(['OPS-132']); // no def at all: guarded
    expect(run({ def: {}, op: { params: {} } })).toEqual(['OPS-132']);
    expect(run({ def: { gapSafe: false }, op: { params: {} } })).toEqual(['OPS-132']);
    expect(run({ def: { gapSafe: true }, op: { params: {} } })).toEqual([]);
    const byParams = { gapSafe: (p, ctx) => p.gap === undefined || p.gap >= ctx.minCorridor };
    expect(run({ def: byParams, op: { params: {} } })).toEqual([]); // the default gap keeps clear by construction
    expect(run({ def: byParams, op: { params: { gap: 90 } } })).toEqual([]);
    expect(run({ def: byParams, op: { params: { gap: 20 } } })).toEqual(['OPS-132']); // an explicit small gap: the guard says where
  });

  it('scatter declares it with its default gap and the guard still watches an explicit small gap (end to end)', () => {
    const rock = { kind: 'polygon', obstacleKind: 'Rock', shape: { type: 'blob', rx: [30, 40], ryK: [0.8, 0.9], rot: 'any', roughness: 0.2 }, color: '#6a6054' };
    const scatter = (extra) => ({ op: 'scatter', as: 'rocks', count: 40, template: rock, ...extra });
    const field = { area: { type: 'ellipse', cx: 0, cy: -130, rx: 260, ry: 90 } }; // right above the cliff (its top edge is at y = -50)
    const careful = ok([BLOCK, scatter(field)]);
    expect(codesOf(careful)).not.toContain('OPS-131');
    expect(codesOf(careful)).not.toContain('OPS-132');
    const crowded = ok([BLOCK, scatter({ ...field, gap: 12 })]);
    expect(codesOf(crowded)).toContain('OPS-161'); // the scatter itself warned about the low gap ...
    expect(codesOf(crowded).filter((c) => c === 'OPS-131' || c === 'OPS-132').length).toBeGreaterThan(0); // ... and the guard found the gaps it left to the cliff
  });

  describe('judged on the FINAL model of the batch (H4 F7): a finding about shapes the batch deletes or moves away is not reported', () => {
    const stone = { op: 'rect.add', as: 'stone', name: 'Waystone', cx: 0, cy: 0, w: 40, h: 40 };
    const row = { op: 'shape.array', as: 'row', target: '@stone', count: 1, step: { dx: 0, dy: 70 }, nameTemplate: 'Waystone {n}' }; // the copy lies 30 units from the template
    const gaps = (out) => out.diagnostics.filter((d) => d.code === 'OPS-131' || d.code === 'OPS-132');

    it('a template that is deleted two ops later (README example 3: rect.add, shape.array, shape.delete) leaves no gap warning behind', () => {
      const kept = ok([stone, row]);
      expect(gaps(kept).map((d) => d.code)).toEqual(['OPS-132']); // while the template exists the gap is real
      expect(gaps(kept)[0].message).toMatch(/Waystone/);
      const deleted = ok([stone, row, { op: 'shape.delete', target: '@stone' }]);
      expect(gaps(deleted)).toEqual([]);
      expect(deleted.ops[1].warning).toBeUndefined();
    });

    it('the other side of the gap deleted later, or the new shape moved away later: nothing is reported either', () => {
      expect(gaps(ok([BLOCK, wallAbove(25)])).map((d) => d.code)).toEqual(['OPS-132']);
      expect(gaps(ok([BLOCK, wallAbove(25), { op: 'shape.delete', target: '@cliff' }]))).toEqual([]);
      expect(gaps(ok([BLOCK, wallAbove(25), { op: 'shape.move', target: '@wall', dx: 0, dy: -600 }]))).toEqual([]);
    });

    it('a gap that survives the batch is reported once, at the op that made it, and ops[i].warning says so', () => {
      const out = ok([BLOCK, wallAbove(12), { op: 'rect.add', as: 'far', cx: 1500, cy: 1500, w: 40, h: 40 }]);
      const d = gaps(out);
      expect(d.map((x) => x.code)).toEqual(['OPS-131']);
      expect(d[0].where).toMatchObject({ kind: 'op', index: 1, name: 'rect.add' });
      expect(out.diagnostics.indexOf(d[0])).toBeLessThan(out.diagnostics.length); // it sits among the diagnostics of op 1
      expect(out.ops[1].warning).toBe('OPS-131');
      expect(out.ops[0].warning).toBeUndefined();
    });

    it('a gap that a LATER op closes up or widens is judged on the final geometry (moved to 40 units: narrow, not sealed)', () => {
      const out = ok([BLOCK, wallAbove(12), { op: 'shape.move', target: '@wall', dx: 0, dy: -30 }]);
      expect(gaps(out).map((x) => x.code)).toEqual(['OPS-132']);
    });

    it('replay: the same batch again changes nothing and so reports no gap again (an unchanged shape is not new)', () => {
      const ops = [stone, row, { op: 'shape.delete', target: '@stone' }, BLOCK, wallAbove(12)];
      const first = ok(ops);
      expect(gaps(first).map((d) => d.code)).toEqual(['OPS-131']);
      const again = ok(ops, { model: first.model });
      expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
      expect(gaps(again)).toEqual([]);
    });
  });

  it('H4 B5: a gap names the obstacles that form IT (nearest first, one per side), not the first shapes of the merged chain they belong to', () => {
    // far1..far4 come first in the array and are chained to the cliff by a long spine: one merged polygon over 4000 units
    const far = [-1800, -1200, 1200, 1800].map((x, i) => ({ op: 'rect.add', as: `far-${i}`, name: `Far ${i}`, cx: x, cy: 40, w: 80, h: 80 }));
    const spine = { op: 'rect.add', as: 'spine', name: 'Spine', cx: 0, cy: 40, w: 4000, h: 40 };
    const out = ok([...far, spine, BLOCK, wallAbove(19)]);
    const d = out.diagnostics.find((x) => x.code === 'OPS-131');
    expect(d, JSON.stringify(out.diagnostics.map((x) => x.message))).toBeDefined();
    expect(d.message).toMatch(/Fresh wall/);
    expect(d.message).toMatch(/Cliff/);
    expect(d.message).not.toMatch(/Far \d/);
  });

  it('touchedEntries: the new shapes and those whose geometry changed, not a recolour', () => {
    const diff = {
      created: [{ kind: 'rect', id: 'a' }],
      changed: [{ kind: 'rect', id: 'b', fields: ['centerX'] }, { kind: 'rect', id: 'c', fields: ['color'] }, { kind: 'polygon', id: 'd', fields: ['name', 'points'] }, { kind: 'road', id: 'e', fields: ['road'] }],
      deleted: [{ kind: 'rect', id: 'f' }],
    };
    expect(touchedEntries(diff).map((e) => e.id)).toEqual(['a', 'b', 'd', 'e']);
  });

  it('is fast against hundreds of obstacles (best of three, a few milliseconds each; the budget is 30)', () => {
    const model = emptyModel();
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 600; i++) {
      const x = -1900 + rnd() * 3800;
      const y = -1900 + rnd() * 3800;
      if (Math.hypot(x, y) < 400) continue;
      model.addRect({ centerX: Math.round(x), centerY: Math.round(y), width: 40 + Math.round(rnd() * 60), height: 40 + Math.round(rnd() * 60) });
    }
    const base = ok([BLOCK], { model });
    const withWall = ok([wallAbove(30)], { model: base.model });
    const wall = withWall.model.obstacleRects.find((s) => s.name === 'Fresh wall');
    const ctx = makeCtx(withWall.model);
    const times = [1, 2, 3].map(() => {
      const t0 = performance.now();
      const gaps = newGaps(ctx, new Set([wall.id]));
      expect(gaps.length).toBeGreaterThan(0);
      return performance.now() - t0;
    });
    expect(Math.min(...times)).toBeLessThan(30);
  });
});

describe('the gap guard sees solid decor (the footprints validate also judges)', () => {
  // the fixture registry: haystack = 64 x 32 ellipse (solid), hay_bales = 58 x 42 rect (solid), bush = walk-through
  const decorAt = (type, y, extra = {}) => ({ op: 'decor.add', as: `d-${type}-${y}`, type, at: [0, y], ...extra });
  const wallsAround = (gap) => [
    { op: 'rect.add', as: 'top', name: 'Upper wall', cx: 0, cy: -gap / 2 - 15, w: 400, h: 30 },
    { op: 'rect.add', as: 'bottom', name: 'Lower wall', cx: 0, cy: gap / 2 + 15, w: 400, h: 30 },
  ];

  it('a wall built next to a solid haystack leaves a sealed gap, named after the prop (OPS-131)', () => {
    // the haystack spans y -16 .. 16 around its foot point: a wall whose face is 12 units above it
    const out = ok([decorAt('haystack', 0), { op: 'rect.add', as: 'wall', name: 'Fresh wall', cx: 0, cy: -16 - 12 - 15, w: 400, h: 30 }]);
    const d = find(out, 'OPS-131');
    expect(d).toBeDefined();
    expect(d.level).toBe('warn');
    expect(d.message).toMatch(/haystack/);
    expect(d.message).toMatch(/Fresh wall/);
    expect(d.where).toMatchObject({ kind: 'op', index: 1, name: 'rect.add' });
  });

  it('a solid prop put into a gap that is too narrow for it seals the gap (OPS-131); a wider gap is only a narrow passage (OPS-132)', () => {
    // two walls 80 apart; hay_bales are 42 high, so 19 units are left on each side
    const tight = ok([...wallsAround(80), decorAt('hay_bales', 0)]);
    expect(find(tight, 'OPS-131')).toBeDefined();
    expect(find(tight, 'OPS-131').message).toMatch(/hay_bales/);
    // walls 140 apart: 49 units on each side, passable but under the minimum corridor
    const roomy = ok([...wallsAround(140), decorAt('hay_bales', 0)]);
    expect(find(roomy, 'OPS-131')).toBeUndefined();
    expect(find(roomy, 'OPS-132')).toBeDefined();
    // and a gap of 200 leaves 79 on each side: quiet
    expect(codesOf(ok([...wallsAround(200), decorAt('hay_bales', 0)]))).not.toContain('OPS-132');
  });

  it('a walk-through prop leaves no gap, whether by its type (a bush) or by an override', () => {
    expect(codesOf(ok([...wallsAround(80), decorAt('bush', 0)]))).not.toContain('OPS-131');
    expect(codesOf(ok([...wallsAround(80), decorAt('hay_bales', 0, { passable: true })]))).not.toContain('OPS-131');
    // and the other way round: a bush made solid by an override is judged like a solid prop (its 16 x 8 footprint leaves about 31 units on each side: a narrow passage)
    const solidBush = ok([...wallsAround(80), decorAt('bush', 0, { passable: false })]);
    expect(codesOf(solidBush)).toContain('OPS-132');
    expect(codesOf(solidBush)).not.toContain('OPS-131');
  });

  it('moving a solid prop into a gap is caught like moving a wall', () => {
    const base = ok([...wallsAround(80), decorAt('hay_bales', 500)]);
    expect(codesOf(base)).not.toContain('OPS-131');
    const moved = ok([{ op: 'shape.move', as: 'm', target: { kind: 'decor' }, dx: 0, dy: -500 }], { model: base.model });
    expect(find(moved, 'OPS-131')).toBeDefined();
  });

  it('the second look drops a finding the batch removes again (the prop is deleted two ops later)', () => {
    const out = ok([...wallsAround(80), decorAt('hay_bales', 0), { op: 'shape.delete', target: { kind: 'decor' } }]);
    expect(codesOf(out)).not.toContain('OPS-131');
  });

  it('without a readable registry the guard judges the obstacles alone and never fails the op', () => {
    const base = ok([decorAt('haystack', 0)]);
    const out = ok([{ op: 'rect.add', as: 'wall', name: 'Fresh wall', cx: 0, cy: -16 - 12 - 15, w: 400, h: 30 }], { model: base.model, decorRegistry: path.join(os.tmpdir(), 'no-such-decor-registry.json') });
    expect(codesOf(out)).not.toContain('OPS-131');
  });
});
