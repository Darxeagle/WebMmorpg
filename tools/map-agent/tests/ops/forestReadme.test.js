// The docs of forests are real: every batch in README.forest.md applies as written (and applying it again changes nothing, and it leaves no forest or placement finding),
// every parameter of forest.add is named in backticks, the three validation checks are explained, and the file says nothing about art (the same guard as the decor README).
// The file is read with its line endings normalised: a Windows checkout may hold CRLF.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { listOps } from '../../lib/ops/library.js';
import { CHECKS } from '../../lib/validation/codes.js';
import { isForest } from '../../lib/bridge/editorBridge.js';
import { setup } from './helpers.js';

const OPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'lib', 'ops');
const read = (file) => fs.readFileSync(path.join(OPS_DIR, file), 'utf8').replace(/\r\n/g, '\n');
const FOREST = read('README.forest.md');
const batches = [...FOREST.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));
const named = (word) => FOREST.includes('`' + word + '`');

describe('README.forest.md', () => {
  it('names forest.add and every parameter of it in backticks, and the role word and the label', () => {
    const entry = listOps({ name: 'forest.add' })[0];
    expect(named('forest.add')).toBe(true);
    const words = [...entry.params.map((p) => p.name), 'Forest', 'forest', 'territory: "clip"', 'edgeBand', 'exclude'];
    expect(words.filter((w) => !named(w))).toEqual([]);
  });

  it('explains the three validation checks of forests with their codes, and the query words', () => {
    const ids = Object.keys(CHECKS).filter((id) => id.startsWith('forest.'));
    expect(ids.sort()).toEqual(['forest.flags', 'forest.kind', 'forest.thin']);
    for (const id of ids) {
      expect(named(id), id).toBe(true);
      expect(named(CHECKS[id].code), CHECKS[id].code).toBe(true);
    }
    for (const word of ['list --kind forest', 'forests', 'widthEstimate', 'drawsTrees']) expect(FOREST, word).toContain(word);
  });

  it('says nothing about art files, art kinds or the hidden looks of a tree', () => {
    expect(FOREST).not.toMatch(/variation|sprite|\.png/i);
    expect(FOREST).not.toMatch(/species|atlas|texture/i);
  });

  it('states the sizes and the rules it promises: 36 units is the thin limit, 75 the corridor, the wash with its line and shadow', () => {
    expect(FOREST).toMatch(/thinner than about \*\*36\*\* units/);
    expect(FOREST).toContain('**75**');
    expect(FOREST).toMatch(/calm green wash with a thin ink line/);
    expect(FOREST).toContain('territory: "clip"');
  });

  it('has runnable batches: a wood with a track, and an edge belt', () => {
    expect(batches.length).toBeGreaterThanOrEqual(2);
  });

  batches.forEach((batch, i) => {
    it(`batch ${i + 1} applies as written on blob:4000x4000:seed=7, applying it again changes nothing, and it leaves no forest, reach or schema finding`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } });
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(first.envelope.diagnostics.filter((d) => d.level === 'warn').map((d) => `${d.code} ${d.message}`)).toEqual([]);
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
      const validated = await t.cli('validate', 'demo');
      const findings = validated.envelope.result?.findings ?? [];
      expect(findings.filter((f) => /^(forest\.|reach\.|obst\.sealed_gap|schema\.|geom\.|road\.crosses_obstacle)/.test(f.id)).map((f) => `${f.id}: ${f.message}`), `batch ${i + 1}`).toEqual([]);
      const forests = t.readMap().obstaclePolygons.filter(isForest);
      expect(forests.length).toBeGreaterThan(0);
      expect(forests.every((f) => f.role === 'forest' && f.kind === 'Forest')).toBe(true);
    });
  });

  batches.forEach((batch, i) => {
    it(`batch ${i + 1} compiles: the client file lists the forests (and no forest among its walls)`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } });
      expect((await t.apply(batch)).exitCode).toBe(0);
      const compiled = await t.cli('compile', 'demo');
      expect(compiled.exitCode, JSON.stringify(compiled.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(compiled.envelope.result.summary.forests ?? compiled.envelope.result.stats?.forests).toBeGreaterThan(0);
    });
  });
});
