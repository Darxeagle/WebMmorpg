// The batch engine on its own: transactions at the library level, diffs, canonical output, error plumbing,
// the seeded id shadow and the per-op random streams.

import { describe, it, expect } from 'vitest';
import { defineOps } from '../../lib/ops/registry.js';
import { snapshotModel, diffSnapshots } from '../../lib/doc/diff.js';
import { makeCtx, engine, richModel, emptyModel, text, reload, thrown } from './helpers.js';

const meadow = { op: 'colorZone.add', as: 'meadow', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 150 }, color: '#88aa55' };

defineOps([
  {
    name: 'test.boom',
    kind: 'meta',
    summary: 'throws a plain TypeError (an internal bug) for engine tests',
    params: {},
    example: { op: 'test.boom' },
    run() {
      throw new TypeError('kaboom');
    },
  },
  {
    name: 'test.async',
    kind: 'meta',
    summary: 'returns a promise (a bug: ops must be synchronous) for engine tests',
    params: {},
    example: { op: 'test.async' },
    run() {
      return Promise.resolve({});
    },
  },
  {
    name: 'test.ids',
    kind: 'create',
    summary: 'creates two rects and records their ids for engine tests',
    params: {},
    example: { op: 'test.ids', as: 'ids' },
    run(ctx) {
      ctx.emit.rect({ cx: 0, cy: 0, w: 10, h: 10 });
      ctx.emit.rect({ cx: 50, cy: 0, w: 10, h: 10 });
    },
  },
]);

describe('engine: failure handling', () => {
  it('stops at the first failing op, names it, keeps the warnings of the ops before it, reports no model', () => {
    const out = engine([
      { op: 'rect.add', cx: 0, cy: 0, w: 10, h: 10 }, // warns OPS-104 (no as)
      { op: 'zone.add', as: 'z', name: 'Bad', shape: [[0, 0], [10, 10], [10, 0], [0, 10]] },
      { op: 'rect.add', as: 'never', cx: 0, cy: 0, w: 10, h: 10 },
    ]);
    expect(out.ok).toBe(false);
    expect(out.model).toBeUndefined();
    expect(out.diagnostics.map((d) => d.code)).toEqual(['OPS-104', 'OPS-009']);
    expect(out.diagnostics[1].where).toMatchObject({ kind: 'polygon' });
  });

  it('an internal exception is CLI-006 naming the op and still ends the batch cleanly (no leaked id shadow)', () => {
    const before = crypto.randomUUID();
    const out = engine([{ op: 'note', text: 'fine' }, { op: 'test.boom' }]);
    expect(out.ok).toBe(false);
    expect(out.diagnostics[0]).toMatchObject({ code: 'CLI-006', where: { kind: 'op', index: 1, name: 'test.boom' } });
    expect(out.diagnostics[0].message).toBe('internal error in ops[1] test.boom: kaboom');
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    expect(a).not.toBe(b);
    expect(before).not.toBe(a);
  });

  it('an op that returns a promise is a bug (the id shadow must stay synchronous) and is reported as one', () => {
    const out = engine([{ op: 'test.async' }]);
    expect(out.ok).toBe(false);
    expect(out.diagnostics[0].code).toBe('CLI-006');
    expect(out.diagnostics[0].message).toMatch(/synchronous/);
    expect(crypto.randomUUID()).not.toBe(crypto.randomUUID());
  });

  it('the caller keeps its model untouched in the apply flow because the engine works on the copy it is given', () => {
    const base = richModel();
    const snapshot = text(base);
    const out = engine([{ op: 'shape.move', target: { kind: 'rect' }, dx: 5, dy: 5 }, { op: 'shape.delete', target: { name: 'Nobody' } }], { model: base });
    expect(out.ok).toBe(false);
    expect(text(base)).toBe(snapshot);
  });
});

describe('engine: results', () => {
  it('reports the NET diff: a shape created and deleted inside the batch does not show up', () => {
    const out = engine([
      { op: 'rect.add', as: 'tmp', cx: 0, cy: 0, w: 10, h: 10 },
      { op: 'shape.delete', target: '@tmp' },
      meadow,
    ]);
    expect(out.diff.counts).toMatchObject({ created: 1, changed: 0, deleted: 0 });
    expect(out.diff.created[0]).toMatchObject({ kind: 'colorZone' });
    expect(out.ops.map((o) => o.summary)).toEqual(['created 1 rect', 'deleted 1 shape(s)', 'created 1 colorZone']);
  });

  it('per-op records say what each op created / changed / deleted and whether it replaced a feature', () => {
    const first = engine([meadow, { op: 'shape.set', target: '@meadow', fields: { shade: 'meadow' } }]);
    expect(first.ops[0]).toMatchObject({ index: 0, op: 'colorZone.add', as: 'meadow', created: { colorZone: 1 }, changed: {}, replaced: false });
    expect(first.ops[1]).toMatchObject({ op: 'shape.set', as: null, created: {}, changed: { colorZone: 1 }, summary: 'set shade on 1 shape(s)' });
    const second = engine([meadow], { model: first.model });
    expect(second.ops[0].replaced).toBe(true);
    expect(second.diff.counts.changed).toBe(1); // the shade set by shape.set was dropped with the replaced shape
    expect(second.diff.changed[0].fields).toEqual(['shade']);
  });

  it('aliases come back with count, kinds, ids, bounds and centroid', () => {
    const out = engine([meadow, { op: 'spawn.set', as: 'sp', at: [10, 20] }]);
    expect(out.aliases.meadow).toMatchObject({ count: 1, kinds: { colorZone: 1 } });
    expect(out.aliases.meadow.bounds).toEqual({ minX: -300, minY: -150, maxX: 300, maxY: 150 });
    expect(out.aliases.meadow.centroid).toEqual({ x: 0, y: 0 });
    expect(out.aliases.sp).toMatchObject({ count: 1, kinds: { point: 1 }, centroid: { x: 10, y: 20 } });
    expect(out.aliases.sp.bounds).toEqual({ minX: 10, minY: 20, maxX: 10, maxY: 20 });
  });

  it('every coordinate of the result is a whole number even when the input was not', () => {
    const out = engine([
      { op: 'rect.add', as: 'r', cx: 10.5, cy: 20.4, w: 33.3, h: 12.7, rot: 7 },
      { op: 'polygon.add', as: 'p', shape: [[0.4, 0.6], [100.5, 0.2], [100.5, 100.5]] },
      { op: 'road.add', as: 'road', path: [[0.4, 0.4], [100.7, 50.2], [300.1, 20.9]], width: 20.4, color: '#b59b6a', smooth: true },
      { op: 'point.add', as: 'pt', name: 'P', kind: 'Marker', at: [3.5, 4.5] },
    ]);
    const m = out.model;
    const ints = (pts) => pts.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y));
    expect(ints(m.obstaclePolygons[0].points)).toBe(true);
    expect(ints(m.colorZones[0].points) && ints(m.colorZones[0].road.path)).toBe(true);
    expect(Number.isInteger(m.colorZones[0].road.width)).toBe(true);
    expect([m.obstacleRects[0].centerX, m.obstacleRects[0].centerY, m.obstacleRects[0].width, m.obstacleRects[0].height]).toEqual([11, 20, 33, 13]);
    expect([m.points[0].x, m.points[0].y]).toEqual([4, 5]);
    // and the result is a fixed point of save/load: reloading changes nothing
    expect(text(reload(m))).toBe(text(m));
  });

  it('keeps extras (top-level unknown keys) verbatim', () => {
    const extras = { futureLayer: { a: [1, 2] } };
    const out = engine([meadow], { extras });
    expect(out.extras).toEqual(extras);
  });

  it('the stats count ops, created shapes and vertices', () => {
    const out = engine([meadow, { op: 'zone.add', as: 'z', name: 'Z', shape: { type: 'regular', cx: 0, cy: 800, r: 100, sides: 6 } }]);
    expect(out.stats).toMatchObject({ ops: 2, created: 2, changed: 0, deleted: 0, territoryPolicy: 'default' });
    expect(out.stats.vertices).toBe(48 + 6);
  });
});

describe('engine: deterministic ids and streams', () => {
  it('ids come from the op scope: same ids for the same "as" in any batch, and unique within the map', () => {
    const a = engine([{ op: 'test.ids', as: 'pair' }]);
    const b = engine([{ op: 'note', text: 'x' }, { op: 'test.ids', as: 'pair' }]);
    expect(a.model.obstacleRects.map((r) => r.id)).toEqual(b.model.obstacleRects.map((r) => r.id));
    const noAs1 = engine([{ op: 'test.ids' }]);
    const noAs2 = engine([{ op: 'test.ids' }]);
    expect(noAs1.model.obstacleRects.map((r) => r.id)).toEqual(noAs2.model.obstacleRects.map((r) => r.id));
    expect(noAs1.model.obstacleRects.map((r) => r.id)).not.toEqual(a.model.obstacleRects.map((r) => r.id));
    const twice = engine([{ op: 'test.ids' }], { model: noAs1.model });
    expect(new Set(twice.model.obstacleRects.map((r) => r.id)).size).toBe(4); // an op without "as" adds again, never reusing an id
  });

  it('ctx.rng / ctx.rngFor are deterministic per (seedKey, label) and independent of each other', () => {
    const a = makeCtx(emptyModel(), { seedKey: '7:@x:0' });
    const b = makeCtx(emptyModel(), { seedKey: '7:@x:0' });
    const c = makeCtx(emptyModel(), { seedKey: '7:@y:0' });
    const draw = (rng) => [rng.next(), rng.next(), rng.next()];
    expect(draw(a.rng)).toEqual(draw(b.rng));
    expect(draw(a.rngFor('shape'))).toEqual(draw(b.rngFor('shape')));
    expect(draw(a.rngFor('shape'))).toEqual(draw(a.rngFor('shape'))); // a fresh stream per call
    expect(draw(a.rngFor('shape'))).not.toEqual(draw(a.rngFor('other')));
    expect(draw(a.rng)).not.toEqual(draw(c.rng));
  });

  it('the seed precedence of R2_PLUMBING 8, once: a node seed pins the stream (independent of batch and op), else the node belongs to the op key and its label', () => {
    const draw = (rng) => [rng.next(), rng.next(), rng.next()];
    const a = makeCtx(emptyModel(), { seedKey: '7:@x:0' });
    const other = makeCtx(emptyModel(), { seedKey: '9:@y:3' });
    // pinned: same kind + seed => same stream under any op key, other kind or other seed => another stream
    expect(draw(a.pinnedRng('blob', 5, 'shape:a'))).toEqual(draw(other.pinnedRng('blob', 5, 'shape:zzz')));
    expect(draw(a.pinnedRng('blob', 5, 'x'))).not.toEqual(draw(a.pinnedRng('blob', 6, 'x')));
    expect(draw(a.pinnedRng('blob', 5, 'x'))).not.toEqual(draw(a.pinnedRng('massif', 5, 'x')));
    // unpinned: the op's own stream for the label (rngFor), so it follows the op key and the label
    expect(draw(a.pinnedRng('blob', undefined, 'shape:a'))).toEqual(draw(a.rngFor('shape:a')));
    expect(draw(a.pinnedRng('blob', undefined, 'shape:a'))).not.toEqual(draw(other.pinnedRng('blob', undefined, 'shape:a')));
    expect(draw(a.pinnedRng('blob', undefined, 'shape:a'))).not.toEqual(draw(a.pinnedRng('blob', undefined, 'shape:b')));
    // keys and noise fields follow the same rule
    expect(a.pinnedKey('ragged', 3, 'rel')).toBe('ragged:3');
    expect(a.pinnedKey('ragged', undefined, 'rel')).toBe('ragged:7:@x:0:rel');
    expect(a.pinnedNoise('rings', 3, 'k').fbm2(2, 1.3, 2.7)).toBe(other.pinnedNoise('rings', 3, 'z').fbm2(2, 1.3, 2.7));
    expect(a.pinnedNoise('rings', undefined, 'k').fbm2(2, 1.3, 2.7)).not.toBe(other.pinnedNoise('rings', undefined, 'k').fbm2(2, 1.3, 2.7));
    expect(a.pinnedSeed(4)).toBe(4);
    expect(a.pinnedSeed(undefined)).toBe('7:@x:0');
    expect(a.pinnedSeed(0)).toBe(0); // 0 is a seed
  });

  it('ctx.fail / ctx.warn prefix the message with ops[i] name, fill where and the default hint, and keep ASCII', () => {
    const ctx = makeCtx(emptyModel(), { index: 4, opName: 'zone.add' });
    const err = thrown(() => ctx.fail('OPS-010', 'name ' + String.fromCharCode(0xe9) + ' taken'));
    expect(err.message).toBe('ops[4] zone.add: name \\u00e9 taken');
    expect(err.where).toEqual({ kind: 'op', index: 4, name: 'zone.add' });
    expect(err.hint).toMatch(/unique/);
    ctx.warn('OPS-103', 'rounded', { where: { kind: 'rect', id: 'r1', x: 1, y: 2 } });
    expect(ctx.diagnostics[0]).toMatchObject({ level: 'warn', code: 'OPS-103', where: { kind: 'rect', id: 'r1', x: 1, y: 2 } });
    expect(ctx.diagnostics[0].hint).toMatch(/whole-degree/);
  });
});

describe('diff', () => {
  it('created / changed (fields) / deleted by id; reorder is "order"; unrelated shifts are not changes', () => {
    const m = richModel();
    const before = snapshotModel(m);
    const m2 = reload(m);
    m2.obstacleRects[0].color = '#000000';
    m2.zones.reverse();
    const removed = m2.obstacleRects.splice(1, 1)[0];
    m2.addPoint({ x: 1, y: 1 }, 'New', 'Marker');
    const diff = diffSnapshots(before, snapshotModel(m2));
    expect(diff.created.map((c) => c.name)).toEqual(['New']);
    expect(diff.deleted.map((d) => d.id)).toEqual([removed.id]);
    expect(diff.changed.find((c) => c.kind === 'rect')).toMatchObject({ fields: ['color'] });
    expect(diff.changed.filter((c) => c.kind === 'zone').map((c) => c.fields)).toEqual([['order'], ['order']]);
    const noChange = diffSnapshots(before, snapshotModel(reload(m)));
    expect([noChange.created, noChange.changed, noChange.deleted]).toEqual([[], [], []]);
    expect(noChange.groups).toEqual({ created: 0, changed: 0, deleted: 0 });
  });

  it('removing an earlier shape does not mark the later ones as moved', () => {
    const m = richModel();
    const before = snapshotModel(m);
    const m2 = reload(m);
    m2.obstacleRects.shift();
    const diff = diffSnapshots(before, snapshotModel(m2));
    expect(diff.changed).toEqual([]);
    expect(diff.deleted).toHaveLength(1);
  });

  it('group changes are counted separately from shapes', () => {
    const m = richModel();
    const before = snapshotModel(m);
    const m2 = reload(m);
    m2.groups[0].name = 'renamed';
    m2.groups.pop();
    const diff = diffSnapshots(before, snapshotModel(m2));
    expect(diff.groups).toEqual({ created: 0, changed: 1, deleted: 1 });
    expect(diff.changed).toEqual([]);
  });
});

describe('feature slots across arrays', () => {
  it('a feature made of several arrays keeps the slot in each array when replaced', () => {
    const base = [
      { op: 'colorZone.add', as: 'a', shape: { type: 'territory' }, color: '#111111' },
      { op: 'rect.add', as: 'r0', cx: 0, cy: 0, w: 10, h: 10 },
      { op: 'shape.duplicate', as: 'dup', target: ['@a', '@r0'], count: 1, offset: { dx: 100, dy: 0 } },
    ];
    const first = engine(base);
    expect(first.model.colorZones).toHaveLength(2);
    expect(first.model.obstacleRects).toHaveLength(2);
    // shapes created after the feature, then the same batch again
    const model = reload(first.model);
    model.colorZones.push({ id: 'late-cz', name: 'late', color: '#222222', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }] });
    model.obstacleRects.push({ id: 'late-rect', name: 'late', centerX: 0, centerY: 0, width: 1, height: 1, rotationDeg: 0 });
    const second = engine(base, { model });
    expect(second.model.colorZones.map((z) => z.id)).toEqual([...first.model.colorZones.map((z) => z.id), 'late-cz']);
    expect(second.model.obstacleRects.map((r) => r.id)).toEqual([...first.model.obstacleRects.map((r) => r.id), 'late-rect']);
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });
});
