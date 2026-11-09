// Id integrity (pilot bug B1 / friction P-F1): a group id and a shape id must never be the same value, and a batch that
// would break the invariant fails as a whole instead of returning ok:true with a corrupt map.

import { describe, it, expect } from 'vitest';
import { defineOps } from '../../lib/ops/registry.js';
import { duplicateIds, featureGroupId, collectIds } from '../../lib/doc/ids.js';
import { idBaseline, idViolations } from '../../lib/ops/integrity.js';
import { engine, failure, setup, emptyModel, reload, text, richModel, firstError } from './helpers.js';

const RECT = { type: 'rect', cx: 0, cy: 0, w: 300, h: 100 };
const cutInto = (n) => ({ type: 'boolean', op: 'difference', a: [RECT], b: Array.from({ length: n - 1 }, (_, i) => ({ type: 'rect', cx: -120 + i * 80, cy: 0, w: 20, h: 300 })) });
const wall = (shape) => ({ op: 'polygon.add', as: 'w', name: 'Wall', shape });

// test-only ops that break the invariant on purpose
defineOps([
  {
    name: 'test.collide',
    kind: 'edit',
    summary: 'test only: gives a point the id of a rect',
    params: {},
    example: { op: 'test.collide' },
    run(ctx) {
      ctx.model.points[0].id = ctx.model.obstacleRects[0].id;
    },
  },
  {
    name: 'test.groupclash',
    kind: 'edit',
    summary: 'test only: gives a feature group the id of one of its shapes',
    params: {},
    example: { op: 'test.groupclash' },
    run(ctx) {
      ctx.model.groups[0].id = ctx.model.obstacleRects[0].id;
    },
  },
]);

describe('B1: a feature that changes its number of pieces keeps unique ids', () => {
  it('the pilot repro: 1 piece, then 2 pieces under the same tag', () => {
    const first = engine([wall(RECT)]);
    expect(first.model.obstaclePolygons).toHaveLength(1);
    const second = engine([wall(cutInto(2))], { model: first.model });
    expect(second.ok, JSON.stringify(second.diagnostics)).toBe(true);
    expect(second.model.obstaclePolygons).toHaveLength(2);
    expect(duplicateIds(second.model).size).toBe(0);
    const group = second.model.groups[0];
    expect(second.model.obstaclePolygons.map((p) => p.id)).not.toContain(group.id);
    expect(group.memberIds).toHaveLength(2);
    expect(second.model.obstaclePolygons.every((p) => p.groupId === group.id)).toBe(true);
    expect(group.id).toBe(first.model.groups[0].id); // the group keeps its identity across the re-apply
  });

  it('every size from 1 to 6 pieces and back: no duplicate id, the group id is stable, the replay is a no-op', () => {
    let model = engine([wall(RECT)]).model;
    const groupId = model.groups[0].id;
    for (const n of [2, 3, 4, 5, 6, 3, 1, 2, 6]) {
      const out = engine([wall(cutInto(n))], { model });
      expect(out.ok, `n=${n}`).toBe(true);
      expect(duplicateIds(out.model).size, `n=${n}`).toBe(0);
      expect(out.model.groups[0].id, `n=${n}`).toBe(groupId);
      expect(out.model.obstaclePolygons.length, `n=${n}`).toBeGreaterThanOrEqual(1);
      const again = engine([wall(cutInto(n))], { model: out.model });
      expect(text(again.model), `replay n=${n}`).toBe(text(out.model));
      model = out.model;
    }
  });

  it('group ids come from their own namespace: a new feature gets featureGroupId(tag), never an id of the shape stream', () => {
    const out = engine([wall(cutInto(3)), { op: 'rect.add', as: 'crate', cx: 500, cy: 500, w: 40, h: 40 }]);
    const taken = new Set();
    expect(out.model.groups.map((g) => g.id)).toEqual([featureGroupId('w', taken), featureGroupId('crate', taken)]);
    expect(featureGroupId('w', new Set())).toBe(featureGroupId('w', new Set())); // content addressed
    expect(featureGroupId('w', new Set())).not.toBe(featureGroupId('crate', new Set()));
    const clash = featureGroupId('w', new Set());
    expect(featureGroupId('w', new Set([clash]))).not.toBe(clash); // never an id that exists
  });

  it('a map written before the fix (group id == the id of one of its shapes) is repaired by re-applying the feature', () => {
    const fresh = engine([wall(cutInto(2))]).model;
    const broken = reload(fresh);
    broken.groups[0].id = broken.obstaclePolygons[1].id; // what the old id derivation produced
    for (const p of broken.obstaclePolygons) p.groupId = broken.groups[0].id;
    expect(duplicateIds(broken).size).toBe(1);
    const fixed = engine([wall(cutInto(2))], { model: broken });
    expect(fixed.ok, JSON.stringify(fixed.diagnostics)).toBe(true);
    expect(duplicateIds(fixed.model).size).toBe(0);
    expect(fixed.model.groups[0].memberIds).toHaveLength(2);
    // a group id held by a shape OUTSIDE the feature is replaced too
    const other = reload(engine([wall(RECT), { op: 'rect.add', as: 'crate', cx: 500, cy: 500, w: 40, h: 40 }]).model);
    other.groups[0].id = other.obstacleRects[0].id;
    other.obstaclePolygons[0].groupId = other.groups[0].id;
    const healed = engine([wall(RECT), { op: 'rect.add', as: 'crate', cx: 500, cy: 500, w: 40, h: 40 }], { model: other });
    expect(duplicateIds(healed.model).size).toBe(0);
  });
});

describe('the id invariant is checked inside the transaction', () => {
  const base = () => richModel('base-', ' Base');

  it('a batch that would give one id to two objects fails with OPS-020 and a hint (engine)', () => {
    const d = failure([{ op: 'test.collide' }], { model: base() });
    expect(d).toMatchObject({ code: 'OPS-020', level: 'error', where: { kind: 'op', index: 0, name: 'test.collide' } });
    expect(d.message).toMatch(/^ops\[0\] test\.collide: id integrity: id [0-9a-f-]{36} is used by /);
    expect(d.hint).toMatch(/nothing was written/);
    expect(failure([{ op: 'test.groupclash' }], { model: base() }).message).toMatch(/is used by (rect|polygon|zone|point|colorZone|road|grid).* and by group/);
  });

  it('apply returns ok:false and leaves the working copy byte-identical (no commit, no new revision)', async () => {
    const t = await setup();
    await t.applyOps([{ op: 'rect.add', as: 'crate', cx: 0, cy: 0, w: 40, h: 40 }, { op: 'point.add', as: 'p', name: 'Marker', kind: 'Marker', at: [10, 10] }]);
    const mapBefore = t.mapText();
    const metaBefore = t.metaText();
    const res = await t.applyOps([{ op: 'test.collide' }]);
    expect(res.exitCode).toBe(1);
    expect(res.envelope.ok).toBe(false);
    expect(firstError(res.envelope)).toMatchObject({ code: 'OPS-020' });
    expect(t.mapText()).toBe(mapBefore);
    expect(t.metaText()).toBe(metaBefore);
  });

  it('only duplication the batch adds counts: a map that already has a duplicate id stays editable', () => {
    const model = emptyModel();
    model.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    model.addRect({ centerX: 50, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    model.obstacleRects[1].id = model.obstacleRects[0].id; // a hand edit
    expect(idViolations(model, idBaseline(model))).toEqual([]);
    const out = engine([{ op: 'rect.add', as: 'new', cx: 200, cy: 0, w: 10, h: 10 }], { model });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    // ... but a third owner of the same id is new damage
    const third = reload(model);
    third.addRect({ centerX: 80, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    third.obstacleRects[2].id = third.obstacleRects[0].id;
    expect(idViolations(third, idBaseline(model))).toHaveLength(1);
  });

  it('duplicateIds sees shapes of every array and groups', () => {
    const m = reload(richModel());
    expect(duplicateIds(m).size).toBe(0);
    m.points[0].id = m.groups[0].id;
    m.zones[0].id = m.colorZones[0].id;
    const dups = duplicateIds(m);
    expect(dups.size).toBe(2);
    expect([...dups.values()].flat().map((o) => o.kind).sort()).toEqual(expect.arrayContaining(['group', 'point', 'zone']));
    expect(collectIds(m).size).toBeGreaterThan(10);
  });
});
