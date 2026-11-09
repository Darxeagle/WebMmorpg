import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { validateBatch, readBatchJson, batchDiagnostics, BATCH_VERSION } from '../lib/cli/batch.js';
import { formatError } from '../lib/cli/schema.js';
import { tempDir } from './helpers/tmp.js';

const OPS = {
  point: { name: { type: 'string', required: true }, x: { type: 'integer', required: true }, y: { type: 'integer', required: true } },
  poly: { points: { type: 'array', required: true, minItems: 3, items: { type: 'object', properties: { x: { type: 'integer', required: true }, y: { type: 'integer', required: true } } } } },
};

const good = () => ({ version: 1, map: 'demo', label: 'first pass', ops: [{ op: 'point', name: 'Spawn', x: 1, y: 2 }, { op: 'poly', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }] });
const messages = (res) => res.errors.map(formatError);

describe('validateBatch: the skeleton', () => {
  it('accepts a valid batch (with or without op schemas) and fills the label default', () => {
    expect(BATCH_VERSION).toBe(1);
    const res = validateBatch(good());
    expect(res.ok).toBe(true);
    expect(res.batch.ops).toHaveLength(2);
    expect(validateBatch(good(), { opSchemas: OPS, expectedMap: 'demo' }).ok).toBe(true);
    expect(validateBatch({ version: 1, map: 'demo', ops: [] }).batch.label).toBe('');
  });

  it('op fields beyond "op" pass through untouched when there are no op schemas', () => {
    const res = validateBatch({ version: 1, map: 'demo', ops: [{ op: 'whatever', deep: { a: [1, { b: 2 }] } }] });
    expect(res.batch.ops[0].deep).toEqual({ a: [1, { b: 2 }] });
  });

  it('reports skeleton errors with paths', () => {
    expect(messages(validateBatch({}))).toEqual(['version: required', 'map: required', 'ops: required']);
    expect(messages(validateBatch({ ...good(), version: 2 }))).toEqual(['version: expected one of 1, got 2']);
    expect(messages(validateBatch({ ...good(), ops: {} }))).toEqual(['ops: expected array, got object']);
    expect(messages(validateBatch({ ...good(), ops: [5] }))).toEqual(['ops[0]: expected object, got 5']);
    expect(messages(validateBatch({ ...good(), ops: [{ x: 1 }] }))).toEqual(['ops[0].op: required']);
    expect(messages(validateBatch({ ...good(), label: 'x'.repeat(201) }))).toEqual(['label: expected at most 200 character(s), got 201']);
    expect(messages(validateBatch({ ...good(), surprise: 1 }))).toEqual(['surprise: unknown property']);
    expect(messages(validateBatch('nope'))).toEqual(['args: expected object, got "nope"']);
  });

  it('checks the map id and (when given) that it matches the command target', () => {
    expect(messages(validateBatch({ ...good(), map: 'Not A Valid Id' }))[0]).toMatch(/^map: invalid map id/);
    expect(messages(validateBatch(good(), { expectedMap: 'other' }))).toEqual(['map: the file is for map "demo" but the command targets "other"']);
  });
});

describe('validateBatch: op schemas', () => {
  it('rejects unknown ops and lists the known ones', () => {
    const b = good();
    b.ops.push({ op: 'teleport' });
    expect(messages(validateBatch(b, { opSchemas: OPS }))).toEqual(['ops[2].op: unknown op "teleport" (known: point, poly)']);
  });

  it('validates every op against its declaration with path-qualified messages', () => {
    const b = good();
    b.ops[1].points[2].x = 'abc';
    b.ops[0].y = 1.5;
    b.ops.push({ op: 'point', name: 'X', x: 1, y: 2, color: 'red' });
    expect(messages(validateBatch(b, { opSchemas: OPS }))).toEqual([
      'ops[0].y: expected integer, got 1.5',
      'ops[1].points[2].x: expected integer, got "abc"',
      'ops[2].color: unknown property',
    ]);
  });

  it('too few points is caught by the op schema', () => {
    const b = { version: 1, map: 'demo', ops: [{ op: 'poly', points: [{ x: 0, y: 0 }] }] };
    expect(messages(validateBatch(b, { opSchemas: OPS }))).toEqual(['ops[0].points: expected at least 3 item(s), got 1']);
  });
});

describe('batchDiagnostics / readBatchJson', () => {
  it('maps schema errors to CLI-005 diagnostics carrying the op index', () => {
    const b = good();
    b.ops[1].points[0].x = 'z';
    const res = validateBatch(b, { opSchemas: OPS });
    const diags = batchDiagnostics(res.errors);
    expect(diags).toEqual([expect.objectContaining({ level: 'error', code: 'CLI-005', message: 'ops[1].points[0].x: expected integer, got "z"', where: { kind: 'batch', index: 1 } })]);
    expect(batchDiagnostics(validateBatch({}).errors)[0].where).toEqual({ kind: 'batch' });
  });

  const write = (text, name = 'ops.json') => {
    const file = path.join(tempDir(), name);
    fs.writeFileSync(file, text);
    return file;
  };

  it('reads a valid file (also with a UTF-8 BOM) and hands the JSON to validateBatch', () => {
    const file = write(JSON.stringify(good()));
    const res = readBatchJson(file);
    expect(res).toMatchObject({ ok: true, diagnostics: [] });
    const checked = validateBatch(res.json, { opSchemas: OPS, expectedMap: 'demo' });
    expect(checked.ok).toBe(true);
    expect(checked.batch.label).toBe('first pass');
    const bom = readBatchJson(write(`﻿${JSON.stringify(good())}`));
    expect(bom.ok).toBe(true);
    expect(validateBatch(bom.json).ok).toBe(true);
  });

  it('CLI-003 for a missing file, CLI-004 for invalid JSON; schema violations are CLI-005 diagnostics of the parsed JSON', () => {
    const missing = readBatchJson(path.join(tempDir(), 'nope.json'));
    expect(missing.ok).toBe(false);
    expect(missing.diagnostics.map((d) => d.code)).toEqual(['CLI-003']);
    expect(missing.diagnostics[0].message).toContain('file not found');
    expect(readBatchJson(write('{ "version": 1,')).diagnostics.map((d) => d.code)).toEqual(['CLI-004']);
    const read = readBatchJson(write(JSON.stringify({ version: 1, map: 'demo', ops: [{ op: 'x' }, { nope: 1 }] })));
    expect(read.ok).toBe(true);
    const bad = validateBatch(read.json);
    expect(bad.ok).toBe(false);
    const diags = batchDiagnostics(bad.errors);
    expect(diags.map((d) => d.code)).toEqual(['CLI-005']);
    expect(diags[0].message).toBe('ops[1].op: required');
  });

  it('diagnostic messages stay ASCII even for non-ASCII file names', () => {
    const res = readBatchJson(path.join(tempDir(), 'nope-é.json'));
    expect(res.diagnostics[0].message).toMatch(/^[\x20-\x7e]*$/);
  });
});
