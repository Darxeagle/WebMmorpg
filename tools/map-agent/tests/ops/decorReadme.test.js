// The docs of decor are real: every batch in README.decor.md applies as written (and applying it again changes nothing, and it leaves no placement finding),
// every parameter of decor.add and every decor template field is named in backticks, every code of the area is explained.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../helpers/readText.js';
import { listOps } from '../../lib/ops/library.js';
import { OPS_CODES } from '../../lib/ops/codes.js';
import { codeCatalogue } from '../../lib/kernel/diagnostics.js';
import { CHECKS } from '../../lib/validation/codes.js';
import { setup } from './helpers.js';

const OPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'ops');
const DECOR = readText(path.join(OPS_DIR, 'README.decor.md'));
const batches = [...DECOR.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));
const named = (word) => DECOR.includes('`' + word + '`');

describe('README.decor.md', () => {
  it('names decor.add and every parameter of it, and the template fields of the decor kind, in backticks', () => {
    const entry = listOps({ name: 'decor.add' })[0];
    expect(named('decor.add')).toBe(true);
    const words = [...entry.params.map((p) => p.name), 'kind', 'type', 'scale', 'flip', 'color', 'colorBy', 'passable', 'shootThrough', 'path', 'spacing', 'start', 'end', 'closed', 'jitter'];
    expect(words.filter((w) => !named(w))).toEqual([]);
  });

  it('explains OPS-187 and OPS-188, and the catalogue has a summary for each', () => {
    const catalogue = Object.fromEntries(codeCatalogue().map((c) => [c.code, c]));
    for (const code of [OPS_CODES.E_DECOR_TYPE, OPS_CODES.E_DECOR_REGISTRY]) {
      expect(named(code), code).toBe(true);
      expect(catalogue[code]?.summary, code).toMatch(/\w+ \w+ \w+/);
    }
    expect(named('CMP-003') && named('QRY-006')).toBe(true);
  });

  it('names every validation check about decor', () => {
    const ids = Object.keys(CHECKS).filter((id) => id.startsWith('decor.') || id === 'schema.decor' || id === 'terr.decor_outside');
    expect(ids.length).toBe(7);
    expect(ids.filter((id) => !named(id))).toEqual([]);
  });

  it('says nothing about art files or the hidden looks of a type', () => {
    expect(DECOR).not.toMatch(/variation|sprite|\.png/i);
  });

  it('has runnable batches', () => {
    expect(batches.length).toBeGreaterThanOrEqual(2);
  });

  batches.forEach((batch, i) => {
    it(`batch ${i + 1} applies as written on blob:4000x4000:seed=7, applying it again changes nothing, and it leaves no placement finding`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } });
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(first.envelope.diagnostics.filter((d) => d.level === 'warn').map((d) => `${d.code} ${d.message}`)).toEqual([]);
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
      const validated = await t.cli('validate', 'demo');
      const findings = validated.envelope.result?.findings ?? [];
      expect(findings.filter((f) => /^(decor\.|reach\.|obst\.sealed_gap|schema\.)/.test(f.id)).map((f) => `${f.id}: ${f.message}`), `batch ${i + 1}`).toEqual([]);
      expect(t.readMap().decor.length).toBeGreaterThan(0);
    });
  });
});
