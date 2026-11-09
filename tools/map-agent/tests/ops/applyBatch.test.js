// applyBatch: the library entry point behind the apply command (and behind `preview --with <batch>`).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { parseMapText } from '../../lib/doc/serialize.js';
import { MapModel } from '../../lib/bridge/editorBridge.js';
import { Territory } from '../../lib/territory/Territory.js';
import { prepareBatch, applyBatch } from '../../lib/ops/index.js';
import { tempDir } from '../helpers/tmp.js';
import { batchOf } from './helpers.js';

const territory = Territory.fromSpec('rect:4000x4000');
const prepare = (ops, extra) => {
  const prepared = prepareBatch(batchOf(ops, extra), { expectedMap: 'demo' });
  expect(prepared.errors).toEqual([]);
  return prepared.batch;
};
const rect = (as, cx = 0) => ({ op: 'rect.add', as, cx, cy: 0, w: 40, h: 40 });

function makeDoc() {
  const dir = path.join(tempDir(), 'demo');
  const model = new MapModel();
  model.mapId = 'demo';
  model.name = 'Demo';
  model.navMeshPadding = 10;
  return MapDocument.create(dir, { model });
}

describe('applyBatch', () => {
  it('commits ONE undo step: the result carries the new rev and hash, the label, the diff and the outcome', () => {
    const doc = makeDoc();
    const out = applyBatch({ doc, batch: prepare([rect('a'), rect('b', 100)], { label: 'two crates' }), territory });
    expect(out).toMatchObject({ ok: true, dryRun: false, changed: true, label: 'two crates', rev: 2 });
    expect(out.hash).toBe(doc.hash);
    expect(out.baseHash).not.toBe(doc.hash);
    expect(out.outcome.diff.counts).toMatchObject({ created: 2 });
    expect(doc.rev).toBe(2);
    expect(doc.model.obstacleRects).toHaveLength(2);
    expect(doc.model.groups[0]).toMatchObject({ genTag: 'a', genBatch: 'two crates', genOp: 'rect.add', genRev: 2 }); // genRev = the rev this apply commits
    doc.undo();
    expect(doc.model.obstacleRects).toHaveLength(0);
  });

  it('the default label when the batch has none is "apply N ops"; a label argument overrides the batch label', () => {
    const doc = makeDoc();
    expect(applyBatch({ doc, batch: prepare([rect('a')], { label: '' }), territory }).label).toBe('apply 1 op');
    expect(applyBatch({ doc, batch: prepare([rect('b', 90)], { label: 'file label' }), territory, label: 'flag label' }).label).toBe('flag label');
    expect(doc.model.groups.find((g) => g.genTag === 'a').genBatch).toBe('apply 1 op'); // the made-up label is what an unlabeled batch leaves
  });

  it('dryRun computes the outcome (model, diff, diagnostics) and writes nothing', () => {
    const doc = makeDoc();
    const before = doc.text;
    const out = applyBatch({ doc, batch: prepare([rect('a')]), territory, dryRun: true });
    expect(out).toMatchObject({ ok: true, dryRun: true, changed: true, rev: 1, hash: doc.hash });
    expect(out.outcome.model.obstacleRects).toHaveLength(1);
    expect(doc.text).toBe(before);
    expect(doc.rev).toBe(1);
    expect(doc.model.obstacleRects).toHaveLength(0);
  });

  it('a dry run works on anything shaped like a document (a clone: serialize, rev, hash), which is what preview --with needs', () => {
    const doc = makeDoc();
    applyBatch({ doc, batch: prepare([rect('a')]), territory });
    const text = doc.serialize();
    const clone = { serialize: () => text, rev: doc.rev, hash: doc.hash };
    const out = applyBatch({ doc: clone, batch: prepare([rect('a', 500), rect('b', 900)]), territory, dryRun: true });
    expect(out.ok).toBe(true);
    expect(out.outcome.model.obstacleRects.map((r) => r.centerX)).toEqual([500, 900]);
    expect(parseMapText(text).model.obstacleRects.map((r) => r.centerX)).toEqual([0]); // the original is untouched
    expect(out.outcome.model.groups.find((g) => g.genTag === 'a').genRev).toBe(3); // the rev the apply WOULD commit
  });

  it('a failing batch returns ok:false with the diagnostics and leaves the document byte-identical', () => {
    const doc = makeDoc();
    applyBatch({ doc, batch: prepare([rect('a')]), territory });
    const before = doc.text;
    const out = applyBatch({ doc, batch: prepare([rect('b', 100), { op: 'shape.move', target: { name: 'Nobody' }, dx: 1, dy: 1 }]), territory });
    expect(out.ok).toBe(false);
    expect(out.diagnostics.find((d) => d.level === 'error')).toMatchObject({ code: 'OPS-005' });
    expect(doc.text).toBe(before);
    expect(doc.rev).toBe(2);
    expect(fs.readFileSync(doc.paths.map, 'utf8')).toBe(before);
  });

  it('re-applying the same batch commits nothing and keeps the rev', () => {
    const doc = makeDoc();
    const batch = prepare([rect('a')]);
    applyBatch({ doc, batch, territory });
    const again = applyBatch({ doc, batch, territory });
    expect(again).toMatchObject({ ok: true, changed: false, rev: 2 });
    expect(again.diagnostics.map((d) => d.code)).toContain('OPS-112');
  });
});
