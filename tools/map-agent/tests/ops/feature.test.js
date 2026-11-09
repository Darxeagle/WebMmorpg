// Replace-by-tag (features), deterministic ids, idempotency and painter order, on the pure engine.

import { describe, it, expect } from 'vitest';
import { engine, emptyModel, text, ids, reload } from './helpers.js';

const wash = (color = '#6f8a45') => ({ op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color });
const meadow = (color = '#88aa55', r = 300) => ({ op: 'colorZone.add', as: 'meadow', shape: { type: 'ellipse', cx: 0, cy: 0, rx: r, ry: r / 2 }, color });
const path = (color = '#b59b6a') => ({ op: 'road.add', as: 'path', path: [[-500, 0], [500, 100]], width: 30, color });
const THREE = () => [wash(), meadow(), path()];

describe('feature: creation', () => {
  it('a creating op with "as" makes a group named and tagged "as", stamping groupId on every member', () => {
    const out = engine([{ op: 'zone.add', as: 'camp-a', name: 'Camp A', shape: { type: 'regular', cx: 0, cy: 0, r: 100, sides: 6 } }, { op: 'rect.add', as: 'wall', cx: 0, cy: 300, w: 100, h: 20 }]);
    expect(out.ok).toBe(true);
    const groups = out.model.groups;
    expect(groups.map((g) => [g.name, g.genTag])).toEqual([['camp-a', 'camp-a'], ['wall', 'wall']]);
    expect(groups[0].memberIds).toEqual([out.model.zones[0].id]);
    expect(out.model.zones[0].groupId).toBe(groups[0].id);
    expect(out.model.obstacleRects[0].groupId).toBe(groups[1].id);
  });

  it('without "as" no group is made and a warning explains that a re-run duplicates', () => {
    const out = engine([{ op: 'rect.add', cx: 0, cy: 0, w: 50, h: 50 }]);
    expect(out.ok).toBe(true);
    expect(out.model.groups).toEqual([]);
    expect(out.model.obstacleRects[0].groupId).toBeUndefined();
    expect(out.diagnostics.map((d) => d.code)).toContain('OPS-104');
    const again = engine([{ op: 'rect.add', cx: 0, cy: 0, w: 50, h: 50 }], { model: out.model });
    expect(again.model.obstacleRects).toHaveLength(2);
  });

  it('set/edit ops use "as" only as an alias: no group', () => {
    const out = engine([{ op: 'spawn.set', as: 'sp', at: [0, 0] }]);
    expect(out.model.groups).toEqual([]);
    expect(out.aliases.sp.count).toBe(1);
  });
});

describe('feature: replace in place', () => {
  it('re-applying the same ops is an exact no-op: identical text, empty diff, same ids, same slots', () => {
    const first = engine(THREE());
    const second = engine(THREE(), { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(second.diagnostics.map((d) => d.code)).toContain('OPS-112');
    expect(second.ops.every((o) => o.replaced)).toBe(true);
  });

  it('replay on the same base is byte-identical, also from a fresh process-like state', () => {
    const a = engine(THREE());
    const b = engine(THREE());
    expect(text(a.model)).toBe(text(b.model));
  });

  it('a changed param changes only that feature: same shape ids, same group id, same array slot (painter order)', () => {
    const first = engine(THREE());
    const idsBefore = first.model.colorZones.map((z) => z.id);
    const groupIdsBefore = first.model.groups.map((g) => g.id);
    const second = engine([wash(), meadow('#222222', 500), path()], { model: first.model });
    expect(second.model.colorZones.map((z) => z.id)).toEqual(idsBefore);
    expect(second.model.groups.map((g) => g.id)).toEqual(groupIdsBefore);
    expect(second.model.colorZones[1].color).toBe('#222222');
    expect(second.model.colorZones.map((z) => (z.road ? 'road' : z.color))).toEqual(['#6f8a45', '#222222', 'road']);
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 1, deleted: 0 });
    expect(second.diff.changed[0].fields).toEqual(expect.arrayContaining(['color', 'points']));
  });

  it('the replaced feature keeps its place among shapes the batch does not own (painter order is semantic)', () => {
    const first = engine(THREE());
    // a hand-made shape sits on top of everything, and one between wash and meadow
    const model = reload(first.model);
    model.colorZones.splice(1, 0, { id: 'user-patch', name: 'Mine', color: '#101010', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] });
    model.obstacleRects.push({ id: 'user-rect', name: 'Mine', centerX: 1, centerY: 2, width: 3, height: 4, rotationDeg: 0 });
    const second = engine([wash(), meadow('#333333'), path()], { model });
    const order = second.model.colorZones.map((z) => (z.road ? 'road' : z.name || z.color));
    expect(order).toEqual(['#6f8a45', 'Mine', '#333333', 'road']);
    expect(second.model.colorZones[2].color).toBe('#333333');
    expect(second.model.colorZones[1].id).toBe('user-patch');
    expect(second.model.obstacleRects.some((r) => r.id === 'user-rect')).toBe(true);
  });

  it('a feature that grows or shrinks (hole split pieces) keeps the slot of its first shape', () => {
    const ring = (inner) => ({ op: 'colorZone.add', as: 'ring', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 600, h: 600 }], b: [{ type: 'rect', cx: 0, cy: 0, w: inner, h: inner }] }, color: '#444444' });
    const first = engine([wash(), ring(200), path()]);
    const pieces = first.model.colorZones.filter((z) => z.color === '#444444').length;
    expect(pieces).toBeGreaterThan(1);
    const second = engine([wash(), { op: 'colorZone.add', as: 'ring', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }, color: '#444444' }, path()], { model: first.model });
    expect(second.model.colorZones.map((z) => (z.road ? 'road' : z.color))).toEqual(['#6f8a45', '#444444', 'road']);
    expect(second.model.groups.find((g) => g.genTag === 'ring').memberIds).toHaveLength(1);
  });

  it('the group slot in model.groups is preserved too', () => {
    const first = engine(THREE());
    expect(first.model.groups.map((g) => g.genTag)).toEqual(['wash', 'meadow', 'path']);
    const second = engine([meadow('#123456')], { model: first.model });
    expect(second.model.groups.map((g) => g.genTag)).toEqual(['wash', 'meadow', 'path']);
  });

  it('the ids of a feature do not depend on its position in the batch (scope = "as")', () => {
    const base = engine(THREE());
    const shifted = engine([{ op: 'note', text: 'inserted before' }, ...THREE()]);
    expect(shifted.model.colorZones.map((z) => z.id)).toEqual(base.model.colorZones.map((z) => z.id));
    expect(shifted.model.groups.map((g) => g.id)).toEqual(base.model.groups.map((g) => g.id));
  });

  it('another batch seed re-rolls the outline of a blob but keeps the ids: re-running with a new seed replaces in place', () => {
    const blob = [{ op: 'colorZone.add', as: 'b', shape: { type: 'blob', cx: 0, cy: 0, r: 300 }, color: '#aaaaaa' }];
    const s1 = engine(blob, { seed: 1 });
    const s2 = engine(blob, { seed: 2 });
    expect(s1.model.colorZones[0].id).toBe(s2.model.colorZones[0].id);
    expect(s1.model.groups[0].id).toBe(s2.model.groups[0].id);
    expect(s1.model.colorZones[0].points).not.toEqual(s2.model.colorZones[0].points);
    expect(text(engine(blob, { seed: 2 }).model)).toBe(text(s2.model));
    const rerun = engine(blob, { seed: 2, model: s1.model });
    expect(rerun.diff.counts).toMatchObject({ created: 0, changed: 1, deleted: 0 });
    expect(rerun.diff.changed[0].fields).toEqual(['points']);
    expect(text(rerun.model)).toBe(text(s2.model));
  });

  it('an op "seed" rerolls only that op', () => {
    const mk = (seedB) => [
      { op: 'colorZone.add', as: 'a', shape: { type: 'blob', cx: -500, cy: 0, r: 200 }, color: '#aaaaaa' },
      { op: 'colorZone.add', as: 'b', shape: { type: 'blob', cx: 500, cy: 0, r: 200 }, color: '#bbbbbb', ...(seedB ? { seed: seedB } : {}) },
    ];
    const x = engine(mk());
    const y = engine(mk(9));
    expect(y.model.colorZones[0]).toEqual(x.model.colorZones[0]);
    expect(y.model.colorZones[1].points).not.toEqual(x.model.colorZones[1].points);
  });

  it('changing an unrelated param (the colour) does not move a seeded blob', () => {
    const mk = (color) => [{ op: 'colorZone.add', as: 'b', shape: { type: 'blob', cx: 0, cy: 0, r: 300 }, color }];
    expect(engine(mk('#111111')).model.colorZones[0].points).toEqual(engine(mk('#999999')).model.colorZones[0].points);
  });
});

describe('feature: lifecycle', () => {
  it('deleting a whole feature by tag removes its group; deleting its last member drops the empty group', () => {
    const first = engine(THREE());
    const del = engine([{ op: 'shape.delete', target: { tag: 'meadow' }, force: true }], { model: first.model });
    expect(del.model.groups.map((g) => g.genTag)).toEqual(['wash', 'path']);
    expect(del.model.colorZones).toHaveLength(2);
    const path2 = engine([{ op: 'shape.delete', target: '@path' }], { model: first.model });
    expect(path2.model.groups.map((g) => g.genTag)).toEqual(['wash', 'meadow']);
  });

  it('a creating op that ends up creating nothing removes the previous objects of its "as" and warns', () => {
    const first = engine([{ op: 'colorZone.add', as: 'patch', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }, color: '#aaaaaa' }]);
    const second = engine([{ op: 'colorZone.add', as: 'patch', shape: { type: 'rect', cx: 9000, cy: 9000, w: 100, h: 100 }, color: '#aaaaaa' }], { model: first.model, policy: 'clip' });
    expect(second.ok).toBe(true);
    expect(second.model.colorZones).toHaveLength(0);
    expect(second.model.groups).toHaveLength(0);
    expect(second.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(['OPS-108', 'OPS-114']));
  });

  it('references see features of earlier batches by their tag', () => {
    const first = engine(THREE());
    const second = engine([{ op: 'select', as: 'm', selector: '@meadow' }, { op: 'shape.set', target: '@m', fields: { shade: 'cobble' } }], { model: first.model });
    expect(second.ok).toBe(true);
    expect(second.model.colorZones[1].shade).toBe('cobble');
    expect(second.aliases.m.count).toBe(1);
  });

  it('ids are unique across the whole map even for similarly seeded features', () => {
    const out = engine([...THREE(), { op: 'rect.add', as: 'r1', cx: 0, cy: 500, w: 30, h: 30 }, { op: 'rect.add', as: 'r2', cx: 100, cy: 500, w: 30, h: 30 }]);
    const all = [...out.model.colorZones, ...out.model.obstacleRects, ...out.model.groups].map((s) => s.id);
    expect(new Set(all).size).toBe(all.length);
    expect(ids(out.model.obstacleRects)).toHaveLength(2);
  });

  it('starts from an empty map without problems', () => {
    const out = engine([wash()], { model: emptyModel() });
    expect(out.ok).toBe(true);
    expect(out.diff.counts.created).toBe(1);
  });
});

describe('feature: relative edits of a feature recreated by the same batch stay idempotent', () => {
  it('move / rotate / set on an @alias of a creating op give the same bytes on every re-apply', () => {
    const ops = [
      { op: 'rect.add', as: 'wall', cx: 0, cy: 0, w: 200, h: 20 },
      { op: 'shape.move', target: '@wall', dx: 100, dy: 50 },
      { op: 'shape.rotate', target: '@wall', deg: 30 },
      { op: 'shape.set', target: '@wall', fields: { shade: 'stone' } },
    ];
    const first = engine(ops);
    expect(first.model.obstacleRects[0]).toMatchObject({ centerX: 100, centerY: 50, rotationDeg: 30, shade: 'stone' });
    const second = engine(ops, { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('whereas a relative move of shapes the batch does NOT recreate moves them again (documented)', () => {
    const base = engine([{ op: 'rect.add', as: 'wall', cx: 0, cy: 0, w: 200, h: 20 }]);
    const ops = [{ op: 'shape.move', target: { name: '' , kind: 'rect' }, dx: 10, dy: 0 }];
    const once = engine(ops, { model: base.model });
    const twice = engine(ops, { model: once.model });
    expect(twice.model.obstacleRects[0].centerX).toBe(20);
  });
});
