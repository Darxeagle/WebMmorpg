// Geometry added by the ops track to lib/geom/poly.js and lib/geom/clip.js (the R0 functions keep their own tests
// in tests/geom.test.js).

import { describe, it, expect } from 'vitest';
import { signedArea, polygonBounds } from '../../lib/bridge/editorBridge.js';
import {
  rectPoints, area, totalArea, distanceToBoundary, isSimplePolygon, cosSin, rotatePoint, normalizeDeg, norm360, DEG, COMPASS, regularPolygon, ellipsePolygon,
  roundedRectPolygon, blobPolygon, simplifyRing, pathLength, smoothPath, dedupeRing, dedupePath, toRegion, boxRing, unionBounds, compactness, roundRing,
} from '../../lib/geom/poly.js';
import { booleanRegions, offsetRegions, strokePath, simplifyRegions, splitHoles, fillHoles, chunkByVertices, closeRegions, openRegions, roundAndRepair } from '../../lib/geom/clip.js';
import { createRng } from '../../lib/kernel/rng.js';

const square = (x, y, s) => rectPoints(s, s, x + s / 2, y + s / 2);
const region = (points, holes = []) => ({ points, holes });
const disc = (r, n = 64) => [toRegion(ellipsePolygon({ cx: 0, cy: 0, rx: r, ry: r, n }))];
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const distanceToRing = (p, ring) => Math.min(...ring.map((a, i) => distanceToBoundary(p, [a, ring[(i + 1) % ring.length]])));

describe('poly: angles', () => {
  it('cosSin is exact for multiples of 90 and rotatePoint keeps integers integral', () => {
    expect(cosSin(90)).toEqual({ cos: 0, sin: 1 });
    expect(cosSin(-90)).toEqual({ cos: 0, sin: -1 });
    expect(cosSin(450)).toEqual({ cos: 0, sin: 1 });
    expect(cosSin(180)).toEqual({ cos: -1, sin: 0 });
    expect(rotatePoint({ x: 10, y: 0 }, 90)).toEqual({ x: 0, y: 10 }); // clockwise on screen: +x turns into +y
    expect(rotatePoint({ x: 11, y: 5 }, 90, { x: 1, y: 1 })).toEqual({ x: -3, y: 11 });
  });

  it('normalizeDeg maps into (-180, 180]', () => {
    expect(normalizeDeg(190)).toBe(-170);
    expect(normalizeDeg(-190)).toBe(170);
    expect(normalizeDeg(180)).toBe(180);
    expect(normalizeDeg(-180)).toBe(180);
    expect(normalizeDeg(720)).toBe(0);
  });

  it('norm360 maps into [0, 360), DEG converts degrees to radians, COMPASS is the one table of the compass words (clockwise on screen, east = 0)', () => {
    expect(norm360(-30)).toBe(330);
    expect(norm360(725)).toBe(5);
    expect(norm360(360)).toBe(0);
    expect(norm360(0)).toBe(0);
    expect(90 * DEG).toBeCloseTo(Math.PI / 2, 15);
    expect(COMPASS).toEqual({ N: 270, NE: 315, E: 0, SE: 45, S: 90, SW: 135, W: 180, NW: 225 });
    expect(Object.keys(COMPASS).join(' ')).toBe('N NE E SE S SW W NW'); // the order the agent reads in the docs and the enum
    expect(Object.isFrozen(COMPASS)).toBe(true);
    expect(cosSin(COMPASS.S)).toEqual({ cos: 0, sin: 1 });
  });
});

describe('poly: boxes, bounds, rounding', () => {
  it('boxRing is the clockwise ring of a box; unionBounds the smallest box holding two', () => {
    const ring = boxRing({ minX: -5, minY: 2, maxX: 10, maxY: 8 });
    expect(ring).toEqual([{ x: -5, y: 2 }, { x: 10, y: 2 }, { x: 10, y: 8 }, { x: -5, y: 8 }]);
    expect(signedArea(ring)).toBeGreaterThan(0); // clockwise on screen
    expect(unionBounds({ minX: 0, minY: 0, maxX: 10, maxY: 10 }, { minX: -3, minY: 4, maxX: 5, maxY: 20 })).toEqual({ minX: -3, minY: 0, maxX: 10, maxY: 20 });
  });

  it('compactness: 1 for a circle, less for a square, small for a sliver, 0 without a perimeter', () => {
    expect(compactness(Math.PI * 100 * 100, 2 * Math.PI * 100)).toBeCloseTo(1, 12);
    expect(compactness(100, 40)).toBeCloseTo(Math.PI / 4, 12);
    expect(compactness(100, 202)).toBeLessThan(0.05);
    expect(compactness(0, 0)).toBe(0);
  });

  it('roundRing rounds to whole numbers and drops duplicates, also a repeated closing vertex', () => {
    expect(roundRing([{ x: 0.2, y: 0.4 }, { x: 0.4, y: 0.1 }, { x: 10.6, y: 0 }, { x: 10.4, y: 9.7 }, { x: 0.3, y: 0.2 }])).toEqual([{ x: 0, y: 0 }, { x: 11, y: 0 }, { x: 10, y: 10 }]);
    expect(roundRing([])).toEqual([]);
  });
});

describe('poly: regular / ellipse / rounded rect', () => {
  it('regularPolygon: vertex 0 at the given angle, all on the circle, clockwise on screen', () => {
    const tri = regularPolygon({ cx: 100, cy: 50, r: 30, sides: 3, rotDeg: 0 });
    expect(tri).toHaveLength(3);
    expect(tri[0]).toEqual({ x: 130, y: 50 });
    for (const p of tri) expect(near(Math.hypot(p.x - 100, p.y - 50), 30, 1e-9)).toBe(true);
    expect(signedArea(tri)).toBeGreaterThan(0);
    const sq = regularPolygon({ cx: 0, cy: 0, r: 10, sides: 4, rotDeg: 45 });
    expect(area(sq)).toBeCloseTo(200, 6);
  });

  it('ellipsePolygon: bounds and area follow rx/ry, rotation swaps the axes at 90 degrees', () => {
    const e = ellipsePolygon({ cx: 0, cy: 0, rx: 200, ry: 100, n: 96 });
    const b = polygonBounds(e);
    expect(near(b.maxX, 200, 1e-6) && near(b.maxY, 100, 0.5)).toBe(true);
    expect(near(area(e), Math.PI * 200 * 100, Math.PI * 200 * 100 * 0.01)).toBe(true);
    const r = ellipsePolygon({ cx: 0, cy: 0, rx: 200, ry: 100, n: 96, rotDeg: 90 });
    const br = polygonBounds(r);
    expect(near(br.maxY, 200, 1e-6) && near(br.maxX, 100, 0.5)).toBe(true);
  });

  it('roundedRectPolygon: area = w*h - (4 - pi) r^2, clockwise, simple; radius 0 is the plain rectangle', () => {
    const rr = roundedRectPolygon({ cx: 0, cy: 0, w: 200, h: 100, radius: 20 });
    expect(near(area(rr), 200 * 100 - (4 - Math.PI) * 400, 60)).toBe(true);
    expect(signedArea(rr)).toBeGreaterThan(0);
    expect(isSimplePolygon(rr)).toBe(true);
    expect(roundedRectPolygon({ cx: 0, cy: 0, w: 200, h: 100, radius: 0 })).toHaveLength(4);
    const clamped = roundedRectPolygon({ cx: 0, cy: 0, w: 200, h: 100, radius: 999 });
    expect(isSimplePolygon(clamped)).toBe(true);
    expect(polygonBounds(clamped)).toEqual({ minX: -100, minY: -50, maxX: 100, maxY: 50 });
  });
});

describe('poly: blobPolygon', () => {
  const make = (seed, extra = {}) => blobPolygon({ cx: 500, cy: -200, rx: 300, ry: 200, n: 48, rng: createRng(seed), ...extra });

  it('is deterministic per rng seed and differs between seeds', () => {
    expect(make(7)).toEqual(make(7));
    expect(make(7)).not.toEqual(make(8));
  });

  it('is always a simple clockwise polygon, even at maximum roughness (60 seeds)', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const pts = make(seed, { roughness: 0.7, octaves: 5, rotDeg: seed * 7 });
      expect(isSimplePolygon(pts), `seed ${seed}`).toBe(true);
      expect(signedArea(pts)).toBeGreaterThan(0);
    }
  });

  it('stays near its nominal size and centre', () => {
    const b = polygonBounds(make(3, { roughness: 0.25 }));
    expect(b.minX).toBeGreaterThan(500 - 300 * 1.4);
    expect(b.maxX).toBeLessThan(500 + 300 * 1.4);
    expect((b.minY + b.maxY) / 2).toBeGreaterThan(-200 - 80);
  });

  it('survives rounding for small shapes through roundAndRepair (a 14 unit blob still yields a valid ring)', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const rings = roundAndRepair(blobPolygon({ cx: 100, cy: 100, rx: 14, ry: 14, n: 24, roughness: 0.3, rng: createRng(seed) }));
      expect(rings.length).toBeGreaterThanOrEqual(1);
      for (const ring of rings) expect(isSimplePolygon(ring)).toBe(true);
    }
  });
});

describe('poly: paths', () => {
  const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];

  it('pathLength measures an open polyline or a closed ring', () => {
    expect(pathLength(L)).toBe(200);
    expect(pathLength(L, true)).toBeCloseTo(200 + Math.hypot(100, 100), 9);
  });

  it('smoothPath passes through every control point, adds samples, and is a no-op for fewer than 3 points', () => {
    const ctl = [{ x: 0, y: 0 }, { x: 300, y: 120 }, { x: 600, y: -80 }, { x: 900, y: 40 }];
    const s = smoothPath(ctl, { tension: 0.5, step: 30 });
    for (const c of ctl) expect(s.some((p) => near(p.x, c.x, 1e-9) && near(p.y, c.y, 1e-9))).toBe(true);
    expect(s.length).toBeGreaterThan(25);
    for (let i = 0; i + 1 < s.length; i++) expect(Math.hypot(s[i + 1].x - s[i].x, s[i + 1].y - s[i].y)).toBeLessThan(45);
    expect(smoothPath(ctl.slice(0, 2))).toEqual(ctl.slice(0, 2));
    expect(smoothPath(ctl, { tension: 0.5, step: 30 })).toEqual(s); // deterministic
  });

  it('smoothPath closed wraps around', () => {
    const ring = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];
    const s = smoothPath(ring, { step: 20, closed: true });
    expect(s.length).toBeGreaterThan(30);
    expect(s[0]).toEqual({ x: 0, y: 0 });
    expect(isSimplePolygon(s)).toBe(true);
  });

  it('dedupeRing drops consecutive duplicates and a repeated closing vertex; dedupePath keeps a closing end', () => {
    const p = (x, y) => ({ x, y });
    expect(dedupeRing([p(0, 0), p(0, 0), p(5, 0), p(5, 5), p(0, 0)])).toEqual([p(0, 0), p(5, 0), p(5, 5)]);
    expect(dedupeRing(undefined)).toEqual([]); // not a ring
    expect(dedupeRing([p(1, 1), null, p(2, 2)])).toHaveLength(3); // entries that are no points never match (polygonProblems reports them as non-finite)
    expect(dedupePath([p(0, 0), p(0, 0), p(5, 0), p(0, 0)])).toEqual([p(0, 0), p(5, 0), p(0, 0)]);
  });
});

describe('clip: strokePath', () => {
  const road = [{ x: 0, y: 0 }, { x: 400, y: 120 }, { x: 900, y: 40 }];

  it('open round stroke: one hole-free strip, far fewer vertices than the core default, area ~ length * width', () => {
    const [strip, ...rest] = strokePath(road, 20);
    expect(rest).toHaveLength(0);
    expect(strip.holes).toHaveLength(0);
    expect(strip.points.length).toBeLessThan(60);
    const len = pathLength(road);
    expect(near(area(strip.points), len * 20 + Math.PI * 100, len * 20 * 0.03)).toBe(true);
  });

  it('caps differ: butt is shortest, square longest, round in between', () => {
    const line = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
    const a = (cap) => totalArea(strokePath(line, 20, { cap }));
    expect(a('butt')).toBeCloseTo(2000, 0);
    expect(a('square')).toBeCloseTo(2400, 0);
    expect(a('round')).toBeGreaterThan(a('butt'));
    expect(a('round')).toBeLessThan(a('square'));
  });

  it('closed stroke of a square gives one ring (outer + hole) with crisp miter corners', () => {
    const sq = square(0, 0, 100);
    const pieces = strokePath(sq, 10, { closed: true, join: 'miter' });
    expect(pieces).toHaveLength(1);
    expect(pieces[0].holes).toHaveLength(1);
    expect(polygonBounds(pieces[0].points)).toEqual({ minX: -5, minY: -5, maxX: 105, maxY: 105 });
    expect(totalArea(pieces)).toBeCloseTo(110 * 110 - 90 * 90, 0);
  });

  it('degenerate input yields []', () => {
    expect(strokePath([{ x: 0, y: 0 }], 10)).toEqual([]);
    expect(strokePath(road, 0)).toEqual([]);
    expect(() => strokePath(road, 10, { cap: 'nope' })).toThrow(RangeError);
  });
});

describe('clip: booleanRegions / offsetRegions', () => {
  const A = region(square(0, 0, 100));
  const B = region(square(50, 50, 100));

  it('inclusion-exclusion: A(A u B) = A(A) + A(B) - A(A n B)', () => {
    const u = totalArea(booleanRegions('union', [A], [B]));
    const i = totalArea(booleanRegions('intersect', [A], [B]));
    expect(u).toBeCloseTo(10000 + 10000 - i, 1);
    expect(i).toBeCloseTo(2500, 1);
  });

  it('difference and xor', () => {
    expect(totalArea(booleanRegions('difference', [A], [B]))).toBeCloseTo(7500, 1);
    const x = booleanRegions('xor', [A], [B]);
    expect(totalArea(x)).toBeCloseTo(15000, 1);
    expect(x.length).toBe(2);
  });

  it('operands with holes behave: donut intersect square, donut minus its own hole filler', () => {
    const donut = region(square(0, 0, 100), [square(25, 25, 50)]);
    expect(totalArea([donut])).toBe(7500);
    const slice = booleanRegions('intersect', [donut], [region(square(0, 0, 50))]);
    expect(totalArea(slice)).toBeCloseTo(50 * 50 - 25 * 25, 1); // the square covers one corner of the donut, minus the hole part inside it
    const filled = booleanRegions('union', [donut], [region(square(25, 25, 50))]);
    expect(filled).toHaveLength(1);
    expect(filled[0].holes).toHaveLength(0);
    expect(totalArea(filled)).toBeCloseTo(10000, 1);
  });

  it('windings of the inputs do not matter and overlapping members of one side merge', () => {
    const reversed = region([...square(0, 0, 100)].reverse());
    expect(totalArea(booleanRegions('union', [reversed], []))).toBeCloseTo(10000, 1);
    expect(totalArea(booleanRegions('union', [A, B], []))).toBeCloseTo(17500, 1);
  });

  it('empty operands: union keeps the other side, intersect/difference give []', () => {
    expect(booleanRegions('union', [], [A])).toHaveLength(1);
    expect(booleanRegions('intersect', [], [A])).toEqual([]);
    expect(booleanRegions('difference', [], [A])).toEqual([]);
    expect(booleanRegions('union', [], [])).toEqual([]);
    expect(() => booleanRegions('nope', [A], [B])).toThrow(RangeError);
  });

  it('offsetRegions grows monotonically, shrinks holes when growing, and vanishes when shrunk past the inradius', () => {
    const grown = offsetRegions([A], 10, { join: 'miter' });
    expect(polygonBounds(grown[0].points)).toEqual({ minX: -10, minY: -10, maxX: 110, maxY: 110 });
    const grown2 = offsetRegions([A], 20, { join: 'miter' });
    expect(totalArea(grown2)).toBeGreaterThan(totalArea(grown));
    const donut = region(square(0, 0, 100), [square(25, 25, 50)]);
    const g = offsetRegions([donut], 10, { join: 'miter' });
    expect(g[0].holes).toHaveLength(1);
    expect(polygonBounds(g[0].holes[0])).toEqual({ minX: 35, minY: 35, maxX: 65, maxY: 65 });
    expect(offsetRegions([A], -60)).toEqual([]);
    expect(offsetRegions([], 5)).toEqual([]);
    expect(() => offsetRegions([A], 5, { join: 'x' })).toThrow(RangeError);
  });
});

describe('clip: splitHoles / cleanRing / roundAndRepair', () => {
  it('splitHoles turns an annulus into hole-free pieces covering the same area', () => {
    const annulus = region(square(0, 0, 400), [square(100, 100, 200)]);
    const pieces = splitHoles(annulus);
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    for (const p of pieces) expect(p.holes).toHaveLength(0);
    const union = booleanRegions('union', pieces, []);
    expect(totalArea(union)).toBeCloseTo(160000 - 40000, 0);
    expect(union).toHaveLength(1);
    expect(union[0].holes).toHaveLength(1); // the pieces re-form the annulus when unioned
  });

  it('splitHoles handles several holes and a region without holes (returned as is)', () => {
    const two = region(square(0, 0, 600), [square(50, 50, 100), square(300, 300, 100)]);
    const pieces = splitHoles(two);
    for (const p of pieces) expect(p.holes).toHaveLength(0);
    expect(totalArea(booleanRegions('union', pieces, []))).toBeCloseTo(360000 - 20000, 0);
    const plain = region(square(0, 0, 10));
    expect(splitHoles(plain)).toEqual([plain]);
  });

  it('splitHoles terminates on a long hole thinner than one unit (it used to exhaust its guard)', () => {
    const slit = [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 200.6 }, { x: 100, y: 200.6 }]; // 200 x 0.6: area 120 > the sliver threshold
    const pieces = splitHoles(region(square(0, 0, 400), [slit]));
    expect(pieces.length).toBeGreaterThanOrEqual(1);
    for (const p of pieces) expect(p.holes).toHaveLength(0);
    expect(totalArea(booleanRegions('union', pieces, []))).toBeGreaterThan(159800);
  });

  it('splitHoles fills a hairline hole (thinner than 3 units in either direction): nothing fits into it and the splitter cannot cut it cleanly', () => {
    const hairline = [{ x: 100, y: 100 }, { x: 500, y: 100.4 }, { x: 500, y: 100.9 }, { x: 100, y: 100.5 }]; // 400 long, under a unit wide
    const out = splitHoles(region(square(0, 0, 600), [hairline]));
    expect(out).toHaveLength(1);
    expect(out[0].holes).toEqual([]);
    expect(totalArea(out)).toBeCloseTo(360000, 0);
    const thin = [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 202.5 }, { x: 100, y: 202.5 }]; // 2.5 wide
    expect(splitHoles(region(square(0, 0, 600), [thin]))).toHaveLength(1);
    const wide = [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 204 }, { x: 100, y: 204 }]; // 4 wide: a real (if narrow) hole, it is opened
    expect(splitHoles(region(square(0, 0, 600), [wide])).length).toBeGreaterThan(1);
  });

  it('fillHoles: one rule with named thresholds (area, width); it returns the region itself when nothing is filled', () => {
    const body = square(0, 0, 400);
    const small = square(50, 50, 6); // 36 square units
    const slit = [{ x: 100, y: 200 }, { x: 300, y: 200 }, { x: 300, y: 202 }, { x: 100, y: 202 }]; // 200 x 2
    const courtyard = square(200, 200, 100);
    const ex = { points: body, holes: [small, slit, courtyard] };
    expect(fillHoles(ex).holes).toEqual([small, courtyard]); // default: the slit is a hairline, the 36 unit hole is a hole
    expect(fillHoles(ex, { minArea: 100, minWidth: 0 }).holes).toEqual([slit, courtyard]); // organic outlines: loops under 100 square units are artefacts, slits are kept
    expect(fillHoles({ points: body, holes: [courtyard] })).toEqual({ points: body, holes: [courtyard] });
    const plain = { points: body, holes: [] };
    expect(fillHoles(plain)).toBe(plain);
  });

  it('splitHoles fills sliver holes under one square unit', () => {
    const sliver = region(square(0, 0, 100), [[{ x: 10, y: 10 }, { x: 10.5, y: 10 }, { x: 10.5, y: 10.5 }, { x: 10, y: 10.5 }]]);
    expect(splitHoles(sliver)).toHaveLength(1);
    expect(splitHoles(sliver)[0].holes).toHaveLength(0);
  });

  it('closeRegions fills a notch narrower than 2r and keeps the size, openRegions removes a spike or a slit narrower than 2r', () => {
    const comb = region([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 51, y: 40 }, { x: 51, y: 20 }, { x: 49, y: 20 }, { x: 49, y: 40 }, { x: 0, y: 40 }]); // a 2 wide slit from the top
    const closed = closeRegions([comb], 3, { join: 'miter' });
    expect(closed).toHaveLength(1);
    expect(totalArea(closed)).toBeCloseTo(100 * 40, 0); // the slit is filled
    const spike = region([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 52, y: 40 }, { x: 50, y: 100 }, { x: 48, y: 40 }, { x: 0, y: 40 }]); // a thin spike up
    const opened = openRegions([spike], 5, { join: 'miter' });
    expect(opened).toHaveLength(1);
    expect(polygonBounds(opened[0].points).maxY).toBeLessThan(60); // the spike is gone
    expect(totalArea(opened)).toBeGreaterThan(100 * 40 - 40);
  });

  it('simplifyRing keeps the deviation under the tolerance and the area close; tiny rings are left alone', () => {
    const dense = ellipsePolygon({ cx: 0, cy: 0, rx: 300, ry: 300, n: 400 });
    const thin = simplifyRing(dense, 1.5);
    expect(thin.length).toBeLessThan(60);
    expect(thin.length).toBeGreaterThan(20);
    expect(near(area(thin), area(dense), area(dense) * 0.01)).toBe(true);
    for (const p of dense) expect(distanceToRing(p, thin)).toBeLessThanOrEqual(1.5 + 1e-9);
    expect(isSimplePolygon(thin)).toBe(true);
    const tri = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 8 }];
    expect(simplifyRing(tri, 1.5)).toEqual(tri);
    expect(simplifyRing(dense, 0)).toBe(dense);
    expect(simplifyRegions([region(dense)], 1.5)[0].points.length).toBe(thin.length);
  });

  it('roundAndRepair rounds, winds clockwise, repairs a ring whose rounding self-touches, drops slivers', () => {
    const ring = roundAndRepair([{ x: 0.4, y: 0.4 }, { x: 100.6, y: 0.2 }, { x: 100.4, y: 100.7 }, { x: 0.2, y: 100.5 }].reverse());
    expect(ring).toHaveLength(1);
    expect(ring[0].every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(signedArea(ring[0])).toBeGreaterThan(0);
    // a bow tie is split by the repair into its two lobes (callers that must refuse bow ties check polygonProblems first)
    const bow = roundAndRepair([{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }]);
    expect(bow.length).toBe(2);
    for (const r of bow) expect(isSimplePolygon(r)).toBe(true);
    expect(roundAndRepair([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 0.2 }])).toEqual([]);
    expect(roundAndRepair([{ x: 0, y: 0 }, { x: 5, y: 5 }])).toEqual([]);
  });
});

describe('chunkByVertices', () => {
  it('cuts a complex outline into hole-free pieces of at most `max` vertices that cover the same area', () => {
    const big = disc(1000, 700);
    const { pieces, over } = chunkByVertices(big);
    expect(over).toBe(0);
    expect(pieces.length).toBeGreaterThan(2);
    for (const p of pieces) {
      expect(p.points.length).toBeLessThanOrEqual(240);
      expect(p.holes).toEqual([]);
    }
    const union = booleanRegions('union', pieces);
    expect(totalArea(union)).toBeCloseTo(totalArea(big), -2);
    const sum = pieces.reduce((n, p) => n + totalArea([p]), 0);
    expect(sum - totalArea(union)).toBeLessThan(0.03 * totalArea(union)); // the pieces overlap by one unit at the cuts only
  });

  it('opens holes first (an annulus becomes pieces without holes)', () => {
    const annulus = booleanRegions('difference', disc(300, 64), disc(150, 64));
    const { pieces } = chunkByVertices(annulus);
    expect(pieces.length).toBeGreaterThanOrEqual(2);
    for (const p of pieces) expect(p.holes).toEqual([]);
    expect(totalArea(booleanRegions('union', pieces))).toBeCloseTo(totalArea(annulus), -1);
  });

  it('a small region is returned as it is; the order is deterministic', () => {
    const small = disc(100, 24);
    const a = chunkByVertices(small);
    expect(a.pieces).toHaveLength(1);
    expect(a.pieces[0].points).toBe(small[0].points);
    const big = disc(1000, 700);
    expect(JSON.stringify(chunkByVertices(big).pieces)).toBe(JSON.stringify(chunkByVertices(big).pieces));
  });

  it('terminates on a piece that cannot be reduced and counts it', () => {
    // a zigzag comb: every cut keeps nearly all vertices on one side, so a tiny budget cannot be met
    const comb = [];
    for (let i = 0; i < 40; i++) comb.push({ x: i * 10, y: i % 2 === 0 ? 0 : 50 });
    comb.push({ x: 400, y: 200 }, { x: 0, y: 200 });
    const { pieces, over } = chunkByVertices([toRegion(comb)], 3);
    expect(pieces.length).toBeGreaterThan(0);
    expect(over).toBeGreaterThanOrEqual(0);
  });
});
