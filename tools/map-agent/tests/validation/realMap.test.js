// Performance smoke on the REAL shared/maps/hearthfield/hearthfield.json (read-only; skipped when absent).
// Not a statement about the map's content (that is the user's work in progress and changes), only about speed,
// robustness and determinism on a large real map.

import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { parseMapText } from '../../lib/doc/serialize.js';
import { Territory } from '../../lib/territory/Territory.js';
import { REPO_ROOT } from '../../lib/doc/paths.js';
import { validateMap } from '../../lib/validation/validate.js';
import { clearContextCache, contextFor } from '../../lib/validation/context.js';
import { formatReportText } from '../../lib/validation/report.js';
import { travelFieldOfContext, fieldSummary } from '../../lib/validation/field.js';
import { findFreePositions, path as findPath, at, summary } from '../../lib/query/index.js';

vi.setConfig({ testTimeout: 60000 }); // the budgets below are asserted explicitly; the runner timeout only has to survive a loaded machine

const MAP_FILE = path.join(REPO_ROOT, 'shared', 'maps', 'hearthfield', 'hearthfield.json');
const present = fs.existsSync(MAP_FILE);

describe.skipIf(!present)('real hearthfield (read-only)', () => {
  let model, extras, unionTerritory, rectTerritory;
  beforeAll(() => {
    ({ model, extras } = parseMapText(fs.readFileSync(MAP_FILE, 'utf8')));
    // the map's own published territory
    unionTerritory = Territory.load(path.join(path.dirname(MAP_FILE), 'hearthfield.territory.json'));
    // a generous rect around everything
    rectTerritory = Territory.fromSpec('rect:20000x20000@0,0');
  });

  for (const [label, pick] of [['its published territory', () => unionTerritory], ['a generous rect', () => rectTerritory]]) {
    it(`full validation against ${label} takes < 6 s, finds no crashed check and prints a text report`, () => {
      // Best of three: the budget is about the algorithm, not about whatever else the machine is doing (the full suite
      // runs ~75 test files in parallel and a single cold run has been seen at 1.7-3 s under that load, 0.3 s alone).
      let ms = Infinity, report, findings;
      for (let attempt = 0; attempt < 3 && ms >= 6000; attempt++) {
        clearContextCache();
        const t = performance.now();
        ({ report, findings } = validateMap(model, pick(), { mapId: 'hearthfield', extras }));
        ms = Math.min(ms, performance.now() - t);
      }
      expect(ms).toBeLessThan(6000); // hearthfield carries a lot of decor and the 30-POI zones: ~3.4 s on a dev machine
      expect(findings.some((f) => f.id === 'validation.check_crashed')).toBe(false);
      expect(report.checksRun.length).toBeGreaterThan(55);
      expect(report.stats.counts.points).toBe(model.points.length);
      expect(formatReportText(report)).toContain('RESULT:');
    });
  }

  it('the cheap subset is clearly cheaper than the full run', () => {
    const run = (level) => {
      clearContextCache();
      const t = performance.now();
      validateMap(model, rectTerritory, { mapId: 'hearthfield', extras, level });
      return performance.now() - t;
    };
    run('cheap'); // warm up the JIT
    const cheap = run('cheap'), full = run('full');
    expect(cheap).toBeLessThan(full);
    expect(cheap).toBeLessThan(1000);
  });

  it('is deterministic on the real map', () => {
    clearContextCache();
    const a = validateMap(model, rectTerritory, { mapId: 'hearthfield', extras, lint: true });
    clearContextCache();
    const b = validateMap(model, rectTerritory, { mapId: 'hearthfield', extras, lint: true });
    expect(JSON.stringify(a.report)).toBe(JSON.stringify(b.report));
  });

  it('does not modify the model it was given', () => {
    const before = JSON.stringify(model.toJSON());
    validateMap(model, rectTerritory, { mapId: 'hearthfield', extras, lint: true });
    expect(JSON.stringify(model.toJSON())).toBe(before);
  });

  it('the travel field, free positions and queries stay interactive', () => {
    clearContextCache();
    const ctx = contextFor(model, rectTerritory, { extras, mapId: 'hearthfield' });
    // best of three (see above): the budgets are about the algorithms, not about the load of a parallel full-suite run
    const timed = (budgetMs, fn) => {
      let best = Infinity, out;
      for (let attempt = 0; attempt < 3 && best >= budgetMs; attempt++) {
        const t = performance.now();
        out = fn();
        best = Math.min(best, performance.now() - t);
      }
      return { ms: best, out };
    };

    const fieldRun = timed(1500, () => fieldSummary(travelFieldOfContext(ctx, undefined, { cell: 25 })));
    expect(fieldRun.ms).toBeLessThan(1500);
    expect(fieldRun.out.reachableCells).toBeGreaterThan(1000);
    expect(fieldRun.out.maxSeconds).toBeGreaterThan(10);

    const zone = model.zones[0]; // the map may have no zones yet; the free-position query is only timed when it has one
    if (zone) {
      const freeRun = timed(1500, () => findFreePositions(ctx, { within: { zone: { id: zone.id } }, radius: 40, count: 10, mustBeReachable: false }));
      expect(freeRun.ms).toBeLessThan(1500);
    }

    const spawn = ctx.spawn;
    const pathRun = timed(2000, () => findPath(ctx, { x: spawn.x, y: spawn.y }, { x: spawn.x + 900, y: spawn.y + 300 }));
    expect(pathRun.ms).toBeLessThan(2000);
    expect(pathRun.out.reachable === true || pathRun.out.reachable === false).toBe(true);

    const atRun = timed(1000, () => { for (let i = 0; i < 50; i++) at(ctx, { x: spawn.x + i * 7, y: spawn.y }); });
    expect(atRun.ms).toBeLessThan(1000);
    expect(summary(ctx).counts.points).toBe(model.points.length);
  });
});
