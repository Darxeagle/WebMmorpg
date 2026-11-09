// Replay == fresh build. An op sees only what is ABOVE it in the batch (plus content the batch does not produce): the previous incarnation of a
// feature that a LATER op re-creates is hidden from it (OpContext.hidden, shapeViews(), visibleModel()), so applying a batch twice is the same
// function of its ops as applying it once.

import { describe, it, expect } from 'vitest';
import { defineOps } from '../../lib/ops/registry.js';
import { ownedClosure } from '../../lib/ops/feature.js';
import { contextFor } from '../../lib/validation/context.js';
import { engine, failure, text, richModel } from './helpers.js';

defineOps([
  {
    name: 'test.census',
    kind: 'create',
    summary: 'creates one rect whose width is 10 + the number of rects it can see (shapeViews)',
    params: {},
    example: { op: 'test.census', as: 'census' },
    run(ctx) {
      const seen = ctx.shapeViews().filter((s) => s.kind === 'rect').length;
      ctx.emit.rect({ cx: 0, cy: 0, w: 10 + seen, h: 10 });
      return { details: { seen } };
    },
  },
  {
    name: 'test.censusModel',
    kind: 'create',
    summary: 'creates one rect whose width is 10 + the number of rects and groups in visibleModel()',
    params: {},
    example: { op: 'test.censusModel', as: 'census-model' },
    run(ctx) {
      const m = ctx.visibleModel();
      const seen = { rects: m.obstacleRects.length, groups: m.groups.length, hidden: ctx.hidden.size }; // read BEFORE the op adds its own rect (without hidden content m is the live model)
      ctx.emit.rect({ cx: 0, cy: 0, w: 10 + seen.rects, h: 10 + seen.groups });
      return { details: seen };
    },
  },
]);

defineOps([
  {
    name: 'test.world',
    kind: 'create',
    summary: 'bakes the world as the op sees it (contextFor on visibleModel) and records the merged obstacle count',
    params: {},
    example: { op: 'test.world', as: 'world' },
    run(ctx) {
      const world = contextFor(ctx.visibleModel(), ctx.territory);
      const built = world.built;
      ctx.emit.rect({ cx: 0, cy: -900, w: 10, h: 10, name: 'Probe' });
      return { details: { ok: built.ok, merged: built.ok ? built.value.obstacleEx.length : -1, rects: world.model.obstacleRects.length } };
    },
  },
]);

const late = { op: 'rect.add', as: 'late', cx: 900, cy: 900, w: 40, h: 40 };
const widthOf = (model, name) => model.obstacleRects.find((r) => r.name === name)?.width;

describe('visibility: a batch is the same function of its ops on the first apply and on every re-apply', () => {
  it('a reader placed BEFORE a feature it does not see: applying the batch twice == applying it once (it used to change the second time)', () => {
    const ops = [{ op: 'test.census', as: 'census' }, late];
    const first = engine(ops);
    expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
    expect(first.model.obstacleRects.find((r) => r.height === 10).width).toBe(10); // it saw no rect: "late" comes after it
    const second = engine(ops, { model: first.model });
    expect(second.ok).toBe(true);
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(second.diagnostics.map((d) => d.code)).toContain('OPS-112');
    const third = engine(ops, { model: second.model });
    expect(text(third.model)).toBe(text(first.model));
  });

  it('and the reader sees what is above it: swapping the order changes what it reads, on a fresh build and on a re-apply alike', () => {
    const ops = [late, { op: 'test.census', as: 'census' }];
    const first = engine(ops);
    expect(first.model.obstacleRects.find((r) => r.height === 10).width).toBe(11); // late is above it
    const second = engine(ops, { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
  });

  it('replay == fresh: the map after N applies is the map a fresh build gives (several readers, features of several kinds)', () => {
    const ops = [
      { op: 'test.census', as: 'a' },
      { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' },
      { op: 'test.censusModel', as: 'b' },
      { op: 'polygon.add', as: 'rocks', shape: { type: 'blob', cx: 600, cy: 300, rx: 140, ry: 90, seed: 3 }, color: '#5b5750' },
      { op: 'test.census', as: 'c' },
      { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'regular', cx: -900, cy: 500, r: 200, sides: 8 } },
      late,
    ];
    const fresh = engine(ops);
    expect(fresh.ok, JSON.stringify(fresh.diagnostics)).toBe(true);
    let model = fresh.model;
    for (let i = 0; i < 3; i++) {
      const again = engine(ops, { model });
      expect(again.ok).toBe(true);
      expect(text(again.model)).toBe(text(fresh.model));
      model = again.model;
    }
  });

  it('a reader is not changed by features a LATER op re-creates, even when the map already holds other content', () => {
    const base = richModel('base-', ' Base');
    const ops = [{ op: 'test.census', as: 'census' }, { op: 'rect.add', as: 'base-wall-a', cx: 0, cy: -300, w: 200, h: 30, name: 'Wall A', color: '#7b7468', kind: 'Wall' }];
    const first = engine(ops, { model: base });
    const widthSeen = first.model.obstacleRects.find((r) => r.height === 10).width;
    // base-wall-a exists in the base map and is re-created by the LATER op: it is hidden from the census, wall-b (not re-created) is seen
    expect(widthSeen).toBe(10 + base.obstacleRects.filter((r) => r.name !== 'Wall A').length);
    const second = engine(ops, { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
  });

  it('details come back per op, and tell what the reader saw (ops[i].details)', () => {
    const first = engine([{ op: 'test.census', as: 'a' }, late]);
    expect(first.ops[0].details).toEqual({ seen: 0 });
    const again = engine([{ op: 'test.census', as: 'a' }, late], { model: first.model });
    expect(again.ops[0].details).toEqual({ seen: 0 }); // the second apply sees the same (it used to see "late")
  });

  it('ctx.visibleModel(): without hidden content it is the model itself; with it, hidden shapes and groups are gone from the clone only', () => {
    const ops = [{ op: 'test.censusModel', as: 'b' }, late];
    const first = engine(ops);
    expect(first.ops[0].details).toEqual({ rects: 0, groups: 0, hidden: 0 });
    const second = engine(ops, { model: first.model });
    // "b" itself is gone before it runs; "late" (1 rect, 1 group) is hidden: the clone has neither the rect nor the group, and the live model still has both
    expect(second.ops[0].details).toEqual({ rects: 0, groups: 0, hidden: 1 });
  });

  it('generators can bake and analyse the world as the op sees it: contextFor(ctx.visibleModel(), territory) is the same on the first apply and on a re-apply', () => {
    const ops = [{ op: 'rect.add', as: 'wall', cx: 300, cy: 300, w: 200, h: 40 }, { op: 'test.world', as: 'world' }, late];
    const first = engine(ops);
    expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
    expect(first.ops[1].details).toEqual({ ok: true, merged: 1, rects: 1 }); // the wall, not "late"
    const again = engine(ops, { model: first.model });
    expect(again.ops[1].details).toEqual({ ok: true, merged: 1, rects: 1 }); // "late" exists in the map now and is hidden
    expect(text(again.model)).toBe(text(first.model));
  });

  it('a reference to a feature that only a LATER op makes fails the same way on a fresh build and on a re-apply (it used to succeed on the re-apply)', () => {
    const rock = { op: 'rect.add', as: 'rock', cx: 100, cy: 100, w: 40, h: 40 };
    const ops = [{ op: 'colorZone.add', as: 'halo', shape: { type: 'offset', of: '@rock', delta: 20 }, color: '#111111' }, rock];
    const fresh = failure(ops);
    expect(fresh.code).toBe('OPS-002');
    expect(fresh.hint).toMatch(/defined later in this batch/);
    const built = engine([rock]);
    const replay = failure(ops, { model: built.model });
    expect(replay.code).toBe('OPS-002');
    expect(replay.hint).toMatch(/defined later in this batch/);
  });

  it('selectors do not see hidden shapes either: a select before the re-creating op matches nothing, as on a fresh build', () => {
    const built = engine([late]);
    const ops = [{ op: 'select', as: 'everything', selector: { kind: 'rect' } }, late];
    const fresh = engine(ops);
    const replay = engine(ops, { model: built.model });
    expect(fresh.diagnostics.map((d) => d.code)).toContain('OPS-107');
    expect(replay.diagnostics.map((d) => d.code)).toContain('OPS-107');
    expect(replay.aliases.everything.count).toBe(0);
  });

  it('a batch of 400 creating ops re-applies fast (the hidden set is one pass over the groups per op, not a walk per later op)', () => {
    const ops = Array.from({ length: 400 }, (_, i) => ({ op: 'rect.add', as: `r${i}`, cx: (i % 20) * 120 - 1100, cy: Math.floor(i / 20) * 120 - 1100, w: 40, h: 40 }));
    const first = engine(ops);
    expect(first.ok, JSON.stringify(first.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    const t0 = performance.now();
    const again = engine(ops, { model: first.model });
    const ms = performance.now() - t0;
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(ms).toBeLessThan(8000); // measured about a second; the bound only catches an accidental quadratic walk
  }, 30_000); // (the whole test may take more than the default 5 s while the full suite runs in parallel)

  it('ownedClosure finds the features and the children their ops made at any depth, and ignores adopted children and unknown tags', () => {
    const model = engine([
      { op: 'rect.add', as: 'a', cx: 0, cy: 0, w: 5, h: 5 },
      { op: 'rect.add', as: 'b', parent: '@a', cx: 50, cy: 0, w: 5, h: 5 },
    ]).model;
    expect(ownedClosure(model, ['a']).map((g) => g.genTag)).toEqual(['a']); // b is ADOPTED under a, not made by a's op
    expect(ownedClosure(model, ['a', 'b', 'nope']).map((g) => g.genTag).sort()).toEqual(['a', 'b']);
    expect(ownedClosure(model, [])).toEqual([]);
  });

  it('an op sees its own earlier incarnation? no: it is removed before the op runs, exactly as before', () => {
    const first = engine([{ op: 'test.census', as: 'a' }]);
    const second = engine([{ op: 'test.census', as: 'a' }], { model: first.model });
    expect(second.ops[0].details).toEqual({ seen: 0 });
    expect(second.ops[0].replaced).toBe(true);
    expect(widthOf(second.model, '') ?? 10).toBe(10);
  });
});
