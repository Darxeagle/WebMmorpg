// lib/geom/path.js: arc-length addressing of open paths and rings.

import { describe, it, expect } from 'vitest';
import { cumulative, pointAt, subPath, nearestS, nearestOnPath, rayHitS, mergeIntervals, rectAround, resample, densify, turnAt } from '../lib/geom/path.js';
import { signedArea } from '../lib/bridge/editorBridge.js';

const P = (x, y) => ({ x, y });
/** 400 x 400 square, clockwise on screen, starting at the top-left corner. */
const SQUARE = [P(0, 0), P(400, 0), P(400, 400), P(0, 400)];
/** an open L: 300 east, then 200 south */
const L = [P(0, 0), P(300, 0), P(300, 200)];
const near = (a, b, d = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(d);

describe('cumulative', () => {
  it('open path: n entries, the length is the last one', () => {
    const info = cumulative(L, false);
    expect(info.cum).toEqual([0, 300, 500]);
    expect(info.total).toBe(500);
  });

  it('ring: one more entry for the closing segment', () => {
    const info = cumulative(SQUARE, true);
    expect(info.cum).toEqual([0, 400, 800, 1200, 1600]);
    expect(info.total).toBe(1600);
  });

  it('a one-point path has length 0', () => {
    expect(cumulative([P(5, 5)], false)).toEqual({ cum: [0], total: 0 });
  });
});

describe('pointAt', () => {
  it('walks an open path and clamps outside [0, total]', () => {
    const at = (s) => pointAt(L, false, s);
    expect(at(150)).toMatchObject({ x: 150, y: 0, tx: 1, ty: 0, seg: 0 });
    expect(at(400)).toMatchObject({ x: 300, y: 100, tx: 0, ty: 1, seg: 1 });
    expect(at(-50)).toMatchObject({ x: 0, y: 0, s: 0 });
    expect(at(9999)).toMatchObject({ x: 300, y: 200, s: 500, tx: 0, ty: 1 });
  });

  it('a ring wraps in both directions and includes the closing segment', () => {
    const at = (s) => pointAt(SQUARE, true, s);
    expect(at(1500)).toMatchObject({ x: 0, y: 100, tx: 0, ty: -1 }); // closing segment goes north
    expect(at(1700)).toMatchObject({ x: 100, y: 0 }); // wrapped once
    expect(at(-100)).toMatchObject({ x: 0, y: 100 });
    expect(at(400)).toMatchObject({ x: 400, y: 0, tx: 0, ty: 1 }); // at a vertex: the tangent of the segment that starts there
  });

  it('skips zero-length segments (a path that was not de-duplicated) and keeps a usable tangent', () => {
    const dup = [P(0, 0), P(100, 0), P(100, 0), P(100, 100)];
    const p = pointAt(dup, false, 100);
    expect(Math.hypot(p.tx, p.ty)).toBeCloseTo(1, 9);
    expect(pointAt(dup, false, 150)).toMatchObject({ x: 100, y: 50 });
    const end = pointAt([P(0, 0), P(10, 0), P(10, 0)], false, 99);
    expect(end).toMatchObject({ x: 10, y: 0, tx: 1, ty: 0 });
  });

  it('accepts a precomputed info and gives the same answer', () => {
    const info = cumulative(SQUARE, true);
    expect(pointAt(SQUARE, true, 777, info)).toEqual(pointAt(SQUARE, true, 777));
  });
});

describe('subPath', () => {
  it('open: start point, inner vertices, end point', () => {
    expect(subPath(L, false, 100, 400)).toEqual([P(100, 0), P(300, 0), P(300, 100)]);
    expect(subPath(L, false, 0, 500)).toEqual([P(0, 0), P(300, 0), P(300, 200)]);
    expect(subPath(L, false, -50, 9999)).toEqual([P(0, 0), P(300, 0), P(300, 200)]);
  });

  it('empty or reversed intervals give []', () => {
    expect(subPath(L, false, 200, 200)).toEqual([]);
    expect(subPath(L, false, 300, 100)).toEqual([]);
  });

  it('ring: an interval may wrap through the start vertex', () => {
    expect(subPath(SQUARE, true, 1500, 1700)).toEqual([P(0, 100), P(0, 0), P(100, 0)]);
    expect(subPath(SQUARE, true, 300, 500)).toEqual([P(300, 0), P(400, 0), P(400, 100)]);
    // s0 beyond one lap is normalised
    expect(subPath(SQUARE, true, 1900, 2100)).toEqual([P(300, 0), P(400, 0), P(400, 100)]);
  });

  it('ring: never longer than one lap', () => {
    const whole = subPath(SQUARE, true, 100, 99999);
    expect(whole[0]).toEqual(P(100, 0));
    expect(whole.at(-1)).toEqual(P(100, 0));
    expect(whole).toHaveLength(6);
  });

  it('has the length of the interval', () => {
    const sp = subPath(SQUARE, true, 1300, 2000);
    const info = cumulative(sp, false);
    near(info.total, 700, 1e-6);
  });
});

describe('nearestS / nearestOnPath', () => {
  it('projects onto the closest segment', () => {
    near(nearestS(L, false, P(150, -40)), 150);
    near(nearestS(L, false, P(340, 120)), 420);
    const hit = nearestOnPath(L, false, P(340, 120));
    expect(hit).toMatchObject({ x: 300, y: 120, distance: 40 });
  });

  it('on a ring the closing segment counts', () => {
    near(nearestS(SQUARE, true, P(-30, 200)), 1400);
    near(nearestS(SQUARE, false, P(-30, 200)), 0); // open: the closing segment does not exist, the nearest point is the start
  });

  it('a tie goes to the smaller arc length', () => {
    near(nearestS(SQUARE, true, P(200, 200)), 200);
  });
});

describe('rayHitS', () => {
  it('a ray from the centre of a square leaves through the wall it points at', () => {
    const o = P(200, 200);
    const at = (deg) => pointAt(SQUARE, true, rayHitS(SQUARE, true, o, deg));
    expect(at(90)).toMatchObject({ x: 200, y: 400 }); // south
    expect(at(0)).toMatchObject({ x: 400, y: 200 }); // east
    expect(at(270)).toMatchObject({ x: 200, y: 0 }); // north
    expect(at(180)).toMatchObject({ x: 0, y: 200 }); // west
  });

  it('takes the OUTERMOST crossing of a concave outline', () => {
    // a U opening north: the ray from inside the left arm going east crosses the notch twice, the outer wall is the last
    const U = [P(0, 0), P(100, 0), P(100, 150), P(200, 150), P(200, 0), P(300, 0), P(300, 300), P(0, 300)];
    const s = rayHitS(U, true, P(50, 80), 0);
    const hit = pointAt(U, true, s);
    expect(hit.x).toBeCloseTo(300, 9);
    expect(hit.y).toBeCloseTo(80, 9);
  });

  it('returns null when the ray never meets the path', () => {
    expect(rayHitS(L, false, P(0, 100), 180)).toBeNull();
    expect(rayHitS(L, false, P(0, 100), 90)).toBeNull();
  });
});

describe('mergeIntervals', () => {
  it('merges overlapping and touching intervals, sorted', () => {
    expect(mergeIntervals([{ s0: 50, s1: 70 }, { s0: 0, s1: 20 }, { s0: 10, s1: 30 }, { s0: 30, s1: 40 }])).toEqual([{ s0: 0, s1: 40 }, { s0: 50, s1: 70 }]);
    expect(mergeIntervals([])).toEqual([]);
    expect(mergeIntervals([{ s0: 5, s1: 5 }])).toEqual([]);
  });

  it('drops extra fields and does not mutate its input', () => {
    const input = [{ s0: 0, s1: 10, name: 'a' }, { s0: 5, s1: 20, name: 'b' }];
    const copy = JSON.parse(JSON.stringify(input));
    expect(mergeIntervals(input)).toEqual([{ s0: 0, s1: 20 }]);
    expect(input).toEqual(copy);
  });

  it('on a ring an interval that wraps joins the ones at the start', () => {
    expect(mergeIntervals([{ s0: 950, s1: 1050 }, { s0: 100, s1: 150 }], 1000)).toEqual([{ s0: 100, s1: 150 }, { s0: 950, s1: 1050 }]);
    // [950, 1050] wraps to [0, 50]: an interval that overlaps it extends the wrapped one
    expect(mergeIntervals([{ s0: 950, s1: 1050 }, { s0: 20, s1: 60 }], 1000)).toEqual([{ s0: 950, s1: 1060 }]);
    expect(mergeIntervals([{ s0: 950, s1: 1050 }, { s0: 40, s1: 80 }, { s0: 300, s1: 340 }], 1000)).toEqual([{ s0: 300, s1: 340 }, { s0: 950, s1: 1080 }]);
    // an interval starting at the seam is the continuation of the one that ends there
    expect(mergeIntervals([{ s0: 0, s1: 30 }, { s0: 940, s1: 1000 }], 1000)).toEqual([{ s0: 940, s1: 1030 }]);
    // negative start: normalised
    expect(mergeIntervals([{ s0: -40, s1: 10 }], 1000)).toEqual([{ s0: 960, s1: 1010 }]);
    // an interval covering the whole ring
    expect(mergeIntervals([{ s0: 100, s1: 1200 }], 1000)).toEqual([{ s0: 0, s1: 1000 }]);
  });
});

describe('rectAround', () => {
  it('is a len x wid rectangle centred at the point, oriented by the direction', () => {
    const r = rectAround(100, 50, 1, 0, 40, 10);
    expect(r).toEqual([P(80, 45), P(120, 45), P(120, 55), P(80, 55)]);
    expect(signedArea(r)).toBeGreaterThan(0); // clockwise on screen for a +x direction
    const d = rectAround(0, 0, 0, 1, 40, 10); // pointing south: long side vertical
    const xs = d.map((p) => p.x);
    const ys = d.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(40, 9);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(10, 9);
  });
});

describe('resample', () => {
  it('equal spacing; an open path keeps both ends, a ring does not repeat the first sample', () => {
    const open = resample(L, false, 100);
    expect(open).toHaveLength(6);
    expect(open[0]).toEqual(P(0, 0));
    expect(open.at(-1)).toEqual(P(300, 200));
    const ring = resample(SQUARE, true, 100);
    expect(ring).toHaveLength(16);
    expect(ring[0]).toEqual(P(0, 0));
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(100, 6);
    }
  });

  it('is deterministic and never returns fewer than 2 (open) or 3 (ring) samples', () => {
    expect(resample(L, false, 100)).toEqual(resample(L, false, 100));
    expect(resample([P(0, 0), P(10, 0)], false, 1000)).toHaveLength(2);
    expect(resample(SQUARE, true, 100000)).toHaveLength(3);
  });
});

describe('densify', () => {
  const spacingOk = (pts, closed, max) => {
    const m = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < m; i++) expect(Math.hypot(pts[(i + 1) % pts.length].x - pts[i].x, pts[(i + 1) % pts.length].y - pts[i].y)).toBeLessThanOrEqual(max + 1e-9);
  };

  it('an open path: starts on the first vertex, ends exactly on the last, no two neighbours farther apart than max, the corners stay', () => {
    const d = densify(L, false, 20);
    expect(d[0]).toEqual(P(0, 0));
    expect(d.at(-1)).toEqual(P(300, 200));
    expect(d).toHaveLength(26);
    spacingOk(d, false, 20);
    expect(d).toContainEqual(P(300, 0)); // the corner is a point of the result (resample would lose it)
    expect(densify(L, false, 20)).toEqual(densify(L, false, 20));
  });

  it('a ring closes back on its start without repeating it', () => {
    const d = densify(SQUARE, true, 25);
    expect(d[0]).toEqual(P(0, 0));
    expect(d).toHaveLength(64);
    expect(d.at(-1)).not.toEqual(P(0, 0));
    spacingOk(d, true, 25);
  });

  it('a segment shorter than max stays one piece; a non-positive max does not split', () => {
    expect(densify([P(0, 0), P(10, 0)], false, 1000)).toEqual([P(0, 0), P(10, 0)]);
    expect(densify([P(0, 0), P(10, 0)], false, 0)).toEqual([P(0, 0), P(10, 0)]);
  });

  it('with along every point carries its arc length: s grows, the last point of an open path has the total', () => {
    const d = densify(L, false, 20, { along: true });
    expect(d[0]).toMatchObject({ x: 0, y: 0, s: 0 });
    expect(d.at(-1)).toMatchObject({ x: 300, y: 200, s: 500 });
    expect(d.find((p) => p.x === 300 && p.y === 0).s).toBe(300); // the corner is a point
    for (let i = 0; i + 1 < d.length; i++) expect(d[i + 1].s).toBeGreaterThan(d[i].s);
    const ring = densify(SQUARE, true, 25, { along: true });
    expect(ring.at(-1).s + 25).toBeCloseTo(1600, 6);
    expect(densify(L, false, 20)[3]).not.toHaveProperty('s'); // plain points otherwise
  });

  it('repeated points collapse and a degenerate path does not break', () => {
    expect(densify([P(0, 0), P(0, 0), P(40, 0)], false, 10)).toEqual([P(0, 0), P(10, 0), P(20, 0), P(30, 0), P(40, 0)]);
    expect(densify([P(5, 5), P(5, 5)], false, 10, { along: true })).toEqual([{ x: 5, y: 5, s: 0 }]);
    expect(densify([P(5, 5)], false, 10)).toEqual([P(5, 5)]);
    expect(densify([], false, 10)).toEqual([]);
  });
});

describe('turnAt', () => {
  it('is the angle between the incoming and the outgoing direction', () => {
    near(turnAt(SQUARE, true, 1), 90, 1e-9);
    near(turnAt(L, false, 1), 90, 1e-9);
    expect(turnAt(L, false, 0)).toBe(0);
    expect(turnAt(L, false, 2)).toBe(0);
    near(turnAt([P(0, 0), P(100, 0), P(200, 0)], false, 1), 0, 1e-9);
    near(turnAt([P(0, 0), P(100, 0), P(0, 1)], false, 1), 179.4, 0.1);
  });
});
