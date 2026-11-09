// README.structures.md stays true: every op, code, role and parameter is documented, and every JSON batch in it applies, validates and is a no-op the second time.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../../helpers/readText.js';
import { listOps } from '../../../lib/ops/library.js';
import { STRUCTURE_CODES } from '../../../lib/ops/codes.structures.js';
import { codeCatalogue } from '../../../lib/kernel/diagnostics.js';
import { ROLE_WORDS } from '../../../lib/ops/roles.js';
import { setup } from '../helpers.js';
import { badFindings } from './helpers.js';
import { parseMapText } from '../../../lib/doc/serialize.js';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'lib', 'ops', 'README.structures.md');
const README = readText(FILE);
const MINE = ['wall.add', 'fence.add', 'room.add', 'corridor.add', 'building.add', 'settlement.add'];
const blocks = [...README.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => ({ text: m[1], json: (() => { try { return JSON.parse(m[1]); } catch { return null; } })() }));
const batches = blocks.filter((b) => b.json && b.json.version === 1 && Array.isArray(b.json.ops)).map((b) => b.json);

describe('README.structures.md documents the code', () => {
  it('names every op of the area in backticks, and the area is exactly these six', () => {
    for (const name of MINE) expect(README, name).toContain(`\`${name}\``);
    const defined = listOps().filter((o) => ['wall', 'fence', 'room', 'corridor', 'building', 'settlement'].includes(o.name.split('.')[0])).map((o) => o.name);
    expect(defined.sort()).toEqual([...MINE].sort());
  });

  it('documents every parameter of every op of the area (in backticks)', () => {
    const missing = [];
    for (const entry of listOps().filter((o) => MINE.includes(o.name))) {
      for (const p of entry.params.filter((q) => q.name !== 'as' && q.name !== 'seed')) if (!README.includes(`\`${p.name}\``)) missing.push(`${entry.name}.${p.name}`); // as and seed are documented in README.md
    }
    expect(missing).toEqual([]);
  });

  it('lists every code OPS-120..134 of the area with its level, and every code of the file is in the catalogue', () => {
    const catalogue = Object.fromEntries(codeCatalogue().map((c) => [c.code, c]));
    for (const code of Object.values(STRUCTURE_CODES)) {
      expect(README, code).toContain(`\`${code}\``);
      expect(catalogue[code], code).toBeDefined();
      expect(code).toMatch(/^OPS-1[23]\d$/);
      const row = README.split('\n').find((l) => l.startsWith(`| \`${code}\` |`));
      expect(row, code).toMatch(new RegExp(`\\| ${catalogue[code].level === 'warn' ? 'warn' : catalogue[code].level} \\|`));
    }
  });

  it('every role the ops declare is a role word and is explained in the README', () => {
    for (const entry of listOps().filter((o) => MINE.includes(o.name))) {
      expect(entry.roles, entry.name).toBeDefined();
      for (const role of entry.roles) {
        expect(ROLE_WORDS, role).toContain(role);
        expect(README, `role ${role} of ${entry.name}`).toContain(`\`${role}\``);
      }
    }
  });
});

describe('the JSON batches of README.structures.md are real', () => {
  it('there are batches to run', () => {
    expect(batches.length).toBeGreaterThanOrEqual(3);
  });

  it('each applies on a fresh map, finds nothing wrong, and applying it again changes nothing', async () => {
    for (const batch of batches) {
      const t = await setup();
      const first = await t.apply(batch);
      expect(first.exitCode, `${batch.label}: ${JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))}`).toBe(0);
      const again = await t.apply(batch);
      expect(again.envelope.result.changed, batch.label).toBe(false);
      const model = parseMapText(t.mapText()).model;
      expect(badFindings(model), batch.label).toEqual([]);
    }
  }, 120000);

  it('the snippets in the op sections are valid ops (each applies on top of the Ashen batch)', async () => {
    const snippets = blocks.filter((b) => b.json && !b.json.version && b.json.op).map((b) => b.json);
    expect(snippets.length).toBeGreaterThanOrEqual(4);
    const t = await setup();
    for (const op of snippets) {
      const res = await t.applyOps([op]);
      expect(res.exitCode, `${op.op} ${op.as}: ${JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))}`).toBe(0);
    }
  }, 120000);
});
