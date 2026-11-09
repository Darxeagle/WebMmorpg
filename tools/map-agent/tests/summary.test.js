// The compact inline summary (CommandReturn.summary, friction P-F6): every big result carries a small object that answers "did
// it work, how much, what are the first problems and where" and survives the spill to out/last-result.json; plus the
// compileStale flag of apply (friction P-F16).

import { describe, it, expect } from 'vitest';
import { withSummary, capSummary, firstFindings, findingCounts, SUMMARY_MAX_CHARS } from '../lib/cli/summary.js';
import { limitEnvelope, makeEnvelope } from '../lib/cli/envelope.js';
import { diag } from '../lib/kernel/diagnostics.js';
import { MAP_PARAM } from '../lib/cli/params.js';
import { setup, batchOf } from './ops/helpers.js';
import { tempDir } from './helpers/tmp.js';
import path from 'node:path';

const rect = (as, cx, cy = 0, w = 40, h = 40, extra = {}) => ({ op: 'rect.add', as, cx, cy, w, h, ...extra });

describe('summary helpers', () => {
  it('withSummary puts the summary first and wins over a result key; a non-object result is left alone', () => {
    expect(Object.keys(withSummary({ a: 1, b: 2 }, { ok: true }))).toEqual(['summary', 'a', 'b']);
    expect(withSummary({ a: 1, summary: 'old' }, { ok: true })).toEqual({ summary: { ok: true }, a: 1 });
    expect(withSummary(null, { ok: true })).toEqual({ summary: { ok: true } });
    expect(withSummary([1, 2], { ok: true })).toEqual([1, 2]);
    expect(withSummary({ a: 1 }, undefined)).toEqual({ a: 1 });
    expect(withSummary(null, undefined)).toBeNull();
  });

  it('capSummary leaves a small summary alone and reduces a big one to its scalar fields', () => {
    expect(capSummary({ a: 1, list: [1, 2] })).toEqual({ a: 1, list: [1, 2] });
    const big = { ok: true, n: 3, text: 'x', list: Array.from({ length: 400 }, (_, i) => `finding number ${i}`) };
    const capped = capSummary(big);
    expect(JSON.stringify(capped).length).toBeLessThan(SUMMARY_MAX_CHARS);
    expect(capped).toEqual({ ok: true, n: 3, text: 'x', summaryTooLarge: true });
  });

  it('firstFindings: errors first, then warnings, info only when nothing else; each with code, a clipped message, where', () => {
    const list = [
      diag('OPS-112', 'nothing changed', { where: { kind: 'batch' } }),
      diag('OPS-101', 'x'.repeat(300), { where: { kind: 'rect', id: 'abc', name: 'Wall', x: 5, y: 7 }, count: 12 }),
      diag('OPS-005', 'no target', { where: { kind: 'op', index: 2, name: 'shape.move' } }),
    ];
    const first = firstFindings(list, 5);
    expect(first.map((f) => f.code)).toEqual(['OPS-005', 'OPS-101']);
    expect(first[1]).toMatchObject({ level: 'warn', count: 12, where: { kind: 'rect', name: 'Wall', x: 5, y: 7 } });
    expect(first[1].where.id).toBeUndefined();
    expect(first[1].message.length).toBe(140);
    expect(firstFindings([list[0]], 5).map((f) => f.code)).toEqual(['OPS-112']);
    expect(firstFindings(list, 1)).toHaveLength(1);
  });

  it('findingCounts counts an aggregated diagnostic as the findings it stands for', () => {
    const list = [diag('OPS-101', 'm', { count: 79 }), diag('OPS-112', 'm'), diag('OPS-005', 'm')];
    expect(findingCounts(list)).toEqual({ error: 1, warn: 79, info: 1 });
  });
});

describe('the envelope keeps result.summary inline when it spills a big result', () => {
  const big = (summary) => makeEnvelope({ ok: true, command: 'demo', map: 'm', rev: 3, result: { summary, rows: Array.from({ length: 500 }, (_, i) => ({ i, text: 'row of data' })) }, diagnostics: [diag('OPS-101', 'a warning')] });

  it('an object summary survives next to the truncation fields', () => {
    const dir = tempDir();
    const limited = limitEnvelope(big({ ok: true, counts: { created: 4 } }), { lastResultPath: path.join(dir, 'last.json') });
    expect(limited.truncated).toBe(true);
    expect(limited.envelope.ok).toBe(true);
    expect(limited.envelope.result).toMatchObject({ truncated: true, summary: { ok: true, counts: { created: 4 } }, diagnosticCounts: { warn: 1 } });
    expect(limited.envelope.result.resultKeys.summary).toMatch(/^object/);
  });

  it('a text summary (a command that has always had one) is kept too, cut at the summary limit; none = no key', () => {
    const dir = tempDir();
    const text = limitEnvelope(big('y'.repeat(5000)), { lastResultPath: path.join(dir, 'last.json') });
    expect(text.envelope.result.summary).toHaveLength(SUMMARY_MAX_CHARS);
    const none = limitEnvelope(makeEnvelope({ ok: true, command: 'demo', result: { rows: Array.from({ length: 2000 }, (_, i) => i) } }), { lastResultPath: path.join(dir, 'last2.json') });
    expect('summary' in none.envelope.result).toBe(false);
  });

  it('an oversized summary is capped, not spilled whole', () => {
    const dir = tempDir();
    const limited = limitEnvelope(big({ ok: true, list: Array.from({ length: 600 }, (_, i) => `finding ${i}`) }), { lastResultPath: path.join(dir, 'last.json') });
    expect(limited.envelope.result.summary).toEqual({ ok: true, summaryTooLarge: true });
  });
});

describe('the runner puts a command summary first in the result', () => {
  it('a stub command returning { result, summary }', async () => {
    const t = await setup({ cliOpts: { extra: [{ name: 'probe', summary: 'stub', params: { map: MAP_PARAM }, mutates: false, run: () => ({ result: { rows: [1, 2, 3] }, summary: { ok: true, rows: 3 } }) }] } });
    const res = await t.cli('probe', t.id);
    expect(Object.keys(res.envelope.result)).toEqual(['summary', 'rows']);
    expect(res.envelope.result.summary).toEqual({ ok: true, rows: 3 });
  });
});

describe('apply: the summary and compileStale', () => {
  it('summary: verdict, counts, ops run, findings with coordinates, compile staleness, first findings', async () => {
    const t = await setup();
    const res = await t.apply(batchOf([rect('crate', 2000, 0), { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'regular', cx: 0, cy: 600, r: 80, sides: 6 } }], { label: 'first' }));
    expect(res.exitCode).toBe(0);
    const summary = res.envelope.result.summary;
    expect(summary).toMatchObject({ ok: true, applied: true, dryRun: false, changed: true, label: 'first', ops: 2, counts: { created: 2, changed: 0, deleted: 0 }, compileStale: true });
    expect(summary.rev).toBe(res.envelope.rev);
    expect(summary.findings.warn).toBeGreaterThanOrEqual(1);
    expect(summary.first[0]).toMatchObject({ level: 'warn', code: 'OPS-101', where: { kind: 'rect', x: 2000, y: 0 } }); // the rect sticks out of the territory
    expect(Object.keys(res.envelope.result)[0]).toBe('summary');
    expect(JSON.stringify(summary).length).toBeLessThan(SUMMARY_MAX_CHARS);
  });

  it('a spilled apply result still answers ok / counts / first findings inline', async () => {
    const t = await setup({ cliOpts: { maxInline: 1500 } });
    const ops = Array.from({ length: 40 }, (_, i) => rect(`r${i}`, 1990, -1000 + i * 50)); // every one sticks 10 units out of the territory
    const res = await t.apply(batchOf(ops));
    expect(res.envelope.result.truncated).toBe(true);
    expect(res.envelope.ok).toBe(true);
    expect(res.envelope.result.summary).toMatchObject({ ok: true, applied: true, counts: { created: 40 }, ops: 40, compileStale: true });
    expect(res.envelope.result.summary.first[0]).toMatchObject({ code: 'OPS-101', count: 40 });
    expect(res.envelope.result.summary.first[0].where).toMatchObject({ kind: 'rect' });
    expect(res.envelope.result.diagnosticCounts).toBeDefined();
  });

  it('H4 F5: the summary carries one compact line per op (index, op, as, +created ~changed -deleted, first warning code), also when the result spills', async () => {
    const t = await setup({ cliOpts: { maxInline: 1500 } });
    const ops = [rect('crate', 1990, 0), { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'regular', cx: 0, cy: 600, r: 80, sides: 6 } }, { op: 'note', text: 'hello' }, { op: 'shape.move', target: '@crate', dx: 0, dy: 10 }];
    const first = await t.apply(batchOf(ops));
    expect(first.envelope.result.truncated).toBe(true); // the full records are in the spill file, the lines are inline
    expect(first.envelope.result.summary.opLines).toEqual(['0 rect.add crate +1 OPS-101', '1 zone.add camp +1', '2 note =', '3 shape.move ~1 OPS-101']);
    expect(first.envelope.result.summary.opsMore).toBeUndefined();
    const again = await t.apply(batchOf(ops.slice(0, 2)));
    expect(again.envelope.result.summary.opLines).toEqual(['0 rect.add crate ~1 OPS-101', '1 zone.add camp =']);
  });

  it('the op lines are capped: 80 ops show the first lines that fit and opsMore says how many are not shown; the whole summary stays within its budget', async () => {
    const t = await setup({ cliOpts: { maxInline: 1500 } });
    const ops = Array.from({ length: 80 }, (_, i) => rect(`rectangle-number-${i}`, 1990, -1950 + i * 45));
    const res = await t.apply(batchOf(ops));
    const sum = res.envelope.result.summary;
    expect(sum.opLines.length).toBeGreaterThan(10);
    expect(sum.opLines.length).toBeLessThan(80);
    expect(sum.opLines[0]).toBe('0 rect.add rectangle-number-0 +1 OPS-101');
    expect(sum.opsMore).toBe(80 - sum.opLines.length);
    expect(JSON.stringify(sum).length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(sum.summaryTooLarge).toBeUndefined();
  });

  it('compileStale: true after an obstacle edit with the hint, false after compile, and for a map without obstacles', async () => {
    const t = await setup();
    const wash = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
    const ground = await t.apply(batchOf([wash]));
    expect(ground.envelope.result.compileStale).toBe(false);
    expect(ground.envelope.result.compileHint).toBeUndefined();
    const walls = await t.apply(batchOf([wash, rect('crate', 100, 100)]));
    expect(walls.envelope.result).toMatchObject({ compileStale: true, compileHint: 'run compile before validate --strict / publish' });
    const compiled = await t.cli('compile', t.id);
    expect(compiled.exitCode).toBe(0);
    const paint = await t.apply(batchOf([wash, rect('crate', 100, 100), { op: 'colorZone.add', as: 'moss', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 90, ry: 50 }, color: '#445533' }]));
    expect(paint.envelope.result.compileStale).toBe(false); // ground paint does not touch the baked obstacles
    const moved = await t.apply(batchOf([wash, rect('crate', 300, 100), { op: 'colorZone.add', as: 'moss', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 90, ry: 50 }, color: '#445533' }]));
    expect(moved.envelope.result.compileStale).toBe(true);
    const strict = await t.cli('validate', t.id, '--strict');
    expect(JSON.stringify(strict.envelope.diagnostics)).toMatch(/baked/i); // the strict validation finds the stale bake the apply warned about
  });

  it('a dry run reports the compileStale of the result it would give, and writes nothing', async () => {
    const t = await setup();
    const before = t.mapText();
    const dry = await t.apply(batchOf([rect('crate', 100, 100)]), '--dry-run');
    expect(dry.envelope.result.summary).toMatchObject({ applied: false, dryRun: true, compileStale: true });
    expect(dry.envelope.result.compileStale).toBe(true);
    expect(t.mapText()).toBe(before);
  });
});

describe('summaries of info, history, compile and publish', () => {
  it('each carries a small summary first', async () => {
    const t = await setup();
    await t.apply(batchOf([{ op: 'spawn.set', as: 'spawn', at: [0, 1200] }, { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' }, rect('crate', 100, 100)], { label: 'one crate' }));
    const info = await t.cli('info', t.id);
    expect(info.envelope.result.summary).toMatchObject({ map: 'demo', compile: 'never', published: null, canUndo: true, canRedo: false, externalEdit: false });
    expect(info.envelope.result.summary.counts.obstacleRects).toBe(1);
    expect(info.envelope.result.summary.counts.points).toBe(1);
    expect(info.envelope.result.summary.territory).toMatchObject({ spec: 'rect:4000x4000' });

    const history = await t.cli('history', t.id);
    expect(history.envelope.result.summary).toMatchObject({ rev: 2, canUndo: true });
    expect(history.envelope.result.summary.latest.at(-1)).toMatchObject({ kind: 'commit', label: 'one crate' });

    const compile = await t.cli('compile', t.id);
    expect(compile.envelope.result.summary).toMatchObject({ mapUpdated: true, bakedObstacles: 1, walkable: { polygons: 1 } });
    expect(compile.envelope.result.summary.serverBytes).toBeGreaterThan(100);
    expect((await t.cli('info', t.id)).envelope.result.summary.compile).toBe('fresh');

    const publish = await t.cli('publish', t.id);
    expect(publish.exitCode, JSON.stringify(publish.envelope.diagnostics)).toBe(0);
    const s = publish.envelope.result.summary;
    expect(s).toMatchObject({ published: true, filesWritten: expect.any(Number), backedUp: false, removedNames: 0 });
    expect(s.validation).toMatchObject({ ran: true, errorLines: 0 });
    for (const r of [info, history, compile, publish]) expect(JSON.stringify(r.envelope.result.summary).length).toBeLessThan(SUMMARY_MAX_CHARS);

    const again = await t.cli('publish', t.id);
    expect(again.envelope.result.summary).toMatchObject({ published: true, unchanged: true, filesWritten: 0 });
  });

  it('H4 F15: the publish summary names its two counts: validation LINES (an aggregated group is one line) and the true FINDING counts', async () => {
    const t = await setup();
    const hidden = Array.from({ length: 6 }, (_, i) => ({ op: 'colorZone.add', as: `low-${i}`, name: `Low ${i}`, shape: { type: 'ellipse', cx: -600 + i * 200, cy: 0, rx: 60, ry: 60 }, color: '#112233' }));
    const lid = { op: 'colorZone.add', as: 'lid', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 1400, ry: 300 }, color: '#445566' };
    await t.apply(batchOf([{ op: 'spawn.set', as: 'spawn', at: [0, 1200] }, { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' }, ...hidden, lid]));
    const res = await t.cli('publish', t.id);
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const s = res.envelope.result.summary;
    expect(s.validation).toEqual({ ran: true, errorLines: 0, warningLines: 1 }); // six findings of one check: ONE line
    expect(s.findings.warn).toBeGreaterThanOrEqual(6); // the finding counts are the true numbers
    expect(s.validation).not.toHaveProperty('warnings');
    expect(res.envelope.result.validation).toMatchObject({ ran: true, errors: 0, warnings: 1 }); // the library result keeps its fields
  });

  it('a refused publish says why in its summary', async () => {
    const t = await setup({ id: 'hearthfield' });
    await t.apply({ ...batchOf([rect('crate', 100, 100)]), map: 'hearthfield' });
    const res = await t.cli('publish', 'hearthfield');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.result.summary).toMatchObject({ published: false, refused: expect.arrayContaining(['PUB-004']) });
  });
});
