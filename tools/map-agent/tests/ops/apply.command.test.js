// The `apply` command through the real CLI runner: transactions, idempotency, dry run, undo, batch files,
// single ops, catalogue, journal notes, extras, and the validate-after-apply hook (with a stub validate command).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { MapDocument } from '../../lib/doc/MapDocument.js';
import { MAP_PARAM } from '../../lib/cli/params.js';
import { diag } from '../../lib/kernel/diagnostics.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { runCli, executeCommand } from '../../lib/cli/run.js';
import { fixedClock } from '../helpers/cli.js';
import { tempRoots } from '../helpers/tmp.js';
import { setup, batchOf, firstError, codes, RICH_OPS } from './helpers.js';

const wash = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' };
const camp = { op: 'zone.add', as: 'camp-a', name: 'Camp A', shape: { type: 'blob', cx: -900, cy: 500, r: 200 } };
const spawn = { op: 'spawn.set', as: 'spawn', at: [0, 1200] };

describe('apply: the happy path', () => {
  it('applies a batch file given as positional argument and reports a structured diff', async () => {
    const t = await setup();
    const res = await t.apply(batchOf([wash, spawn, camp], { label: 'first design' }));
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    const env = res.envelope;
    expect(env).toMatchObject({ ok: true, command: 'apply', map: 'demo', rev: 2 });
    expect(env.result).toMatchObject({ applied: true, dryRun: false, changed: true, label: 'first design', rev: 2 });
    expect(env.result.diff.counts).toMatchObject({ created: 3, changed: 0, deleted: 0 });
    expect(env.result.diff.created.map((c) => [c.kind, c.name])).toEqual([['colorZone', ''], ['zone', 'Camp A'], ['point', 'Spawn']]);
    expect(env.result.diff.created.every((c) => /^[0-9a-f-]{36}$/.test(c.id))).toBe(true);
    expect(env.result.ops.map((o) => [o.index, o.op, o.as, o.summary])).toEqual([
      [0, 'colorZone.add', 'wash', 'created 1 colorZone'],
      [1, 'spawn.set', 'spawn', 'created 1 point'],
      [2, 'zone.add', 'camp-a', 'created 1 zone'],
    ]);
    expect(env.result.aliases['camp-a']).toMatchObject({ count: 1, kinds: { zone: 1 } });
    expect(env.result.aliases['camp-a'].bounds).toBeDefined();
    expect(env.result.stats).toMatchObject({ ops: 3, created: 3, territoryPolicy: 'default' });
    const map = t.readMap();
    expect(map.zones[0].name).toBe('Camp A');
    expect(map.groups.map((g) => g.genTag)).toEqual(['wash', 'camp-a']);
    const info = await t.cli('info', 'demo');
    expect(info.envelope.result.counts).toMatchObject({ zones: 1, points: 1, colorZones: 1, groups: 2 });
  });

  it('the batch label becomes the history label; --label overrides it; the default names the op count', async () => {
    const t = await setup();
    await t.apply(batchOf([wash], { label: 'wash only' }));
    await t.apply(batchOf([spawn], { label: '' }));
    await t.apply(batchOf([camp], { label: 'ignored' }), '--label', 'camp via flag');
    const hist = (await t.cli('history', 'demo')).envelope.result;
    expect(hist.timeline.map((e) => e.label)).toEqual(['init', 'wash only', 'apply 1 op', 'camp via flag']);
  });

  it('accepts the header fields seed and territory and keeps comment/unknown rules of the R0 loader', async () => {
    const t = await setup();
    const ok = await t.apply(batchOf([wash], { seed: 7, territory: 'error', comment: 'free text' }));
    expect(ok.exitCode, JSON.stringify(ok.envelope.diagnostics)).toBe(0);
    expect(ok.envelope.result.stats.territoryPolicy).toBe('error');
    const bad = await t.apply(batchOf([wash], { territory: 'sometimes' }));
    expect(bad.exitCode).toBe(1);
    expect(bad.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-005' });
    expect(bad.envelope.diagnostics[0].message).toMatch(/^territory: expected one of "ignore", "warn", "error", "clip"/);
    const stray = await t.apply({ ...batchOf([wash]), colour: 1 });
    expect(stray.envelope.diagnostics[0].message).toMatch(/colour: unknown property/);
  });
});

describe('apply: idempotency and replay', () => {
  it('applying the same batch twice: the second time changes nothing (same bytes, same rev, empty diff, OPS-112)', async () => {
    const t = await setup();
    const batch = batchOf(RICH_OPS);
    const first = await t.apply(batch);
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
    const text1 = t.mapText();
    const meta1 = JSON.parse(t.metaText());
    const second = await t.apply(batch);
    expect(second.exitCode).toBe(0);
    expect(second.envelope.result.changed).toBe(false);
    expect(second.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(second.envelope.rev).toBe(first.envelope.rev);
    expect(t.mapText()).toBe(text1);
    expect(JSON.parse(t.metaText()).timeline).toEqual(meta1.timeline);
    expect(second.envelope.diagnostics.map((d) => d.code)).toContain('OPS-112');
  });

  it('replay on the same base is byte-identical across independent sandboxes', async () => {
    const a = await setup();
    const b = await setup();
    await a.apply(batchOf(RICH_OPS, { seed: 5 }));
    await b.apply(batchOf(RICH_OPS, { seed: 5 }));
    expect(a.mapText()).toBe(b.mapText());
    const c = await setup();
    await c.apply(batchOf([...RICH_OPS, camp], { seed: 6 }));
    await a.apply(batchOf([...RICH_OPS, camp], { seed: 5 }));
    expect(c.mapText()).not.toBe(a.mapText()); // another seed: the unpinned blob outline differs
  });

  it('re-run with a changed parameter replaces in place: same ids, one changed shape', async () => {
    const t = await setup();
    const r1 = await t.apply(batchOf([wash, camp]));
    const before = t.readMap();
    const changed = { ...camp, shape: { type: 'blob', cx: -900, cy: 500, r: 260 } };
    const r2 = await t.apply(batchOf([wash, changed]));
    const after = t.readMap();
    expect(r2.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 1, deleted: 0 });
    expect(r2.envelope.result.diff.changed[0]).toMatchObject({ kind: 'zone', name: 'Camp A', fields: ['points'] });
    expect(after.zones[0].id).toBe(before.zones[0].id);
    expect(after.groups.map((g) => [g.id, g.name, g.genTag, g.memberIds])).toEqual(before.groups.map((g) => [g.id, g.name, g.genTag, g.memberIds]));
    expect(r2.envelope.result.ops[1].replaced).toBe(true);
    expect(r2.envelope.rev).toBe(r1.envelope.rev + 1);
  });
});

describe('apply: transactions', () => {
  it('a failing op leaves the document byte-identical and names ops[i], the op and the code', async () => {
    const t = await setup();
    await t.apply(batchOf([wash]));
    const text = t.mapText();
    const meta = t.metaText();
    const journal = fs.readFileSync(path.join(t.work, 'journal.jsonl'), 'utf8');
    const res = await t.apply(batchOf([camp, spawn, { op: 'zone.add', as: 'dup', name: 'Camp A', shape: { type: 'regular', cx: 0, cy: 0, r: 90, sides: 5 } }, { op: 'rect.add', as: 'never', cx: 0, cy: 0, w: 5, h: 5 }]));
    expect(res.exitCode).toBe(1);
    const err = firstError(res.envelope);
    expect(err).toMatchObject({ code: 'OPS-010', where: { kind: 'zone', name: 'Camp A' } });
    expect(err.message).toMatch(/^ops\[2\] zone\.add: /);
    expect(res.envelope.result).toBeNull();
    expect(t.mapText()).toBe(text);
    expect(t.metaText()).toBe(meta);
    expect(fs.readFileSync(path.join(t.work, 'journal.jsonl'), 'utf8')).toBe(journal);
  });

  it('an unknown field in an op is a schema error naming ops[i].field; the document stays untouched', async () => {
    const t = await setup();
    const text = t.mapText();
    const res = await t.apply(batchOf([{ op: 'rect.add', cx: 0, cy: 0, w: 5, h: 5, wat: 1 }]));
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-005', where: { kind: 'batch', index: 0 } });
    expect(res.envelope.diagnostics[0].message).toBe('ops[0].wat: unknown property');
    expect(t.mapText()).toBe(text);
  });

  it('--dry-run computes the diff and writes nothing (no rev, history or journal change), then a real apply gives the same diff', async () => {
    const t = await setup();
    const text = t.mapText();
    const meta = t.metaText();
    const journal = fs.readFileSync(path.join(t.work, 'journal.jsonl'), 'utf8');
    const dry = await t.apply(batchOf(RICH_OPS), '--dry-run');
    expect(dry.exitCode).toBe(0);
    expect(dry.envelope.result).toMatchObject({ applied: false, dryRun: true, changed: true, rev: 1 });
    expect(dry.envelope.diagnostics.map((d) => d.code)).toContain('OPS-116');
    expect(t.mapText()).toBe(text);
    expect(t.metaText()).toBe(meta);
    expect(fs.readFileSync(path.join(t.work, 'journal.jsonl'), 'utf8')).toBe(journal);
    const real = await t.apply(batchOf(RICH_OPS));
    expect(real.envelope.result.diff).toEqual(dry.envelope.result.diff);
    expect(real.envelope.result.hash).not.toBe(dry.envelope.result.hash);
  });

  it('a dry run of an invalid batch reports the same errors as a real run', async () => {
    const t = await setup();
    const res = await t.apply(batchOf([{ op: 'zone.add', as: 'z', name: 'Bad', shape: { type: 'rect', cx: 0, cy: 0, w: 10, h: 'x' } }]), '--dry-run');
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics[0].message).toBe('ops[0].shape.h: expected number, got "x"');
  });

  it('one apply = one undo step: undo restores the previous map text exactly, redo brings the batch back', async () => {
    const t = await setup();
    await t.apply(batchOf([wash]));
    const before = t.mapText();
    await t.apply(batchOf([wash, spawn, camp, RICH_OPS[1], RICH_OPS[2]]));
    const after = t.mapText();
    expect(after).not.toBe(before);
    const undo = await t.cli('undo', 'demo');
    expect(undo.exitCode).toBe(0);
    expect(t.mapText()).toBe(before);
    expect((await t.cli('redo', 'demo')).exitCode).toBe(0);
    expect(t.mapText()).toBe(after);
    const hist = (await t.cli('history', 'demo')).envelope.result;
    expect(hist.timeline).toHaveLength(3); // init, apply 1, apply 2
  });

  it('a hand edit of map.json (not yet journaled) is adopted by the commit instead of being lost', async () => {
    const t = await setup();
    await t.apply(batchOf([wash]));
    const map = t.readMap();
    map.obstacleRects.push({ id: 'hand-rect', name: 'By hand', centerX: 5, centerY: 5, width: 10, height: 10, rotationDeg: 0 });
    fs.writeFileSync(path.join(t.work, 'map.json'), JSON.stringify(map, null, 2));
    const res = await t.apply(batchOf([wash, camp]));
    expect(res.exitCode).toBe(0);
    expect(t.readMap().obstacleRects.map((r) => r.id)).toEqual(['hand-rect']);
    expect(t.readMap().zones).toHaveLength(1);
  });
});

describe('apply: batch files and single ops', () => {
  it('file problems: unreadable (CLI-003), not JSON (CLI-004), wrong map, unknown op, nothing given', async () => {
    const t = await setup();
    expect((await t.cli('apply', 'demo', path.join(t.dirs.base, 'missing.json'))).envelope.diagnostics[0].code).toBe('CLI-003');
    const bad = path.join(t.dirs.base, 'bad.json');
    fs.writeFileSync(bad, '{ nope');
    expect((await t.cli('apply', 'demo', bad)).envelope.diagnostics[0].code).toBe('CLI-004');
    const other = await t.apply({ ...batchOf([wash]), map: 'other' });
    expect(other.envelope.diagnostics[0].message).toMatch(/the file is for map "other" but the command targets "demo"/);
    const unknown = await t.apply(batchOf([{ op: 'bogus.add' }]));
    expect(unknown.envelope.diagnostics[0].message).toMatch(/ops\[0\]\.op: unknown op "bogus\.add"/);
    const neither = await t.cli('apply', 'demo');
    expect(neither.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(neither.envelope.diagnostics[0].message).toMatch(/exactly one of a batch file/);
    const both = await t.cli('apply', 'demo', bad, '--op', '{"op":"note","text":"x"}');
    expect(both.envelope.diagnostics[0].code).toBe('CLI-002');
  });

  it('a missing map is DOC-001 before anything else', async () => {
    const t = await setup();
    const res = await t.cli('apply', 'nomap', '--op', '{"op":"spawn.set","at":[0,0]}');
    expect(res.envelope.diagnostics[0].code).toBe('DOC-001');
  });

  it('--op applies one op given as JSON (and validates it like a batch)', async () => {
    const t = await setup();
    const res = await t.cli('apply', 'demo', '--op', '{"op":"spawn.set","at":[10,20]}');
    expect(res.exitCode, JSON.stringify(res.envelope.diagnostics)).toBe(0);
    expect(t.readMap().points[0]).toMatchObject({ name: 'Spawn', x: 10, y: 20 });
    const hist = (await t.cli('history', 'demo')).envelope.result;
    expect(hist.timeline.at(-1).label).toBe('apply spawn.set');
    const bad = await t.cli('apply', 'demo', '--op', '{"op":"spawn.set","at":[10,"y"]}');
    expect(bad.envelope.diagnostics[0].message).toMatch(/^ops\[0\]\.at: expected a point .*, got \[10,"y"\]$/);
    const notJson = await t.cli('apply', 'demo', '--op', '{oops');
    expect(notJson.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(notJson.envelope.diagnostics[0].message).toMatch(/--op is not valid JSON/);
  });

  it('--catalog and --describe list the op library (read-only, no working copy needed)', async () => {
    const t = await setup();
    const cat = await t.cli('apply', 'demo', '--catalog');
    expect(cat.exitCode).toBe(0);
    const names = cat.envelope.result.ops.map((o) => o.name);
    expect(names).toEqual(expect.arrayContaining(['rect.add', 'polygon.add', 'zone.add', 'point.add', 'spawn.set', 'home.set', 'colorZone.add', 'road.add', 'grid.add', 'select', 'shape.set', 'shape.move', 'shape.rotate', 'shape.duplicate', 'shape.delete', 'shape.reorder', 'note']));
    expect(cat.envelope.result.ops.find((o) => o.name === 'zone.add').required).toEqual(['name', 'shape']);
    const one = await t.cli('apply', 'demo', '--describe', 'road.add');
    expect(one.envelope.result).toMatchObject({ name: 'road.add', kind: 'create', tagged: true });
    expect(one.envelope.result.params.find((p) => p.name === 'path')).toMatchObject({ required: true, accepts: 'path' });
    expect(one.envelope.result.jsonSchema).toBeUndefined(); // the schema only comes with --schema (big ops would not fit one result)
    const withSchema = await t.cli('apply', 'demo', '--describe', 'road.add', '--schema');
    expect(withSchema.envelope.result.jsonSchema.required).toEqual(expect.arrayContaining(['op', 'path', 'width', 'color']));
    const unknown = await t.cli('apply', 'demo', '--describe', 'nope.op');
    expect(unknown.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(unknown.envelope.diagnostics[0].hint).toMatch(/rect\.add/);
    const lonely = await (async () => {
      const dirs = tempRoots();
      const registry = await loadRegistry();
      return runCli(['apply', 'ghost', '--catalog', '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, now: fixedClock(), log: () => {} });
    })();
    expect(lonely.exitCode).toBe(0);
  });

  it('the catalogue documents the batch header (territory per kind, prune) and the new ops and params', async () => {
    const t = await setup();
    const cat = await t.cli('apply', 'demo', '--catalog');
    expect(cat.envelope.result.header.map((h) => h.name)).toEqual(['seed', 'territory', 'prune']);
    expect(cat.envelope.result.header.find((h) => h.name === 'territory').description).toMatch(/ground paint \(colorZone, road\) may overhang/);
    expect(cat.envelope.result.header.find((h) => h.name === 'prune').description).toMatch(/OPS-118/);
    expect(cat.envelope.result.ops.find((o) => o.name === 'shape.array')).toMatchObject({ kind: 'create', required: ['target', 'count'] });
    expect(cat.envelope.result.ops.find((o) => o.name === 'point.add').required).toEqual(['name', 'kind', 'at']); // kind: checked by the op, not the schema
    const zone = await t.cli('apply', 'demo', '--describe', 'zone.add');
    expect(zone.envelope.result.params.find((p) => p.name === 'order')).toMatchObject({ accepts: 'order', required: false });
    const array = await t.cli('apply', 'demo', '--describe', 'shape.array');
    expect(array.envelope.result.example).toMatchObject({ op: 'shape.array', around: [600, 300], radius: 90, count: 5 });
    const arraySchema = await t.cli('apply', 'demo', '--describe', 'shape.array', '--schema');
    expect(arraySchema.envelope.result.jsonSchema.properties.count).toMatchObject({ type: 'integer', minimum: 1 });
    // every creating op takes "order"; no other op does
    for (const o of cat.envelope.result.ops) {
      const full = (await t.cli('apply', 'demo', '--describe', o.name)).envelope.result;
      expect(full.params.some((p) => p.name === 'order'), o.name).toBe(o.kind === 'create');
    }
  });

  it('the help command lists apply with its parameters', async () => {
    const t = await setup();
    const help = await t.cli('help', 'apply');
    expect(help.envelope.result.name).toBe('apply');
    expect(help.envelope.result.params.map((p) => p.name)).toEqual(['map', 'batch', 'op', 'batchJson', 'dryRun', 'label', 'catalog', 'describe', 'schema']);
    expect(help.envelope.result.params.find((p) => p.name === 'batch')).toMatchObject({ positional: 1 });
    expect(help.envelope.result.params.find((p) => p.name === 'batchJson')).toMatchObject({ type: 'object', required: false });
    const codesHelp = await t.cli('help', 'codes:OPS');
    expect(codesHelp.envelope.result.codes.filter((c) => c.code.startsWith('OPS-')).length).toBeGreaterThanOrEqual(40); // the core's 40; every later area adds its own
  });
});

describe('apply: the batch given inline (batchJson, the MCP way)', () => {
  /** Runs `apply` with an args OBJECT through the same executeCommand pipeline the CLI uses (the command line cannot carry an object). */
  async function applyInline(t, args) {
    const registry = await loadRegistry();
    return executeCommand({ registry, root: t.dirs.root, shared: t.dirs.shared, cwd: t.dirs.base, env: {}, now: fixedClock(), log: () => {} }, 'apply', { map: 'demo', ...args });
  }

  it('applies the same batch as a file, byte for byte (same map.json, same diff)', async () => {
    const a = await setup();
    const b = await setup();
    const batch = batchOf([wash, spawn, camp], { label: 'inline design', seed: 5 });
    const fromFile = await a.apply(batch);
    const inline = await applyInline(b, { batchJson: batch });
    expect(inline.ok, JSON.stringify(inline.diagnostics)).toBe(true);
    expect(inline).toMatchObject({ command: 'apply', map: 'demo', rev: 2 });
    expect(inline.result).toMatchObject({ applied: true, label: 'inline design', rev: 2 });
    expect(b.mapText()).toBe(a.mapText());
    expect(inline.result.diff).toEqual(fromFile.envelope.result.diff);
    expect(inline.result.summary.opLines).toEqual(fromFile.envelope.result.summary.opLines);
  });

  it('"version" and "map" may be left out; a different "map" is an error naming it', async () => {
    const t = await setup();
    const bare = await applyInline(t, { batchJson: { label: 'bare', ops: [spawn] } });
    expect(bare.ok, JSON.stringify(bare.diagnostics)).toBe(true);
    expect(t.readMap().points[0]).toMatchObject({ name: 'Spawn', x: 0, y: 1200 });
    const other = await applyInline(t, { batchJson: batchOf([camp], { map: 'other' }) });
    expect(other.ok).toBe(false);
    expect(other.diagnostics[0]).toMatchObject({ code: 'CLI-005' });
    expect(other.diagnostics[0].message).toMatch(/the file is for map "other" but the command targets "demo"/);
    const wrongVersion = await applyInline(t, { batchJson: { version: 2, ops: [spawn] } });
    expect(wrongVersion.diagnostics[0].message).toMatch(/^version: expected one of 1/);
  });

  it('errors are CLI-005 with ops[i].field paths, exactly the messages a batch file gets, and the map stays untouched', async () => {
    const t = await setup();
    const before = t.mapText();
    const bad = await applyInline(t, { batchJson: batchOf([wash, { op: 'spawn.set', at: [10, 'y'] }, { op: 'bogus.add' }, { ...camp, colour: 1 }]) });
    expect(bad.ok).toBe(false);
    expect(bad.result).toBe(null);
    expect(bad.diagnostics.every((d) => d.code === 'CLI-005')).toBe(true);
    const messages = bad.diagnostics.map((d) => d.message);
    expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/^ops\[1\]\.at: expected a point/), expect.stringMatching(/^ops\[2\]\.op: unknown op "bogus\.add"/), expect.stringMatching(/^ops\[3\]\.colour: unknown property/)]));
    expect(bad.diagnostics.find((d) => d.message.startsWith('ops[1].at')).where).toMatchObject({ kind: 'batch', index: 1 });
    expect(t.mapText()).toBe(before);
    const viaFile = await t.apply(batchOf([wash, { op: 'spawn.set', at: [10, 'y'] }, { op: 'bogus.add' }, { ...camp, colour: 1 }]));
    expect(viaFile.envelope.diagnostics.map((d) => d.message)).toEqual(messages);
  });

  it('exactly one of batch / op / batchJson; an object that is not an object is a parameter error', async () => {
    const t = await setup();
    const both = await applyInline(t, { batchJson: batchOf([spawn]), op: '{"op":"spawn.set","at":[0,0]}' });
    expect(both.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(both.diagnostics[0].message).toMatch(/exactly one of a batch file .* batchJson/);
    const withFile = await applyInline(t, { batchJson: batchOf([spawn]), batch: 'x.json' });
    expect(withFile.diagnostics[0].code).toBe('CLI-002');
    const none = await applyInline(t, {});
    expect(none.diagnostics[0].message).toMatch(/exactly one of a batch file/);
    for (const batchJson of ['{"ops":[]}', [1], 7, null]) {
      const res = await applyInline(t, { batchJson });
      expect(res.ok).toBe(false);
      expect(res.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
      expect(res.diagnostics[0].message).toMatch(/^batchJson: expected object, got /);
    }
  });

  it('the command line cannot carry it: --batch-json is a CLI-002 that says expected object', async () => {
    const t = await setup();
    const res = await t.cli('apply', 'demo', '--batch-json', JSON.stringify(batchOf([spawn])));
    expect(res.exitCode).toBe(1);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(res.envelope.diagnostics[0].message).toMatch(/^batchJson: expected object, got "/);
  });

  it('dryRun reports the diff and writes nothing; an empty ops list is a no-op apply', async () => {
    const t = await setup();
    const before = t.mapText();
    const dry = await applyInline(t, { batchJson: batchOf([wash, camp]), dryRun: true });
    expect(dry.ok, JSON.stringify(dry.diagnostics)).toBe(true);
    expect(dry.result).toMatchObject({ applied: false, dryRun: true });
    expect(dry.result.diff.counts.created).toBe(2);
    expect(t.mapText()).toBe(before);
    const empty = await applyInline(t, { batchJson: { ops: [] } });
    expect(empty.ok, JSON.stringify(empty.diagnostics)).toBe(true);
    expect(empty.result.changed).toBe(false);
  });
});

describe('apply: journal notes and extras', () => {
  it('note ops are written to the journal once (not again on an unchanged re-apply)', async () => {
    const t = await setup();
    const batch = batchOf([wash, { op: 'note', text: 'wash first, then camps' }], { label: 'with note' });
    await t.apply(batch);
    await t.apply(batch);
    const journal = fs.readFileSync(path.join(t.work, 'journal.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const notes = journal.filter((e) => e.kind === 'note');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ label: 'wash first, then camps', op: 1, batch: 'with note' });
  });

  it('top-level extra keys of map.json survive an apply', async () => {
    const t = await setup();
    const doc = MapDocument.load(t.work);
    doc.extras.futureLayer = { tiles: [1, 2, 3], note: 'keep me' };
    doc.commit('add extras');
    expect(t.readMap().futureLayer).toEqual({ tiles: [1, 2, 3], note: 'keep me' });
    await t.apply(batchOf([wash, camp]));
    expect(t.readMap().futureLayer).toEqual({ tiles: [1, 2, 3], note: 'keep me' });
    await t.apply(batchOf([{ op: 'shape.delete', target: { tag: 'camp-a' }, force: true }]));
    expect(t.readMap().futureLayer).toEqual({ tiles: [1, 2, 3], note: 'keep me' });
  });
});

describe('apply: territory policy through the CLI', () => {
  const far = { op: 'zone.add', as: 'far', name: 'Far Camp', shape: { type: 'regular', cx: 5000, cy: 0, r: 100, sides: 5 } };
  const edge = { op: 'polygon.add', as: 'edge', shape: { type: 'rect', cx: 2000, cy: 0, w: 300, h: 300 }, color: '#555555' };

  it('warn (default): a partly outside shape warns with where.x/y; a contract-named zone fully outside is an error', async () => {
    const t = await setup();
    const part = await t.applyOps([edge]);
    expect(part.exitCode).toBe(0);
    const w = part.envelope.diagnostics.find((d) => d.code === 'OPS-101');
    expect(w).toMatchObject({ level: 'warn', where: { kind: 'polygon', x: 2000, y: 0 } });
    expect(w.message).toMatch(/^ops\[0\] polygon\.add: polygon lies partly outside the territory \(50% inside\)/);
    const bad = await t.applyOps([far]);
    expect(bad.exitCode).toBe(1);
    expect(firstError(bad.envelope)).toMatchObject({ code: 'OPS-016', where: { kind: 'zone', name: 'Far Camp' } });
  });

  it('error: any shape outside is an error; clip: polygons are cut at the territory border', async () => {
    const t = await setup();
    const strict = await t.applyOps([edge], { territory: 'error' });
    expect(firstError(strict.envelope).code).toBe('OPS-016');
    const clipped = await t.applyOps([edge], { territory: 'clip' });
    expect(clipped.exitCode).toBe(0);
    const poly = t.readMap().obstaclePolygons[0];
    expect(Math.max(...poly.points.map((p) => p.x))).toBe(2000);
    expect(clipped.envelope.diagnostics.map((d) => d.code)).not.toContain('OPS-101');
  });

  it('a map without territory.json still applies (info OPS-115) but clip needs it', async () => {
    const t = await setup();
    fs.rmSync(path.join(t.work, 'territory.json'));
    const ok = await t.applyOps([{ op: 'rect.add', as: 'r', cx: 9000, cy: 0, w: 50, h: 50 }]);
    expect(ok.exitCode).toBe(0);
    expect(codes(ok.envelope)).toContain('OPS-115');
    const clip = await t.applyOps([wash], { territory: 'clip' });
    expect(clip.exitCode).toBe(1);
    expect(firstError(clip.envelope).code).toBe('OPS-017');
  });
});

describe('apply: validate after apply (feature-detected hook)', () => {
  function stub(behaviour, calls = []) {
    return {
      name: 'validate',
      summary: 'stub',
      params: { map: MAP_PARAM, level: { type: 'string', enum: ['cheap', 'full'], default: 'full' } },
      mutates: false,
      run: (ctx, args) => {
        calls.push({ ...args, rev: ctx.doc.rev });
        return behaviour(ctx, args);
      },
    };
  }

  it('calls validate { map, level: "cheap" } after a successful apply and appends its diagnostics with a clear prefix', async () => {
    const calls = [];
    const t = await setup({ cliOpts: { extra: [stub(() => ({ diagnostics: [diag('PUB-101', 'something is off', { level: 'info' })] }), calls)] } });
    const res = await t.apply(batchOf([wash]));
    expect(res.exitCode).toBe(0);
    expect(calls).toEqual([{ map: 'demo', level: 'cheap', rev: 2 }]); // it sees the committed state
    const d = res.envelope.diagnostics.find((x) => x.code === 'PUB-101');
    expect(d.message).toBe('validate info: something is off');
    expect(res.envelope.result.validation).toMatchObject({ ran: true, ok: true, level: 'cheap', counts: { error: 0, warn: 0, info: 1 } });
  });

  it('validation errors never make apply fail: they come back as warnings with the original severity in the message, plus OPS-117', async () => {
    const t = await setup({ cliOpts: { extra: [stub(() => ({ ok: false, diagnostics: [diag('PUB-002', 'no spawn point', { level: 'error' }), diag('PUB-103', 'meh', { level: 'warn' })] }))] } });
    const res = await t.apply(batchOf([wash]));
    expect(res.exitCode).toBe(0);
    expect(res.envelope.ok).toBe(true);
    expect(res.envelope.diagnostics.some((d) => d.level === 'error')).toBe(false);
    expect(res.envelope.diagnostics.find((d) => d.code === 'PUB-002')).toMatchObject({ level: 'warn', message: 'validate error: no spawn point' });
    expect(res.envelope.diagnostics.find((d) => d.code === 'OPS-117').message).toMatch(/1 error\(s\) and 1 warning\(s\)/);
    expect(res.envelope.result.validation).toMatchObject({ ok: false, counts: { error: 1, warn: 1 } });
  });

  it('territory facts are reported once: the ops guard (OPS-101) says it for the shapes the batch touched, the validate tail does not repeat it', async () => {
    const edge = { op: 'zone.add', as: 'edge', name: 'Edge Camp', shape: { type: 'regular', cx: 2000, cy: 0, r: 150, sides: 8 } };
    const stray = { op: 'rect.add', as: 'far', cx: 9000, cy: 0, w: 100, h: 100 };
    const t = await setup(); // the REAL validate runs after the apply
    const res = await t.apply(batchOf([wash, spawn, edge, stray]));
    expect(res.exitCode).toBe(0);
    const about = res.envelope.diagnostics.filter((d) => /outside the territory/.test(d.message));
    expect(about.map((d) => d.code).sort()).toEqual(['OPS-101', 'OPS-102']);
    expect(res.envelope.diagnostics.filter((d) => ['VAL-022', 'VAL-120', 'VAL-121'].includes(d.code))).toEqual([]);
    // the same map validated on its own still reports the facts (the whole-map view)
    const val = await t.cli('validate', t.id);
    expect(val.envelope.diagnostics.map((d) => d.code)).toEqual(expect.arrayContaining(['VAL-121']));
  });

  it('the tail drops exactly the coverage findings (terr.point_outside, terr.obstacle_outside, terr.zone_outside) and keeps the rest', async () => {
    const t = await setup({ cliOpts: { extra: [stub(() => ({ diagnostics: [diag('VAL-022', 'point outside', { level: 'error' }), diag('VAL-120', 'obstacle outside', { level: 'warn' }), diag('VAL-121', 'zone outside', { level: 'warn' }), diag('VAL-122', 'ground outside', { level: 'info' }), diag('PUB-103', 'meh', { level: 'warn' })] }))] } });
    const res = await t.apply(batchOf([wash]));
    expect(res.envelope.diagnostics.filter((d) => d.message.startsWith('validate ')).map((d) => d.code)).toEqual(['VAL-122', 'PUB-103']);
    expect(res.envelope.diagnostics.find((d) => d.code === 'OPS-117').message).toMatch(/0 error\(s\) and 1 warning\(s\)/);
    expect(res.envelope.result.validation.counts).toEqual({ error: 0, warn: 1, info: 1 });
  });

  it('is skipped for --dry-run and for a failed apply, and silently when there is no validate command', async () => {
    const calls = [];
    const t = await setup({ cliOpts: { extra: [stub(() => ({}), calls)] } });
    await t.apply(batchOf([wash]), '--dry-run');
    await t.apply(batchOf([{ op: 'zone.add', as: 'z', name: 'Bad', shape: [[0, 0], [9, 9], [9, 0], [0, 9]] }]));
    expect(calls).toEqual([]);

    const dirs = tempRoots();
    const registry = await loadRegistry({ exclude: ['validate'] });
    expect(registry.has('validate')).toBe(false);
    const run = (...argv) => runCli([...argv, '--root', dirs.root, '--shared', dirs.shared], { env: {}, registry, now: fixedClock(), log: () => {} });
    await run('init', 'demo', '--territory', 'rect:4000x4000');
    const file = path.join(dirs.base, 'b.json');
    fs.writeFileSync(file, JSON.stringify(batchOf([wash])));
    const res = await run('apply', 'demo', file);
    expect(res.exitCode).toBe(0);
    expect(res.envelope.result.validation).toBeNull();
    expect(res.envelope.diagnostics).toEqual([]);
  });

  it('also runs when the batch changed nothing (cheap), and a crashing validate does not break apply', async () => {
    const calls = [];
    const t = await setup({ cliOpts: { extra: [stub(() => { throw new Error('boom'); }, calls)] } });
    const first = await t.apply(batchOf([wash]));
    expect(first.exitCode).toBe(0); // the validate envelope failed (CLI-006) but apply is unaffected
    expect(first.envelope.diagnostics.some((d) => d.code === 'CLI-006')).toBe(true);
    const again = await t.apply(batchOf([wash]));
    expect(again.exitCode).toBe(0);
    expect(calls).toHaveLength(2);
  });
});
