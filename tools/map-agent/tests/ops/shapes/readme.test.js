// The docs of the area are real: every batch in README.shapes.md and README.scatter.md applies as written (and applying it again changes nothing),
// every parameter of the op and of every shape type of the area is named in backticks, every code of the area is explained.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { readText } from '../../helpers/readText.js';
import { listOps } from '../../../lib/ops/library.js';
import { extraShapeTypes } from '../../../lib/ops/shapeRegistry.js';
import { SHAPE_CODES } from '../../../lib/ops/codes.shapes.js';
import { codeCatalogue } from '../../../lib/kernel/diagnostics.js';
import { setup } from '../helpers.js';
import { GAP_FINDINGS } from '../scatter/scatterHelpers.js';

const OPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'lib', 'ops');
const read = (name) => readText(path.join(OPS_DIR, name));
const SHAPES = read('README.shapes.md');
const SCATTER = read('README.scatter.md');
const MY_TYPES = ['ridge', 'arc', 'edgeBand', 'massif', 'ragged', 'sector', 'circle', 'contour'];
const batchesOf = (text) => [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1])).filter((b) => b.version === 1 && Array.isArray(b.ops));
const named = (text, word) => text.includes('`' + word + '`');

describe('README.shapes.md / README.scatter.md', () => {
  it('names every shape type of the area and every property of it in backticks', () => {
    const missing = [];
    for (const type of MY_TYPES) {
      expect(extraShapeTypes().has(type), type).toBe(true);
      if (!named(SHAPES, type)) missing.push(type);
      for (const prop of Object.keys(extraShapeTypes().get(type).props)) if (!named(SHAPES, prop)) missing.push(`${type}.${prop}`);
    }
    expect(missing).toEqual([]);
  });

  it('names every parameter of scatter and every template field in backticks', () => {
    const entry = listOps({ name: 'scatter' })[0];
    expect(named(SCATTER, 'scatter')).toBe(true);
    const words = [...entry.params.map((p) => p.name), 'kind', 'weight', 'shape', 'w', 'h', 'rot', 'color', 'colorBy', 'obstacleKind', 'pointKind', 'zoneKind', 'extra', 'invisible', 'passable', 'shootThrough'];
    expect(words.filter((w) => !named(SCATTER, w))).toEqual([]);
  });

  it('explains every code of the area (OPS-022, OPS-160..166), and the catalogue has a summary for each', () => {
    const catalogue = Object.fromEntries(codeCatalogue().map((c) => [c.code, c]));
    for (const code of Object.values(SHAPE_CODES)) {
      expect(named(SHAPES + SCATTER, code), code).toBe(true);
      expect(catalogue[code]?.summary, code).toMatch(/\w+ \w+ \w+/);
    }
  });

  const batches = [...batchesOf(SHAPES).map((b, i) => [`README.shapes.md batch ${i + 1}`, b]), ...batchesOf(SCATTER).map((b, i) => [`README.scatter.md batch ${i + 1}`, b])];
  it('has runnable batches in both files', () => {
    expect(batchesOf(SHAPES).length).toBeGreaterThanOrEqual(1);
    expect(batchesOf(SCATTER).length).toBeGreaterThanOrEqual(2);
  });
  for (const [title, batch] of batches) {
    it(`${title} applies as written on blob:4000x4000:seed=7, applying it again changes nothing, and it leaves no gap finding`, async () => {
      const t = await setup({ territory: 'blob:4000x4000:seed=7', cliOpts: { maxInline: 50_000_000 } }); // the whole result inline, not spilled to a file
      const first = await t.apply(batch);
      expect(first.exitCode, JSON.stringify(first.envelope.diagnostics.filter((d) => d.level === 'error'))).toBe(0);
      const again = await t.apply(batch);
      expect(again.exitCode).toBe(0);
      expect(again.envelope.result.changed).toBe(false);
      const validated = await t.cli('validate', 'demo');
      const findings = validated.envelope.result?.findings ?? [];
      expect(findings.filter((f) => GAP_FINDINGS(f)).map((f) => f.id), title).toEqual([]);
    });
  }
});
