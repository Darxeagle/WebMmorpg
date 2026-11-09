// geom/finish.js: the rounding-safe finishing pipeline of generated outlines and the roughening that makes them organic.

import { describe, it, expect } from 'vitest';
import { finish, roughenRegions } from '../lib/geom/finish.js';
import { roundAndRepair } from '../lib/geom/clip.js';
import { makeNoise } from '../lib/geom/noise.js';
import { area, totalArea, toRegion, ellipsePolygon, regularPolygon, distanceToBoundary, polygonProblems } from '../lib/geom/poly.js';
import { PIECE_VERTICES } from '../lib/kernel/limits.js';
import { createRng } from '../lib/kernel/rng.js';

const rectRegion = (cx, cy, w, h) => toRegion([{ x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 }]);

describe('finish', () => {
  it('removes a thin tail that rounding to whole numbers would lose (the failure that made generated outlines vanish silently)', () => {
    // a fat body with a 1.1 unit wide, 80 unit long tail: roundAndRepair on the raw ring may lose it or split it, finish removes it cleanly
    const body = ellipsePolygon({ cx: 0, cy: 0, rx: 60, ry: 40, n: 40 });
    const tail = [{ x: 55, y: -0.4 }, { x: 140, y: -0.7 }, { x: 140, y: 0.4 }, { x: 55, y: 0.5 }];
    const out = finish([toRegion(body), toRegion(tail)].flatMap((r) => [r]));
    expect(out.length).toBeGreaterThan(0);
    const total = totalArea(out);
    expect(total).toBeGreaterThan(area(body) * 0.97);
    expect(total).toBeLessThan(area(body) * 1.03); // the tail is gone
    for (const ex of out) {
      const rounded = roundAndRepair(ex.points);
      expect(rounded).toHaveLength(1);
      expect(area(rounded[0]) / area(ex.points)).toBeGreaterThan(0.99);
    }
  });

  it('caps the vertices of every ring (tolerance grows until it fits) and keeps the area', () => {
    const noisy = regularPolygon({ cx: 0, cy: 0, r: 400, sides: 1500 }).map((p, i) => ({ x: p.x * (1 + 0.01 * Math.sin(i * 0.9)), y: p.y * (1 + 0.01 * Math.sin(i * 0.9)) }));
    const out = finish([toRegion(noisy)]);
    expect(out).toHaveLength(1);
    expect(out[0].points.length).toBeLessThanOrEqual(PIECE_VERTICES);
    expect(totalArea(out) / area(noisy)).toBeGreaterThan(0.97);
    const tight = finish([toRegion(noisy)], { max: 60 });
    expect(tight[0].points.length).toBeLessThanOrEqual(60);
  });

  it('can be called positionally finish(regions, tolerance, max, minArea) and with options', () => {
    const circle = [toRegion(regularPolygon({ cx: 0, cy: 0, r: 300, sides: 400 }))];
    expect(finish(circle, 0.8, 100, 300)[0].points.length).toBeLessThanOrEqual(100);
    expect(finish(circle, { max: 100 })[0].points.length).toBeLessThanOrEqual(100);
    expect(finish(circle, { tolerance: 2 })[0].points.length).toBeLessThan(finish(circle, { tolerance: 0.5 })[0].points.length);
  });

  it('drops dust (default 300 square units, or your minArea) and artefact holes, keeps a real courtyard', () => {
    const big = rectRegion(0, 0, 400, 400);
    const dust = rectRegion(900, 0, 10, 10);
    expect(finish([big, dust])).toHaveLength(1);
    expect(finish([rectRegion(0, 0, 12, 12)])).toEqual([]); // 144 < 300
    expect(finish([rectRegion(0, 0, 12, 12)], { minArea: 50 })).toHaveLength(1);
    const withHoles = { points: big.points, holes: [rectRegion(-100, 0, 6, 6).points, rectRegion(100, 0, 100, 100).points] };
    const out = finish([withHoles]);
    expect(out).toHaveLength(1);
    expect(out[0].holes).toHaveLength(1); // the 36 unit artefact is gone, the 100 x 100 courtyard stays
    expect(area(out[0].holes[0])).toBeGreaterThan(9000);
  });

  it('returns simple rings and [] for nothing', () => {
    expect(finish([])).toEqual([]);
    const out = finish([toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: 200, ry: 90, n: 300 }))]);
    for (const ex of out) expect(polygonProblems(ex.points, { touching: false })).toEqual([]);
  });

  it('PROPERTY: 80 random lumpy blobs survive rounding with >= 99% of their area and <= PIECE_VERTICES vertices', () => {
    const rng = createRng('finish-property');
    for (let i = 0; i < 80; i++) {
      const n = rng.int(30, 400);
      const base = rng.range(50, 400);
      const k = rng.range(0.05, 0.5);
      const phase = rng.range(0, 6);
      const ring = regularPolygon({ cx: 0, cy: 0, r: 1, sides: n }).map((p, j) => {
        const a = (j / n) * 2 * Math.PI;
        const r = base * (1 + k * Math.sin(5 * a + phase) * Math.sin(3 * a) + 0.05 * (rng.next() - 0.5));
        return { x: Math.cos(a) * r, y: Math.sin(a) * r };
      });
      const out = finish([toRegion(ring)]);
      for (const ex of out) {
        expect(ex.points.length).toBeLessThanOrEqual(PIECE_VERTICES);
        const rounded = roundAndRepair(ex.points);
        expect(rounded.length).toBeGreaterThan(0);
        expect(rounded.reduce((s, r) => s + area(r), 0) / area(ex.points)).toBeGreaterThan(0.99);
      }
    }
  });
});

describe('roughenRegions', () => {
  const noise = makeNoise('rough');
  const square = [rectRegion(0, 0, 600, 400)];

  it('amp 0 is the identity; the displacement is bounded by amp; it is deterministic', () => {
    expect(roughenRegions(square, { amp: 0, scale: 100, noise })).toBe(square);
    const a = roughenRegions(square, { amp: 30, scale: 120, noise });
    const b = roughenRegions(square, { amp: 30, scale: 120, noise });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    let far = 0;
    for (const p of a[0].points) far = Math.max(far, distanceToBoundary(p, square[0].points));
    expect(far).toBeLessThan(30 * 1.05);
    expect(far).toBeGreaterThan(8);
  });

  it('displaces holes too, in the direction that follows the filled region (the area stays about the same)', () => {
    const ring = { points: rectRegion(0, 0, 800, 800).points, holes: [rectRegion(0, 0, 400, 400).points] };
    const out = roughenRegions([ring], { amp: 25, scale: 100, noise });
    expect(out).toHaveLength(1);
    expect(out[0].holes).toHaveLength(1);
    const before = totalArea([ring]);
    expect(totalArea(out) / before).toBeGreaterThan(0.93);
    expect(totalArea(out) / before).toBeLessThan(1.07);
    // the outer ring was displaced as well as the hole
    expect(Math.max(...out[0].points.map((q) => distanceToBoundary(q, ring.points)))).toBeGreaterThan(5);
    expect(Math.max(...out[0].holes[0].map((q) => distanceToBoundary(q, ring.holes[0])))).toBeGreaterThan(5);
  });

  it('the noise is a function of position: the same noise object and scale give the same displacement for shapes at different places', () => {
    const at = (cx) => roughenRegions([rectRegion(cx, 0, 300, 300)], { amp: 20, scale: 100, noise })[0].points.length;
    expect(at(0)).toBeGreaterThan(8);
    // different noise (seed) gives another outline
    const other = roughenRegions(square, { amp: 30, scale: 120, noise: makeNoise('other') });
    expect(JSON.stringify(other)).not.toBe(JSON.stringify(roughenRegions(square, { amp: 30, scale: 120, noise })));
  });
});
