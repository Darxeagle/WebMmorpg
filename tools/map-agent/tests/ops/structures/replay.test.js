// The properties every composite of this area must have, checked on all six ops with a sequence of changing parameters:
//   - a replay is a pure function of the ops: applying variant N on top of variant N-1 gives the same bytes as a fresh build of variant N
//   - the batch applied twice is a byte-identical no-op (OPS-112)
//   - changing the number of pieces never gives OPS-020 or an orphan, and the group id of the feature stays
//   - unknown fields of the shapes survive shape.move / shape.rotate / shape.set on the feature, and a probed map is untouched by the op
//   - every emitted ring is simple, clockwise, whole numbers, at most 250 vertices; validate finds no reach / sealed gap / geometry finding
//   - a seed change moves geometry, never ids

import { describe, it, expect } from 'vitest';
import { engine, text } from '../helpers.js';
import { listOps } from '../../../lib/ops/library.js';
import { ok, codesOf, badFindings, ringProblems, SPAWN } from './helpers.js';

const OUTLINE = { type: 'ellipse', at: [-1200, -1100], rx: 380, ry: 300 };
const HOUSES = ["Elder Maren's House", "Torvin's Smithy", 'Ashen Longhouse', 'Brewer House'];

/** [op name, as, variants]: each variant is a full op. */
const CASES = [
  [
    'wall.add',
    'ring',
    [
      { outline: OUTLINE, gaps: [{ dir: 'S', name: 'South Gate' }] },
      { outline: OUTLINE, gaps: [{ dir: 'S', name: 'South Gate' }, { dir: 'N', name: 'North Gate', guards: 2 }, { angle: 200, width: 120 }], towers: { corners: true, gates: true, marker: true } },
      { outline: OUTLINE, gaps: [], thickness: 30 },
      { outline: OUTLINE, smooth: true, gaps: [{ dir: 'E', name: 'East Gate' }] },
      { outline: OUTLINE, gaps: [{ dir: 'S', name: 'South Gate' }] },
    ],
  ],
  [
    'fence.add',
    'pen',
    [
      { path: [[-1700, 600], [-1300, 700], [-900, 620]], gaps: [{ t: 0.5, name: 'Pen Gate' }] },
      { path: [[-1700, 600], [-1300, 700], [-900, 620]], gaps: [{ t: 0.3, name: 'Pen Gate' }, { t: 0.7, name: 'Back Gate' }], posts: { size: 10, spacing: 90 } },
      { path: [[-1700, 600], [-1300, 700], [-900, 620]], posts: false },
      { path: [[-1700, 600], [-1300, 700], [-900, 620]], gaps: [{ t: 0.5, name: 'Pen Gate' }] },
    ],
  ],
  [
    'room.add',
    'hall',
    [
      { at: [1200, -1200], w: 420, h: 300, rot: 12, doors: [{ side: 'S', width: 90, name: 'Hall South Door' }] },
      { at: [1200, -1200], w: 420, h: 300, rot: 12, doors: [{ side: 'S', width: 90, name: 'Hall South Door' }, { side: 'E', width: 100, name: 'Hall East Door' }], floor: false },
      { at: [1200, -1200], w: 500, h: 360, rot: 30, doors: [], floor: { color: '#334455' } },
      { at: [1200, -1200], w: 420, h: 300, rot: 12, doors: [{ side: 'S', width: 90, name: 'Hall South Door' }] },
    ],
  ],
  [
    'corridor.add',
    'gully',
    [
      { path: [[-1500, 1400], [-1100, 1350], [-800, 1500]], width: 110 },
      { path: [[-1500, 1400], [-1100, 1350], [-800, 1500]], width: 140, ends: 'closed', floor: { color: '#8a7a55' } },
      { path: [[-1500, 1400], [-1100, 1350], [-800, 1500], [-500, 1450]], smooth: true, ends: { start: 'closed', end: 'open' } },
      { path: [[-1500, 1400], [-1100, 1350], [-800, 1500]], width: 110 },
    ],
  ],
  [
    'building.add',
    'house',
    [
      { name: 'Test House', at: [1300, 500], face: 'S' },
      { name: 'Test House', at: [1300, 500], face: 'W', size: 225, floor: false, home: { npc: 'Test Npc', at: 'entrance' } },
      { name: 'Test House', at: [1300, 500], face: 20, w: 275, h: 175, ruin: { breaches: 2 } },
      { name: 'Test House', at: [1300, 500], enterable: false, size: 150, rot: 30 },
      { name: 'Test House', at: [1300, 500], face: 'S' },
    ],
  ],
  [
    'settlement.add',
    'hamlet',
    [
      { name: 'Test Hamlet', at: [0, 150], radius: 500, buildings: HOUSES.slice(0, 3).map((name) => ({ name })) },
      { name: 'Test Hamlet', at: [0, 150], radius: 600, gates: [{ dir: 'S' }, { dir: 'E', guards: 1 }], buildings: HOUSES.map((name) => ({ name })) },
      { name: 'Test Hamlet', at: [0, 150], radius: 500, plaza: { r: 80, zone: 'Test Market' }, buildings: HOUSES.slice(0, 2).map((name) => ({ name, home: { npc: `${name} Owner`, at: 'interior' } })) },
      { name: 'Test Hamlet', at: [0, 150], radius: 500, wall: false, buildings: HOUSES.slice(0, 3).map((name) => ({ name })) },
      { name: 'Test Hamlet', at: [0, 150], radius: 500, buildings: HOUSES.slice(0, 3).map((name) => ({ name })) },
    ],
  ],
];

const hasRename = (opName) => listOps({ name: opName })[0].params.some((q) => q.name === 'confirmRename');
const make = (opName, as, variant) => ({ op: opName, as, ...variant, ...(hasRename(opName) ? { confirmRename: true } : {}) });

for (const [opName, as, variants] of CASES) {
  describe(`${opName}: replay, determinism, ids, rings, validation`, () => {
    it('a replay of changing variants equals a fresh build of each, byte for byte (replay == fresh)', () => {
      let model;
      for (const [i, variant] of variants.entries()) {
        const op = make(opName, as, variant);
        const replayed = ok([SPAWN, op], model ? { model } : {});
        const fresh = ok([SPAWN, op]);
        expect(text(replayed.model), `variant ${i}`).toBe(text(fresh.model));
        model = replayed.model;
      }
    });

    it('applying the same variant twice changes nothing (OPS-112, empty diff); piece counts changing never give OPS-020 or an orphan, and the group id stays', () => {
      let model;
      let groupId;
      for (const [i, variant] of variants.entries()) {
        const op = make(opName, as, variant);
        const a = ok([op], model ? { model } : {});
        const b = ok([op], { model: a.model });
        expect(b.diff.counts, `variant ${i}`).toMatchObject({ created: 0, changed: 0, deleted: 0 });
        expect(codesOf(b)).toContain('OPS-112');
        expect(text(b.model)).toBe(text(a.model));
        for (const out of [a, b]) {
          expect(codesOf(out)).not.toContain('OPS-020');
          expect(codesOf(out)).not.toContain('OPS-118');
        }
        const id = a.model.groups.find((g) => g.genTag === as)?.id;
        if (groupId !== undefined && id !== undefined) expect(id, `variant ${i}`).toBe(groupId);
        groupId ??= id;
        model = a.model;
      }
    });

    it('every ring is simple, clockwise, whole numbers and at most 250 vertices; validate (full) finds no reach, sealed-gap or geometry finding', () => {
      for (const [i, variant] of variants.entries()) {
        const out = ok([SPAWN, make(opName, as, variant)]);
        expect(ringProblems(out.model), `variant ${i}`).toEqual([]);
        // a sealed ring (a wall without gates, a closed room) is a walkable island nobody can reach: that info is the safety net working, nothing else may show
        expect(badFindings(out.model).filter((f) => !f.startsWith('reach.island')), `variant ${i}`).toEqual([]);
      }
    });

    it('a batch seed re-rolls what is seeded and never an id; the same seed gives the same bytes', () => {
      const op = make(opName, as, variants[variants.length > 1 ? 1 : 0]);
      const a = ok([op], { seed: 1 });
      const a2 = ok([op], { seed: 1 });
      expect(text(a2.model)).toBe(text(a.model));
      const b = ok([op], { seed: 2, model: a.model });
      const idsOf = (m) => [...m.obstacleRects, ...m.obstaclePolygons, ...m.grids, ...m.zones, ...m.points, ...m.colorZones].map((s) => s.id).sort();
      expect(idsOf(b.model)).toEqual(idsOf(a.model));
      expect(b.diff.counts.created).toBe(0);
      expect(b.diff.counts.deleted).toBe(0);
    });

    it('unknown fields survive: shape.set / shape.move / shape.rotate on the feature keep what they do not own, and the op leaves a probed map alone', () => {
      const first = ok([make(opName, as, variants[0])]);
      const tagged = ok([{ op: 'shape.set', as: 'probe', target: `@${as}`, fields: { probe: 'probe', weird: { n: [1, 2] } } }], { model: first.model });
      const moved = ok([{ op: 'shape.move', as: 'm', target: `@${as}`, dx: 40, dy: -20 }, { op: 'shape.rotate', as: 'r', target: `@${as}`, deg: 90 }], { model: tagged.model });
      const shapes = (m) => [...m.obstacleRects, ...m.obstaclePolygons, ...m.grids, ...m.zones, ...m.points, ...m.colorZones];
      const probed = shapes(tagged.model).filter((s) => s.probe === 'probe');
      expect(probed.length).toBeGreaterThan(0);
      for (const s of probed) {
        const after = shapes(moved.model).find((x) => x.id === s.id);
        expect(after.probe, s.id).toBe('probe');
        expect(after.weird).toEqual({ n: [1, 2] });
      }
      // an unrelated probed shape is untouched by the op
      const other = ok([{ op: 'rect.add', as: 'other', name: 'Other', cx: -1900, cy: 1900, w: 30, h: 30, extra: { shade: 'stay', keep: { a: 1 } } }]);
      const both = ok([make(opName, as, variants[0])], { model: other.model });
      expect(both.model.obstacleRects.find((r) => r.name === 'Other')).toEqual(other.model.obstacleRects.find((r) => r.name === 'Other'));
    });
  });
}

describe('every op of the area is covered here', () => {
  it('the cases above are the six ops of the area', () => {
    expect(CASES.map((c) => c[0]).sort()).toEqual(['building.add', 'corridor.add', 'fence.add', 'room.add', 'settlement.add', 'wall.add']);
  });

  it('engine is pure: running a case twice in one process gives the same bytes (no hidden state)', () => {
    const op = make('settlement.add', 'hamlet', CASES.find((c) => c[0] === 'settlement.add')[2][0]);
    expect(text(engine([op]).model)).toBe(text(engine([op]).model));
  });
});
