// A parameter grid: generated water maps must validate clean. The only findings allowed are narrow passages at a crossing that sits on a sharp bend,
// and then the op must have said so BEFORE (OPS-142 / OPS-143): the warnings are the net, validation the proof.

import { describe, it, expect, vi } from 'vitest';
import { engine } from '../helpers.js';
import { validateMap } from '../../../lib/validation/validate.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { expectCleanRings } from './fixtures.js';

vi.setConfig({ testTimeout: 120000 }); // ~50 applies + full validations: seconds alone, but the whole suite runs in parallel

const WORRYING = (f) => f.id.startsWith('reach.') || f.id === 'obst.sealed_gap' || f.id.startsWith('geom.') || f.id.startsWith('terr.obstacle') || f.id === 'road.crosses_obstacle';

function riverOps({ width, amp, yoff }) {
  return [
    { op: 'spawn.set', as: 'spawn', at: [0, 1450] },
    {
      op: 'river.add', as: 'river', name: 'River', path: [[-2100, yoff + 100], [-1000, yoff - 100], [0, yoff + 50], [1000, yoff - 150], [2100, yoff + 50]], width,
      ...(amp > 0 ? { meander: { amplitude: amp, wavelength: 800 } } : {}),
      crossings: [{ kind: 'ford', t: 0.3, width: 100 }, { kind: 'bridge', t: 0.7, width: 90 }],
    },
    { op: 'barrier.add', as: 'river-barrier', shape: '@river.water', crossings: '@river' },
    { op: 'point.add', as: 'north', name: 'North', kind: 'POI', at: [0, yoff - 450] },
  ];
}

describe('a river with a ford and a bridge validates clean over a grid of widths, meanders, seeds, territories and positions', () => {
  const territories = { 'rect:4000x4000': Territory.fromSpec('rect:4000x4000'), 'blob:4000x4000:seed=7': Territory.fromSpec('blob:4000x4000:seed=7'), 'blob:4000x4000:seed=11': Territory.fromSpec('blob:4000x4000:seed=11') };
  const cases = [];
  for (const territory of Object.keys(territories)) for (const width of [90, 130, 200]) for (const amp of [0, 60]) for (const seed of [1, 2, 3]) cases.push({ territory, width, amp, seed, yoff: seed === 2 ? -700 : -1100 });

  it(`${cases.length} combinations: apply succeeds, every ring is clean, nothing worrying is found without the op having warned about the bend`, () => {
    let warned = 0;
    for (const c of cases) {
      const label = JSON.stringify(c);
      const terr = territories[c.territory];
      const out = engine(riverOps(c), { territory: terr, seed: c.seed });
      expect(out.ok, `${label} ${JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))}`).toBe(true);
      expectCleanRings(out.model, label);
      const worrying = validateMap(out.model, terr, { mapId: 'demo' }).findings.filter(WORRYING);
      if (worrying.length > 0) {
        const codes = out.diagnostics.map((d) => d.code);
        expect(worrying.every((f) => f.id === 'reach.narrow_passage'), `${label}: ${worrying.map((f) => `${f.id} ${f.message}`).join(' | ')}`).toBe(true);
        expect(codes.includes('OPS-143') || codes.includes('OPS-142'), `${label}: the op did not warn about the bend`).toBe(true);
        warned += 1;
      }
    }
    expect(warned).toBeLessThan(cases.length / 4); // the warning is the exception, not the rule
  });
});

describe('a lake with a crossing and an island validates clean over a grid', () => {
  const cases = [];
  for (const rx of [200, 380]) for (const rot of [0, 60]) for (const seed of [1, 2]) for (const island of [false, true]) cases.push({ rx, rot, seed, island });

  it(`${cases.length} combinations: the whole map is walkable around and across the lake, nothing worrying is found`, () => {
    const terr = Territory.fromSpec('rect:4000x4000');
    for (const c of cases) {
      const label = JSON.stringify(c);
      const out = engine(
        [
          { op: 'spawn.set', as: 'spawn', at: [0, 1450] },
          {
            op: 'lake.add', as: 'lake', name: 'Lake', shape: { type: 'blob', at: [0, 0], rx: c.rx, ry: c.rx * 0.7, rot: c.rot, roughness: 0.25 },
            ...(c.island ? { islands: [{ shape: { type: 'ellipse', at: [0, 0], rx: 60, ry: 40 } }] } : {}),
            crossings: [{ kind: 'bridge', from: [-c.rx - 150, 0], to: [c.rx + 150, 0], width: 90 }],
          },
          { op: 'barrier.add', as: 'lake-barrier', shape: '@lake.water', crossings: '@lake', ...(c.island ? { cut: ['@lake.island'] } : {}) },
          { op: 'point.add', as: 'far', name: 'Far Shore', kind: 'POI', at: [c.rx + 400, 0] },
        ],
        { territory: terr, seed: c.seed },
      );
      expect(out.ok, `${label} ${JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))}`).toBe(true);
      expectCleanRings(out.model, label);
      const worrying = validateMap(out.model, terr, { mapId: 'demo' }).findings.filter(WORRYING);
      expect(worrying.map((f) => `${f.id} ${f.message}`), label).toEqual([]);
    }
  });
});
