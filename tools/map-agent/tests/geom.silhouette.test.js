// geom/silhouette.js: hull, Feret rectangle, across, shape numbers, radial signature and the silhouette distance.

import { describe, it, expect } from 'vitest';
import { convexHull, minAreaRect, across, metrics, radialSignature, silhouetteDistance, SIGNATURE_RAYS } from '../lib/geom/silhouette.js';
import { silhouetteDistanceOf } from './ops/camps/verify.js';
import { ellipsePolygon, roundedRectPolygon, blobPolygon, rotatePoint, centroid } from '../lib/geom/poly.js';
import { createRng } from '../lib/kernel/rng.js';

const ellipse = (rx, ry, rot = 0, n = 96) => ellipsePolygon({ cx: 0, cy: 0, rx, ry, rotDeg: rot, n });
const scale = (ring, k) => ring.map((p) => ({ x: p.x * k, y: p.y * k }));
const turn = (ring, deg) => ring.map((p) => rotatePoint(p, deg, centroid(ring)));
const mirror = (ring) => ring.map((p) => ({ x: -p.x, y: p.y })).reverse();
const blob = (seed, rough = 0.2) => blobPolygon({ cx: 0, cy: 0, rx: 200, ry: 170, n: 64, roughness: rough, octaves: 3, rng: createRng(seed) });

describe('hull, rectangle, across', () => {
  it('convexHull of a square with an inner point is the square', () => {
    const hull = convexHull([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 5, y: 5 }]);
    expect(hull).toHaveLength(4);
  });

  it('minAreaRect finds the Feret length and breadth of a turned ellipse', () => {
    const r = minAreaRect(ellipse(200, 100, 33));
    expect(r.w).toBeCloseTo(400, 0);
    expect(r.h).toBeCloseTo(200, 0);
  });

  it('across is the longest vertex-to-vertex distance', () => {
    expect(across(ellipse(200, 100, 70))).toBeCloseTo(400, 0);
    expect(across([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 0, y: 40 }])).toBe(50);
  });
});

describe('metrics', () => {
  it('a circle is compact; a long ellipse is not compact; an oval fills about pi/4 of its box', () => {
    const circle = metrics(ellipse(200, 200, 0, 128));
    expect(circle.compactness).toBeGreaterThan(0.99);
    expect(circle.aspect).toBeCloseTo(1, 2);
    expect(circle.fill).toBeCloseTo(Math.PI / 4, 2);
    const long = metrics(ellipse(300, 80, 0, 128));
    expect(long.compactness).toBeLessThan(0.6);
    expect(long.aspect).toBeCloseTo(80 / 300, 2);
    expect(long.across).toBeCloseTo(600, 0);
  });

  it('a rounded square fills more of its box than a circle', () => {
    const sq = metrics(roundedRectPolygon({ cx: 0, cy: 0, w: 300, h: 300, radius: 40 }));
    expect(sq.fill).toBeGreaterThan(0.9);
  });
});

describe('radialSignature and silhouetteDistance', () => {
  it('a signature has the requested number of rays and a mean of 1', () => {
    const s = radialSignature(blob(1));
    expect(s).toHaveLength(SIGNATURE_RAYS);
    expect(s.reduce((a, b) => a + b, 0) / s.length).toBeCloseTo(1, 9);
    expect(radialSignature(blob(1), 64)).toHaveLength(64);
  });

  it('is invariant under scale (exactly), translation and a mirror image', () => {
    const a = blob(3);
    expect(silhouetteDistanceOf(a, scale(a, 0.37))).toBeLessThan(1e-9);
    expect(silhouetteDistanceOf(a, a.map((p) => ({ x: p.x + 900, y: p.y - 40 })))).toBeLessThan(1e-9);
    expect(silhouetteDistanceOf(a, mirror(a))).toBeLessThan(0.02);
  });

  it('is nearly invariant under a turn (exactly for a turn by a multiple of the ray step)', () => {
    const a = blob(4);
    expect(silhouetteDistanceOf(a, turn(a, 360 / SIGNATURE_RAYS))).toBeLessThan(0.01);
    expect(silhouetteDistanceOf(a, turn(a, 77))).toBeLessThan(0.03);
  });

  it('tells a long ellipse from a round blob, and a near-copy from both', () => {
    const round = blob(5, 0.1);
    const longer = scale(ellipse(300, 110, 20), 1);
    expect(silhouetteDistanceOf(round, longer)).toBeGreaterThan(0.2);
    expect(silhouetteDistanceOf(round, round.map((p) => ({ x: p.x * 1.02, y: p.y * 0.99 })))).toBeLessThan(0.03);
  });

  it('the pilot ovals (three near-identical blobs) fall below the camp rule of 0.12, a kidney shape against an oval does not', () => {
    const ovals = [11, 12, 13].map((seed) => blobPolygon({ cx: 0, cy: 0, rx: 205, ry: 190, rotDeg: seed * 17, n: 48, roughness: 0.14, octaves: 3, rng: createRng(seed) }));
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(silhouetteDistanceOf(ovals[i], ovals[j])).toBeLessThan(0.12);
    // a bean: an ellipse with a bite taken out of one side (the bite pushes the farthest-hit signature in)
    const bean = ellipse(210, 130, 0, 96).map((p) => (p.y > 40 && Math.abs(p.x) < 90 ? { x: p.x, y: p.y - 70 * Math.cos((p.x / 90) * (Math.PI / 2)) } : p));
    expect(silhouetteDistanceOf(ovals[0], bean)).toBeGreaterThan(0.12);
  });

  it('is symmetric and zero for the identical signature', () => {
    const a = radialSignature(blob(8, 0.35));
    const b = radialSignature(blob(9, 0.35));
    expect(silhouetteDistance(a, a)).toBe(0);
    expect(silhouetteDistance(a, b)).toBeCloseTo(silhouetteDistance(b, a), 12);
  });
});
