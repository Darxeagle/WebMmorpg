// geom/segment.js: line-line algebra, rays against outlines and the exact gaps between rings.

import { describe, it, expect } from 'vitest';
import { orient, lineCross, rayHits, segmentsCross, segmentGap, segmentGapSq, boundaryGap, ringGap, regionGap } from '../lib/geom/segment.js';
import { segmentsIntersect } from '../lib/bridge/editorBridge.js';
import { createRng } from '../lib/kernel/rng.js';

const P = (x, y) => ({ x, y });
const sq = (cx, cy, w, h = w) => [
  { x: cx - w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy - h / 2 },
  { x: cx + w / 2, y: cy + h / 2 },
  { x: cx - w / 2, y: cy + h / 2 },
];
const ex = (points, holes = []) => ({ points, holes });

describe('orient', () => {
  it('is the cross product (b - a) x (c - a): positive for c to the right of a -> b on screen, zero when collinear', () => {
    expect(orient(P(0, 0), P(10, 0), P(5, 5))).toBe(50); // y down: below the line is to the right
    expect(orient(P(0, 0), P(10, 0), P(5, -5))).toBe(-50);
    expect(orient(P(0, 0), P(10, 0), P(20, 0))).toBe(0);
  });
});

describe('lineCross', () => {
  it('returns the parameters of both lines at the crossing', () => {
    const h = lineCross(P(0, 0), 10, 0, P(4, -5), 0, 10); // y = 0 against x = 4
    expect(h.t).toBeCloseTo(0.4, 12);
    expect(h.u).toBeCloseTo(0.5, 12);
    const diag = lineCross(P(0, 0), 1, 1, P(10, 0), -1, 1); // meet at (5, 5)
    expect(diag.t).toBeCloseTo(5, 12);
    expect(diag.u).toBeCloseTo(5, 12);
  });

  it('parameters outside 0..1 are reported too (the caller decides what is on the segment); parallel lines give null', () => {
    const h = lineCross(P(0, 0), 10, 0, P(40, -5), 0, 10);
    expect(h.t).toBeCloseTo(4, 12);
    expect(lineCross(P(0, 0), 10, 0, P(0, 5), 20, 0)).toBeNull();
    expect(lineCross(P(0, 0), 10, 0, P(0, 0), 5, 0)).toBeNull(); // collinear
  });
});

describe('rayHits', () => {
  const RING = sq(0, 0, 400);

  it('a ray from the centre of a ring meets the edge it points at once: t is the distance, i the edge, u the place on it', () => {
    const hits = rayHits(RING, true, P(0, 0), 1, 0);
    expect(hits).toHaveLength(1);
    expect(hits[0].t).toBeCloseTo(200, 9);
    expect(hits[0].i).toBe(1); // the east edge runs from (200,-200) to (200,200)
    expect(hits[0].u).toBeCloseTo(0.5, 9);
  });

  it('lists every crossing of a concave outline, in edge order', () => {
    const U = [P(0, 0), P(100, 0), P(100, 150), P(200, 150), P(200, 0), P(300, 0), P(300, 300), P(0, 300)];
    const hits = rayHits(U, true, P(50, 80), 1, 0);
    expect(hits.map((h) => h.t)).toEqual([50, 150, 250]); // the notch walls and the outer wall
    expect(hits.map((h) => h.i)).toEqual([1, 3, 5]);
  });

  it('only what lies in front counts, an open path has no closing edge, and minT skips hits too close', () => {
    expect(rayHits(RING, true, P(0, 0), -1, 0).map((h) => h.i)).toEqual([3]); // west: only the west wall
    expect(rayHits([P(0, 100), P(100, 100)], false, P(0, 0), 0, -1)).toEqual([]); // the segment is behind
    const L = [P(0, 0), P(0, 100), P(100, 100)]; // the closing edge is the diagonal (100,100) -> (0,0)
    expect(rayHits(L, true, P(80, 20), -1, 0).map((h) => h.i)).toEqual([0, 2]);
    expect(rayHits(L, false, P(80, 20), -1, 0).map((h) => h.i)).toEqual([0]);
    expect(rayHits(RING, true, P(200, 0), 1, 0, 1e-6)).toEqual([]); // starting on the edge: t = 0 is not in front
    expect(rayHits(RING, true, P(190, 0), 1, 0, 20)).toEqual([]); // a hit 10 away is skipped with minT 20
  });
});

describe('segmentsCross', () => {
  it('a proper crossing is true; a touch (end point on the other segment, shared end point) and a miss are false', () => {
    expect(segmentsCross(P(0, 0), P(10, 10), P(0, 10), P(10, 0))).toBe(true);
    expect(segmentsCross(P(0, 0), P(10, 0), P(5, 0), P(5, 10))).toBe(false); // T: the end point lies ON the first segment
    expect(segmentsCross(P(0, 0), P(10, 0), P(10, 0), P(10, 10))).toBe(false); // shared end point
    expect(segmentsCross(P(0, 0), P(10, 0), P(0, 5), P(10, 5))).toBe(false); // parallel
    expect(segmentsCross(P(0, 0), P(4, 0), P(6, -5), P(6, 5))).toBe(false); // the lines cross beyond the first segment
  });

  it('agrees with the editor\'s inclusive test whenever the segments properly cross (and is stricter at touches)', () => {
    const rng = createRng('segment-cross');
    for (let i = 0; i < 400; i++) {
      const [a, b, c, d] = Array.from({ length: 4 }, () => P(rng.int(0, 20), rng.int(0, 20)));
      if (segmentsCross(a, b, c, d)) expect(segmentsIntersect(a, b, c, d)).toBe(true);
    }
  });
});

describe('segmentGap', () => {
  it('is the distance between two segments that do not cross: end point to segment or end point to end point', () => {
    expect(segmentGap(P(0, 0), P(10, 0), P(0, 25), P(10, 25))).toBe(25); // parallel
    expect(segmentGap(P(0, 0), P(10, 0), P(20, 15), P(30, 15))).toBeCloseTo(Math.hypot(10, 15), 12); // end point to end point
    expect(segmentGap(P(0, 0), P(10, 0), P(5, 7), P(5, 30))).toBe(7); // an end point above the middle
    expect(segmentGapSq(P(0, 0), P(10, 0), P(0, 25), P(10, 25))).toBe(625);
    expect(segmentGap(P(0, 0), P(10, 0), P(10, 0), P(15, 5))).toBe(0); // sharing an end point
  });
});

describe('exact gaps', () => {
  it('ringGap of separate squares is the distance between the closest sides or corners', () => {
    expect(ringGap(sq(0, 0, 100), sq(300, 0, 100))).toBeCloseTo(200, 6);
    expect(ringGap(sq(0, 0, 100), sq(160, 160, 100))).toBeCloseTo(Math.hypot(60, 60), 6); // corner to corner
    expect(ringGap(sq(300, 0, 100), sq(0, 0, 100))).toBeCloseTo(200, 6); // symmetric
  });

  it('ringGap is 0 when the rings touch, cross, or one contains the other', () => {
    expect(ringGap(sq(0, 0, 100), sq(100, 0, 100))).toBe(0); // shared side
    expect(ringGap(sq(0, 0, 100), sq(80, 0, 100))).toBe(0); // overlap
    const cross = [{ x: -200, y: -5 }, { x: 200, y: -5 }, { x: 200, y: 5 }, { x: -200, y: 5 }]; // a long rail through the square, no vertex inside
    const tall = sq(0, 0, 20, 400);
    expect(ringGap(cross, tall)).toBe(0);
    expect(ringGap(sq(0, 0, 40), sq(0, 0, 400))).toBe(0); // inside: the boundaries are 180 apart, the AREAS overlap
    expect(ringGap(sq(0, 0, 400), sq(0, 0, 40))).toBe(0);
    expect(boundaryGap(sq(0, 0, 40), sq(0, 0, 400))).toBeCloseTo(180, 6); // boundaryGap deliberately does not test containment
  });

  it('with a limit the search stops early with a value below the limit, and is exact above it', () => {
    const a = sq(0, 0, 100);
    const b = sq(150, 0, 100);
    expect(ringGap(a, b, 100)).toBeCloseTo(50, 6);
    expect(ringGap(a, b, 30)).toBeCloseTo(50, 6); // 50 >= 30: exact
    expect(ringGap(a, sq(500, 0, 100), 75)).toBeCloseTo(400, 6);
    expect(ringGap(a, sq(120, 0, 100), 75)).toBeLessThan(75);
  });

  it('boundaryGap is 0 for a touch of any kind: shared corner, T contact, collinear overlap', () => {
    expect(boundaryGap(sq(0, 0, 100), sq(100, 100, 100))).toBe(0); // corner on corner
    expect(boundaryGap(sq(0, 0, 100), [P(50, -20), P(80, -20), P(80, 0), P(50, 0)])).toBe(0); // an edge lying on the east side
    expect(boundaryGap(sq(0, 0, 100), sq(100, 20, 100))).toBe(0); // shared side, shifted
  });

  it('regionGap: inside a hole is not overlap (the gap is to the hole boundary), inside the material is', () => {
    const wall = ex(sq(0, 0, 400), [sq(0, 0, 200)]); // a ring-shaped wall with a courtyard
    expect(regionGap(sq(0, 0, 40), wall)).toBeCloseTo(80, 6); // in the courtyard: 100 - 20
    expect(regionGap(sq(150, 0, 20), wall)).toBe(0); // in the wall itself
    expect(regionGap(sq(450, 0, 20), wall)).toBeCloseTo(240, 6); // outside
    expect(regionGap(sq(0, 0, 40), ex(sq(0, 0, 400)))).toBe(0); // no hole: inside
  });
});
