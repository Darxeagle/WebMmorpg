// Provenance on feature groups (genBatch / genOp / genRev) and orphan handling (friction P-F2): re-applying a batch that now
// produces fewer features warns about the old ones (OPS-118) or, with "prune": true, deletes them in the same transaction.

import { describe, it, expect } from 'vitest';
import { engine, setup, batchOf, codes, firstError, text, reload } from './helpers.js';

const rect = (as, cx = 0, extra = {}) => ({ op: 'rect.add', as, cx, cy: 0, w: 40, h: 40, ...extra });
const zone = (as, name, cx = 0) => ({ op: 'zone.add', as, name, shape: { type: 'regular', cx, cy: 600, r: 80, sides: 6 } });
const group = (model, tag) => model.groups.find((g) => g.genTag === tag);

describe('provenance: what a feature remembers about the apply that made it', () => {
  it('a creating op stamps genBatch (the batch label), genOp and genRev on the group, next to genTag and the name', () => {
    const out = engine([rect('crate'), zone('camp', 'Camp A')], { rev: 7, header: { label: 'camps and crates' } });
    expect(group(out.model, 'crate')).toMatchObject({ name: 'crate', genTag: 'crate', genBatch: 'camps and crates', genOp: 'rect.add', genRev: 7 });
    expect(group(out.model, 'camp')).toMatchObject({ genBatch: 'camps and crates', genOp: 'zone.add', genRev: 7 });
    expect(Object.keys(group(out.model, 'crate'))).toEqual(['id', 'name', 'memberIds', 'genTag', 'genBatch', 'genOp', 'genRev', 'genParams', 'genBatchSeed']);
  });

  it('without a rev (a library caller) genRev is left out; without any label genBatch falls back to the given history label', () => {
    expect(group(engine([rect('crate')]).model, 'crate')).not.toHaveProperty('genRev');
    const unlabelled = engine([rect('crate')], { header: { label: '' } });
    expect(group(unlabelled.model, 'crate')).not.toHaveProperty('genBatch');
  });

  it('a map written before provenance existed stays byte-identical on an unchanged re-run (nothing is stamped retroactively), and is stamped when a feature really changes', () => {
    const legacy = { model: reload(engine([rect('crate'), zone('camp', 'Camp A')]).model) };
    for (const g of legacy.model.groups) for (const key of ['genBatch', 'genOp', 'genRev', 'genParams', 'genBatchSeed']) delete g[key]; // what an older toolkit wrote
    expect(Object.keys(group(legacy.model, 'crate'))).toEqual(['id', 'name', 'memberIds', 'genTag']);
    const same = engine([rect('crate'), zone('camp', 'Camp A')], { model: legacy.model, rev: 9, header: { label: 'now labelled' } });
    expect(text(same.model)).toBe(text(legacy.model));
    const moved = engine([rect('crate', 300), zone('camp', 'Camp A')], { model: legacy.model, rev: 9, header: { label: 'now labelled' } });
    expect(group(moved.model, 'crate')).toMatchObject({ genBatch: 'now labelled', genOp: 'rect.add', genRev: 9 });
    expect(group(moved.model, 'camp')).not.toHaveProperty('genRev'); // the untouched feature stays as it was
  });

  it('through apply: genRev is the revision that apply commits; a replay that changes nothing keeps it (and writes nothing)', async () => {
    const t = await setup();
    const batch = batchOf([rect('crate'), zone('camp', 'Camp A')], { label: 'first pass' });
    const r1 = await t.apply(batch);
    expect(t.readMap().groups.map((g) => [g.genTag, g.genBatch, g.genOp, g.genRev])).toEqual([['crate', 'first pass', 'rect.add', r1.envelope.rev], ['camp', 'first pass', 'zone.add', r1.envelope.rev]]);
    const text1 = t.mapText();
    const r2 = await t.apply(batch);
    expect(r2.envelope.result.changed).toBe(false);
    expect(r2.envelope.rev).toBe(r1.envelope.rev);
    expect(t.mapText()).toBe(text1);
  });

  it('a feature whose content changed gets the new rev; the features that did not change keep theirs', async () => {
    const t = await setup();
    const r1 = await t.apply(batchOf([rect('crate'), zone('camp', 'Camp A')], { label: 'pass' }));
    const r2 = await t.apply(batchOf([rect('crate', 300), zone('camp', 'Camp A')], { label: 'pass' }));
    expect(r2.envelope.rev).toBe(r1.envelope.rev + 1);
    const groups = t.readMap().groups;
    expect(groups.find((g) => g.genTag === 'crate').genRev).toBe(r2.envelope.rev);
    expect(groups.find((g) => g.genTag === 'camp').genRev).toBe(r1.envelope.rev);
  });

  it('the same content under another label is not a change: provenance stays, the apply is a no-op', async () => {
    const t = await setup();
    const ops = [rect('crate')];
    await t.apply(batchOf(ops, { label: 'one' }));
    const before = t.mapText();
    const again = await t.apply(batchOf(ops, { label: 'two' }));
    expect(again.envelope.result.changed).toBe(false);
    expect(t.mapText()).toBe(before);
  });

  it('a single --op apply stamps its made-up label (apply rect.add) and never judges orphans', async () => {
    const t = await setup();
    const one = await t.cli('apply', t.id, '--op', JSON.stringify(rect('a')));
    const two = await t.cli('apply', t.id, '--op', JSON.stringify(rect('b', 200)));
    expect(one.exitCode).toBe(0);
    expect(two.exitCode).toBe(0);
    expect(codes(two.envelope)).not.toContain('OPS-118');
    expect(t.readMap().groups.map((g) => [g.genTag, g.genBatch])).toEqual([['a', 'apply rect.add'], ['b', 'apply rect.add']]);
  });
});

describe('orphans: features of an earlier apply of this batch that it no longer produces', () => {
  const three = () => [rect('a'), rect('b', 100), zone('c', 'Camp C', -500)];
  const cliff = (as, cx) => ({ op: 'polygon.add', as, shape: { type: 'rect', cx, cy: 300, w: 80, h: 60 }, color: '#555555' });
  const threeShapes = () => [rect('a'), rect('b', 100), cliff('c', -500)]; // no contract names: prunable
  const two = () => [rect('a'), rect('b', 100)];

  it('warn OPS-118 once (count, where, examples), name the tags, and leave the features in place', () => {
    const first = engine(three(), { rev: 2, header: { label: 'ridges' } });
    const out = engine([rect('a')], { model: first.model, rev: 3, header: { label: 'ridges' } });
    const d = out.diagnostics.find((x) => x.code === 'OPS-118');
    expect(d).toMatchObject({ level: 'warn', count: 2, where: { kind: 'batch', name: 'b' } });
    expect(d.message).toMatch(/2 feature\(s\) \(2 shape\(s\)\) made by earlier applies of the batch "ridges" are no longer produced by it and were left in place: b \(1 shape\), c \(1 shape\)/);
    expect(d.hint).toMatch(/"prune": true/);
    expect(d.examples).toHaveLength(1);
    expect(out.model.obstacleRects).toHaveLength(2); // b is still there
    expect(out.model.zones).toHaveLength(1);
    expect(out.orphans.map((o) => [o.tag, o.op, o.rev, o.shapes])).toEqual([['b', 'rect.add', 2, 1], ['c', 'zone.add', 2, 1]]);
    expect(out.pruned).toBe(false);
  });

  it('nothing is reported when the batch still produces everything, or when the label differs or is empty', () => {
    const first = engine(three(), { rev: 2, header: { label: 'ridges' } });
    expect(codes(engine(three(), { model: first.model, rev: 3, header: { label: 'ridges' } }))).not.toContain('OPS-118');
    expect(codes(engine([rect('z', 800)], { model: first.model, rev: 3, header: { label: 'other batch' } }))).not.toContain('OPS-118');
    expect(codes(engine([rect('z', 800)], { model: first.model, rev: 3, header: { label: '' } }))).not.toContain('OPS-118');
  });

  it('a feature the batch deletes itself is no orphan, and neither is one that a creating op replaced with nothing', () => {
    const first = engine(three(), { rev: 2, header: { label: 'ridges' } });
    const out = engine([rect('a'), { op: 'shape.delete', target: { tag: 'b' } }, { op: 'shape.delete', target: { tag: 'c' }, force: true }], { model: first.model, rev: 3, header: { label: 'ridges' } });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(codes(out)).not.toContain('OPS-118');
  });

  it('"prune": true deletes them in the same transaction, reports OPS-119 and what was deleted in the diff', () => {
    const first = engine(threeShapes(), { rev: 2, header: { label: 'ridges' } });
    const out = engine([rect('a')], { model: first.model, rev: 3, header: { label: 'ridges', prune: true } });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.pruned).toBe(true);
    expect(out.model.obstacleRects.map((r) => out.model.groups.find((g) => g.id === r.groupId).genTag)).toEqual(['a']);
    expect(out.model.obstaclePolygons).toEqual([]);
    expect(out.model.groups.map((g) => g.genTag)).toEqual(['a']);
    expect(out.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 2 });
    expect(out.diff.deleted.map((e) => e.kind).sort()).toEqual(['polygon', 'rect']);
    const d = out.diagnostics.find((x) => x.code === 'OPS-119');
    expect(d).toMatchObject({ level: 'info', count: 2 });
    expect(d.message).toMatch(/pruned 2 feature\(s\)/);
    expect(codes(out)).not.toContain('OPS-118');
  });

  it('the pruned map is exactly the map the smaller batch alone would give (replayable design)', () => {
    const first = engine(threeShapes(), { rev: 2, header: { label: 'ridges' } });
    const pruned = engine(two(), { model: first.model, rev: 3, header: { label: 'ridges', prune: true } });
    const fresh = engine(two(), { rev: 3, header: { label: 'ridges' } });
    expect(pruned.ok, JSON.stringify(pruned.diagnostics)).toBe(true);
    expect(pruned.model.obstacleRects.map((r) => r.id)).toEqual(fresh.model.obstacleRects.map((r) => r.id));
    expect(pruned.model.obstaclePolygons).toEqual([]);
  });

  it('pruning a zone or point that existed before the batch is the name lock (OPS-013) with a prune-specific hint', () => {
    const first = engine([rect('a'), zone('c', 'Camp C')], { rev: 2, header: { label: 'ridges' } });
    const out = engine([rect('a')], { model: first.model, rev: 3, header: { label: 'ridges', prune: true } });
    expect(out.ok).toBe(false);
    const err = out.diagnostics.find((d) => d.level === 'error');
    expect(err).toMatchObject({ code: 'OPS-013' });
    expect(err.message).toMatch(/^prune: would remove or rename zone "Camp C"/);
    expect(err.hint).toMatch(/shape\.delete/);
  });
});

describe('"prune": true converges: the apply that prunes is the apply a fresh build would give (H4 B1 / F1)', () => {
  const crags = { op: 'polygon.add', as: 'crags', shape: { type: 'blob', cx: 0, cy: 0, rx: 900, ry: 700, roughness: 0.2, seed: 4 }, color: '#555555', kind: 'Cliff' };
  const rocks = { op: 'scatter', as: 'rocks', name: 'Rock {n}', count: 60, template: { kind: 'polygon', obstacleKind: 'Rock', shape: { type: 'blob', rx: [26, 52], ryK: [0.6, 0.9], rot: 'any', roughness: 0.35, octaves: 3, n: 20 }, color: ['#6a6054'] } };
  const header = { label: 'rocky', prune: true };
  const rockCount = (model) => model.groups.find((g) => g.genTag === 'rocks').memberIds.length;

  it('an op does not see the feature the same apply prunes: the second apply of the batch changes nothing, byte for byte', () => {
    const first = engine([crags, rocks], { rev: 2, header });
    expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
    const pruned = engine([rocks], { model: first.model, rev: 3, header });
    expect(pruned.ok, JSON.stringify(pruned.diagnostics)).toBe(true);
    expect(pruned.pruned).toBe(true);
    expect(codes(pruned)).toContain('OPS-119');
    const again = engine([rocks], { model: pruned.model, rev: 4, header });
    expect(again.ok, JSON.stringify(again.diagnostics)).toBe(true);
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(codes(again)).toContain('OPS-112');
    expect(text(again.model)).toBe(text(pruned.model));
  });

  it('the pruned map is the map a fresh build of the smaller batch gives (the scatter fills the area the crags used to cover)', () => {
    const first = engine([crags, rocks], { rev: 2, header });
    const pruned = engine([rocks], { model: first.model, rev: 3, header });
    const fresh = engine([rocks], { rev: 3, header });
    expect(pruned.model.obstaclePolygons.map((p) => [p.id, p.points])).toEqual(fresh.model.obstaclePolygons.map((p) => [p.id, p.points]));
    expect(rockCount(pruned.model)).toBe(rockCount(fresh.model));
    // with the crags in place the scatter keeps out of their 900 x 700 blob; without them it does not
    const insideBlob = (p) => p.points.some((q) => (q.x / 900) ** 2 + (q.y / 700) ** 2 < 0.5);
    expect(first.model.obstaclePolygons.filter((p) => p.role === 'scatter').some(insideBlob)).toBe(false);
    expect(pruned.model.obstaclePolygons.filter((p) => p.role === 'scatter').some(insideBlob)).toBe(true);
  });

  it('without "prune" the orphan stays in the map and the ops see it (reported, not hidden): that is the unchanged OPS-118 behaviour', () => {
    const first = engine([crags, rocks], { rev: 2, header: { label: 'rocky' } });
    const kept = engine([rocks], { model: first.model, rev: 3, header: { label: 'rocky' } });
    expect(codes(kept)).toContain('OPS-118');
    expect(kept.model.groups.map((g) => g.genTag)).toContain('crags');
    expect(kept.model.obstaclePolygons.filter((p) => p.role === 'scatter').some((p) => p.points.some((q) => (q.x / 900) ** 2 + (q.y / 700) ** 2 < 0.5))).toBe(false);
  });

  it('a pruned name-locked zone still refuses (OPS-013); the prune is reported once (OPS-119) and its deletions are in the net diff, not in the first op', () => {
    const first = engine([rect('a'), zone('c', 'Camp C')], { rev: 2, header });
    expect(engine([rect('a')], { model: first.model, rev: 3, header }).diagnostics.find((d) => d.level === 'error')).toMatchObject({ code: 'OPS-013' });
    const fine = engine([crags, rect('a')], { rev: 2, header });
    const out = engine([rect('a')], { model: fine.model, rev: 3, header });
    expect(out.diagnostics.filter((d) => d.code === 'OPS-119')).toHaveLength(1);
    expect(out.ops[0].deleted).toEqual({}); // the prune ran before the ops: op 0 (an unchanged rect) deleted nothing itself
    expect(out.diff.counts.deleted).toBe(1);
  });
});

describe('orphans through the apply command', () => {
  it('apply warns, dry run reports without writing, prune deletes in one undo step', async () => {
    const t = await setup();
    const full = batchOf([rect('a'), rect('b', 100), zone('c', 'Camp C', -500)], { label: 'ridges', territory: 'warn' });
    await t.apply(full);
    const small = batchOf([rect('a')], { label: 'ridges' });
    const before = t.mapText();

    const dry = await t.apply(small, '--dry-run');
    expect(dry.envelope.result.orphans.map((o) => o.tag)).toEqual(['b', 'c']);
    expect(dry.envelope.result.pruned).toBe(false);
    expect(t.mapText()).toBe(before);

    const warned = await t.apply(small);
    expect(warned.exitCode).toBe(0);
    expect(codes(warned.envelope)).toContain('OPS-118');
    expect(warned.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });

    const bad = await t.apply({ ...small, prune: true });
    expect(firstError(bad.envelope)).toMatchObject({ code: 'OPS-013' }); // Camp C is a pre-existing zone name
    expect(t.mapText()).toBe(before);

    const cleared = await t.apply(batchOf([rect('a'), zone('c', 'Camp C', -500)], { label: 'ridges', prune: true }));
    expect(cleared.envelope.result.pruned).toBe(true);
    expect(cleared.envelope.result.orphans.map((o) => o.tag)).toEqual(['b']);
    expect(t.readMap().obstacleRects).toHaveLength(1);
    const rev = cleared.envelope.rev;
    await t.cli('undo', t.id);
    expect(t.readMap().obstacleRects).toHaveLength(2); // one apply = one undo step, b is back
    expect(rev).toBeGreaterThan(0);
  });

  it('a header "prune": true without a label is a CLI-005 error naming the field', async () => {
    const t = await setup();
    const res = await t.apply({ version: 1, map: 'demo', ops: [rect('a')], prune: true });
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-005' });
    expect(res.envelope.diagnostics[0].message).toMatch(/^prune: "prune" needs a non-empty "label"/);
  });
});
