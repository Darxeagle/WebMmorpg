// Performance budgets of the generators on a 4000 x 4000 world (best of three: the budget is about the algorithm, not about whatever else the machine is
// doing while ~120 test files run in parallel). Measured on the development machine (Node 24, Windows): ridge 2000 long 29 ms, arc with 4 gates 15 ms, edgeBand
// whole edge 67 ms, massif 0.3 ms, ragged 1.4 ms, scatter of 150 rocks with 5 avoid items about 90 ms of its own (fields 67, core 20) plus the engine's
// guards. The design budgets are 150 ms per shape and 1 s for a scatter of 300; the thresholds asserted below are about twice those (and 5 to 10 times the
// idle measurements) so that a loaded machine running the whole suite does not turn them into flakes: they catch an algorithmic regression, not noise.

import { describe, it, expect, vi } from 'vitest';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { buildAvoidSet } from '../../../lib/ops/placement/avoid.js';
import { runScatter, buildDensity } from '../../../lib/ops/placement/scatterCore.js';
import { preparePalette } from '../../../lib/ops/placement/template.js';
import { engine, makeCtx, emptyModel } from '../helpers.js';
import { scatterOp, rock, BLOB } from './scatterHelpers.js';

vi.setConfig({ testTimeout: 60000 });

const best = (fn, n = 3) => {
  let ms = Infinity;
  let value;
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    value = fn();
    ms = Math.min(ms, performance.now() - t);
  }
  return { ms, value };
};

const WORLD = [
  { op: 'road.add', as: 'road', path: [[-1500, 1200], [-300, 500], [300, 100], [1400, -400]], width: 44, color: '#b59b6a', smooth: true },
  { op: 'road.add', as: 'road2', path: [[300, 100], [600, 900], [900, 1500]], width: 44, color: '#b59b6a', smooth: true },
  { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'ellipse', cx: 900, cy: 700, rx: 200, ry: 150 } },
  { op: 'zone.add', as: 'camp2', name: 'Camp 2', shape: { type: 'ellipse', cx: -900, cy: -700, rx: 200, ry: 150 } },
  { op: 'point.add', as: 'gate', name: 'North Gate', kind: 'Gate', at: [0, -1400] },
  { op: 'polygon.add', as: 'cliff', shape: { type: 'blob', cx: 200, cy: -300, rx: 220, ry: 130, roughness: 0.3, seed: 2 }, color: '#5b5750' },
  { op: 'polygon.add', as: 'belt', shape: { type: 'edgeBand', depth: 110, window: { from: 215, to: 335 }, seed: 1 }, color: '#5b5750' },
];
const AVOID = ['roads', 'zones', 'points', { ref: '@cliff', margin: 150 }, { ref: '@belt', margin: 100 }];

describe('performance budgets (4000 x 4000 blob territory)', () => {
  const ctx = makeCtx(emptyModel(), { territory: BLOB, seedKey: '1:@x:0' });
  const shape = (spec) => best(() => resolveShape(ctx, spec, 'shape')).ms;

  it('ridge, arc, edgeBand: a few tens of ms each (asserted: under 300)', () => {
    expect(shape({ type: 'ridge', path: [[-1500, -1000], [-500, -400], [500, -900], [1500, -300]], width: 140, seed: 3 })).toBeLessThan(300);
    expect(shape({ type: 'arc', cx: 0, cy: 0, r: 700, width: 150, gates: [{ deg: 0 }, { deg: 90 }, { deg: 180 }, { deg: 270 }], seed: 3 })).toBeLessThan(300);
    expect(shape({ type: 'arc', cx: 0, cy: 0, r: 700, width: 150, seed: 3 })).toBeLessThan(300);
    expect(shape({ type: 'edgeBand', depth: 110, window: { from: 215, to: 335 }, seed: 3 })).toBeLessThan(300);
    expect(shape({ type: 'edgeBand', depth: 120, seed: 3 })).toBeLessThan(500); // the whole edge, 12900 units
  });

  it('massif, ragged, sector: a few milliseconds (scatter resolves thousands of them)', () => {
    expect(shape({ type: 'massif', cx: 0, cy: 0, rx: 150, ry: 100, satellites: 4, seed: 3 })).toBeLessThan(25);
    expect(shape({ type: 'ragged', of: { type: 'ellipse', cx: 0, cy: 0, rx: 250, ry: 150 }, amp: 40, scale: 160, seed: 3 })).toBeLessThan(40);
    expect(shape({ type: 'sector', cx: 0, cy: 0, r1: 2000, from: 0, to: 90 })).toBeLessThan(10);
  });

  it('scatter of 150 rocks with 5 avoid items: the placement itself (fields + core) under 800 ms (about 90 idle)', () => {
    const world = engine(WORLD, { territory: BLOB }).model;
    const { ms, value } = best(() => {
      const c = makeCtx(world, { territory: BLOB, seedKey: '1:@rocks:0' });
      const set = buildAvoidSet(c, { avoid: AVOID, defaultMargin: 75, autoObstacles: 75, edgeMargin: 90, reach: 80 });
      const templates = [{ ...rock(), weight: 1, palette: preparePalette(rock().color), rel: 'template.shape' }];
      return runScatter(c, { area: c.territory.region, templates, avoid: set, density: buildDensity(c, { noise: { scale: 700, seed: 3 } }), count: 150, maxAttempts: 12000, gap: 75 });
    });
    expect(value.stats.placed).toBe(150);
    expect(ms).toBeLessThan(800);
  });

  it('the whole op in a batch (engine, guards and all): 150 rocks with 5 avoid items under 3 s; 300 mixed rocks at saturation under 5 s', () => {
    const batch = (extra) => [...WORLD, scatterOp({ avoid: AVOID, density: { noise: { scale: 700, seed: 3 } }, ...extra })];
    const small = best(() => engine(batch({ count: 150 }), { territory: BLOB }));
    expect(small.value.ok).toBe(true);
    expect(small.value.ops.at(-1).details.placed).toBe(150);
    expect(small.ms).toBeLessThan(3000);
    const mass = { kind: 'polygon', obstacleKind: 'Rock', shape: { type: 'massif', rx: [70, 110], ry: [50, 80], rot: 'any', satellites: 3 }, color: ['#6a6054', '#5f564b'] };
    const big = best(() => engine(batch({ count: 300, template: undefined, templates: [{ weight: 5, ...rock() }, { weight: 1, ...mass }] }), { territory: BLOB }), 2);
    expect(big.value.ok).toBe(true);
    expect(big.value.ops.at(-1).details.placed).toBeGreaterThan(150);
    expect(big.ms).toBeLessThan(5000);
  });
});
