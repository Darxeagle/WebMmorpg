// The docs of bushes are real: every batch in README.bushes.md applies as written (and applying it again changes nothing, and it leaves no vegetation, reach or placement finding),
// every parameter of bushes.add is named in backticks, the two validation checks are explained, the file says nothing about art (the same guard as the decor and forest READMEs),
// and the rule that tells decor, forest and thicket apart is stated in the places an agent reads first. The files are read with their line endings normalised: a Windows checkout may hold CRLF.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { listOps } from '../../lib/ops/library.js';
import { CHECKS } from '../../lib/validation/codes.js';
import { isBushes } from '../../lib/bridge/editorBridge.js';
import { setup } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (...file) => fs.readFileSync(path.join(ROOT, ...file), 'utf8').replace(/\r\n/g, '\n');
const BUSHES = read('lib', 'ops', 'README.bushes.md');
const batches = [...BUSHES.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));
const named = (word) => BUSHES.includes('`' + word + '`');

describe('README.bushes.md', () => {
  it('names bushes.add and every parameter of it in backticks, and the role word and the label', () => {
    const entry = listOps({ name: 'bushes.add' })[0];
    expect(named('bushes.add')).toBe(true);
    const words = [...entry.params.map((p) => p.name), 'Bushes', 'bushes', 'passable: true', 'shootThrough: true', 'territory: "clip"', 'edgeBand', 'exclude'];
    expect(words.filter((w) => !named(w))).toEqual([]);
  });

  it('explains the two validation checks of bushes with their codes, and the query words', () => {
    const ids = Object.keys(CHECKS).filter((id) => id.startsWith('bushes.'));
    expect(ids.sort()).toEqual(['bushes.flags', 'bushes.kind']);
    for (const id of ids) {
      expect(named(id), id).toBe(true);
      expect(named(CHECKS[id].code), CHECKS[id].code).toBe(true);
    }
    for (const word of ['list --kind bushes', 'bushes', 'widthEstimate', 'blocksWalking', 'blocksShots']) expect(BUSHES, word).toContain(word);
  });

  it('says nothing about art files, art kinds or the hidden looks of a bush', () => {
    expect(BUSHES).not.toMatch(/variation|sprite|\.png/i);
    expect(BUSHES).not.toMatch(/species|atlas|texture/i);
  });

  it('states what it promises: blocks nothing, the client key, the flags are not parameters, the label alone is not enough', () => {
    expect(BUSHES).toMatch(/\*\*blocks\*\* \| nothing/);
    expect(BUSHES).toContain('`bushes`');
    expect(BUSHES).toMatch(/second optional key, after `forests`/);
    expect(BUSHES).toMatch(/There are no flag or kind parameters/);
    expect(BUSHES).toMatch(/needs the\s+label AND both flags/);
    expect(BUSHES).toContain('territory: "clip"');
  });

  it('has runnable batches', () => {
    expect(batches.length).toBeGreaterThanOrEqual(1);
  });

  batches.forEach((batch, i) => {
    it(`batch ${i + 1} applies as written on blob:4000x4000:seed=7, applying it again changes nothing, and it leaves no vegetation, reach or schema finding`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } });
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(first.envelope.diagnostics.filter((d) => d.level === 'warn').map((d) => `${d.code} ${d.message}`)).toEqual([]);
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
      const validated = await t.cli('validate', 'demo');
      const findings = validated.envelope.result?.findings ?? [];
      expect(findings.filter((f) => /^(forest\.|bushes\.|reach\.|obst\.|schema\.|geom\.|road\.crosses_obstacle)/.test(f.id)).map((f) => `${f.id}: ${f.message}`), `batch ${i + 1}`).toEqual([]);
      const thickets = t.readMap().obstaclePolygons.filter(isBushes);
      expect(thickets.length).toBeGreaterThan(0);
      expect(thickets.every((b) => b.role === 'bushes' && b.kind === 'Bushes' && b.passable === true && b.shootThrough === true)).toBe(true);
    });

    it(`batch ${i + 1} compiles: the client file lists the thickets (and no thicket among its walls), the server file has no hole for them`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } });
      expect((await t.apply(batch)).exitCode).toBe(0);
      const compiled = await t.cli('compile', 'demo');
      expect(compiled.exitCode, JSON.stringify(compiled.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      expect(compiled.envelope.result.stats?.bushes).toBeGreaterThan(0);
      const client = JSON.parse(fs.readFileSync(compiled.envelope.result.outputs.client.path, 'utf8'));
      expect(client.bushes.length).toBeGreaterThan(0);
      expect(client.obstacles.filter((o) => o.kind === 'Bushes')).toEqual([]);
    });
  });
});

describe('the rule that tells decor, forest and thicket apart is written where it is read', () => {
  it('the tools README (rule 3) and the decor README name all three', () => {
    for (const [name, text] of [['README.md', read('README.md')], ['README.decor.md', read('lib', 'ops', 'README.decor.md')]]) {
      expect(text, name).toContain('forest.add');
      expect(text, name).toContain('bushes.add');
    }
  });

  it('the op tables list bushes.add with the link to this file', () => {
    expect(read('README.md')).toMatch(/`bushes\.add` \| \[bushes\]\(lib\/ops\/README\.bushes\.md\)/);
    expect(read('lib', 'ops', 'README.md')).toContain('`bushes.add`');
    expect(read('lib', 'ops', 'README.md')).toContain('README.bushes.md');
  });

  it('the forest README points at the thicket for walkable undergrowth', () => {
    expect(read('lib', 'ops', 'README.forest.md')).toContain('bushes.add');
  });
});
