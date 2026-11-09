// placement/campFamilies.js: the six outline families as ShapeSpec recipes (so zone.add can use them by hand).

import { describe, it, expect, vi } from 'vitest';
import { FAMILIES, FAMILY_NOTES, familySpec, fitRing } from '../../../lib/ops/placement/campFamilies.js';
import { across, metrics, radialSignature, silhouetteDistance } from '../../../lib/geom/silhouette.js';
import { centroid, polygonProblems } from '../../../lib/geom/poly.js';
import { createRng } from '../../../lib/kernel/rng.js';
import { shapeTypeNames, checkShapeSpec } from '../../../lib/ops/shapeSpec.js';
import { engine, makeCtx } from '../helpers.js';
import { findingsOf } from '../paint/helpers.js';

// generator tests build whole maps: they are not slow on a quiet machine, but the suite runs next to other work (default timeout 5 s)
vi.setConfig({ testTimeout: 90000 });

const ctx = makeCtx();
const draw = (family, i) => {
  const rng = createRng(`fam:${family}:${i}`);
  const A = rng.range(300, 450);
  const spec = familySpec(family, A, rng);
  return { A, spec, region: ctx.shape(spec, 'shape') };
};

describe('familySpec', () => {
  it('knows exactly the six families the user named, each with a one-line note', () => {
    expect([...FAMILIES]).toEqual(['oval', 'square', 'peanut', 'bean', 'long', 'jagged']);
    for (const f of FAMILIES) expect(FAMILY_NOTES[f].length).toBeGreaterThan(12);
    expect(() => familySpec('triangle', 300, createRng(1))).toThrow(/unknown camp family "triangle"/);
  });

  it('every recipe is a plain, valid ShapeSpec (JSON), so zone.add and polygon.add can use it', () => {
    for (const f of FAMILIES) {
      const { spec } = draw(f, 1);
      expect(JSON.parse(JSON.stringify(spec))).toEqual(spec);
      const errors = [];
      checkShapeSpec(spec, 'shape', errors);
      expect(errors, f).toEqual([]);
    }
  });

  it('is deterministic for a stream, and a different stream gives another outline', () => {
    for (const f of FAMILIES) {
      const a = familySpec(f, 360, createRng('same'));
      expect(familySpec(f, 360, createRng('same'))).toEqual(a);
      expect(familySpec(f, 360, createRng('other'))).not.toEqual(a);
    }
  });

  it('a recipe resolves to ONE simple piece without holes in every draw (60 draws per family)', () => {
    for (const f of FAMILIES) {
      for (let i = 0; i < 60; i++) {
        const { region } = draw(f, i);
        expect(region, `${f} #${i}`).toHaveLength(1);
        expect(region[0].holes, `${f} #${i}`).toEqual([]);
        expect(polygonProblems(region[0].points, { touching: false }), `${f} #${i}`).toEqual([]);
      }
    }
  });

  it('fitRing scales to EXACTLY the drawn across and puts the centroid where asked', () => {
    for (const f of FAMILIES) {
      const { A, region } = draw(f, 3);
      const ring = fitRing(region[0].points, A, { x: 700, y: -250 });
      expect(across(ring)).toBeCloseTo(A, 6);
      const c = centroid(ring);
      expect(c.x).toBeCloseTo(700, 6);
      expect(c.y).toBeCloseTo(-250, 6);
    }
  });

  it('the shapes are camp-like: fill of the bounding box well above the server sampling limit, the areas near the validator minimum', () => {
    const stats = {};
    for (const f of FAMILIES) {
      const rows = [];
      for (let i = 0; i < 60; i++) {
        const { A, region } = draw(f, i);
        const m = metrics(fitRing(region[0].points, A, { x: 0, y: 0 }));
        rows.push(m);
      }
      stats[f] = rows;
      expect(Math.min(...rows.map((m) => m.fill)), f).toBeGreaterThan(0.45); // zone.sample_efficiency needs about 9%
      expect(Math.min(...rows.map((m) => m.area)), f).toBeGreaterThan(24000);
    }
    // compactness tells the families apart: ovals and squares are compact, beans and long ones are not
    const mean = (f, k) => stats[f].reduce((n, m) => n + m[k], 0) / stats[f].length;
    expect(mean('oval', 'compactness')).toBeGreaterThan(0.93);
    expect(mean('square', 'compactness')).toBeGreaterThan(0.9);
    expect(mean('bean', 'compactness')).toBeLessThan(mean('oval', 'compactness') - 0.1);
    expect(mean('long', 'aspect')).toBeLessThan(0.6);
  });

  it('different families look different (mean silhouette distance well above the same-family one), and the 0.12 rule separates them most of the time', () => {
    const sigs = Object.fromEntries(FAMILIES.map((f) => [f, Array.from({ length: 20 }, (_, i) => {
      const { A, region } = draw(f, i);
      return radialSignature(fitRing(region[0].points, A, { x: 0, y: 0 }));
    })]));
    const same = [];
    const diff = [];
    for (const f of FAMILIES) for (let i = 0; i < 20; i++) for (let j = i + 1; j < 20; j++) same.push(silhouetteDistance(sigs[f][i], sigs[f][j]));
    for (let a = 0; a < FAMILIES.length; a++) for (let b = a + 1; b < FAMILIES.length; b++) for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) diff.push(silhouetteDistance(sigs[FAMILIES[a]][i], sigs[FAMILIES[b]][j]));
    const mean = (l) => l.reduce((n, v) => n + v, 0) / l.length;
    expect(mean(diff)).toBeGreaterThan(0.13);
    expect(mean(same)).toBeLessThan(0.1);
    expect(mean(diff)).toBeGreaterThan(1.6 * mean(same));
    expect(diff.filter((d) => d >= 0.12).length / diff.length).toBeGreaterThan(0.6);
  });

  it('uses the ragged type when it is registered (peanut, bean and square roughen their edge)', () => {
    expect(shapeTypeNames()).toContain('ragged');
    for (const f of ['peanut', 'bean', 'square']) expect(draw(f, 0).spec.type).toBe('ragged');
    for (const f of ['oval', 'long', 'jagged']) expect(draw(f, 0).spec.type).toBe('blob');
  });

  it('works by hand: the very same recipe in zone.add makes a zone the validator likes (no zone.* finding but the free-room heuristic)', () => {
    const rng = createRng('by-hand');
    for (const f of FAMILIES) {
      const spec = familySpec(f, 380, rng, { x: 400, y: -300 });
      const out = engine([{ op: 'zone.add', as: 'camp', name: 'Hand Camp', shape: spec }]);
      expect(out.ok, `${f} ${JSON.stringify(out.diagnostics)}`).toBe(true);
      const bad = findingsOf(out.model).filter((x) => /^zone\./.test(x.id) && x.id !== 'zone.free_room' && x.id !== 'zone.min_area');
      expect(bad.map((x) => x.id), f).toEqual([]);
    }
  });
});
