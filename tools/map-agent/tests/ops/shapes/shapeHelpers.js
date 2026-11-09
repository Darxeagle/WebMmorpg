// Helpers and the contract every new ShapeSpec type must satisfy (R2_PLUMBING 11): rings simple / clockwise / integer / <= 250 vertices,
// deterministic, replay == fresh, seeds precedence, ids independent of seeds, unknown fields survive, and a full validation finds nothing wrong.

import { describe, it, expect, vi } from 'vitest';
import { signedArea } from '../../../lib/bridge/editorBridge.js';
import { polygonProblems, area, totalArea } from '../../../lib/geom/poly.js';
import { Territory } from '../../../lib/territory/Territory.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { validateMap } from '../../../lib/validation/validate.js';
import { clearContextCache } from '../../../lib/validation/context.js';
import { engine, emptyModel, makeCtx, text } from '../helpers.js';

// the property tests below run dozens of generators and validations: the default 5 s per test is too tight when ~130 test files run in parallel
vi.setConfig({ testTimeout: 60000 });

export const RECT = Territory.fromSpec('rect:4000x4000');
export const BLOB = Territory.fromSpec('blob:4000x4000:seed=7');

/** A polygon.add op for a shape spec (an obstacle feature "x"). */
export const polygonOp = (shape, extra = {}) => ({ op: 'polygon.add', as: 'x', color: '#5f564b', kind: 'Cliff', shape, ...extra });

/** Problems of one stored obstacle ring (empty = fine): whole numbers, clockwise, simple, within the vertex limit. */
export function ringProblems(points) {
  const out = [];
  if (points.some((p) => !Number.isInteger(p.x) || !Number.isInteger(p.y))) out.push('not whole numbers');
  if (!(signedArea(points) > 0)) out.push('not clockwise');
  out.push(...polygonProblems(points, { touching: false }));
  if (points.length > 250) out.push(`${points.length} vertices`);
  return out;
}

/** Runs ops and asserts the batch worked; returns the outcome. */
export function run(ops, opts) {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
}

/** The obstacle polygons a model holds, in array order. */
export const polys = (model) => model.obstaclePolygons;

/** Asserts every stored polygon is a clean ring of at least `minArea` square units. */
export function expectCleanRings(model, { minArea = 300 } = {}) {
  for (const p of polys(model)) {
    expect(ringProblems(p.points), `polygon ${p.id}`).toEqual([]);
    expect(area(p.points), `polygon ${p.id} area`).toBeGreaterThanOrEqual(minArea);
  }
}

/** Area of the region a spec resolves to (unrounded), resolved the way polygon.add "x" in a batch with `seed` resolves it. */
export function resolvedArea(spec, { territory = RECT, seed = 1, model = emptyModel() } = {}) {
  const ctx = makeCtx(model, { territory, seedKey: `${seed}:@x:0` });
  return totalArea(resolveShape(ctx, spec, 'shape'));
}

/** Total area of the stored polygons (overlapping pieces counted twice: only for shapes that do not chunk). */
export const storedArea = (model) => polys(model).reduce((n, p) => n + area(p.points), 0);

/** Findings of a full validation of a model, by check id. */
export function findingIds(model, territory) {
  clearContextCache();
  const { findings } = validateMap(model, territory, { mapId: 'demo', level: 'full' });
  return findings.map((f) => f.id);
}

/** The findings a generator must never cause (R2_PLUMBING 11). */
export const FORBIDDEN_FINDINGS = (id) => id.startsWith('reach.') || id === 'obst.sealed_gap' || id.startsWith('geom.');

/**
 * The shared contract of a shape type.
 * @param {string} title
 * @param {{ make: (extra?: object) => object, territory?: Territory, seedable?: boolean, pieces?: boolean, ops?: object[] }} opts
 *   make(extra) builds a spec (extra is merged in, e.g. a shape seed); `ops` are ops placed BEFORE the polygon.add (a road or a point the shape refers to)
 */
export function shapeContract(title, { make, territory = RECT, seedable = true, ops = [] }) {
  describe(`${title}: the shape type contract`, () => {
    const build = (extra, opOverrides = {}) => [...ops, polygonOp(make(extra), opOverrides)];
    const apply = (extra, opOverrides, seed, model) => engine(build(extra, opOverrides), { territory, ...(seed !== undefined ? { seed } : {}), ...(model ? { model } : {}) });

    it('makes clean rings: whole numbers, clockwise, simple, <= 250 vertices, no dust', () => {
      const out = apply();
      expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      expect(polys(out.model).length).toBeGreaterThan(0);
      expectCleanRings(out.model);
      expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-106'); // vertex limit
      expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-181'); // geometry lost at rounding
    });

    it('is deterministic: the same batch gives the same bytes', () => {
      expect(text(apply().model)).toBe(text(apply().model));
    });

    it('replay == fresh: applying the batch again changes nothing (byte-identical, OPS-112)', () => {
      const first = apply();
      const second = apply(undefined, undefined, undefined, first.model);
      expect(second.ok).toBe(true);
      expect(text(second.model)).toBe(text(first.model));
      expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
      expect(second.diagnostics.map((d) => d.code)).toContain('OPS-112');
    });

    if (seedable) {
      it('seeds precedence: a shape seed pins the node against batch and op seeds; without it the op seed and the batch seed re-roll it', () => {
        const pinned = (seed, opSeed) => text(apply({ seed: 5 }, opSeed === undefined ? {} : { seed: opSeed }, seed).model);
        expect(pinned(1)).toBe(pinned(9));
        expect(pinned(1)).toBe(pinned(1, 3));
        expect(pinned(1)).not.toBe(text(apply({ seed: 6 }).model));
        const free = (seed, opSeed) => text(apply(undefined, opSeed === undefined ? {} : { seed: opSeed }, seed).model);
        expect(free(1)).toBe(free(1));
        expect(free(1)).not.toBe(free(2)); // batch seed
        expect(free(1)).not.toBe(free(1, 4)); // op seed
      });

      it('ids never depend on seeds: re-rolling a seed on an existing map re-shapes the feature in place', () => {
        const first = apply();
        const idsOf = (m) => polys(m).map((p) => p.id);
        const rerolled = apply(undefined, { seed: 4 }, undefined, first.model);
        expect(rerolled.ok).toBe(true);
        const a = idsOf(first.model);
        const b = idsOf(rerolled.model);
        const common = Math.min(a.length, b.length);
        expect(b.slice(0, common)).toEqual(a.slice(0, common));
        expect(text(rerolled.model)).not.toBe(text(first.model));
      });
    }

    it('unknown fields survive: extra lands on every piece, and shape.move keeps it', () => {
      const out = apply(undefined, { extra: { shade: 'basalt', weird: { n: [1, 2] } } });
      expect(out.ok).toBe(true);
      for (const p of polys(out.model)) expect(p).toMatchObject({ shade: 'basalt', weird: { n: [1, 2] } });
      const before = polys(out.model).map((p) => ({ id: p.id, x: p.points[0].x, y: p.points[0].y }));
      const moved = engine([...ops, polygonOp(make(), { extra: { shade: 'basalt', weird: { n: [1, 2] } } }), { op: 'shape.move', target: '@x', dx: 10, dy: -4 }], { territory });
      expect(moved.ok, JSON.stringify(moved.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
      const after = polys(moved.model);
      expect(after).toHaveLength(before.length);
      after.forEach((p, i) => {
        expect(p).toMatchObject({ shade: 'basalt', weird: { n: [1, 2] } });
        expect([p.points[0].x - before[i].x, p.points[0].y - before[i].y]).toEqual([10, -4]);
      });
    });

    it('a full validation finds no reach.* / obst.sealed_gap / geom.* finding', () => {
      const out = apply();
      expect(findingIds(out.model, territory).filter(FORBIDDEN_FINDINGS)).toEqual([]);
    });
  });
}
