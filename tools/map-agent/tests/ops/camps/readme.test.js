// README.paint.md and README.camps.md stay in sync with the code: every batch they show is real (applies, and applying it again changes nothing),
// every op, code, family and role they name exists, and every code of the area is documented.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../../helpers/readText.js';
import { setup } from '../helpers.js';
import { listOps } from '../../../lib/ops/library.js';
import { CAMP_CODES } from '../../../lib/ops/codes.camps.js';
import { FAMILIES } from '../../../lib/ops/placement/campFamilies.js';
import { codeCatalogue } from '../../../lib/kernel/diagnostics.js';
import { ROLE_WORDS } from '../../../lib/ops/roles.js';

const OPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'lib', 'ops');
const read = (name) => readText(path.join(OPS_DIR, name));
const PAINT = read('README.paint.md');
const CAMPS = read('README.camps.md');
const blocks = (text) => [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));

describe('README.paint.md / README.camps.md', () => {
  it('document every op of the area by name, every code of the area and every outline family', () => {
    expect(PAINT).toContain('`paint.rings`');
    expect(PAINT).toContain('`paint.patches`');
    expect(CAMPS).toContain('`camp.place`');
    for (const code of Object.values(CAMP_CODES)) expect(`${PAINT}\n${CAMPS}`, code).toContain(`\`${code}\``);
    for (const f of FAMILIES) expect(CAMPS, f).toContain(`\`${f}\``);
    for (const c of codeCatalogue().filter((x) => /^OPS-17\d$/.test(x.code))) expect(`${PAINT}\n${CAMPS}`, c.code).toContain(c.code);
  });

  it('every parameter of the three ops is named in the README of its area', () => {
    for (const [op, text] of [['paint.rings', PAINT], ['paint.patches', PAINT], ['camp.place', CAMPS]]) {
      const entry = listOps({ name: op })[0];
      for (const p of entry.params) {
        if (['as', 'seed', 'parent', 'order', 'extra', 'name', 'color'].includes(p.name)) continue; // the common ones are documented in README.md
        expect(text, `${op}.${p.name}`).toContain(`\`${p.name}\``);
      }
    }
  });

  it('the roles the ops stamp are real role words and are documented', () => {
    for (const op of ['paint.rings', 'paint.patches', 'camp.place']) {
      for (const role of listOps({ name: op })[0].roles) {
        expect(ROLE_WORDS).toContain(role);
        expect(`${PAINT}\n${CAMPS}`, `${op} ${role}`).toContain(`\`${role}\``);
      }
    }
  });

  it('the runnable batches are real: they apply cleanly on a fresh demo map, and applying them again changes nothing', async () => {
    const batches = [...blocks(PAINT), ...blocks(CAMPS)].filter((b) => b.version === 1 && Array.isArray(b.ops));
    expect(batches.length).toBeGreaterThanOrEqual(2);
    for (const batch of batches) {
      const t = await setup({ cliOpts: { maxInline: 50_000_000 } });
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(first.envelope.result.diff.counts.created).toBeGreaterThan(10);
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
    }
  }, 120000);

  it('the single-op examples in the text are valid ops (they parse and pass the static check)', async () => {
    const t = await setup();
    const ops = [...PAINT.matchAll(/```json\n(\{ "op": [\s\S]*?)\n```/g), ...CAMPS.matchAll(/```json\n(\{ "op": [\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]));
    expect(ops.length).toBeGreaterThanOrEqual(3);
    for (const op of ops) {
      const res = await t.applyOps([{ op: 'spawn.set', at: [0, 1500] }, { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' }, { op: 'polygon.add', as: 'hamlet-walls', shape: { type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }, color: '#7b7468' }, { op: 'polygon.add', as: 'river', shape: { type: 'rect', cx: 900, cy: 0, w: 100, h: 100 }, color: '#35597a' }, op], { seed: 7 });
      expect(res.exitCode, `${op.op}: ${JSON.stringify(res.envelope.diagnostics.filter((d) => d.level === 'error'))}`).toBe(0);
    }
  }, 120000);
});
