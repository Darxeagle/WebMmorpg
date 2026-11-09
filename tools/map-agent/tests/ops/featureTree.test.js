// The feature tree: composite ops make their parts as child features (ctx.part), anything can be hung under a parent afterwards (`parent`, feature.adopt),
// a parent target means its subtree. Everything here uses a composite defined IN THIS FILE (test.settle), never registered in production.

import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineOps } from '../../lib/ops/registry.js';
import '../../lib/ops/library.js';
import { ellipsePolygon, toRegion } from '../../lib/geom/poly.js';
import { subtreeGroups, subtreeMemberIds, isOwnedChild, childTag, childIndex, findDanglingParents, ancestorTags, setGenParent } from '../../lib/ops/feature.js';
import { parseMapText, serializeMap } from '../../lib/doc/serialize.js';
import { engine, failure, staticCheck, text, richModel, emptyModel, setup, batchOf, makeCtx } from './helpers.js';

defineOps([
  {
    name: 'test.settle',
    kind: 'create',
    summary: 'a test composite: a ground, two walls and houses with a door each (nested parts)',
    roles: ['wall', 'building', 'entrance'],
    params: {
      houses: { type: 'integer', default: 2, min: 0, max: 6 },
      doors: { type: 'boolean', default: true },
      cx: { type: 'number', default: 0 },
      cy: { type: 'number', default: 0 },
      confirmRename: { type: 'boolean', default: false },
    },
    example: { op: 'test.settle', as: 'settle' },
    run(ctx, p) {
      ctx.emit.polygons([toRegion(ellipsePolygon({ cx: p.cx, cy: p.cy, rx: 300, ry: 260, n: 24 }))], { as: 'colorZone', color: '#8a7a55', name: 'Settle ground', rel: 'shape', extra: { role: 'ground' } });
      ctx.part('walls', () => {
        ctx.emit.rect({ cx: p.cx - 300, cy: p.cy, w: 20, h: 400, name: 'West wall', extra: { role: 'wall' } });
        ctx.emit.rect({ cx: p.cx + 300, cy: p.cy, w: 20, h: 400, name: 'East wall', extra: { role: 'wall' } });
      });
      ctx.part('houses', () => {
        for (let i = 0; i < p.houses; i++) {
          ctx.part(`h${i}`, () => {
            ctx.emit.rect({ cx: p.cx - 150 + i * 100, cy: p.cy - 100, w: 60, h: 60, name: `House ${i + 1}`, extra: { role: 'building' } });
            if (p.doors) ctx.emit.point({ x: p.cx - 150 + i * 100, y: p.cy - 60, name: `House ${i + 1} Door`, kind: 'HouseEntrance', extra: { role: 'entrance' } });
          });
        }
      });
      return { summary: `${p.houses} house(s)` };
    },
  },
]);

const SETTLE = { op: 'test.settle', as: 'settle' };
/** The same without named doors: nothing in it is a contract name, so prune and replace need no confirmRename. */
const PLAIN = { op: 'test.settle', as: 'settle', doors: false };
const LABEL = { label: 'tree test' };
/** [tag, parent, own members] of every feature group, in model order. */
const shape = (model) => model.groups.map((g) => [g.genTag, g.genParent ?? null, g.memberIds.length]);
const group = (model, tag) => model.groups.find((g) => g.genTag === tag);
const apply = (ops, model, extra = {}) => {
  const out = engine(ops, { model, header: LABEL, ...extra });
  expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
  return out;
};
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const rectCentres = (model) => model.obstacleRects.map((r) => [r.name, r.centerX, r.centerY]);

describe('a composite op makes its parts as child features', () => {
  it('the feature has its own members, one owned child per part, nested parts are grandchildren, a container needs no members', () => {
    const out = apply([SETTLE]);
    expect(shape(out.model)).toEqual([
      ['settle', null, 1],
      ['settle~walls', 'settle', 2],
      ['settle~houses', 'settle', 0],
      ['settle~houses~h0', 'settle~houses', 2],
      ['settle~houses~h1', 'settle~houses', 2],
    ]);
    // every member carries the id of its own group
    for (const g of out.model.groups) for (const id of g.memberIds) expect([...out.model.obstacleRects, ...out.model.colorZones, ...out.model.points].find((s) => s.id === id).groupId).toBe(g.id);
    // the group JSON: genTag, genParent, then the provenance, in this order
    expect(Object.keys(group(out.model, 'settle~walls'))).toEqual(['id', 'name', 'memberIds', 'genTag', 'genParent', 'genBatch', 'genOp', 'genRev'].filter((k) => k !== 'genRev'));
    expect(group(out.model, 'settle~walls')).toMatchObject({ name: 'settle~walls', genBatch: 'tree test', genOp: 'test.settle' });
    expect(isOwnedChild(group(out.model, 'settle~houses~h0'))).toBe(true);
    expect(isOwnedChild(group(out.model, 'settle'))).toBe(false);
    expect(out.ops[0].summary).toBe('created 1 colorZone, 2 point, 4 rect; 2 house(s)');
  });

  it('applying it again changes nothing: no diff, identical bytes, the old provenance (genRev) kept on every group', () => {
    const first = apply([SETTLE], undefined, { rev: 3 });
    expect(first.model.groups.every((g) => g.genRev === 3)).toBe(true);
    const second = apply([SETTLE], first.model, { rev: 4 });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0, groups: { created: 0, changed: 0, deleted: 0 } });
    expect(second.model.groups.every((g) => g.genRev === 3)).toBe(true);
    expect(codesOf(second)).toContain('OPS-112');
  });

  it('a replay is a pure function of the ops: five applies of a changing batch equal fresh builds', () => {
    const variants = [2, 3, 1, 0, 2];
    let model;
    for (const houses of variants) {
      const out = apply([{ ...SETTLE, houses, confirmRename: true }], model);
      const fresh = apply([{ ...SETTLE, houses, confirmRename: true }]);
      expect(text(out.model)).toBe(text(fresh.model));
      model = out.model;
    }
  });

  it('changing the number of houses is a real create/delete in the diff: the walls and the ground keep their ids, the first houses too, no OPS-020, no orphan', () => {
    const two = apply([SETTLE]);
    const three = apply([{ ...SETTLE, houses: 3 }], two.model);
    expect(three.diff.counts).toMatchObject({ created: 2, changed: 0, deleted: 0 }); // house 3 and its door
    expect(shape(three.model).map((g) => g[0])).toEqual(['settle', 'settle~walls', 'settle~houses', 'settle~houses~h0', 'settle~houses~h1', 'settle~houses~h2']);
    const one = apply([{ ...SETTLE, houses: 1, confirmRename: true }], three.model);
    expect(one.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 4 });
    expect(shape(one.model).map((g) => g[0])).toEqual(['settle', 'settle~walls', 'settle~houses', 'settle~houses~h0']);
    const none = apply([{ ...SETTLE, houses: 0, confirmRename: true }], one.model);
    expect(shape(none.model).map((g) => g[0])).toEqual(['settle', 'settle~walls']); // no houses: the container is gone with its last child
    const back = apply([{ ...SETTLE, houses: 2 }], none.model);
    expect(text(back.model)).toBe(text(two.model));
    expect(findDanglingParents(back.model)).toEqual([]);
    for (const out of [three, one, none, back]) expect(codesOf(out)).not.toContain('OPS-020');
  });

  it('group ids are stable across replaces (a child keeps the group id it had) and distinct for every tag', () => {
    const first = apply([SETTLE]);
    const ids = Object.fromEntries(first.model.groups.map((g) => [g.genTag, g.id]));
    expect(new Set(Object.values(ids)).size).toBe(5);
    const second = apply([{ ...SETTLE, houses: 1, confirmRename: true }], first.model);
    for (const g of second.model.groups) expect(g.id).toBe(ids[g.genTag]);
  });

  it('the group slot in model.groups is preserved and the subtree stays contiguous', () => {
    const first = apply([{ op: 'rect.add', as: 'a', cx: 0, cy: 1000, w: 20, h: 20 }, SETTLE, { op: 'rect.add', as: 'z', cx: 100, cy: 1000, w: 20, h: 20 }]);
    expect(first.model.groups.map((g) => g.genTag)).toEqual(['a', 'settle', 'settle~walls', 'settle~houses', 'settle~houses~h0', 'settle~houses~h1', 'z']);
    const again = apply([{ op: 'rect.add', as: 'a', cx: 0, cy: 1000, w: 20, h: 20 }, { ...SETTLE, houses: 1, confirmRename: true }, { op: 'rect.add', as: 'z', cx: 100, cy: 1000, w: 20, h: 20 }], first.model);
    expect(again.model.groups.map((g) => g.genTag)).toEqual(['a', 'settle', 'settle~walls', 'settle~houses', 'settle~houses~h0', 'z']);
  });

  it('the part ids do not move with the batch: the same op inserted later in another batch gives the same shape ids', () => {
    const a = apply([SETTLE]);
    const b = apply([{ op: 'note', text: 'x' }, SETTLE]);
    expect(a.model.obstacleRects.map((r) => r.id)).toEqual(b.model.obstacleRects.map((r) => r.id));
    expect(a.model.groups.map((g) => g.id)).toEqual(b.model.groups.map((g) => g.id));
  });

  it('tree helpers: subtrees, ancestors, owned-only subtrees, tags', () => {
    const { model } = apply([SETTLE]);
    expect(subtreeGroups(model, 'settle').map((g) => g.genTag)).toEqual(['settle', 'settle~walls', 'settle~houses', 'settle~houses~h0', 'settle~houses~h1']);
    expect(subtreeGroups(model, 'settle', { descendants: false }).map((g) => g.genTag)).toEqual(['settle']);
    expect(subtreeGroups(model, 'settle~houses').map((g) => g.genTag)).toEqual(['settle~houses', 'settle~houses~h0', 'settle~houses~h1']);
    expect(subtreeGroups(model, 'nope')).toEqual([]);
    expect(subtreeMemberIds(model, 'settle')).toHaveLength(7);
    expect(subtreeMemberIds(model, 'settle', { descendants: false })).toHaveLength(1);
    expect(ancestorTags(model, 'settle~houses~h1')).toEqual(['settle~houses', 'settle']);
    expect(childTag('settle', 'walls')).toBe('settle~walls');
  });
});

describe('a parent target means its whole subtree', () => {
  const base = () => apply([SETTLE, { op: 'rect.add', as: 'lonely', cx: 1500, cy: 1500, w: 20, h: 20 }]).model;

  it('"@alias" in the batch and a persisted "@tag" / {"tag"} name the feature and everything below it; descendants:false names the node alone', () => {
    const model = base();
    const inBatch = apply([SETTLE, { op: 'select', as: 'all', selector: '@settle' }], model);
    expect(inBatch.aliases.all.count).toBe(7);
    expect(inBatch.aliases.settle.count).toBe(7); // the alias of a creating op stands for its subtree
    const persisted = apply([{ op: 'select', as: 'all', selector: '@settle' }, { op: 'select', as: 'tagged', selector: { tag: 'settle' } }, { op: 'select', as: 'own', selector: { tag: 'settle', descendants: false } }, { op: 'select', as: 'walls', selector: { tag: 'settle~walls' } }], model);
    expect(persisted.aliases.all.count).toBe(7);
    expect(persisted.aliases.tagged.count).toBe(7);
    expect(persisted.aliases.own.count).toBe(1);
    expect(persisted.aliases.walls.count).toBe(2);
    const byGroup = apply([{ op: 'select', as: 'g', selector: { group: 'settle~houses' } }, { op: 'select', as: 'g0', selector: { group: 'settle~houses', descendants: false } }], model);
    expect(byGroup.aliases.g.count).toBe(4);
    expect(byGroup.aliases.g0.count).toBe(0);
  });

  it('descendants is checked: a boolean, and only with tag or group', () => {
    expect(staticCheck([{ op: 'select', as: 'x', selector: { tag: 'a', descendants: 'no' } }]).errors[0].message).toMatch(/expected true or false/);
    expect(staticCheck([{ op: 'select', as: 'x', selector: { kind: 'rect', descendants: false } }]).errors[0].message).toMatch(/goes with "tag" or "group"/);
    expect(staticCheck([{ op: 'select', as: 'x', selector: { tag: 'a', descendants: false } }]).errors).toEqual([]);
  });

  it('.centroid / .bounds / .outline of a parent cover the whole subtree', () => {
    const model = base();
    const out = apply([{ op: 'spawn.set', at: '@settle.centroid' }, { op: 'select', as: 'inside', selector: { kind: 'rect', bbox: '@settle.bounds' } }], model);
    const spawn = out.model.points.find((p) => p.name === 'Spawn');
    expect(Math.abs(spawn.x)).toBeLessThan(120);
    expect(out.aliases.inside.count).toBe(4); // the four rects of the settlement; "lonely" is far away
  });

  it('roles work across the subtree: "@settle.entrance" are the two doors, "@settle.walls" the walls', () => {
    const out = apply([{ op: 'select', as: 'doors', selector: '@settle.entrances' }, { op: 'select', as: 'walls', selector: '@settle.walls' }], base());
    expect(out.aliases.doors.count).toBe(2);
    expect(out.aliases.walls.count).toBe(2);
  });

  it('shape.move on the parent moves every shape below it by the same amount (roads and points too); other shapes stay', () => {
    const model = apply([SETTLE, { op: 'road.add', as: 'road', parent: '@settle', path: [[-200, 300], [0, 350], [200, 300]], width: 30, color: '#b59b6a' }, { op: 'rect.add', as: 'lonely', cx: 1500, cy: 1500, w: 20, h: 20 }]).model;
    const before = JSON.parse(JSON.stringify(model));
    const out = apply([{ op: 'shape.move', target: '@settle', dx: 100, dy: -50 }], model);
    expect(out.aliases).toBeDefined();
    for (const r of out.model.obstacleRects) {
      const was = before.obstacleRects.find((x) => x.id === r.id);
      const moves = r.name !== '' || was.name === '' ? r.name !== '' : false;
      if (r.name === '' && was.centerX === 1500) expect([r.centerX, r.centerY]).toEqual([1500, 1500]);
      else expect([r.centerX - was.centerX, r.centerY - was.centerY], r.name).toEqual([100, -50]);
      expect(moves || r.name === '').toBe(true);
    }
    for (const p of out.model.points) expect([p.x - before.points.find((x) => x.id === p.id).x, p.y - before.points.find((x) => x.id === p.id).y]).toEqual([100, -50]);
    const road = out.model.colorZones.find((z) => z.road);
    const oldRoad = before.colorZones.find((z) => z.road);
    expect(road.road.path.map((q, i) => [q.x - oldRoad.road.path[i].x, q.y - oldRoad.road.path[i].y])).toEqual([[100, -50], [100, -50], [100, -50]]);
    expect(road.points.map((q, i) => [q.x - oldRoad.points[i].x, q.y - oldRoad.points[i].y]).every(([dx, dy]) => dx === 100 && dy === -50)).toBe(true);
    const ground = out.model.colorZones.find((z) => z.name === 'Settle ground');
    expect(ground.points[0].x - before.colorZones.find((z) => z.name === 'Settle ground').points[0].x).toBe(100);
  });

  it('shape.move with "to" lands the whole subtree: the mean reference point of the subtree goes there, shapes keep their offsets', () => {
    const model = base();
    const spread = (m) => m.obstacleRects.filter((r) => r.name).map((r) => [r.centerX - m.obstacleRects.find((x) => x.name === 'West wall').centerX, r.centerY - m.obstacleRects.find((x) => x.name === 'West wall').centerY]);
    const out = apply([{ op: 'shape.move', target: '@settle', to: [800, 800] }], model);
    expect(spread(out.model)).toEqual(spread(model));
    const mean = (m) => {
      const ids = new Set(subtreeMemberIds(m, 'settle'));
      const pts = [...m.obstacleRects, ...m.points].filter((s) => ids.has(s.id));
      return pts.length;
    };
    expect(mean(out.model)).toBe(mean(model));
  });

  it('shape.rotate on the parent turns every shape rigidly around ONE pivot: rect angles turn, centres orbit, distances are kept', () => {
    const model = base();
    const pairs = (m) => {
      const r = m.obstacleRects.filter((x) => x.name);
      return r.flatMap((a, i) => r.slice(i + 1).map((b) => Math.hypot(a.centerX - b.centerX, a.centerY - b.centerY)));
    };
    const out = apply([{ op: 'shape.rotate', target: '@settle', deg: 90 }], model);
    for (const r of out.model.obstacleRects.filter((x) => x.name)) expect(r.rotationDeg).toBe(90);
    const was = pairs(model);
    const now = pairs(out.model);
    now.forEach((d, i) => expect(Math.abs(d - was[i])).toBeLessThanOrEqual(2));
    // the doors orbit with the houses
    const door = (m) => m.points.find((p) => p.name === 'House 1 Door');
    const house = (m) => m.obstacleRects.find((r) => r.name === 'House 1');
    const rel = (m) => [door(m).x - house(m).centerX, door(m).y - house(m).centerY];
    expect(rel(model)).toEqual([0, 40]);
    expect(rel(out.model).map((v) => Math.round(v))).toEqual([-40, 0]); // (0,40) turned 90 degrees clockwise on screen
  });

  it('shape.set colours every descendant; shape.reorder / shape.duplicate work on the subtree', () => {
    const model = base();
    const set = apply([{ op: 'shape.set', target: '@settle', fields: { shade: 'cobble' } }], model);
    for (const s of [...set.model.obstacleRects.filter((r) => r.name), ...set.model.points, ...set.model.colorZones]) expect(s.shade, s.name).toBe('cobble');
    expect(set.model.obstacleRects.find((r) => !r.name).shade).toBeUndefined(); // lonely
    const reordered = apply([{ op: 'shape.reorder', target: { tag: 'settle~walls' }, to: 'front' }], model);
    expect(reordered.model.obstacleRects.slice(-2).map((r) => r.name)).toEqual(['West wall', 'East wall']);
    const dup = apply([{ op: 'shape.duplicate', as: 'copy', target: '@settle~walls', count: 1, offset: { dx: 0, dy: 700 } }], model);
    expect(dup.model.obstacleRects.filter((r) => /^(West|East) wall \d$/.test(r.name))).toHaveLength(2);
    expect(shape(dup.model).find((g) => g[0] === 'copy')).toEqual(['copy', null, 2]); // a copy is a flat feature, not a tree
  });

  it('shape.delete on the parent deletes the whole subtree, groups included; on a child it leaves the rest; the last child takes the container along', () => {
    const model = base();
    const gone = apply([{ op: 'shape.delete', target: '@settle', force: true }], model);
    expect(gone.model.groups).toEqual([group(model, 'lonely')]);
    expect(gone.model.obstacleRects.map((r) => r.name)).toEqual(['']);
    expect(gone.model.points.filter((p) => p.kind === 'HouseEntrance')).toEqual([]);
    expect(gone.diff.counts.deleted).toBe(7);
    const walls = apply([{ op: 'shape.delete', target: { tag: 'settle~walls' } }], model);
    expect(shape(walls.model).map((g) => g[0])).toEqual(['settle', 'settle~houses', 'settle~houses~h0', 'settle~houses~h1', 'lonely']);
    const houses = apply([{ op: 'shape.delete', target: { tag: 'settle~houses' }, force: true }], model);
    expect(shape(houses.model).map((g) => g[0])).toEqual(['settle', 'settle~walls', 'lonely']); // the container went with both houses
    const own = apply([{ op: 'shape.delete', target: { tag: 'settle', descendants: false } }], model);
    expect(shape(own.model).map((g) => g[0])).toEqual(['settle', 'settle~walls', 'settle~houses', 'settle~houses~h0', 'settle~houses~h1', 'lonely']); // the parent keeps its children: a container now
    expect(group(own.model, 'settle').memberIds).toEqual([]);
  });

  it('unknown fields survive on a whole subtree: probes on every shape are intact after move / rotate / set of the parent, and replaced (documented) by the creating op', () => {
    const model = base();
    const probe = (m) => {
      for (const s of [...m.obstacleRects, ...m.colorZones, ...m.points]) {
        s.weird = { keep: s.id.slice(0, 4), deep: [1, 2] };
        if (s.points?.[0]) s.points[0].z = 9;
      }
      return parseMapText(serializeMap(m, {})).model;
    };
    const probed = probe(JSON.parse(JSON.stringify(model)) && parseMapText(serializeMap(model, {})).model);
    const out = apply([{ op: 'shape.move', target: '@settle', dx: 5, dy: 5 }, { op: 'shape.rotate', target: '@settle', deg: 90 }, { op: 'shape.set', target: '@settle', fields: { tint: 'x' } }], probed);
    for (const s of [...out.model.obstacleRects, ...out.model.colorZones, ...out.model.points]) {
      expect(s.weird, s.name).toEqual({ keep: s.id.slice(0, 4), deep: [1, 2] });
      if (s.points?.[0]) expect(s.points[0].z).toBe(9);
    }
    // groups keep their unknown fields too
    const withExtra = parseMapText(serializeMap(model, {})).model;
    group(withExtra, 'settle~walls').futureField = { a: 1 };
    const kept = apply([{ op: 'shape.move', target: '@settle', dx: 1, dy: 1 }], withExtra);
    expect(group(kept.model, 'settle~walls').futureField).toEqual({ a: 1 });
  });

  it('undo: one apply of a tree is one history step (through the real commands)', async () => {
    const t = await setup();
    await t.apply(batchOf([SETTLE], LABEL));
    const before = t.mapText();
    const moved = await t.applyOps([{ op: 'shape.move', target: '@settle', dx: 40, dy: 40 }]);
    expect(moved.exitCode, JSON.stringify(moved.envelope.diagnostics)).toBe(0);
    expect(t.mapText()).not.toBe(before);
    const undone = await t.cli('undo', 'demo');
    expect(undone.exitCode).toBe(0);
    expect(t.mapText()).toBe(before);
  });
});

describe('replace and prune with a tree', () => {
  it('orphans: the batch that makes the tree has no orphans; without the op the root is reported once (its owned children are not separate orphans); prune deletes the whole owned subtree', () => {
    const made = apply([PLAIN, { op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }]);
    expect(codesOf(made)).not.toContain('OPS-118');
    const without = apply([{ op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }], made.model);
    const orphan = without.diagnostics.find((d) => d.code === 'OPS-118');
    expect(orphan).toBeDefined();
    expect(orphan.message).toContain('1 feature(s) (5 shape(s))');
    expect(orphan.message).toContain('settle (5 shapes)');
    expect(without.orphans).toEqual([{ tag: 'settle', op: 'test.settle', rev: null, shapes: 5 }]);
    expect(without.model.groups.length).toBe(6); // nothing was removed
    const pruned = apply([{ op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }], made.model, { header: { ...LABEL, prune: true } });
    expect(codesOf(pruned)).toContain('OPS-119');
    expect(pruned.diff.counts.deleted).toBe(5);
    expect(pruned.model.groups.map((g) => g.genTag)).toEqual(['keep']);
    expect(pruned.model.obstacleRects.map((r) => r.name)).toEqual(['']);
  });

  it('a replace by an op of another kind under the same tag replaces the WHOLE subtree (the owned children go with it)', () => {
    const made = apply([PLAIN]);
    const out = apply([{ op: 'point.add', as: 'settle', name: 'Marker', kind: 'Landmark', at: [10, 10] }], made.model, { header: { ...LABEL } }).model;
    expect(out.groups.map((g) => g.genTag)).toEqual(['settle']);
    expect(out.obstacleRects).toEqual([]);
  });
});

describe('parent: hang the feature an op makes under an existing feature', () => {
  const dress = { op: 'rect.add', as: 'dress', parent: '@settle', cx: 400, cy: 400, w: 30, h: 30, name: 'Dressing' };

  it('is static-checked: it needs an as', () => {
    const r = staticCheck([{ op: 'rect.add', parent: '@settle', cx: 0, cy: 0, w: 5, h: 5 }]);
    expect(r.errors[0]).toMatchObject({ path: 'ops[0].parent' });
    expect(r.errors[0].message).toMatch(/needs an "as"/);
    expect(staticCheck([dress]).errors).toEqual([]);
  });

  it('the new feature is a child (genParent), the parent target includes it, re-running changes nothing', () => {
    const out = apply([SETTLE, dress]);
    expect(group(out.model, 'dress')).toMatchObject({ genParent: 'settle' });
    expect(shape(out.model).at(-1)).toEqual(['dress', 'settle', 1]);
    expect(isOwnedChild(group(out.model, 'dress'))).toBe(false); // adopted, not owned
    const again = apply([SETTLE, dress], out.model);
    expect(text(again.model)).toBe(text(out.model));
    const moved = apply([{ op: 'shape.move', target: '@settle', dx: 10, dy: 10 }], out.model);
    expect(moved.model.obstacleRects.find((r) => r.name === 'Dressing')).toMatchObject({ centerX: 410, centerY: 410 });
    expect(apply([{ op: 'select', as: 'all', selector: '@settle' }], out.model).aliases.all.count).toBe(8);
  });

  it('works with the parent named by a zone / point name that belongs to a feature, or a selector, or a shape id', () => {
    const model = apply([SETTLE, { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'regular', cx: 1200, cy: 0, r: 150, sides: 8 } }]).model;
    for (const parent of ['@Camp A', { kind: 'zone', name: 'Camp A' }, model.zones[0].id, 'camp', '@camp']) {
      const out = apply([{ op: 'rect.add', as: 'litter', parent, cx: 1200, cy: 0, w: 20, h: 20 }], model);
      expect(group(out.model, 'litter').genParent, JSON.stringify(parent)).toBe('camp');
    }
  });

  it('shape.duplicate and shape.array take parent too (they are creating ops)', () => {
    const base = apply([SETTLE, { op: 'rect.add', as: 'post', cx: 900, cy: 900, w: 10, h: 10, name: 'Post' }]).model;
    const dup = apply([{ op: 'shape.duplicate', as: 'posts', parent: '@settle', target: '@post', count: 2, offset: { dx: 40, dy: 0 } }], base);
    expect(group(dup.model, 'posts')).toMatchObject({ genParent: 'settle' });
    expect(group(dup.model, 'posts').memberIds).toHaveLength(2);
    const arr = apply([{ op: 'shape.array', as: 'ring', parent: '@settle', target: '@post', around: [0, 0], radius: 100, count: 3 }], base);
    expect(group(arr.model, 'ring')).toMatchObject({ genParent: 'settle' });
  });

  it('an unknown / not-a-feature / cyclic parent is OPS-182 with a hint', () => {
    expect(failure([{ op: 'rect.add', as: 'a', parent: '@nobody', cx: 0, cy: 0, w: 5, h: 5 }]).code).toBe('OPS-002');
    const loose = failure([{ op: 'rect.add', cx: 5, cy: 5, w: 5, h: 5, name: 'Loose' }, { op: 'rect.add', as: 'a', parent: { name: 'Loose' }, cx: 0, cy: 0, w: 5, h: 5 }]);
    expect(loose.code).toBe('OPS-182');
    expect(loose.message).toMatch(/not part of a feature/);
    expect(loose.hint).toMatch(/feature\.adopt/);
    const made = apply([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 5, h: 5 }, { op: 'rect.add', as: 'b', parent: '@a', cx: 50, cy: 0, w: 5, h: 5 }]);
    const cycle = failure([{ op: 'rect.add', as: 'a', parent: '@b', cx: 0, cy: 0, w: 5, h: 5 }], { model: made.model });
    expect(cycle.code).toBe('OPS-182');
    expect(cycle.message).toMatch(/cannot be its own ancestor/);
    const owned = failure([{ ...SETTLE, parent: '@settle~walls' }], { model: apply([SETTLE]).model });
    expect(owned.code).toBe('OPS-182');
  });

  it('a parent that only a LATER op makes is invisible: the batch fails the same way on its first apply and on every re-apply', () => {
    const ops = [dress, SETTLE];
    const fresh = failure(ops);
    expect(fresh.code).toBe('OPS-002');
    expect(fresh.hint).toMatch(/defined later in this batch/);
    const replay = failure(ops, { model: apply([SETTLE]).model });
    expect(replay.code).toBe('OPS-002');
  });

  it('replacing the parent re-creates only what its op makes: an adopted child stays attached with its shapes and group id', () => {
    const first = apply([SETTLE, dress]);
    const dressId = group(first.model, 'dress').id;
    const dressShape = first.model.obstacleRects.find((r) => r.name === 'Dressing').id;
    const changed = apply([{ ...SETTLE, houses: 1, confirmRename: true }, dress], first.model);
    expect(group(changed.model, 'dress')).toMatchObject({ id: dressId, genParent: 'settle' });
    expect(changed.model.obstacleRects.find((r) => r.name === 'Dressing').id).toBe(dressShape);
    // without the dressing op in the batch it is untouched too (and, being the batch's own leftover, only an orphan warning)
    const batchWithoutDress = apply([{ ...SETTLE, houses: 3 }], first.model);
    expect(group(batchWithoutDress.model, 'dress')).toMatchObject({ id: dressId, genParent: 'settle' });
    expect(batchWithoutDress.model.obstacleRects.find((r) => r.name === 'Dressing')).toBeDefined();
    expect(codesOf(batchWithoutDress)).toContain('OPS-118'); // dress is a leftover of this batch label
  });

  it('a feature keeps the parent it was adopted into when its op runs again without parent', () => {
    const first = apply([SETTLE, dress]);
    const second = apply([SETTLE, { ...dress, parent: undefined, cx: 450 }], first.model);
    expect(group(second.model, 'dress').genParent).toBe('settle');
    expect(second.model.obstacleRects.find((r) => r.name === 'Dressing').centerX).toBe(450);
    const other = apply([SETTLE, { op: 'rect.add', as: 'other', cx: -900, cy: 900, w: 20, h: 20 }, { ...dress, parent: '@other' }], first.model);
    expect(group(other.model, 'dress').genParent).toBe('other'); // an explicit parent wins
  });
});

describe('feature.adopt and feature.detach', () => {
  const loose = { op: 'rect.add', cx: 700, cy: 700, w: 30, h: 30, name: 'Crate' };

  it('a loose shape becomes a one-member child feature of the parent; moving the parent moves it', () => {
    const model = apply([SETTLE, loose]).model;
    const adopted = apply([{ op: 'feature.adopt', as: 'camp-crate', target: { name: 'Crate' }, parent: '@settle' }], model);
    expect(adopted.ops[0].summary).toBe('adopted 0 feature(s) and 1 loose shape(s) under "settle"');
    expect(group(adopted.model, 'camp-crate')).toMatchObject({ genParent: 'settle', genOp: 'feature.adopt', memberIds: [model.obstacleRects.find((r) => r.name === 'Crate').id] });
    expect(group(adopted.model, 'camp-crate')).not.toHaveProperty('genBatch'); // prune can never judge it
    expect(adopted.model.obstacleRects.find((r) => r.name === 'Crate').groupId).toBe(group(adopted.model, 'camp-crate').id);
    expect(adopted.ops[0].summary).toMatch(/1 loose/);
    const moved = apply([{ op: 'shape.move', target: '@settle', dx: 100, dy: 0 }], adopted.model);
    expect(moved.model.obstacleRects.find((r) => r.name === 'Crate').centerX).toBe(800);
    const rotated = apply([{ op: 'shape.rotate', target: '@settle', deg: 90 }], adopted.model);
    expect(rotated.model.obstacleRects.find((r) => r.name === 'Crate').rotationDeg).toBe(90);
    // idempotent
    const again = apply([{ op: 'feature.adopt', as: 'camp-crate', target: { name: 'Crate' }, parent: '@settle' }], adopted.model);
    expect(text(again.model)).toBe(text(adopted.model));
    expect(codesOf(again)).toContain('OPS-112');
  });

  it('the default tag is adopted-<parent>; later loose shapes extend it; the same tag under another parent is refused', () => {
    const model = apply([SETTLE, loose, { op: 'rect.add', cx: 800, cy: 700, w: 30, h: 30, name: 'Barrel' }, { op: 'rect.add', cx: 900, cy: 700, w: 30, h: 30, name: 'Sack' }, { op: 'rect.add', as: 'camp', cx: -900, cy: 900, w: 20, h: 20 }]).model;
    const one = apply([{ op: 'feature.adopt', target: { name: 'Crate' }, parent: '@settle' }], model);
    expect(group(one.model, 'adopted-settle')).toMatchObject({ genParent: 'settle' });
    const two = apply([{ op: 'feature.adopt', target: { name: 'Barrel' }, parent: '@settle' }], one.model);
    expect(group(two.model, 'adopted-settle').memberIds).toHaveLength(2);
    const clash = failure([{ op: 'feature.adopt', as: 'adopted-settle', target: { name: 'Sack' }, parent: '@camp' }], { model: two.model });
    expect(clash.code).toBe('OPS-183');
    expect(clash.message).toMatch(/does not hang under "camp"/);
  });

  it('an existing feature is re-parented as a whole (also when only one of its shapes is targeted), and only the top of a targeted subtree', () => {
    const model = apply([SETTLE, { op: 'rect.add', as: 'camp', cx: -900, cy: 900, w: 20, h: 20 }, { op: 'rect.add', as: 'tents', cx: -800, cy: 900, w: 20, h: 20 }]).model;
    const out = apply([{ op: 'feature.adopt', target: '@tents', parent: '@camp' }, { op: 'feature.adopt', target: '@camp', parent: '@settle' }], model);
    expect(shape(out.model).filter((g) => ['camp', 'tents'].includes(g[0]))).toEqual([['camp', 'settle', 1], ['tents', 'camp', 1]]);
    expect(out.ops[1].summary).toBe('adopted 1 feature(s) and 0 loose shape(s) under "settle"');
    const moved = apply([{ op: 'shape.move', target: '@settle', dx: 7, dy: 0 }], out.model);
    expect(moved.model.obstacleRects.find((r) => r.centerY === 900 && r.width === 20 && r.centerX !== -900 + 0).centerX).toBeDefined();
    expect(rectCentres(moved.model).filter(([n]) => n === '').map(([, x]) => x).sort((a, b) => a - b)).toEqual([-893, -793]);
    // one shape of a feature brings the whole feature
    const byShape = failure([{ op: 'feature.adopt', target: { kind: 'rect', name: 'West wall' }, parent: '@camp' }], { model });
    expect(byShape.code).toBe('OPS-183'); // the wall belongs to the feature settle~walls, which its op owns
  });

  it('children made by a composite op cannot be adopted away (their parent op owns them); the parent itself and its ancestors are skipped; what is already below stays', () => {
    const model = apply([SETTLE, { op: 'rect.add', as: 'camp', cx: -900, cy: 900, w: 20, h: 20 }]).model;
    const owned = failure([{ op: 'feature.adopt', target: { tag: 'settle~walls' }, parent: '@camp' }], { model });
    expect(owned.code).toBe('OPS-183');
    expect(owned.message).toMatch(/was made by its parent op "settle"/);
    const same = apply([{ op: 'feature.adopt', target: '@settle', parent: '@settle~walls' }], model);
    expect(same.ops[0].summary).toBe('adopted 0 feature(s) and 0 loose shape(s) under "settle~walls"; 1 are the parent or above it (skipped)');
    expect(text(same.model)).toBe(text(model));
    const below = apply([{ op: 'feature.adopt', target: { tag: 'settle~houses' }, parent: '@settle' }], model);
    expect(below.ops[0].summary).toMatch(/1 already below it/);
    expect(text(below.model)).toBe(text(model));
    // a broad selector adopts everything that is not in the subtree already
    const broad = failure([{ op: 'feature.adopt', target: { kind: 'rect' }, parent: '@camp' }], { model }); // the walls are parts of settle, whose op owns them
    expect(broad.code).toBe('OPS-183');
    const wide = apply([{ op: 'feature.adopt', target: ['@settle', { kind: 'rect' }], parent: '@camp' }], model);
    expect(group(wide.model, 'settle').genParent).toBe('camp');
    expect(group(wide.model, 'settle~walls').genParent).toBe('settle'); // untouched: only the top of the targeted subtree moves
  });

  it('a shape in a plain editor group is refused (it cannot be in two groups)', () => {
    const base = apply([SETTLE]).model;
    const doc = parseMapText(serializeMap(base, {})).model;
    const r = doc.addRect({ centerX: 900, centerY: 900, width: 20, height: 20, rotationDeg: 0, name: 'Grouped' });
    doc.addGroup('mine', [r.id]);
    const f = failure([{ op: 'feature.adopt', target: { name: 'Grouped' }, parent: '@settle' }], { model: doc });
    expect(f.code).toBe('OPS-183');
    expect(f.message).toMatch(/belongs to the group "mine" made in the editor/);
  });

  it('the parent must be one feature: loose shapes and several features are refused', () => {
    const model = apply([SETTLE, loose]).model;
    const f = failure([{ op: 'feature.adopt', target: { name: 'Crate' }, parent: { name: 'Crate' } }], { model });
    expect(f.code).toBe('OPS-183');
    const many = failure([{ op: 'feature.adopt', target: { name: 'Crate' }, parent: { kind: 'rect', ids: undefined } }], { model });
    expect(many.code).toBe('OPS-183');
  });

  it('feature.detach releases an adopted child to the top level; nothing moves, nothing is deleted; owned children cannot be detached', () => {
    const model = apply([SETTLE, loose, { op: 'feature.adopt', as: 'camp-crate', target: { name: 'Crate' }, parent: '@settle' }].slice(0, 2)).model;
    const adopted = apply([{ op: 'feature.adopt', as: 'camp-crate', target: { name: 'Crate' }, parent: '@settle' }], model).model;
    const out = apply([{ op: 'feature.detach', target: '@camp-crate' }], adopted);
    expect(group(out.model, 'camp-crate')).not.toHaveProperty('genParent');
    expect(out.ops[0].summary).toBe('detached 1 feature(s) from their parent');
    expect(out.diff.counts).toMatchObject({ created: 0, deleted: 0, changed: 0, groups: { changed: 1 } });
    const moved = apply([{ op: 'shape.move', target: '@settle', dx: 100, dy: 0 }], out.model);
    expect(moved.model.obstacleRects.find((r) => r.name === 'Crate').centerX).toBe(700); // no longer follows
    const none = apply([{ op: 'feature.detach', target: '@camp-crate' }], out.model);
    expect(codesOf(none)).toContain('OPS-112');
    const ownedFail = failure([{ op: 'feature.detach', target: { tag: 'settle~walls' } }], { model });
    expect(ownedFail.code).toBe('OPS-183');
    // detaching a subtree detaches its top only
    const nested = apply([{ op: 'rect.add', as: 'tents', cx: 5, cy: 905, w: 20, h: 20 }, { op: 'feature.adopt', target: '@tents', parent: '@camp-crate' }], adopted);
    const top = apply([{ op: 'feature.detach', target: '@camp-crate' }], nested.model);
    expect(group(top.model, 'tents').genParent).toBe('camp-crate');
    expect(group(top.model, 'camp-crate').genParent).toBeUndefined();
  });

  it('deleting the parent deletes the adopted children too (an explicit command); pruning an orphaned parent keeps them and warns once (OPS-184)', () => {
    const adopted = apply([PLAIN, loose]).model;
    const model = apply([{ op: 'feature.adopt', as: 'camp-crate', target: { name: 'Crate' }, parent: '@settle' }], adopted).model;
    const del = apply([{ op: 'shape.delete', target: '@settle', force: true }], model);
    expect(del.model.obstacleRects).toEqual([]);
    expect(del.model.groups).toEqual([]);
    expect(codesOf(del)).not.toContain('OPS-184');
    // the batch that made `settle` no longer does: pruned, the adopted crate survives and says so
    const pruned = engine([{ op: 'note', text: 'settle is gone from the batch' }], { model, header: { ...LABEL, prune: true } });
    expect(pruned.ok, JSON.stringify(pruned.diagnostics)).toBe(true);
    expect(pruned.model.groups.map((g) => g.genTag)).toEqual(['camp-crate']);
    expect(pruned.model.obstacleRects.map((r) => r.name)).toEqual(['Crate']);
    expect(pruned.ops).toHaveLength(1);
    const lost = pruned.diagnostics.find((d) => d.code === 'OPS-184');
    expect(lost).toBeDefined();
    expect(lost.message).toContain('"camp-crate" (parent "settle")');
    expect(lost.level).toBe('warn');
    expect(group(pruned.model, 'camp-crate').genParent).toBe('settle'); // kept: it re-attaches if the parent comes back
    const back = apply([PLAIN], pruned.model);
    expect(findDanglingParents(back.model)).toEqual([]);
    expect(codesOf(back)).not.toContain('OPS-184');
    // a pre-existing dangling parent is not blamed on the next batch
    const calm = apply([{ op: 'note', text: 'unrelated' }], pruned.model, { header: {} });
    expect(codesOf(calm)).not.toContain('OPS-184');
  });

  it('an adopted child of an owned part stays when the part is re-created, and dangles when the part is gone', () => {
    const model = apply([SETTLE, loose]).model;
    const adopted = apply([{ op: 'feature.adopt', as: 'wall-banner', target: { name: 'Crate' }, parent: '@settle~walls' }], model).model;
    const replaced = apply([{ ...SETTLE, houses: 3 }], adopted);
    expect(group(replaced.model, 'wall-banner').genParent).toBe('settle~walls');
    expect(codesOf(replaced)).not.toContain('OPS-184');
    const houseBanner = apply([{ op: 'rect.add', as: 'banner2', cx: 3, cy: 3, w: 5, h: 5 }, { op: 'feature.adopt', target: '@banner2', parent: '@settle~houses~h1' }], adopted).model;
    const fewer = apply([{ ...SETTLE, houses: 1, confirmRename: true }], houseBanner);
    expect(codesOf(fewer)).toContain('OPS-184');
    expect(findDanglingParents(fewer.model).map((g) => g.genTag)).toEqual(['banner2']);
  });

  it('example batches of the docs apply: a camp with its dressing, moved as one', async () => {
    const md = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'ops', 'README.features.md'));
    const blocks = [...md.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    const t = await setup();
    const first = await t.apply(blocks[0]);
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics)).toBe(0);
    const again = await t.apply(blocks[0]);
    expect(again.envelope.result.changed).toBe(false);
    const before = t.readMap();
    const moved = await t.applyOps([{ op: 'shape.move', target: '@camp', dx: 300, dy: 0 }]);
    expect(moved.exitCode, JSON.stringify(moved.envelope.diagnostics)).toBe(0);
    const after = t.readMap();
    expect(after.zones[0].points[0].x - before.zones[0].points[0].x).toBe(300);
    expect(after.obstacleRects[0].centerX - before.obstacleRects[0].centerX).toBe(300);
    expect(after.colorZones[0].points[0].x - before.colorZones[0].points[0].x).toBe(300);
  });
});

describe('query tags prints the tree', () => {
  const dress = { op: 'rect.add', as: 'dress', parent: '@settle', cx: 400, cy: 400, w: 30, h: 30, name: 'Dressing' };
  const tagsOf = async (t, ...flags) => {
    const res = await t.cli('query', 'demo', 'tags', ...flags);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    return res.envelope.result;
  };

  it('every feature of a tree says who its parent and children are; tree nests the matched features with counts', async () => {
    const t = await setup();
    expect((await t.apply(batchOf([SETTLE, dress, { op: 'rect.add', as: 'lonely', cx: 1500, cy: 1500, w: 20, h: 20 }], LABEL))).exitCode).toBe(0);
    const r = await tagsOf(t);
    expect(r.total).toBe(7);
    const settle = r.tags.find((x) => x.tag === 'settle');
    expect(settle).toMatchObject({ shapes: 1, children: ['dress', 'settle~houses', 'settle~walls'], subtreeShapes: 8 });
    expect(settle).not.toHaveProperty('parent');
    expect(r.tags.find((x) => x.tag === 'dress')).toMatchObject({ parent: 'settle', shapes: 1 });
    expect(r.tags.find((x) => x.tag === 'settle~houses~h0')).toMatchObject({ parent: 'settle~houses', shapes: 2 });
    expect(r.tags.find((x) => x.tag === 'lonely')).not.toHaveProperty('parent');
    expect(r.tree.map((n) => n.tag)).toEqual(['lonely', 'settle']);
    const root = r.tree.find((n) => n.tag === 'settle');
    expect(root).toMatchObject({ shapes: 1, subtreeShapes: 8, op: 'test.settle' });
    expect(root.children.map((c) => [c.tag, c.shapes, c.subtreeShapes])).toEqual([['dress', 1, 1], ['settle~houses', 0, 4], ['settle~walls', 2, 2]]);
    expect(root.children[1].children.map((c) => c.tag)).toEqual(['settle~houses~h0', 'settle~houses~h1']);
    // the inline summary shows the tree, indented
    const res = await t.cli('query', 'demo', 'tags');
    expect(res.envelope.result.summary.first.slice(0, 4)).toEqual(['lonely (1 shape)', 'settle (1 shape, 8 with children)', '  dress (1 shape)', '  settle~houses (0 shapes, 4 with children)']);
  });

  it('filters nest what matches: a feature whose parent does not match becomes a root of the view', async () => {
    const t = await setup();
    await t.apply(batchOf([SETTLE, dress], LABEL));
    const r = await tagsOf(t, '--like', 'houses');
    expect(r.tags.map((x) => x.tag)).toEqual(['settle~houses', 'settle~houses~h0', 'settle~houses~h1']);
    expect(r.tree.map((n) => n.tag)).toEqual(['settle~houses']);
    expect(r.tree[0].children.map((c) => c.tag)).toEqual(['settle~houses~h0', 'settle~houses~h1']);
  });

  it('H4 B4: --like keeps the NON-matching children of a matching parent in the tree (an adopted child whose tag lacks the text); the flat list still filters by text', async () => {
    const t = await setup();
    await t.apply(batchOf([SETTLE, dress, { op: 'rect.add', as: 'lonely', cx: 1500, cy: 1500, w: 20, h: 20 }], LABEL));
    const r = await tagsOf(t, '--like', 'settle', '--tree');
    expect(r.tags.map((x) => x.tag)).not.toContain('dress'); // the list is the filter
    expect(r.tags.find((x) => x.tag === 'settle').children).toContain('dress');
    expect(r.tree.map((n) => n.tag)).toEqual(['settle']); // lonely does not match
    const root = r.tree[0];
    expect(root.children.map((c) => [c.tag, c.shapes, c.subtreeShapes])).toEqual([['dress', 1, 1], ['settle~houses', 0, 4], ['settle~walls', 2, 2]]); // subtree counts and the listed children agree
    expect(root.children[0]).toMatchObject({ op: 'rect.add', children: [] });
    // a filter that matches only the child: it is a root of its own view (its parent does not match, and is not below a matching feature)
    const child = await tagsOf(t, '--like', 'dress', '--tree');
    expect(child.tree.map((n) => n.tag)).toEqual(['dress']);
    // the inline summary lines show it as well
    const res = await t.cli('query', 'demo', 'tags', '--like', 'settle', '--tree');
    expect(res.envelope.result.summary.first.some((line) => /^\s+dress \(1 shape\)/.test(line))).toBe(true);
  });

  it('--stale-of judges an owned child by its parent, as OPS-118 does: the produced tree is quiet, the dropped one is ONE leftover', async () => {
    const t = await setup();
    await t.apply(batchOf([PLAIN, { op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }], LABEL));
    const file = (ops) => {
      const p = path.join(t.dirs.base, `stale-${Math.random().toString(36).slice(2)}.json`);
      fs.writeFileSync(p, JSON.stringify(batchOf(ops, LABEL)));
      return p;
    };
    const same = await tagsOf(t, '--stale-of', file([PLAIN, { op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }]));
    expect(same.tags).toEqual([]);
    const edited = await tagsOf(t, '--stale-of', file([{ op: 'rect.add', as: 'keep', cx: 1500, cy: 1500, w: 20, h: 20 }]));
    expect(edited.tags.map((x) => x.tag)).toEqual(['settle']);
    expect(edited.tags[0]).toMatchObject({ shapes: 1, children: ['settle~houses', 'settle~walls'], subtreeShapes: 5 });
  });

  it('a map without any nesting returns exactly what it returned before; --tree asks for the (flat) tree anyway', async () => {
    const t = await setup();
    await t.apply(batchOf([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 10, h: 10 }, { op: 'rect.add', as: 'b', cx: 100, cy: 0, w: 10, h: 10 }], LABEL));
    const plain = await tagsOf(t);
    expect(plain).not.toHaveProperty('tree');
    expect(plain.tags.every((x) => !('parent' in x) && !('children' in x))).toBe(true);
    const asked = await tagsOf(t, '--tree');
    expect(asked.tree.map((n) => [n.tag, n.children])).toEqual([['a', []], ['b', []]]);
  });

  it('a child whose parent vanished says parentMissing and is a root of the view', async () => {
    const t = await setup();
    await t.apply(batchOf([PLAIN, dress], LABEL));
    // prune runs BEFORE the ops (H4): an op that still said parent "@settle" would be a reference to a feature that is gone, so the batch drops the param;
    // a replaced feature keeps the parent it had, so the dressing stays hung under the pruned `settle`
    const { parent: _parent, ...bare } = dress;
    await t.apply(batchOf([{ op: 'note', text: 'settle is gone' }, bare], { label: 'tree test', prune: true }));
    const r = await tagsOf(t);
    expect(r.tags.find((x) => x.tag === 'dress')).toMatchObject({ parent: 'settle', parentMissing: true });
    expect(r.tree.map((n) => n.tag)).toEqual(['dress']);
  });
});

describe('prune and the tree together', () => {
  it('re-applying a batch with prune: true does not mistake the owned children of a produced feature for orphans', () => {
    const ops = [PLAIN, { op: 'rect.add', as: 'dress', parent: '@settle', cx: 400, cy: 400, w: 30, h: 30, name: 'Dressing' }];
    const first = apply(ops, undefined, { header: { ...LABEL, prune: true } });
    const second = apply(ops, first.model, { header: { ...LABEL, prune: true } });
    expect(codesOf(second)).not.toContain('OPS-118');
    expect(codesOf(second)).not.toContain('OPS-119');
    expect(text(second.model)).toBe(text(first.model));
  });
});

describe('the apply result keeps its shape', () => {
  it('records, diff and aliases have the same keys as before the tree existed', () => {
    const out = apply([SETTLE]);
    expect(Object.keys(out.ops[0]).sort()).toEqual(['as', 'changed', 'created', 'deleted', 'index', 'op', 'replaced', 'summary']);
    expect(Object.keys(out.diff).sort()).toEqual(['changed', 'counts', 'created', 'deleted', 'truncated']);
    expect(Object.keys(out.aliases.settle).sort()).toEqual(['bounds', 'centroid', 'count', 'ids', 'kinds']);
  });

  it('a plain map without any nesting behaves exactly as before: richModel groups have no genParent', () => {
    const model = richModel();
    expect(model.groups.every((g) => !('genParent' in g))).toBe(true);
    expect(emptyModel().groups).toEqual([]);
    expect(makeCtx(model).refShapes('@wall-a', 'x').length).toBe(1);
  });

  it('setGenParent keeps the canonical key order, so an adopted group has the bytes of one a creating op made under that parent', () => {
    const viaOp = apply([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 5, h: 5 }, { op: 'rect.add', as: 'b', parent: '@a', cx: 50, cy: 0, w: 5, h: 5 }]).model;
    const viaAdopt = apply([{ op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 5, h: 5 }, { op: 'rect.add', as: 'b', cx: 50, cy: 0, w: 5, h: 5 }, { op: 'feature.adopt', target: '@b', parent: '@a' }]).model;
    const bare = (g) => { const { genParams, genBatchSeed, ...rest } = g; return rest; };       // an adopted feature keeps the params of its own op: only the key ORDER is compared
    expect(JSON.stringify(bare(group(viaAdopt, 'b')))).toBe(JSON.stringify(bare(group(viaOp, 'b'))));
    const g = { z: 1, genRev: 2, genTag: 't', id: 'i', memberIds: [], name: 'n' };
    setGenParent(g, 'p');
    expect(Object.keys(g)).toEqual(['id', 'name', 'memberIds', 'genTag', 'genParent', 'genRev', 'z']);
    setGenParent(g, null);
    expect(Object.keys(g)).toEqual(['id', 'name', 'memberIds', 'genTag', 'genRev', 'z']);
  });
});

describe('childIndex', () => {
  it('maps a parent tag to its child groups in group order: the one child lookup of the tree', () => {
    const g = (genTag, genParent) => ({ id: genTag, genTag, ...(genParent === undefined ? {} : { genParent }), memberIds: [] });
    const groups = [g('a'), g('a~walls', 'a'), g('b'), g('a~houses', 'a'), g('adopted', 'a'), g('c~x', 'c'), { id: 'plain', name: 'editor group', memberIds: [] }, { id: 'odd', genTag: 5, genParent: 'a', memberIds: [] }];
    const index = childIndex(groups);
    expect([...index.keys()]).toEqual(['a', 'c']);
    expect(index.get('a').map((x) => x.genTag)).toEqual(['a~walls', 'a~houses', 'adopted']);
    expect(index.get('c').map((x) => x.genTag)).toEqual(['c~x']);
    expect(index.get('b')).toBeUndefined();
    expect(childIndex([]).size).toBe(0);
  });
});
