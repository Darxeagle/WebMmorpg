import { describe, it, expect } from 'vitest';
import { triangulatePolygon } from '../src/navmesh/triangulate.js';

function triArea(a, b, c) {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) / 2;
}
function totalArea(triangles) {
  return triangles.reduce((sum, [a, b, c]) => sum + triArea(a, b, c), 0);
}

describe('triangulatePolygon', () => {
  it('triangulates a plain square into 2 triangles covering its full area', () => {
    const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const triangles = triangulatePolygon({ points: square, holes: [] });
    expect(triangles).toHaveLength(2);
    expect(totalArea(triangles)).toBeCloseTo(10000, 5);
  });

  it('triangulates an L-shaped (concave) polygon with the right total area', () => {
    // A 100x100 square with its top-right 50x50 quadrant removed -> 7500 area.
    const lShape = [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 },
      { x: 50, y: 50 }, { x: 50, y: 100 }, { x: 0, y: 100 },
    ];
    const triangles = triangulatePolygon({ points: lShape, holes: [] });
    expect(triangles).toHaveLength(4); // n-2 triangles for an n=6 simple polygon
    expect(totalArea(triangles)).toBeCloseTo(7500, 5);
  });

  it('excludes a hole\'s area entirely (never covers it with a face)', () => {
    const outer = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]; // area 10000
    const hole = [{ x: 40, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 40, y: 60 }]; // area 400
    const triangles = triangulatePolygon({ points: outer, holes: [hole] });
    expect(totalArea(triangles)).toBeCloseTo(10000 - 400, 5);

    // No triangle should contain the hole's centroid.
    const center = { x: 50, y: 50 };
    for (const [a, b, c] of triangles) {
      const d1 = (center.x - b.x) * (a.y - b.y) - (a.x - b.x) * (center.y - b.y);
      const d2 = (center.x - c.x) * (b.y - c.y) - (b.x - c.x) * (center.y - c.y);
      const d3 = (center.x - a.x) * (c.y - a.y) - (c.x - a.x) * (center.y - a.y);
      const inside = !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
      expect(inside).toBe(false);
    }
  });

  it('handles a ring wound clockwise the same as counter-clockwise (winding-agnostic input)', () => {
    const ccw = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const cw = ccw.slice().reverse();
    expect(totalArea(triangulatePolygon({ points: ccw, holes: [] }))).toBeCloseTo(10000, 5);
    expect(totalArea(triangulatePolygon({ points: cw, holes: [] }))).toBeCloseTo(10000, 5);
  });

  it('returns nothing for a degenerate (<3 point) input instead of throwing', () => {
    expect(triangulatePolygon({ points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], holes: [] })).toEqual([]);
    expect(triangulatePolygon({ points: [], holes: [] })).toEqual([]);
  });

  it('tolerates a ring whose closing point is stored twice (a real quirk in this repo\'s authored obstacle polygons) without producing a degenerate zero-area face', () => {
    const square = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }, { x: 0, y: 0 }];
    const triangles = triangulatePolygon({ points: square, holes: [] });
    expect(triangles).toHaveLength(2);
    expect(totalArea(triangles)).toBeCloseTo(10000, 5);
    for (const [a, b, c] of triangles) expect(triArea(a, b, c)).toBeGreaterThan(0);

    // Same quirk on a hole ring, not just the outer one.
    const hole = [{ x: 40, y: 40 }, { x: 60, y: 40 }, { x: 60, y: 60 }, { x: 40, y: 60 }, { x: 40, y: 40 }];
    const withHole = triangulatePolygon({ points: square, holes: [hole] });
    expect(totalArea(withHole)).toBeCloseTo(10000 - 400, 5);
    for (const [a, b, c] of withHole) expect(triArea(a, b, c)).toBeGreaterThan(0);
  });

  it('a rectangle (4 points) always covers its full area regardless of which diagonal the flip picks', () => {
    // Both diagonals of a plain rectangle are equally good (congruent right-triangle pairs) — this
    // only pins down that flipping never loses/duplicates area, not which diagonal gets chosen.
    const rect = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 10 }, { x: 0, y: 10 }];
    const triangles = triangulatePolygon({ points: rect, holes: [] });
    expect(triangles).toHaveLength(2);
    expect(totalArea(triangles)).toBeCloseTo(2000, 5);
  });

  describe('the Delaunay flip picks the better diagonal of a lopsided quad', () => {
    // Minimum interior angle (radians) across a triangle set — the metric a Delaunay flip maximizes;
    // a sliver triangle has one near-0 angle, dragging this way down.
    function minAngle(triangles) {
      let worst = Math.PI;
      for (const [a, b, c] of triangles) {
        for (const [p, q, r] of [[a, b, c], [b, c, a], [c, a, b]]) {
          const v1 = { x: q.x - p.x, y: q.y - p.y }, v2 = { x: r.x - p.x, y: r.y - p.y };
          const dot = v1.x * v2.x + v1.y * v2.y;
          const angle = Math.acos(dot / (Math.hypot(v1.x, v1.y) * Math.hypot(v2.x, v2.y)));
          if (angle < worst) worst = angle;
        }
      }
      return worst;
    }

    // A kite where one apex sits far out (r) and the other barely off the p-q baseline (s) — splitting
    // along p-q produces a near-degenerate sliver (triangle p-q-s, with s only 2 units off a 20-unit-long
    // base), while splitting along r-s instead gives two reasonably-shaped triangles. Ear-clipping alone
    // has no way to know that; whichever diagonal it happens to pick first, the flip pass must still end
    // up on the better one.
    const p = { x: 0, y: 0 }, r = { x: 10, y: 40 }, q = { x: 20, y: 0 }, s = { x: 10, y: -2 };
    const quad = [p, r, q, s];

    it('reaches the theoretical best of the quad\'s only two possible diagonals', () => {
      const splitPQ = minAngle([[p, r, q], [p, q, s]]); // diagonal p-q — expected to be the sliver split
      const splitRS = minAngle([[r, q, s], [r, s, p]]); // diagonal r-s — expected to be the good split
      expect(splitRS).toBeGreaterThan(splitPQ); // sanity: this quad really is lopsided, not a wash either way

      const flipped = minAngle(triangulatePolygon({ points: quad, holes: [] }));
      expect(flipped).toBeCloseTo(Math.max(splitPQ, splitRS), 5);
    });
  });
});
