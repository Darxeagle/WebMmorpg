// lib/geom/curve.js: meander, bendAt, tightestBend, trimPathToRegion, intersectPaths.

import { describe, it, expect } from 'vitest';
import { meander, bendAt, tightestBend, trimPathToRegion, intersectPaths } from '../lib/geom/curve.js';
import { cumulative, pointAt } from '../lib/geom/path.js';
import { smoothPath, toRegion, rectPoints } from '../lib/geom/poly.js';
import { createRng } from '../lib/kernel/rng.js';

const P = (x, y) => ({ x, y });
const line = (n, step = 100) => Array.from({ length: n }, (_, i) => P(i * step, 0));
const rect = (cx, cy, w, h) => [toRegion(rectPoints(w, h, cx, cy))];

describe('meander', () => {
  const base = line(21, 100); // 2000 long, straight along +x

  it('keeps both ends exactly where the path began and ended, and bends the middle sideways', () => {
    const m = meander(base, { amplitude: 60, wavelength: 500, rng: createRng(7), fade: 200 });
    expect(m[0]).toEqual(P(0, 0));
    expect(m.at(-1).x).toBeCloseTo(2000, 6);
    expect(m.at(-1).y).toBeCloseTo(0, 6);
    const maxOff = Math.max(...m.map((q) => Math.abs(q.y)));
    expect(maxOff).toBeGreaterThan(20);
    expect(maxOff).toBeLessThanOrEqual(60 + 1e-6);
    // inside the faded ends the shift is small
    for (const q of m) if (q.x < 25 || q.x > 1975) expect(Math.abs(q.y)).toBeLessThan(6);
  });

  it('is deterministic for a seed, differs between seeds, and draws exactly two numbers from the stream', () => {
    const a = meander(base, { amplitude: 50, wavelength: 400, rng: createRng(3) });
    const b = meander(base, { amplitude: 50, wavelength: 400, rng: createRng(3) });
    const c = meander(base, { amplitude: 50, wavelength: 400, rng: createRng(4) });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(c));
    const rng = createRng(11);
    meander(base, { rng });
    const next = createRng(11);
    next.next();
    next.next();
    expect(rng.next()).toBe(next.next());
  });

  it('follows a curved path: the sideways shift is along the local normal (the shifted point is as far from the path as the offset)', () => {
    const curve = smoothPath([P(0, 0), P(600, 300), P(1200, 0), P(1800, 300)], { step: 30 });
    const m = meander(curve, { amplitude: 40, wavelength: 300, rng: createRng(2), step: 25 });
    const info = cumulative(curve, false);
    for (const q of m) {
      let best = Infinity;
      for (let s = 0; s <= info.total; s += 5) {
        const c = pointAt(curve, false, s, info);
        best = Math.min(best, Math.hypot(c.x - q.x, c.y - q.y));
      }
      expect(best).toBeLessThanOrEqual(41);
    }
  });

  it('amplitude 0 gives back (a resampling of) the path', () => {
    const m = meander(base, { amplitude: 0, wavelength: 400, rng: createRng(1) });
    for (const q of m) expect(q.y).toBeCloseTo(0, 9);
  });
});

describe('bendAt / tightestBend', () => {
  const elbow = [P(0, 0), P(500, 0), P(500, 500)]; // a right angle (turning 90 degrees at 500)

  it('bendAt is 0 on a straight stretch and the turn angle around a corner', () => {
    expect(bendAt(line(11, 100), false, 500, 200)).toBeCloseTo(0, 6);
    expect(bendAt(elbow, false, 500, 100)).toBeCloseTo(90, 6);
    expect(bendAt(elbow, false, 250, 100)).toBeCloseTo(0, 6); // well before the corner
  });

  it('tightestBend finds the smallest circumscribed radius (a circle of radius r gives r) and Infinity for a straight path', () => {
    const circle = Array.from({ length: 73 }, (_, i) => P(100 * Math.cos((i * Math.PI) / 36), 100 * Math.sin((i * Math.PI) / 36)));
    expect(tightestBend(circle).radius).toBeCloseTo(100, 6);
    expect(tightestBend(line(10)).radius).toBe(Infinity);
    const mixed = [P(0, 0), P(200, 0), P(400, 0), P(410, 0), P(410, 10), P(410, 210)]; // a right angle with 10-unit legs in the middle of straight runs
    const t = tightestBend(mixed);
    expect(t.radius).toBeCloseTo(Math.hypot(10, 10) / 2, 6); // three points of a right isosceles triangle: radius = hypotenuse / 2
    expect(t.index).toBe(3);
  });
});

describe('trimPathToRegion', () => {
  const box = rect(0, 0, 1000, 1000); // x, y in [-500, 500]

  it('keeps the part inside, cut exactly on the outline', () => {
    const runs = trimPathToRegion([P(-800, 0), P(800, 0)], box, 0);
    expect(runs).toHaveLength(1);
    expect(runs[0][0].x).toBeCloseTo(-500, 6);
    expect(runs[0].at(-1).x).toBeCloseTo(500, 6);
    expect(runs[0].every((q) => q.y === 0)).toBe(true);
  });

  it('the margin grows the region (a run reaches the grown outline)', () => {
    const runs = trimPathToRegion([P(-800, 0), P(800, 0)], box, 60);
    expect(runs[0][0].x).toBeCloseTo(-560, 4);
    expect(runs[0].at(-1).x).toBeCloseTo(560, 4);
  });

  it('keeps vertices that are inside and cuts several times when the path leaves and comes back', () => {
    const path = [P(-300, 0), P(0, 0), P(0, 800), P(300, 800), P(300, 0), P(300, -300)];
    const runs = trimPathToRegion(path, box, 0);
    expect(runs).toHaveLength(2);
    expect(runs[0][0]).toEqual(P(-300, 0));
    expect(runs[0].at(-1).y).toBeCloseTo(500, 6); // cut on the top edge ...
    expect(runs[1][0].y).toBeCloseTo(500, 6); // ... and back in again
    expect(runs[1].at(-1)).toEqual(P(300, -300));
  });

  it('is empty for a path that never enters, and for an empty region or path', () => {
    expect(trimPathToRegion([P(-900, 700), P(900, 700)], box, 0)).toEqual([]);
    expect(trimPathToRegion([P(0, 0)], box, 0)).toEqual([]);
    expect(trimPathToRegion([P(0, 0), P(1, 1)], [], 0)).toEqual([]);
  });

  it('a path that lies completely inside comes back as one run with its vertices', () => {
    const path = [P(-100, -100), P(0, 50), P(120, -30)];
    const runs = trimPathToRegion(path, box, 0);
    expect(runs).toEqual([path]);
  });
});

describe('intersectPaths', () => {
  it('finds a crossing with its arc length along both paths, sorted along the first', () => {
    const a = [P(0, 0), P(1000, 0)];
    const b = [P(300, -200), P(300, 200), P(700, 200), P(700, -200)];
    const hits = intersectPaths(a, b);
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ x: 300, y: 0, sa: 300 });
    expect(hits[0].sb).toBeCloseTo(200, 9);
    expect(hits[1]).toMatchObject({ x: 700, y: 0, sa: 700 });
    expect(hits[1].sb).toBeCloseTo(200 + 400 + 400, 9);
  });

  it('no crossing for paths that miss, and parallel paths contribute nothing', () => {
    expect(intersectPaths([P(0, 0), P(100, 0)], [P(0, 10), P(100, 10)])).toEqual([]);
    expect(intersectPaths([P(0, 0), P(100, 0)], [P(200, -50), P(200, 50)])).toEqual([]);
  });

  it('a crossing exactly at a shared vertex is reported (one hit)', () => {
    const hits = intersectPaths([P(0, 0), P(100, 0), P(200, 0)], [P(100, -50), P(100, 50)]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ x: 100, y: 0, sa: 100 });
  });
});
