// The tools generated from the command registry: one per command, named map_<command>, schemas from `params`, plus
// map_catalog / map_describe. Calls run through the CLI pipeline (runTool = executeCommand + limitEnvelope).

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { tempRoots } from '../helpers/tmp.js';
import { makeCli } from '../helpers/cli.js';
import { loadRegistry } from '../../lib/commands/_registry.js';
import { toJsonSchema } from '../../lib/cli/schema.js';
import { buildToolbox, runTool, toListEntry } from '../../mcp/tools.js';
import { inputSchemaProblems, schemaProblems } from './jsonSchema.js';

const registry = await loadRegistry();
const toolbox = buildToolbox(registry);
const names = (box) => box.tools.map((t) => t.name);

/** runTool with temp roots and an empty environment. */
function runner(box = toolbox) {
  const dirs = tempRoots();
  const env = { MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared };
  const run = async (name, args, opts = {}) => runTool(box, box.find(name), args, { env, cwd: dirs.base, log: () => {}, ...opts });
  return { dirs, run };
}

describe('the tool table is the registry', () => {
  it('has one map_<command> tool per command, plus map_catalog and map_describe, sorted, with valid unique names', () => {
    const expected = [...registry.names().map((n) => `map_${n}`), 'map_catalog', 'map_describe'].sort();
    expect(names(toolbox)).toEqual(expected);
    expect(new Set(names(toolbox)).size).toBe(names(toolbox).length);
    for (const name of names(toolbox)) expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    for (const command of ['init', 'info', 'territory', 'apply', 'validate', 'query', 'preview', 'compile', 'publish', 'undo', 'redo', 'history', 'list']) {
      expect(toolbox.find(`map_${command}`), command).toBeDefined();
    }
  });

  it('every inputSchema is a well-formed JSON Schema object, and is exactly toJsonSchema(command.params)', () => {
    for (const tool of toolbox.tools) {
      expect(inputSchemaProblems(tool.inputSchema, tool.name), tool.name).toEqual([]);
      const command = toolbox.registry.get(tool.command);
      expect(tool.inputSchema, tool.name).toEqual(toJsonSchema(command.params));
      expect(JSON.parse(JSON.stringify(tool.inputSchema)), tool.name).toEqual(tool.inputSchema); // survives the wire
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('never exposes the global flags: no root / shared / help property on any tool', () => {
    for (const tool of toolbox.tools) {
      for (const reserved of ['root', 'shared', 'help']) expect(Object.keys(tool.inputSchema.properties), `${tool.name}.${reserved}`).not.toContain(reserved);
    }
  });

  it('keeps CLI-only hints out of the schema (positional) and marks the map argument required', () => {
    for (const tool of toolbox.tools) {
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toContain('positional');
      const command = toolbox.registry.get(tool.command);
      if ('map' in command.params) expect(tool.inputSchema.required, tool.name).toContain('map');
    }
    expect(toolbox.find('map_list').inputSchema).toEqual({ type: 'object', properties: {}, additionalProperties: false });
  });

  it('has a description for every tool that starts with the command summary, and short hints where they matter', () => {
    for (const tool of toolbox.tools) {
      const command = toolbox.registry.get(tool.command);
      expect(tool.description.startsWith(command.summary), tool.name).toBe(true);
      expect(tool.description, tool.name).toMatch(/^[\x00-\x7f]*$/);
      expect(tool.description.length, tool.name).toBeLessThan(500);
    }
    expect(toolbox.find('map_apply').description).toMatch(/batchJson/);
    expect(toolbox.find('map_preview').description).toMatch(/path/);
    expect(toolbox.find('map_preview').description).toMatch(/no image is returned inline/);
  });

  it('map_apply takes the batch inline: batchJson is an object next to batch (file) and op (one op)', () => {
    const props = toolbox.find('map_apply').inputSchema.properties;
    expect(props.batchJson.type).toBe('object');
    expect(props.batch.type).toBe('string');
    expect(props.op.type).toBe('string');
    expect(props.dryRun.type).toBe('boolean');
    expect(toolbox.find('map_apply').inputSchema.required).toEqual(['map']);
  });

  it('lists in the wire form: name, description, inputSchema', () => {
    expect(Object.keys(toListEntry(toolbox.tools[0])).sort()).toEqual(['description', 'inputSchema', 'name']);
  });

  it('can never drift: a command added to the registry is a tool, an excluded one is gone', async () => {
    const extra = { name: 'zap', summary: 'Zap the map.', params: { map: { type: 'string', required: true }, power: { type: 'integer', min: 1, max: 9, default: 3, description: 'How hard.' } }, mutates: false, async run() { return { result: {} }; } };
    const withZap = buildToolbox(await loadRegistry({ extra: [extra] }));
    expect(names(withZap)).toContain('map_zap');
    expect(withZap.find('map_zap')).toMatchObject({ description: 'Zap the map.', inputSchema: { type: 'object', required: ['map'], properties: { power: { type: 'integer', minimum: 1, maximum: 9, default: 3, description: 'How hard.' } } } });
    const withoutPreview = buildToolbox(await loadRegistry({ exclude: ['preview', 'validate'] }));
    expect(names(withoutPreview)).not.toContain('map_preview');
    expect(names(withoutPreview)).not.toContain('map_validate');
    expect(names(withoutPreview)).toContain('map_apply');
  });

  it('the op library views need apply: without it there is no map_catalog / map_describe; a command named catalog would shadow one and is refused', async () => {
    const noApply = buildToolbox(await loadRegistry({ exclude: ['apply'] }));
    expect(names(noApply)).not.toContain('map_catalog');
    expect(names(noApply)).not.toContain('map_describe');
    const shadow = { name: 'catalog', summary: 'x', params: {}, mutates: false, async run() { return {}; } };
    expect(() => buildToolbox(new (registry.constructor)([...registry.list(), shadow]))).toThrow(/would shadow the MCP tool map_catalog/);
  });
});

describe('map_catalog and map_describe', () => {
  it('map_catalog is apply --catalog: same result, no map, no rev, read-only (nothing created in the work root)', async () => {
    const { dirs, run } = runner();
    const res = await run('map_catalog', {});
    expect(res.isError).toBe(false);
    expect(res.envelope).toMatchObject({ ok: true, command: 'catalog', map: null, rev: null, diagnostics: [], artifacts: [] });
    expect(res.envelope.result.ops.map((o) => o.name)).toEqual(expect.arrayContaining(['rect.add', 'zone.add', 'spawn.set', 'camp.place', 'settlement.add']));
    expect(res.envelope.result.header.map((h) => h.name)).toEqual(['seed', 'territory', 'prune']);
    expect(res.text.length).toBeLessThan(20000); // the catalogue is meant to fit one reply
    expect(fs.readdirSync(dirs.root)).toEqual([]);
    // identical to the CLI flag
    const cli = await makeCli(dirs);
    await cli('init', 'demo', '--territory', 'rect:1000x1000');
    const viaCli = await cli('apply', 'demo', '--catalog');
    expect(res.envelope.result).toEqual(viaCli.envelope.result);
  });

  it('map_describe {op} is apply --describe <op>; schema: true adds the JSON schema', async () => {
    const { dirs, run } = runner();
    const cli = await makeCli(dirs);
    await cli('init', 'demo', '--territory', 'rect:1000x1000');
    const plain = await run('map_describe', { op: 'zone.add' });
    expect(plain.isError).toBe(false);
    expect(plain.envelope).toMatchObject({ ok: true, command: 'describe', map: null, rev: null });
    expect(plain.envelope.result).toMatchObject({ name: 'zone.add', kind: 'create' });
    expect(plain.envelope.result.jsonSchema).toBeUndefined();
    expect(plain.envelope.result).toEqual((await cli('apply', 'demo', '--describe', 'zone.add')).envelope.result);
    const withSchema = await run('map_describe', { op: 'zone.add', schema: true });
    expect(withSchema.envelope.result.jsonSchema.required).toEqual(expect.arrayContaining(['op', 'name', 'shape']));
    expect(withSchema.envelope.result).toEqual((await cli('apply', 'demo', '--describe', 'zone.add', '--schema')).envelope.result);
    expect(schemaProblems(withSchema.envelope.result.jsonSchema.properties.name, 'name')).toEqual([]);
  });

  it('map_describe errors are tool errors with the usual codes: unknown op lists the ops, missing/odd arguments are path-qualified', async () => {
    const { run } = runner();
    const unknown = await run('map_describe', { op: 'nope.op' });
    expect(unknown.isError).toBe(true);
    expect(unknown.envelope).toMatchObject({ ok: false, command: 'describe', map: null, result: null });
    expect(unknown.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-002' });
    expect(unknown.envelope.diagnostics[0].message).toBe('unknown op "nope.op"');
    expect(unknown.envelope.diagnostics[0].hint).toMatch(/rect\.add/);
    expect((await run('map_describe', {})).envelope.diagnostics[0].message).toBe('op: required');
    expect((await run('map_describe', { op: '' })).envelope.diagnostics[0].message).toMatch(/^op: expected at least 1 character/);
    expect((await run('map_describe', { op: 'zone.add', schema: 'yes' })).envelope.diagnostics[0].message).toBe('schema: expected boolean, got "yes"');
    expect((await run('map_describe', { op: 'zone.add', map: 'demo' })).envelope.diagnostics[0].message).toBe('map: unknown property');
    expect((await run('map_catalog', { x: 1 })).envelope.diagnostics[0].message).toBe('x: unknown property');
  });

  it('a huge description spills like any big result: next to the work root (no map), summary of the keys inline', async () => {
    const { dirs, run } = runner();
    const res = await run('map_describe', { op: 'settlement.add', schema: true });
    expect(res.envelope.result).toMatchObject({ truncated: true });
    expect(res.envelope.result.resultKeys).toHaveProperty('jsonSchema');
    const spill = path.join(dirs.root, 'last-result.json');
    expect(res.envelope.result.path).toBe(spill);
    expect(res.envelope.artifacts.at(-1)).toMatchObject({ kind: 'full-result', path: spill });
    const full = JSON.parse(fs.readFileSync(spill, 'utf8'));
    expect(full.result.name).toBe('settlement.add');
    expect(full.result.jsonSchema.type).toBe('object');
    expect(fs.readdirSync(dirs.root)).toEqual(['last-result.json']); // no "catalog" work dir was invented for the placeholder map
    expect(res.text).toMatch(/^[\x00-\x7f]*$/);
  });
});

describe('runTool runs the CLI pipeline', () => {
  it('maps the envelope to isError, uses the work root of the environment, and writes only inside it', async () => {
    const { dirs, run } = runner();
    const init = await run('map_init', { map: 'demo', territory: 'rect:2000x2000' });
    expect(init.isError).toBe(false);
    expect(init.envelope).toMatchObject({ ok: true, command: 'init', map: 'demo', rev: 1 });
    expect(fs.existsSync(path.join(dirs.root, 'demo', 'map.json'))).toBe(true);
    const again = await run('map_init', { map: 'demo', territory: 'rect:2000x2000' });
    expect(again.isError).toBe(true);
    expect(again.envelope.diagnostics[0].code).toBe('DOC-003');
    const ghost = await run('map_info', { map: 'ghost' });
    expect(ghost.isError).toBe(true);
    expect(ghost.envelope.diagnostics[0].code).toBe('DOC-001');
    const badId = await run('map_info', { map: 'Bad Id' });
    expect(badId.envelope.diagnostics[0].code).toBe('DOC-002');
    expect(fs.readdirSync(dirs.base).sort()).toEqual(['shared', 'work']);
  });

  it('the roots come from the environment with the CLI precedence: empty variables fall back to the defaults, relative ones to the cwd', async () => {
    const dirs = tempRoots();
    const box = toolbox;
    const rel = await runTool(box, box.find('map_list'), {}, { env: { MAP_AGENT_ROOT: 'w', MAP_AGENT_SHARED: 's' }, cwd: dirs.base, log: () => {} });
    expect(rel.envelope.result).toMatchObject({ root: path.join(dirs.base, 'w'), shared: path.join(dirs.base, 's') });
    const blank = await runTool(box, box.find('map_list'), {}, { env: { MAP_AGENT_ROOT: '', MAP_AGENT_SHARED: '' }, cwd: dirs.base, log: () => {} });
    expect(blank.envelope.result.root).toMatch(/map-agent[\\/]work$/);
    expect(blank.envelope.result.shared).toMatch(/shared[\\/]maps$/);
  });

  it('truncates a huge result like the CLI: spill file, CLI-101, full-result artifact, the compact summary stays inline', async () => {
    const { dirs, run } = runner();
    await run('map_init', { map: 'demo', territory: 'rect:4000x4000' });
    const ops = Array.from({ length: 300 }, (_, i) => ({ op: 'rect.add', cx: -1800 + (i % 30) * 120, cy: -1800 + Math.floor(i / 30) * 120, w: 60, h: 60 }));
    const res = await run('map_apply', { map: 'demo', batchJson: { label: 'many rects', ops } });
    expect(res.isError).toBe(false);
    expect(res.envelope.result.truncated).toBe(true);
    expect(res.envelope.result.summary).toMatchObject({ ok: true, applied: true, label: 'many rects', counts: { created: 300, changed: 0, deleted: 0 } });
    expect(res.envelope.result.summary.opLines.length).toBeGreaterThan(0);
    expect(res.envelope.diagnostics.map((d) => d.code)).toContain('CLI-101');
    const spill = path.join(dirs.root, 'demo', 'out', 'last-result.json');
    expect(res.envelope.artifacts.at(-1)).toMatchObject({ kind: 'full-result', path: spill });
    const full = JSON.parse(fs.readFileSync(spill, 'utf8')); // the whole envelope, not the summary
    expect(full.result.diff.counts.created).toBe(300);
    expect(full.result.ops).toHaveLength(300);
    expect(res.text.length).toBeLessThan(20000);
    expect(res.text).toMatch(/^[\x00-\x7f]*$/);
  }, 30_000); // (300 ops through the whole pipeline: well under the default 5 s alone, over it while the full suite runs in parallel)

  it('maxInline lowers the limit (the same knob the CLI runner has)', async () => {
    const { run } = runner();
    const res = await run('map_catalog', {}, { maxInline: 500 });
    expect(res.envelope.result.truncated).toBe(true);
  });

  it('a crash inside a command becomes CLI-006, not an exception', async () => {
    const boom = { name: 'boom', summary: 'x', params: {}, mutates: false, async run() { throw new Error('exploded'); } };
    const box = buildToolbox(await loadRegistry({ extra: [boom] }));
    const logs = [];
    const dirs = tempRoots();
    const res = await runTool(box, box.find('map_boom'), {}, { env: { MAP_AGENT_ROOT: dirs.root, MAP_AGENT_SHARED: dirs.shared }, log: (m) => logs.push(m) });
    expect(res.isError).toBe(true);
    expect(res.envelope.diagnostics[0]).toMatchObject({ code: 'CLI-006' });
    expect(logs.join('')).toMatch(/exploded/);
  });
});
