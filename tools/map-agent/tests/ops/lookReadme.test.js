// The docs of the look vocabulary are real: README.look.md names its ops and params in backticks, lists the codes with their levels, states the default heights of the
// client, and every batch in it applies as written (and again with no change) and validates clean.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import { listOps } from '../../lib/ops/library.js';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { CODE_HINTS } from '../../lib/ops/codes.js';
import { LOOK_CODES } from '../../lib/ops/codes.look.js';
import { HEIGHT_BY_CLASS, LOOK_IDS } from '../../lib/kernel/look.js';
import { ROLE_WORDS } from '../../lib/ops/roles.js';
import { setup, engine } from './helpers.js';

const README = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'ops', 'README.look.md'));
const named = (word) => README.includes('`' + word + '`');
const batches = [...README.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
const fullBatches = batches.filter((b) => b.version === 1 && Array.isArray(b.ops));
const snippets = batches.filter((b) => typeof b.op === 'string');

describe('README.look.md documents the code', () => {
  it('names the ops, every param of hole.add and look.set, and the look params of the older ops', () => {
    for (const name of ['hole.add', 'look.set']) {
      expect(named(name), name).toBe(true);
      for (const p of listOps({ name })[0].params.filter((q) => !['as', 'seed', 'parent'].includes(q.name))) expect(named(p.name), `${name}.${p.name}`).toBe(true);
    }
    for (const word of ['heightCm', 'depthCm', 'drawnOnly', 'invisible', 'passable', 'shootThrough', 'Hole', 'parchment', 'look', 'polygon.add', 'rect.add', 'grid.add', 'wall.add', 'fence.add', 'room.add', 'corridor.add', 'scatter', 'shape.set', 'towers.heightCm', 'posts.heightCm']) {
      expect(named(word), word).toBe(true);
    }
    for (const op of ['polygon.add', 'rect.add', 'grid.add', 'wall.add', 'fence.add', 'room.add', 'corridor.add']) {
      const names = listOps({ name: op })[0].params.map((p) => p.name);
      expect(names, op).toContain('heightCm');
      expect(names, op).toContain('drawnOnly');
    }
  });

  it('lists the six codes with the level of the catalogue, a hint for errors, and the reserved range', () => {
    const rows = new Map(codeCatalogue().map((c) => [c.code, c]));
    const codes = Object.values(LOOK_CODES);
    expect(codes).toEqual(['OPS-190', 'OPS-191', 'OPS-192', 'OPS-193', 'OPS-194', 'OPS-195']);
    for (const code of codes) {
      expect(named(code), code).toBe(true);
      expect(rows.get(code), code).toBeDefined();
      expect(rows.get(code).summary.length, code).toBeGreaterThan(20);
      const level = README.split('\n').find((l) => l.startsWith(`| \`${code}\``)).split('|')[2].trim();
      expect(level, code).toBe(rows.get(code).level);
      if (rows.get(code).level !== 'info') expect(CODE_HINTS[code], code).toMatch(/\w{4}/);
    }
    expect(README).toContain('`OPS-196` to `OPS-199` are reserved');
  });

  it('the roles are role words and named', () => {
    for (const r of listOps({ name: 'hole.add' })[0].roles) {
      expect(ROLE_WORDS, r).toContain(r);
      expect(named(r), r).toBe(true);
    }
  });

  it('the default heights table is the knowledge table (and so the client)', () => {
    const row = (label) => README.split('\n').find((l) => l.startsWith(`| \`${label}\``));
    expect(row('Building')).toContain(String(HEIGHT_BY_CLASS.building));
    expect(row('Wall')).toContain(String(HEIGHT_BY_CLASS.wall));
    expect(row('Fence')).toContain('120');
    expect(row('Rock')).toContain(String(HEIGHT_BY_CLASS.rock));
    expect(row('Cliff')).toContain(String(HEIGHT_BY_CLASS.cliff));
    for (const id of LOOK_IDS) expect(named(id), id).toBe(true);
  });
});

describe('README.look.md examples are real', () => {
  it('has the two batches and the shape.set snippet', () => {
    expect(fullBatches.length).toBeGreaterThanOrEqual(2);
    expect(snippets.length).toBeGreaterThanOrEqual(1);
  });

  fullBatches.forEach((batch, i) => {
    it(`batch ${i + 1} ("${batch.label}") applies as written, again with no change, without a warning, and validates clean`, async () => {
      const t = await setup();
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(first.envelope.diagnostics.filter((d) => d.level === 'warn').map((d) => `${d.code} ${d.message}`)).toEqual([]);
      expect(t.readMap().look).toBe('parchment');
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
      const validated = await t.cli('validate', 'demo');
      const findings = validated.envelope.result?.findings ?? [];
      expect(findings.filter((f) => /^(reach\.|obst\.sealed_gap|schema\.|geom\.|road\.)/.test(f.id)).map((f) => `${f.id}: ${f.message}`), `batch ${i + 1}`).toEqual([]);
      // the picture and the collision of the documented examples agree (the keep: a solid roof over an invisible ring, the door notch over the gap of the ring)
      expect(findings.filter((f) => f.id === 'look.mass_mismatch').map((f) => f.message), `batch ${i + 1}`).toEqual([]);
      expect((await t.cli('compile', 'demo')).exitCode).toBe(0);
    });
  });

  it('the batch 1 snippet: shape.set heightCm on the keep applies on top of it', () => {
    const first = engine(fullBatches[0].ops);
    expect(first.ok, JSON.stringify(first.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
    for (const snippet of snippets) {
      const out = engine([{ ...snippet, as: 'edit' }], { model: first.model });
      expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      expect(out.model.obstaclePolygons.find((p) => p.name === 'Keep').heightCm).toBe(900);
    }
  });
});
