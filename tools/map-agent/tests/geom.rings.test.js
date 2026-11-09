// geom/rings.js: nested rings and rim bands (the colour plan: tests/ops/paint/gradientPlan.test.js; the vertex-budget chunking: tests/ops/geom.ops.test.js).

import { describe, it, expect } from 'vitest';
import { fillRings, rimBands, MIN_BAND_AREA } from '../lib/geom/rings.js';
import { ellipsePolygon, rectPoints, toRegion, totalArea, boundsOfRegions } from '../lib/geom/poly.js';
import { booleanRegions, offsetRegions } from '../lib/geom/clip.js';
import { rgbToOklab, parseColor } from '../lib/kernel/color.js';

const square = (w, h = w) => [toRegion(rectPoints(w, h))];
const disc = (r, n = 64) => [toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: r, ry: r, n }))];
const L = (hex) => rgbToOklab(parseColor(hex))[0];

describe('fillRings', () => {
  it('nested form (the default for a deep gradient): ring k is the base shrunk by k x step, every ring is a whole disc inside the previous one', () => {
    const base = disc(200);
    const { rings, stoppedAt, form } = fillRings(base, { steps: 5, step: 30 });
    expect(form).toBe('nested');
    expect(rings.map((r) => r.k)).toEqual([0, 1, 2, 3, 4]);
    expect(stoppedAt).toBeNull();
    expect(rings[0].region).toBe(base);
    for (let k = 1; k < rings.length; k++) {
      expect(totalArea(rings[k].region)).toBeLessThan(totalArea(rings[k - 1].region));
      expect(totalArea(booleanRegions('difference', rings[k].region, rings[k - 1].region))).toBeLessThan(1);
      expect(rings[k].region[0].holes).toEqual([]);
    }
    const b = boundsOfRegions(rings[3].region);
    expect((b.maxX - b.minX) / 2).toBeCloseTo(200 - 90, 0);
  });

  it('annuli form: the bands cover the base from the outline to the centre, barely overlap, and nothing is painted over', () => {
    const base = disc(200);
    const { rings, form } = fillRings(base, { steps: 5, step: 30, form: 'annuli' });
    expect(form).toBe('annuli');
    expect(rings.map((r) => r.k)).toEqual([0, 1, 2, 3, 4]);
    const union = booleanRegions('union', rings.flatMap((r) => r.region));
    expect(totalArea(booleanRegions('difference', base, union))).toBeLessThan(1); // no gap
    expect(totalArea(booleanRegions('difference', union, base))).toBeLessThan(1); // nothing outside
    expect(rings.reduce((n, r) => n + totalArea(r.region), 0) - totalArea(union)).toBeLessThan(0.12 * totalArea(base)); // only the 3 unit strips under the next band
    // band 0 is the outermost strip (about step wide), the last band is the whole innermost ring (base shrunk by 4 x step)
    expect(totalArea(rings[0].region)).toBeGreaterThan(totalArea(base) - totalArea(offsetRegions(base, -30)));
    expect(totalArea(rings[4].region)).toBeCloseTo(totalArea(offsetRegions(base, -120)), 0);
    expect(rings[0].region[0].holes.length).toBe(1);
  });

  it('auto picks annuli when a ring would show less than 6% of itself (a shallow gradient on a huge shape)', () => {
    expect(fillRings(disc(2000, 96), { steps: 4, step: 30 }).form).toBe('annuli');
    expect(fillRings(disc(200), { steps: 4, step: 30 }).form).toBe('nested');
    expect(fillRings(disc(2000, 96), { steps: 4, step: 30, form: 'nested' }).form).toBe('nested');
  });

  it('stops when the shape is smaller than the gradient is deep', () => {
    const { rings, stoppedAt } = fillRings(square(100), { steps: 6, step: 30 });
    expect(rings.map((r) => r.k)).toEqual([0, 1]); // 100 -> 40 -> vanished at -60
    expect(stoppedAt).toBe(2);
  });

  it('keeps holes of the base', () => {
    const ring = booleanRegions('difference', disc(300), disc(100));
    const { rings } = fillRings(ring, { steps: 3, step: 30 });
    expect(rings).toHaveLength(3);
    expect(rings[2].region[0].holes.length).toBe(1);
  });

  it('a tweak shapes the contour inside every band but never lets it leave the base', () => {
    const calls = [];
    const grow = (region, k) => {
      calls.push(k);
      return offsetRegions(region, 80); // a "rough" contour that would stick far out
    };
    const base = disc(200);
    const { rings } = fillRings(base, { steps: 4, step: 30, tweak: grow });
    expect(calls).toEqual([1, 2, 3]); // ring 0 is the clean outline
    for (const r of rings) expect(totalArea(booleanRegions('difference', r.region, base))).toBeLessThan(1);
  });

  it('drops specks', () => {
    const kept = fillRings(square(80), { steps: 4, step: 28 });
    expect(kept.rings).toHaveLength(2); // 80 -> 24 -> vanished
    expect(kept.stoppedAt).toBe(2);
    expect(totalArea(kept.rings[1].region)).toBeGreaterThan(MIN_BAND_AREA);
    const speck = fillRings(square(70), { steps: 4, step: 30 }); // ring 1 would be 10 x 10 = 100 square units: a speck
    expect(speck.rings).toHaveLength(1);
    expect(speck.stoppedAt).toBe(1);
  });
});

describe('rimBands', () => {
  it('band 0 is the wide inner side, the last band is the strip of width `step` at the edge, together they are the rim', () => {
    const base = disc(500, 96);
    const { bands, skipped } = rimBands(base, { steps: 5, step: 34 });
    expect(skipped).toBe(0);
    expect(bands.map((b) => b.k)).toEqual([0, 1, 2, 3, 4]);
    const last = totalArea(bands[4].region);
    const expected = totalArea(base) - totalArea(offsetRegions(base, -34));
    expect(last).toBeCloseTo(expected, -1);
    const union = booleanRegions('union', bands.flatMap((b) => b.region));
    // the rim is exactly the base minus the shape shrunk by the whole depth
    expect(totalArea(booleanRegions('difference', base, union))).toBeCloseTo(totalArea(offsetRegions(base, -170)), -2);
    expect(totalArea(booleanRegions('difference', union, base))).toBeLessThan(1);
    const overlap = bands.reduce((n, b) => n + totalArea(b.region), 0) - totalArea(union);
    expect(overlap).toBeLessThan(0.08 * totalArea(union)); // the strips under the next band only
    // a band never leaves the base
    for (const b of bands) expect(totalArea(booleanRegions('difference', b.region, base))).toBeLessThan(1);
  });

  it('on a thin shape only the bands that exist are kept (the others would be painted over)', () => {
    const { bands, skipped } = rimBands(square(100, 40), { steps: 5, step: 20 });
    expect(bands).toHaveLength(1);
    expect(bands[0].k).toBe(4);
    expect(skipped).toBe(4);
    expect(totalArea(bands[0].region)).toBeCloseTo(4000, 0);
  });

  it('a tweak roughens the inner contours only; the bands stay inside the base and the outer boundary is the edge', () => {
    const base = disc(400, 96);
    const wobble = (region) => offsetRegions(region, 6);
    const { bands } = rimBands(base, { steps: 3, step: 40, tweak: wobble });
    expect(bands).toHaveLength(3);
    for (const b of bands) expect(totalArea(booleanRegions('difference', b.region, base))).toBeLessThan(1);
    const union = booleanRegions('union', bands.flatMap((b) => b.region));
    expect(totalArea(booleanRegions('difference', base, union))).toBeGreaterThan(0); // the core (rough contour) is not painted by the rim
  });

  it('keeps the holes of the base as islands of the bands', () => {
    const base = booleanRegions('difference', disc(400, 96), disc(100, 48));
    const { bands } = rimBands(base, { steps: 3, step: 30 });
    expect(bands.length).toBe(3);
    expect(bands[2].region.some((ex) => ex.holes.length > 0)).toBe(true);
  });
});
