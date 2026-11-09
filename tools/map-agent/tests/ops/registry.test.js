// The op registry and its machine-readable catalogue (what apply --catalog/--describe, the docs and the later MCP
// tool descriptions derive from).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import { listOps, opNames, opSchemas, getOp, COMMON_PARAMS } from '../../lib/ops/library.js';
import { defineOps, OP_KINDS } from '../../lib/ops/registry.js';
import { OPS_CODES } from '../../lib/ops/codes.js';
import { allShapeTypeNames } from '../../lib/ops/shapeRegistry.js';
import { validateValue } from '../../lib/cli/schema.js';
import { engine, staticCheck, richModel } from './helpers.js';

const OPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'ops');
// README.md is the core doc; every area documents itself in README.<area>.md (shapes, scatter, paint, camps, structures, water, features ...): the sync tests read all of them
const READMES = fs.readdirSync(OPS_DIR).filter((f) => /^README(\.[a-z]+)?\.md$/.test(f)).sort();
const README = READMES.map((f) => readText(path.join(OPS_DIR, f))).join('\n');
const CORE_README = readText(path.join(OPS_DIR, 'README.md'));

describe('registry', () => {
  it('registers the round 1 library (later areas add their ops after these, in this order)', () => {
    const round1 = [
      'rect.add', 'polygon.add', 'zone.add', 'point.add', 'spawn.set', 'home.set', 'colorZone.add', 'road.add', 'grid.add',
      'select', 'shape.set', 'shape.move', 'shape.rotate', 'shape.duplicate', 'shape.delete', 'shape.reorder', 'note', 'shape.array',
    ];
    expect(opNames().slice(0, round1.length)).toEqual(round1);
    expect(opNames()).toEqual(expect.arrayContaining(['feature.adopt', 'feature.detach']));
    expect(new Set(opNames()).size).toBe(opNames().length);
  });

  it('every op has a kind, a summary, parameters with descriptions, and the common as/seed parameters', () => {
    for (const entry of listOps()) {
      expect(OP_KINDS, entry.name).toContain(entry.kind);
      expect(entry.summary.length, entry.name).toBeGreaterThan(15);
      expect(entry.tagged).toBe(entry.kind === 'create');
      const names = entry.params.map((p) => p.name);
      expect(names.slice(0, 2)).toEqual(['as', 'seed']);
      for (const p of entry.params) expect(p.description, `${entry.name}.${p.name}`).toMatch(/\w{4}/);
      expect(entry.jsonSchema.properties.op.enum).toEqual([entry.name]);
      expect(entry.jsonSchema.required).toContain('op');
    }
  });

  it('opSchemas() is what validateBatch needs: one entry per op, with as and seed, without the op field', () => {
    const schemas = opSchemas();
    expect(Object.keys(schemas)).toEqual(opNames());
    for (const [name, schema] of Object.entries(schemas)) {
      expect(schema.as, name).toEqual(COMMON_PARAMS.as);
      expect(schema.seed, name).toEqual(COMMON_PARAMS.seed);
      expect('op' in schema).toBe(false);
    }
  });

  it('as accepts letters, digits, _ and - only (no dot: the dot starts a reference property)', () => {
    const as = COMMON_PARAMS.as;
    const ok = (v) => validateValue({ type: 'object', properties: { as } }, { as: v }).ok;
    expect(ok('camp-a_2')).toBe(true);
    expect(ok('9lives')).toBe(true);
    expect(ok('a.b')).toBe(false);
    expect(ok('has space')).toBe(false);
    expect(ok('-lead')).toBe(false);
    expect(ok('x'.repeat(65))).toBe(false);
  });

  it('the catalogue is plain JSON and identical on every call', () => {
    const a = JSON.stringify(listOps());
    expect(JSON.parse(a)).toEqual(listOps());
    expect(JSON.stringify(listOps())).toBe(a);
    expect(listOps({ name: 'zone.add' })).toHaveLength(1);
    expect(listOps({ name: 'nope' })).toEqual([]);
  });

  it('every example is a complete, valid op that applies on a varied map', () => {
    for (const entry of listOps()) {
      const checked = staticCheck([entry.example]);
      expect(checked.errors, entry.name).toEqual([]);
      expect(checked.diagnostics, entry.name).toEqual([]);
      const out = engine([entry.example], { model: richModel('base-', ' Base') });
      expect(out.ok, `${entry.name}: ${JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))}`).toBe(true);
    }
  });

  it('every creating op example carries an "as" (so a re-run replaces instead of duplicating)', () => {
    for (const entry of listOps().filter((e) => e.kind === 'create')) expect(entry.example.as, entry.name).toMatch(/^[a-z0-9-]+$/);
  });

  it('defineOps rejects malformed definitions', () => {
    const ok = { name: 'test.thing', kind: 'edit', summary: 'does a thing for tests', params: {}, example: { op: 'test.thing' }, run: () => {} };
    expect(() => defineOps([{ ...ok, name: 'Bad Name' }])).toThrow(/noun\.verb/);
    expect(() => defineOps([{ ...ok, kind: 'weird' }])).toThrow(/kind must be/);
    expect(() => defineOps([{ ...ok, summary: '' }])).toThrow(/summary/);
    expect(() => defineOps([{ ...ok, params: { as: { type: 'string' } } }])).toThrow(/reserved/);
    expect(() => defineOps([{ ...ok, params: { op: { type: 'string' } } }])).toThrow(/reserved/);
    expect(() => defineOps([{ ...ok, run: null }])).toThrow(/run/);
    expect(() => defineOps([{ ...ok, example: { op: 'other.thing' } }])).toThrow(/example/);
    expect(() => defineOps([{ ...ok, name: 'rect.add', example: { op: 'rect.add' } }])).toThrow(/defined twice/);
    expect(getOp('test.thing')).toBeUndefined();
  });
});

describe('README stays in sync with the code', () => {
  it('documents every op by name', () => {
    for (const name of opNames()) expect(README, name).toContain(`\`${name}\``);
  });

  it('documents every OPS- code', () => {
    for (const code of Object.values(OPS_CODES)) expect(README, code).toContain(code);
  });

  it('documents every ShapeSpec type, selector key and reference property', () => {
    for (const t of ['points', 'rect', 'regular', 'ellipse', 'blob', 'roundedRect', 'strip', 'offset', 'boolean', 'ref', 'territory']) expect(README, t).toContain(`\`${t}\``);
    for (const t of allShapeTypeNames()) expect(README, t).toContain(`\`${t}\``); // built-in and registered types alike
    for (const k of ['kind', 'ids', 'name', 'nameMatch', 'tag', 'descendants', 'group', 'color', 'has', 'bbox', 'near', 'within', 'not', 'limit']) expect(README, k).toContain(`\`${k}\``);
    for (const r of ['@alias.centroid', '@alias.bounds', '@alias.outline']) expect(README, r).toContain(r);
  });
});

describe('README examples are real', () => {
  const blocks = [...CORE_README.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));

  it('has the three documented example batches of the core README (the area READMEs carry their own)', () => {
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => b.seed)).toEqual([7, 8, 7]);
  });

  it('example 3 (a second batch: stone ring, floor above the wash, path from @Spawn) builds on example 1 and is a no-op when applied again', async () => {
    const { setup } = await import('./helpers.js');
    const t = await setup();
    await t.apply(blocks[0]);
    const ring = await t.apply(blocks[2]);
    expect(ring.exitCode, JSON.stringify(ring.envelope.diagnostics)).toBe(0);
    expect(ring.envelope.result.diff.counts).toMatchObject({ created: 7, changed: 0, deleted: 0 }); // 5 stones + floor + path; the template never shows
    const map = t.readMap();
    expect(map.obstacleRects.map((r) => r.name)).toEqual(['Stone 1', 'Stone 2', 'Stone 3', 'Stone 4', 'Stone 5']);
    expect(map.obstacleRects.map((r) => ((r.rotationDeg % 360) + 360) % 360)).toEqual([0, 72, 144, 216, 288]);
    expect(map.colorZones.map((z) => z.name)).toEqual(['Ground wash', 'Ring floor', 'Spawn road', 'Ring path']); // the floor sits right above the wash
    expect(map.colorZones.at(-1).road.path[0]).toEqual({ x: 0, y: 1400 }); // @Spawn
    const again = await t.apply(blocks[2]);
    expect(again.envelope.result.changed).toBe(false);
  });

  it('example 1 creates 4 shapes and 3 groups, and applying it again changes nothing; example 2 re-rolls the blob in place', async () => {
    const { setup } = await import('./helpers.js');
    const t = await setup();
    const first = await t.apply(blocks[0]);
    expect(first.exitCode, JSON.stringify(first.envelope.diagnostics)).toBe(0);
    expect(first.envelope.result.diff.counts).toMatchObject({ created: 4, changed: 0, deleted: 0, groups: { created: 3 } });
    expect(first.envelope.result.notes).toHaveLength(1);
    const again = await t.apply(blocks[0]);
    expect(again.envelope.result.changed).toBe(false);
    const ids = t.readMap().zones.map((z) => z.id);
    const second = await t.apply(blocks[1]);
    expect(second.exitCode, JSON.stringify(second.envelope.diagnostics)).toBe(0);
    const changed = second.envelope.result.diff.changed;
    expect(second.envelope.result.diff.counts).toMatchObject({ created: 0, changed: 2, deleted: 0 });
    expect(changed.map((c) => c.kind).sort()).toEqual(['road', 'zone']);
    expect(changed.find((c) => c.kind === 'zone').fields).toEqual(['points']);
    expect(t.readMap().zones.map((z) => z.id)).toEqual(ids);
    const compile = await t.cli('compile', 'demo');
    expect(compile.exitCode, JSON.stringify(compile.envelope.diagnostics)).toBe(0);
  });
});

describe('public API (lib/ops/index.js)', () => {
  it('exports the documented surface', async () => {
    const api = await import('../../lib/ops/index.js');
    for (const name of ['listOps', 'opNames', 'opSchemas', 'getOp', 'prepareBatch', 'readBatchFile', 'prepareSingleOp', 'runBatch', 'applyBatch', 'resolveShape', 'checkShapeSpec', 'evalTarget', 'checkTarget', 'snapshotModel', 'diffSnapshots', 'OPS_CODES', 'CODE_HINTS']) {
      expect(api[name], name).toBeDefined();
    }
    expect(api.opNames()).toEqual(opNames());
  });
});
