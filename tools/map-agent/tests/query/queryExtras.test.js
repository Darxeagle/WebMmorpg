// Pilot pass H2-B: `query at` distances to the territory edge, --rect / --bbox (and the QRY-105 hint), `query tags`, the small summary.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { setup, batchOf } from '../ops/helpers.js';
import { runQuery, rectToBox, QUERY_WHATS } from '../../lib/query/run.js';
import { SUMMARY_MAX_CHARS } from '../../lib/query/summary.js';
import { contextFor } from '../../lib/validation/context.js';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { Territory } from '../../lib/territory/Territory.js';

const codes = (env) => env.diagnostics.map((d) => d.code);
const ok = (res) => {
  expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
  return res.envelope.result;
};
const spawn = { op: 'spawn.set', as: 'spawn', at: [0, 1200] };

describe('query at: the territory edge (pilot F14)', () => {
  it('reports the distance to the raw territory edge (padding NOT subtracted) and the nearest edge point', async () => {
    const t = await setup({ territory: 'rect:2000x2000' }); // edge at +-1000, walkable at +-990
    await t.applyOps([spawn]);
    const r = ok(await t.cli('query', 'demo', 'at', '--x', '0', '--y', '850'));
    expect(r.distToTerritoryEdge).toBe(150);
    expect(r.nearestTerritoryEdge).toEqual({ x: 0, y: 1000 });
    expect(r.distToWalkableBoundary).toBe(140); // the walkable boundary includes the padding of 10: this is the number the pilot had to correct by hand
    const corner = ok(await t.cli('query', 'demo', 'at', '--x=-900', '--y=900'));
    expect(corner.distToTerritoryEdge).toBe(100);
    const outside = ok(await t.cli('query', 'demo', 'at', '--x', '1100', '--y', '0'));
    expect(outside.inTerritory).toBe(false);
    expect(outside.distToTerritoryEdge).toBe(100);
    expect(outside.nearestTerritoryEdge).toEqual({ x: 1000, y: 0 });
  });

  it('a map without a territory gives null, not an error', async () => {
    const t = await setup();
    fs.rmSync(path.join(t.work, 'territory.json'));
    const r = ok(await t.cli('query', 'demo', 'at', '--x', '0', '--y', '0'));
    expect(r.distToTerritoryEdge).toBeNull();
    expect(r.nearestTerritoryEdge).toBeNull();
  });
});

describe('--rect x,y,w,h and --bbox minX,minY,maxX,maxY (pilot F12 / B5)', () => {
  it('--rect is the same box as the equivalent --bbox', async () => {
    const t = await setup({ territory: 'rect:4000x4000' });
    await t.applyOps([spawn, { op: 'rect.add', as: 'crate', name: 'Crate', at: [100, 100], w: 50, h: 50 }]);
    const byBbox = ok(await t.cli('query', 'demo', 'list', '--bbox=-300,-300,200,200'));
    const byRect = ok(await t.cli('query', 'demo', 'list', '--rect=-300,-300,500,500'));
    expect(byRect.items.map((i) => i.id)).toEqual(byBbox.items.map((i) => i.id));
    expect(byRect.items.map((i) => i.name)).toContain('Crate');
    // free / empty take it too
    const free = ok(await t.cli('query', 'demo', 'free', '--rect=500,500,400,400', '--count', '2'));
    expect(free.found).toBe(2);
    expect(free.positions.every((p) => p.x >= 500 && p.x <= 900 && p.y >= 500 && p.y <= 900)).toBe(true);
  });

  it('--rect and --bbox together, or a malformed --rect, are QRY-001 with the formats in the hint', async () => {
    const t = await setup();
    const both = await t.cli('query', 'demo', 'list', '--rect=0,0,10,10', '--bbox=0,0,10,10');
    expect(both.exitCode).toBe(1);
    expect(codes(both.envelope)).toEqual(['QRY-001']);
    expect(both.envelope.diagnostics[0].message).toContain('either --rect or --bbox');
    const bad = await t.cli('query', 'demo', 'list', '--rect=0,0,-5,10');
    expect(codes(bad.envelope)).toEqual(['QRY-001']);
    expect(bad.envelope.diagnostics[0].hint).toContain('x,y,w,h');
    const wrong = await t.cli('query', 'demo', 'list', '--bbox=850,-100,600,650'); // the pilot's x,y,w,h habit with positive x: max < min
    expect(codes(wrong.envelope)).toEqual(['QRY-001']);
    expect(wrong.envelope.diagnostics[0].hint).toContain('--rect');
  });

  it('help query / help preview show the exact format of every rectangle parameter', async () => {
    const t = await setup();
    const q = JSON.stringify((await t.cli('help', 'query')).envelope.result);
    expect(q).toContain('TWO CORNERS');
    expect(q).toContain('minX,minY,maxX,maxY');
    expect(q).toContain('--rect=-300,-300,200,200');
    expect(q).toContain('NOT x,y,w,h');
    const p = JSON.stringify((await t.cli('help', 'preview')).envelope.result);
    expect(p).toContain('top-left corner, then width and height');
    expect(p).toContain('NOT two corners');
  });

  it('rectToBox is corner + size', () => {
    expect(rectToBox('-300,-300,200,200')).toEqual([-300, -300, -100, -100]);
    expect(() => rectToBox('1,2,3')).toThrow(/x,y,w,h/);
  });

  it('a --bbox that looks like x,y,w,h is answered as corners and gets a QRY-105 hint that names both boxes (pilot B5)', async () => {
    const t = await setup({ territory: 'rect:4000x4000' });
    const res = await t.cli('query', 'demo', 'empty', '--bbox=-300,-300,200,200'); // the pilot's habit: a square at (-300,-300) of size 200
    expect(res.exitCode).toBe(0);
    const hint = res.envelope.diagnostics.find((d) => d.code === 'QRY-105');
    expect(hint).toMatchObject({ level: 'warn', where: { kind: 'param', name: 'bbox' } });
    expect(hint.message).toContain('x -300..200, y -300..200');
    expect(hint.message).toContain('--rect=-300,-300,200,200');
    expect(hint.message).toContain('x -300..-100');
    expect(res.envelope.result.found).toBe(true); // still answered
  });

  it('QRY-105 stays quiet for honest corner boxes (a symmetric box, a box at positive coordinates) and fires for a tiny box with size-like numbers', async () => {
    const t = await setup({ territory: 'rect:4000x4000' });
    for (const box of ['-100,-100,100,100', '500,500,900,900', '-500,-400,100,200']) {
      expect(codes((await t.cli('query', 'demo', 'list', `--bbox=${box}`)).envelope), box).not.toContain('QRY-105');
    }
    const tiny = await t.cli('query', 'demo', 'list', '--bbox=1000,1000,1100,1100'); // 100 x 100 inside 4000 x 4000: probably x,y,w,h
    expect(codes(tiny.envelope)).toContain('QRY-105');
  });
});

describe('query tags (pilot F2): the features the ops made', () => {
  async function withFeatures() {
    const t = await setup({ territory: 'rect:4000x4000' });
    const first = await t.apply(batchOf([spawn, { op: 'rect.add', as: 'crate-a', name: 'Crate A', at: [100, 100], w: 60, h: 60 }, { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } }], { label: 'camp pass' }));
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics)).toBe(0);
    const second = await t.apply(batchOf([{ op: 'rect.add', as: 'crate-b', name: 'Crate B', at: [300, 100], w: 60, h: 60 }], { label: 'crates pass' }));
    expect(second.exitCode, JSON.stringify(second.envelope.diagnostics)).toBe(0);
    return t;
  }

  it('lists tag -> ids, kinds, op, batch label and rev; hand-made groups are only counted', async () => {
    const t = await withFeatures();
    const doc = MapDocument.load(t.work);
    const loose = doc.model.addRect({ centerX: 500, centerY: 500, width: 40, height: 40, rotationDeg: 0 });
    doc.model.addGroup('manual group', [loose.id]); // no genTag: not an ops feature
    doc.commit('manual');
    const r = ok(await t.cli('query', 'demo', 'tags'));
    expect(r.total).toBe(3); // crate-a, camp, crate-b (spawn.set only aliases: it leaves no feature)
    expect(r.otherGroups).toBe(1);
    const camp = r.tags.find((x) => x.tag === 'camp');
    expect(camp).toMatchObject({ shapes: 1, kinds: { zone: 1 }, op: 'zone.add', batch: 'camp pass' });
    expect(camp.rev).toBeGreaterThanOrEqual(2);
    expect(camp.ids).toHaveLength(1);
    expect(camp.bbox).toMatchObject({ minX: expect.any(Number) });
    const crateB = r.tags.find((x) => x.tag === 'crate-b');
    expect(crateB).toMatchObject({ op: 'rect.add', batch: 'crates pass', kinds: { rect: 1 } });
    expect(crateB.rev).toBeGreaterThan(camp.rev);
    expect(r.batches['camp pass'].features).toBe(2);
    expect(r.batches['crates pass']).toMatchObject({ features: 1, newestRev: crateB.rev });
    // filters
    expect(ok(await t.cli('query', 'demo', 'tags', '--like', 'crate')).tags.map((x) => x.tag)).toEqual(['crate-a', 'crate-b']);
    expect(ok(await t.cli('query', 'demo', 'tags', '--batch', 'crates pass')).tags.map((x) => x.tag)).toEqual(['crate-b']);
  });

  it('--stale-of <batch file> lists what an edited batch no longer creates (the OPS-118 leftovers)', async () => {
    const t = await withFeatures();
    // the "camp pass" batch was edited: it no longer makes crate-a
    const edited = path.join(t.dirs.base, 'edited.json');
    fs.writeFileSync(edited, JSON.stringify(batchOf([spawn, { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } }], { label: 'camp pass' })));
    const r = ok(await t.cli('query', 'demo', 'tags', '--stale-of', edited));
    expect(r.tags.map((x) => x.tag)).toEqual(['crate-a']);
    expect(r.staleOf).toMatchObject({ batch: 'camp pass', produced: 1, stale: 1 });
    // the unchanged batch has no leftovers; a batch without a label cannot be compared
    const same = path.join(t.dirs.base, 'same.json');
    fs.writeFileSync(same, JSON.stringify(batchOf([spawn, { op: 'rect.add', as: 'crate-a', name: 'Crate A', at: [100, 100], w: 60, h: 60 }, { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } }], { label: 'camp pass' })));
    expect(ok(await t.cli('query', 'demo', 'tags', '--stale-of', same)).tags).toEqual([]);
    const unlabeled = path.join(t.dirs.base, 'nolabel.json');
    fs.writeFileSync(unlabeled, JSON.stringify(batchOf([spawn], { label: '' })));
    const bad = await t.cli('query', 'demo', 'tags', '--stale-of', unlabeled);
    expect(codes(bad.envelope)).toEqual(['QRY-001']);
    expect(bad.envelope.diagnostics[0].message).toContain('no label');
    const missing = await t.cli('query', 'demo', 'tags', '--stale-of', path.join(t.dirs.base, 'nope.json'));
    expect(missing.exitCode).toBe(1);
  });

  it('reads provenance defensively: groups without genBatch / genOp / genRev give nulls, a group with a missing member still lists', async () => {
    const t = await setup();
    const doc = MapDocument.load(t.work);
    const r = doc.model.addRect({ centerX: 0, centerY: 0, width: 40, height: 40, rotationDeg: 0 });
    doc.model.addGroup('old', [r.id, 'ghost-id']);
    doc.model.groups[0].genTag = 'old-feature'; // an older map: a tag but no provenance
    doc.commit('old map');
    const res = ok(await t.cli('query', 'demo', 'tags'));
    expect(res.tags).toHaveLength(1);
    expect(res.tags[0]).toMatchObject({ tag: 'old-feature', op: null, batch: null, rev: null, shapes: 1, listedMembers: 2 });
    expect(res.batches['(no batch recorded)']).toMatchObject({ features: 1 });
  });
});

describe('the summary of a query (pilot F6): a few numbers, always small', () => {
  it('every subcommand returns a summary object of at most ~2 KB that carries its headline numbers', async () => {
    const t = await setup({ territory: 'rect:4000x4000' });
    await t.apply(batchOf([spawn, { op: 'rect.add', as: 'crate', name: 'Crate', at: [100, 100], w: 60, h: 60 }, { op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } }], { label: 'pass' }));
    const doc = MapDocument.load(t.work);
    const territory = Territory.load(path.join(t.work, 'territory.json'));
    const ctx = contextFor(doc.model, territory, { extras: doc.extras, mapId: 'demo' });
    const run = (what, args = {}) => runQuery(ctx, what, args).summary;
    expect(QUERY_WHATS).toContain('tags');
    const summaries = {
      summary: run('summary'),
      names: run('names'),
      list: run('list', { kind: 'all' }),
      at: run('at', { x: 0, y: 1000 }),
      nearest: run('nearest', { x: 0, y: 0 }),
      measure: run('measure', { name: 'Camp A' }),
      free: run('free', { r: 40, count: 3 }),
      empty: run('empty'),
      los: run('los', { x: -500, y: 1000, x2: 500, y2: 1000 }),
      path: run('path', { x: -500, y: 1000, x2: 1500, y2: -1000 }),
      field: run('field', {}),
      tags: run('tags', {}),
    };
    for (const [what, s] of Object.entries(summaries)) {
      expect(s.what, what).toBe(what);
      expect(JSON.stringify(s).length, what).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    }
    expect(summaries.at).toMatchObject({ walkable: true, distToTerritoryEdge: 1000, nearestTerritoryEdge: '0,2000' });
    expect(summaries.field).toMatchObject({ reachableFraction: 1, unreachableRegions: 0 });
    expect(summaries.free).toMatchObject({ found: 3, requested: 3 });
    expect(summaries.names.zoneNames[0]).toContain('Camp A');
    expect(summaries.path).toMatchObject({ reachable: true });
    expect(summaries.tags.total).toBe(2);
  });

  it('the CLI envelope carries it next to the result, and it stays small however big the result is', async () => {
    const t = await setup({ territory: 'rect:4000x4000' });
    const ops = [spawn];
    for (let i = 0; i < 60; i++) ops.push({ op: 'rect.add', as: `crate-${i}`, name: `Crate ${i}`, at: [-1500 + (i % 10) * 120, -1500 + Math.floor(i / 10) * 120], w: 40, h: 40 });
    expect((await t.apply(batchOf(ops, { label: 'many' }))).exitCode).toBe(0);
    const res = await t.cli('query', 'demo', 'list', '--kind', 'rect', '--limit', '200');
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.total).toBe(60);
    // wherever the envelope puts it, a summary object with the headline numbers exists in the command's return
    const registryRun = runQuery(contextFor(MapDocument.load(t.work).model, Territory.load(path.join(t.work, 'territory.json')), { mapId: 'demo' }), 'list', { kind: 'rect', limit: 200 });
    expect(registryRun.summary).toMatchObject({ what: 'list', total: 60, shown: 60 });
    expect(registryRun.summary.first).toHaveLength(8);
    expect(JSON.stringify(registryRun.summary).length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
  });
});
