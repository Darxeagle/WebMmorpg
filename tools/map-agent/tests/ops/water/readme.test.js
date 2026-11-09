// README.water.md is the manual of the water ops: it must not drift from the code, and its batches must be real.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../../helpers/readText.js';
import { listOps } from '../../../lib/ops/library.js';
import { WATER_CODES } from '../../../lib/ops/codes.water.js';
import { ROLE_WORDS } from '../../../lib/ops/roles.js';
import { codeCatalogue } from '../../../lib/kernel/diagnostics.js';
import { CODE_HINTS } from '../../../lib/ops/codes.js';
import { engine, text } from '../helpers.js';

const README = readText(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'lib', 'ops', 'README.water.md'));
const OPS = ['lake.add', 'river.add', 'barrier.add', 'road.route'];
const blocks = [...README.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));

describe('README.water.md documents the code', () => {
  it('every op of the area by name, and every param of those ops in backticks', () => {
    for (const name of OPS) {
      expect(README, name).toContain(`\`${name}\``);
      for (const p of listOps({ name })[0].params) if (!['as', 'seed'].includes(p.name)) expect(README, `${name}.${p.name}`).toContain(`\`${p.name}\``);
    }
  });

  it('every code of the area, in backticks, and the catalogue row of each (level, summary, a hint for errors and warnings)', () => {
    const rows = new Map(codeCatalogue().map((c) => [c.code, c]));
    for (const code of Object.values(WATER_CODES)) {
      expect(README, code).toContain(`\`${code}\``);
      expect(rows.get(code), code).toBeDefined();
      expect(rows.get(code).summary.length, code).toBeGreaterThan(20);
      const level = README.split('\n').find((l) => l.startsWith(`| \`${code}\``)).split('|')[2].trim();
      expect(level, code).toBe(rows.get(code).level);
      if (rows.get(code).level !== 'info') expect(CODE_HINTS[code], code).toMatch(/\w{4}/);
    }
    expect(new Set(Object.values(WATER_CODES)).size).toBe(Object.values(WATER_CODES).length);
    for (const code of Object.values(WATER_CODES)) expect(code).toMatch(/^OPS-1(4\d|5[0-9])$/); // the range of the area: OPS-140..159
  });

  it('the roles the ops declare are role words and are named in the README', () => {
    for (const name of OPS) for (const r of listOps({ name })[0].roles ?? []) {
      expect(ROLE_WORDS, `${name} ${r}`).toContain(r);
      expect(README, `${name} ${r}`).toContain(`\`${r}\``);
    }
    expect(README).toContain('VAL-184');
    expect(README).toContain('road.crosses_obstacle');
  });
});

describe('README.water.md examples are real', () => {
  it('has a runnable batch for each of the four ops', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(4);
    const used = new Set(blocks.flatMap((b) => b.ops.map((o) => o.op)));
    for (const name of OPS) expect(used.has(name), name).toBe(true);
  });

  for (const [i, b] of blocks.entries()) {
    it(`batch ${i + 1} ("${b.label}") applies without error and applying it again changes nothing`, () => {
      const first = engine(b.ops, { seed: b.seed });
      expect(first.ok, JSON.stringify(first.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      expect(first.diagnostics.filter((d) => d.level === 'warn'), JSON.stringify(first.diagnostics)).toEqual([]);
      expect(first.diff.counts.created).toBeGreaterThan(0);
      const again = engine(b.ops, { model: first.model, seed: b.seed });
      expect(text(again.model)).toBe(text(first.model));
      expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    });
  }
});
