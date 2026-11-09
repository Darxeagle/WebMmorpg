import { describe, it, expect } from 'vitest';
import { signedArea, polygonBounds } from '../lib/bridge/editorBridge.js';
import { rectPoints, area, exPolygonArea, totalArea, centroid, boundsOfAll, distanceToBoundary, polygonProblems, isSimplePolygon, firstCrossing, dedupeRing, blob, BLOB_MIN_SIZE } from '../lib/geom/poly.js';
import { intersect, difference, offsetRegions, union } from '../lib/geom/clip.js';

const square = (x, y, s) => rectPoints(s, s, x + s / 2, y + s / 2);

describe('poly: rectPoints', () => {
  it('is exact for any size and centre, clockwise (top-left first)', () => {
    expect(rectPoints(4000, 4000)).toEqual([{ x: -2000, y: -2000 }, { x: 2000, y: -2000 }, { x: 2000, y: 2000 }, { x: -2000, y: 2000 }]);
    const odd = rectPoints(101, 51, 10, -10);
    expect(odd[1].x - odd[0].x).toBe(101);
    expect(odd[2].y - odd[1].y).toBe(51);
    expect(odd.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(signedArea(rectPoints(10, 10))).toBeGreaterThan(0);
  });
});

describe('poly: measures', () => {
  it('area is winding independent; exPolygonArea subtracts holes; totalArea sums', () => {
    const sq = square(0, 0, 10);
    expect(area(sq)).toBe(100);
    expect(area([...sq].reverse())).toBe(100);
    expect(exPolygonArea({ points: square(0, 0, 10), holes: [square(2, 2, 4)] })).toBe(84);
    expect(totalArea([{ points: sq, holes: [] }, { points: square(20, 0, 5), holes: [] }])).toBe(125);
  });

  it('centroid of a rectangle is its centre; zero-area falls back to the vertex average', () => {
    expect(centroid(rectPoints(40, 20, 100, 50))).toEqual({ x: 100, y: 50 });
    expect(centroid([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }])).toEqual({ x: 10, y: 0 });
  });

  it('boundsOfAll merges several polygons, null when empty', () => {
    expect(boundsOfAll([square(0, 0, 10), square(50, -20, 5)])).toEqual({ minX: 0, minY: -20, maxX: 55, maxY: 10 });
    expect(boundsOfAll([])).toBeNull();
  });

  it('distanceToBoundary works inside, outside and on the boundary', () => {
    const sq = square(0, 0, 100);
    expect(distanceToBoundary({ x: 50, y: 50 }, sq)).toBe(50);
    expect(distanceToBoundary({ x: 10, y: 50 }, sq)).toBe(10);
    expect(distanceToBoundary({ x: -30, y: 50 }, sq)).toBe(30);
    expect(distanceToBoundary({ x: 0, y: 50 }, sq)).toBe(0);
  });
});

describe('poly: polygonProblems / isSimplePolygon', () => {
  it('names each kind of problem', () => {
    expect(polygonProblems([{ x: 0, y: 0 }, { x: 1, y: 1 }])).toEqual(['too-few-vertices']);
    expect(polygonProblems([{ x: 0, y: 0 }, { x: NaN, y: 1 }, { x: 5, y: 5 }])).toEqual(['non-finite']);
    expect(polygonProblems([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 9 }])).toContain('duplicate-vertex');
    expect(polygonProblems([{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }])).toEqual(['zero-area']);
    expect(polygonProblems([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toEqual(['self-intersection']); // bow tie
    expect(polygonProblems(square(0, 0, 10))).toEqual([]);
    expect(isSimplePolygon(square(0, 0, 10))).toBe(true);
    expect(isSimplePolygon([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }])).toBe(false);
  });

  // a vertex (5,0) that lies ON another edge of the outline: a pinched / self-touching ring
  const pinched = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 0 }, { x: 0, y: 10 }];
  const bow = [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }];

  it('firstCrossing: proper crossings by default (a touch is fine), touching ones too with touching: true', () => {
    expect(firstCrossing(bow)).toMatchObject({ x: 5, y: 5, a: 0, b: 2 });
    expect(firstCrossing(bow, { touching: true })).toMatchObject({ x: 5, y: 5 }); // a proper crossing is reported at the crossing point either way
    expect(firstCrossing(pinched)).toBeNull();
    expect(firstCrossing(pinched, { touching: true })).toMatchObject({ x: 5, y: 0, a: 0, b: 2 });
    expect(firstCrossing(square(0, 0, 10))).toBeNull();
    expect(firstCrossing(square(0, 0, 10), { touching: true })).toBeNull();
    expect(firstCrossing([{ x: 0, y: 0 }, { x: 5, y: 9 }, { x: 9, y: 0 }], { touching: true })).toBeNull(); // a triangle cannot cross itself
  });

  it('firstCrossing with closed: false judges an OPEN path: a loop is found, the missing closing edge is not an edge', () => {
    const pt = (x, y) => ({ x, y });
    const loop = [pt(0, 0), pt(100, 0), pt(100, 50), pt(50, 50), pt(50, -50)]; // doubles back across its own first leg
    expect(firstCrossing(loop, { closed: false })).toMatchObject({ x: 50, y: 0, a: 0, b: 3 });
    const zigzag = [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)]; // as a ring it is a rectangle, as a path a U
    expect(firstCrossing(zigzag, { closed: false })).toBeNull();
    const hook = [pt(0, 0), pt(100, 0), pt(100, 50), pt(30, 50), pt(30, -20)]; // the last leg cuts the first
    expect(firstCrossing(hook, { closed: false })).toMatchObject({ x: 30, y: 0, a: 0, b: 3 });
    expect(firstCrossing([pt(0, 0), pt(10, 2), pt(20, 3), pt(30, 3)], { closed: false })).toBeNull();
    // a path that spirals out of a cup: as a RING the closing edge cuts a leg, as a path there is no closing edge
    const spiral = [pt(50, 50), pt(50, -50), pt(150, -50), pt(150, 150), pt(-50, 150), pt(-50, 50), pt(-100, 60)];
    expect(firstCrossing(spiral, { closed: false })).toBeNull();
    expect(firstCrossing(spiral)).toMatchObject({ a: 4, b: 6 });
  });

  it('polygonProblems: authored geometry is judged with touching (the default); touching: false tolerates a pinch', () => {
    expect(polygonProblems(pinched)).toEqual(['self-intersection']);
    expect(polygonProblems(pinched, { touching: false })).toEqual([]);
    expect(polygonProblems(bow, { touching: false })).toEqual(['self-intersection']);
  });

  it('dedupeRing is the one dedupe: consecutive duplicates and a repeated closing vertex, [] for a non-array', () => {
    expect(dedupeRing([{ x: 1, y: 1 }, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 1 }, { x: 1, y: 1 }])).toEqual([{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 1 }]);
    expect(dedupeRing(undefined)).toEqual([]);
  });

  it('accepts concave simple polygons', () => {
    const c = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 5, y: 3 }, { x: 0, y: 10 }];
    expect(polygonProblems(c)).toEqual([]);
  });
});

describe('poly: blob', () => {
  const spec = { width: 4000, height: 3000, seed: 7 };

  it('is deterministic: same seed => identical polygon', () => {
    expect(blob(spec)).toEqual(blob({ ...spec }));
    expect(JSON.stringify(blob(spec))).toBe(JSON.stringify(blob(spec)));
  });

  it('different seeds give different outlines', () => {
    expect(blob({ ...spec, seed: 8 })).not.toEqual(blob(spec));
  });

  it('has 24..48 integer vertices, clockwise winding, and a bounding box of exactly WxH centred on (0,0)', () => {
    for (const seed of [0, 1, 7, 99, 12345]) {
      const poly = blob({ ...spec, seed });
      expect(poly.length).toBeGreaterThanOrEqual(24);
      expect(poly.length).toBeLessThanOrEqual(48);
      expect(poly.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
      expect(signedArea(poly)).toBeGreaterThan(0);
      const b = polygonBounds(poly);
      expect(b.maxX - b.minX).toBe(4000);
      expect(b.maxY - b.minY).toBe(3000);
      expect(b.minX).toBe(-2000);
      expect(b.minY).toBe(-1500);
    }
  });

  it('is centred on (cx,cy) when given', () => {
    const b = polygonBounds(blob({ ...spec, cx: 500, cy: -250 }));
    expect((b.minX + b.maxX) / 2).toBe(500);
    expect((b.minY + b.maxY) / 2).toBe(-250);
  });

  it('is a SIMPLE polygon (no self-intersection) for many seeds and sizes, including small ones', () => {
    for (let seed = 0; seed < 60; seed++) {
      expect(polygonProblems(blob({ width: 4000, height: 4000, seed })), `seed ${seed}`).toEqual([]);
    }
    for (const [w, h] of [[100, 100], [100, 3000], [250, 120], [8000, 600]]) {
      for (let seed = 0; seed < 15; seed++) expect(polygonProblems(blob({ width: w, height: h, seed })), `${w}x${h} seed ${seed}`).toEqual([]);
    }
  });

  it('is genuinely irregular (not a rectangle or a regular polygon)', () => {
    const poly = blob(spec);
    const c = centroid(poly);
    const radii = poly.map((p) => Math.hypot(p.x - c.x, p.y - c.y));
    expect(Math.max(...radii) / Math.min(...radii)).toBeGreaterThan(1.3);
    expect(area(poly)).toBeLessThan(4000 * 3000);
    expect(area(poly)).toBeGreaterThan(4000 * 3000 * 0.3);
  });

  it('rejects sizes below the minimum', () => {
    expect(BLOB_MIN_SIZE).toBe(100);
    expect(() => blob({ width: 99, height: 500, seed: 1 })).toThrow(RangeError);
  });
});

describe('clip', () => {
  it('intersect returns the overlap', () => {
    const res = intersect([square(0, 0, 100)], [square(50, 50, 100)]);
    expect(res).toHaveLength(1);
    expect(totalArea(res)).toBeCloseTo(2500, 5);
  });

  it('intersect of disjoint polygons (or an empty clip) is empty', () => {
    expect(intersect([square(0, 0, 10)], [square(100, 100, 10)])).toEqual([]);
    expect(intersect([square(0, 0, 10)], [])).toEqual([]);
  });

  it('winding of the inputs does not matter', () => {
    const res = intersect([[...square(0, 0, 100)].reverse()], [square(50, 50, 100)]);
    expect(totalArea(res)).toBeCloseTo(2500, 5);
  });

  it('difference punches a hole when the clip is strictly inside', () => {
    const res = difference([square(0, 0, 100)], [square(40, 40, 20)]);
    expect(res).toHaveLength(1);
    expect(res[0].holes).toHaveLength(1);
    expect(totalArea(res)).toBeCloseTo(9600, 5);
  });

  it('difference with an empty clip returns the subject', () => {
    expect(totalArea(difference([square(0, 0, 10)], []))).toBeCloseTo(100, 5);
    expect(difference([], [square(0, 0, 10)])).toEqual([]);
  });

  it('union (the core unionPolygons) merges overlapping polygons', () => {
    expect(union([square(0, 0, 100), square(50, 0, 100)])).toHaveLength(1);
  });

  it('offsetRegions grows, shrinks and returns [] when shrinking past the inradius', () => {
    const sq = (x, y, s) => ({ points: square(x, y, s), holes: [] });
    const grown = offsetRegions([sq(0, 0, 100)], 10, { join: 'miter' });
    expect(polygonBounds(grown[0].points)).toEqual({ minX: -10, minY: -10, maxX: 110, maxY: 110 });
    const shrunk = offsetRegions([sq(0, 0, 100)], -10, { join: 'miter' });
    expect(polygonBounds(shrunk[0].points)).toEqual({ minX: 10, minY: 10, maxX: 90, maxY: 90 });
    expect(offsetRegions([sq(0, 0, 100)], -60, { join: 'miter' })).toEqual([]);
    expect(offsetRegions([], 5)).toEqual([]);
  });

  it('offsetRegions: round joins use a bounded vertex count (explicit arc tolerance) and keep holes', () => {
    const round = offsetRegions([{ points: square(0, 0, 100), holes: [] }], 20, { join: 'round' });
    expect(round[0].points.length).toBeGreaterThan(4);
    expect(round[0].points.length).toBeLessThan(60);
    const donut = difference([square(0, 0, 200)], [square(50, 50, 100)]);
    const shrunk = offsetRegions(donut, -10, { join: 'miter' });
    expect(shrunk.length).toBeGreaterThan(0);
    expect(() => offsetRegions([{ points: square(0, 0, 10), holes: [] }], 5, { join: 'bogus' })).toThrow(RangeError);
  });
});
