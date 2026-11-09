// Reading and preparing batches: header fields, defaults, BOM, normalised ops.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { prepareBatch, readBatchFile, prepareSingleOp, TERRITORY_POLICIES } from '../../lib/ops/batch.js';
import { tempDir } from '../helpers/tmp.js';
import { batchOf } from './helpers.js';

describe('prepareBatch', () => {
  it('normalises ops: index, op, as, seed and params with schema defaults applied (no op/as/seed inside params)', () => {
    const res = prepareBatch(batchOf([{ op: 'rect.add', as: 'a', seed: 3, cx: 1, cy: 2, w: 3, h: 4 }, { op: 'grid.add', cx: 0, cy: 0, w: 50, h: 50 }]), { expectedMap: 'demo' });
    expect(res.ok).toBe(true);
    expect(res.batch).toMatchObject({ version: 1, map: 'demo', label: 'test batch', seed: 1, territory: 'default', prune: false, explicitLabel: true });
    expect(res.batch.ops[0]).toEqual({ index: 0, op: 'rect.add', as: 'a', seed: 3, params: { cx: 1, cy: 2, w: 3, h: 4, rot: 0 } });
    expect(res.batch.ops[1]).toMatchObject({ index: 1, op: 'grid.add', as: undefined, params: { cellSize: 25, rot: 0 } });
    expect(TERRITORY_POLICIES).toEqual(['ignore', 'warn', 'error', 'clip']);
  });

  it('takes seed and territory from the header and validates them', () => {
    expect(prepareBatch(batchOf([{ op: 'note', text: 'x' }], { seed: 9, territory: 'clip' })).batch).toMatchObject({ seed: 9, territory: 'clip' });
    expect(prepareBatch(batchOf([], { seed: 'x' })).errors[0]).toEqual({ path: 'seed', message: 'expected integer, got "x"' });
    expect(prepareBatch(batchOf([], { territory: 'maybe' })).errors[0].path).toBe('territory');
    expect(prepareBatch(batchOf([], { wat: 1 })).errors[0]).toEqual({ path: 'wat', message: 'unknown property' });
    expect(prepareBatch({ ...batchOf([]), map: 'other' }, { expectedMap: 'demo' }).errors[0].path).toBe('map');
  });

  it('collects every error of a batch, with the exact field of each', () => {
    const res = prepareBatch(batchOf([
      { op: 'rect.add', cx: 'a', cy: 0, w: 5, h: 5 },
      { op: 'zone.add', as: 'z', shape: { type: 'blob', cx: 0, cy: 0 } },
      { op: 'shape.move', target: { kind: 'wall' }, dx: 1 },
    ]));
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.path)).toEqual(['ops[0].cx', 'ops[1].name', 'ops[2].target.kind']); // ops[1] has a schema error, so its shape is checked after the fix
  });

  it('an empty ops list is a valid batch that does nothing', () => {
    const res = prepareBatch(batchOf([]));
    expect(res.ok).toBe(true);
    expect(res.batch.ops).toEqual([]);
  });
});

describe('readBatchFile / prepareSingleOp', () => {
  const write = (name, text) => {
    const file = path.join(tempDir(), name);
    fs.writeFileSync(file, text);
    return file;
  };

  it('ignores a BOM, reports unreadable (CLI-003), invalid JSON (CLI-004) and schema errors (CLI-005)', () => {
    const ok = readBatchFile(write('b.json', String.fromCharCode(0xfeff) + JSON.stringify(batchOf([{ op: 'note', text: 'x' }]))), { expectedMap: 'demo' });
    expect(ok.ok).toBe(true);
    expect(ok.diagnostics).toEqual([]);
    expect(readBatchFile(path.join(tempDir(), 'missing.json')).diagnostics[0].code).toBe('CLI-003');
    expect(readBatchFile(write('x.json', '{ nope')).diagnostics[0].code).toBe('CLI-004');
    const bad = readBatchFile(write('y.json', JSON.stringify(batchOf([{ op: 'rect.add', cx: 0, cy: 0, w: 'z', h: 5 }]))));
    expect(bad.ok).toBe(false);
    expect(bad.diagnostics[0]).toMatchObject({ code: 'CLI-005', where: { kind: 'batch', index: 0 } });
    expect(bad.diagnostics[0].message).toBe('ops[0].w: expected number, got "z"');
  });

  it('semantic findings (duplicate as) come back as OPS- diagnostics next to the schema ones', () => {
    const res = readBatchFile(write('d.json', JSON.stringify(batchOf([{ op: 'note', as: 'a', text: 'x' }, { op: 'note', as: 'a', text: 'y' }]))));
    expect(res.ok).toBe(false);
    expect(res.diagnostics.map((d) => d.code)).toEqual(['OPS-003']);
  });

  it('prepareSingleOp wraps one op in a batch labelled after it', () => {
    const res = prepareSingleOp('{"op":"spawn.set","at":[1,2]}', 'demo');
    expect(res.ok).toBe(true);
    expect(res.batch).toMatchObject({ map: 'demo', label: 'apply spawn.set', seed: 1 });
    expect(res.batch.ops[0].params).toEqual({ at: [1, 2] });
    expect(prepareSingleOp('{', 'demo').diagnostics[0].code).toBe('CLI-002');
    expect(prepareSingleOp('{"at":[1,2]}', 'demo').diagnostics[0].code).toBe('CLI-005');
  });
});
