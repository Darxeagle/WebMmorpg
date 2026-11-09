// H4 (F9): a barrier laid over a river as a CHILD feature (`parent: "@ashen-river"`) travels with it: moving, rotating or deleting the river takes the barrier along, and
// re-applying the batch keeps the tree. Without `parent` the barrier is a sibling and stays behind (the pilot's surprise).

import { describe, it, expect } from 'vitest';
import { engine, text } from '../helpers.js';
import { RIVER, RIVER_BARRIER, LAKE, LAKE_BARRIER, SPAWN, BLOB_TERRITORY } from './fixtures.js';

const ok = (ops, opts) => {
  const out = engine(ops, { territory: BLOB_TERRITORY(), ...opts });
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const BARRIER_CHILD = { ...RIVER_BARRIER, parent: '@ashen-river' };
const group = (model, tag) => model.groups.find((g) => g.genTag === tag);
const pointsOf = (model, tag) => group(model, tag).memberIds.map((id) => model.findById(id).points);
const shift = (rings, dx, dy) => rings.map((r) => r.map((p) => ({ x: p.x + dx, y: p.y + dy })));

describe('barrier.add with parent: "@river"', () => {
  it('the barrier is an adopted child of the river: query tags shows it under the river, "@ashen-river" includes it', () => {
    const out = ok([RIVER, BARRIER_CHILD]);
    expect(group(out.model, 'river-barrier')).toMatchObject({ genParent: 'ashen-river' });
    expect(group(out.model, 'ashen-river~water')).toMatchObject({ genParent: 'ashen-river' });
    expect(out.model.obstaclePolygons.length).toBeGreaterThan(1);
  });

  it('shape.move "@ashen-river" moves the paint, the crossing markers AND the barrier pieces; without parent the barrier stays behind', () => {
    const base = ok([RIVER, BARRIER_CHILD]);
    const before = pointsOf(base.model, 'river-barrier');
    const move = [{ op: 'shape.move', target: '@ashen-river', dx: 0, dy: 60 }];
    const moved = ok(move, { model: base.model });
    expect(moved.diff.counts.byKind.changed.polygon).toBe(before.length);
    expect(pointsOf(moved.model, 'river-barrier')).toEqual(shift(before, 0, 60));
    expect(moved.diff.counts.byKind.changed.colorZone).toBeGreaterThan(0);
    expect(moved.diff.counts.byKind.changed.point).toBe(2);

    const sibling = ok([RIVER, RIVER_BARRIER]);
    const stays = ok(move, { model: sibling.model });
    expect(stays.diff.counts.byKind.changed.polygon ?? 0).toBe(0); // the pilot's surprise: only the paint and the markers moved
  });

  it('the move is a rigid translation of the whole subtree: barrier and river keep their relative position, so every opening still sits over its ford and bridge', () => {
    const base = ok([RIVER, BARRIER_CHILD, SPAWN]);
    const moved = ok([{ op: 'shape.move', target: '@ashen-river', dx: 40, dy: -30 }], { model: base.model });
    const bridgeBefore = base.model.points.find((p) => p.name === 'Ashen Bridge');
    const bridgeAfter = moved.model.points.find((p) => p.name === 'Ashen Bridge');
    expect([bridgeAfter.x - bridgeBefore.x, bridgeAfter.y - bridgeBefore.y]).toEqual([40, -30]);
    expect(pointsOf(moved.model, 'river-barrier')).toEqual(shift(pointsOf(base.model, 'river-barrier'), 40, -30));
  });

  it('shape.delete "@ashen-river" deletes the barrier with it (the whole subtree)', () => {
    const base = ok([RIVER, BARRIER_CHILD]);
    const gone = ok([{ op: 'shape.delete', target: '@ashen-river', force: true }], { model: base.model });
    expect(gone.model.obstaclePolygons).toEqual([]);
    expect(gone.model.colorZones).toEqual([]);
  });

  it('changing the river in the batch and applying again re-lays the barrier under the same parent, same ids', () => {
    const base = ok([RIVER, BARRIER_CHILD]);
    const wider = ok([{ ...RIVER, width: 170 }, BARRIER_CHILD], { model: base.model });
    expect(group(wider.model, 'river-barrier')).toMatchObject({ genParent: 'ashen-river', id: group(base.model, 'river-barrier').id });
    expect(pointsOf(wider.model, 'river-barrier')).not.toEqual(pointsOf(base.model, 'river-barrier'));
    const again = ok([{ ...RIVER, width: 170 }, BARRIER_CHILD], { model: wider.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(text(again.model)).toBe(text(wider.model));
  });

  it('a lake works the same way (barrier with its islands cut out, as a child of the lake)', () => {
    const base = ok([LAKE, { ...LAKE_BARRIER, parent: '@mirror-lake' }]);
    expect(group(base.model, 'lake-barrier')).toMatchObject({ genParent: 'mirror-lake' });
    const before = pointsOf(base.model, 'lake-barrier');
    const moved = ok([{ op: 'shape.move', target: '@mirror-lake', dx: 100, dy: 0 }], { model: base.model });
    expect(pointsOf(moved.model, 'lake-barrier')).toEqual(shift(before, 100, 0));
  });

  it('the river does not refer to its own barrier: "@ashen-river.water" and the crossings are still the river\'s own paint (role filter), the barrier keeps its openings', () => {
    const out = ok([RIVER, BARRIER_CHILD]);
    const again = ok([RIVER, BARRIER_CHILD], { model: out.model });
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-147'); // the crossings reference still finds the fords and bridges
  });
});
