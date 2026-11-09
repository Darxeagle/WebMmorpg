// Regions (ExPolygon[]: outer ring + holes): the Clipper operations of lib/geom/clip.js and the pure queries of
// lib/geom/region.js / poly.js. (These used to be a second implementation in lib/validation/region.js.)

import { describe, it, expect } from 'vitest';
import { offsetRegions, booleanRegions, union, intersect, difference } from '../lib/geom/clip.js';
import { pointInEx, nearestOnEx, interiorPoint, exFromMultiPolygon, distanceToExBoundary, indexEx, localEx } from '../lib/geom/region.js';
import { totalArea, exPolygonArea, boundsOfRegions, toRegion, toRegions, ringsOf, pathLength, closestPointOnSegment } from '../lib/geom/poly.js';
import { distancePointToSegment } from '../lib/bridge/editorBridge.js';

const square = (cx, cy, half) => [
  { x: cx - half, y: cy - half },
  { x: cx + half, y: cy - half },
  { x: cx + half, y: cy + half },
  { x: cx - half, y: cy + half },
];

const ring = (cx, cy, outer, inner) => ({
  points: square(cx, cy, outer),
  holes: [square(cx, cy, inner).reverse()], // wound the other way, as Clipper emits them
});

describe('regions: booleans and offsets keep their holes', () => {
  it('area of a ring is outer minus hole', () => {
    expect(totalArea([ring(0, 0, 100, 50)])).toBeCloseTo(200 * 200 - 100 * 100, 3);
  });

  it('erosion of a ring keeps the hole and shrinks the band on both sides', () => {
    const eroded = offsetRegions([ring(0, 0, 100, 50)], -10);
    expect(eroded).toHaveLength(1);
    expect(eroded[0].holes).toHaveLength(1);
    // the outer square shrinks to +-90; the +-50 hole grows by 10 with ROUND corners: 100^2 + 4*100*10 + pi*10^2
    expect(totalArea(eroded)).toBeCloseTo(180 * 180 - (100 * 100 + 4 * 100 * 10 + Math.PI * 100), -2);
  });

  it('erosion works whatever the ring winding of the input', () => {
    const a = { points: square(0, 0, 100), holes: [] };
    const b = { points: square(0, 0, 100).reverse(), holes: [] };
    expect(totalArea(offsetRegions([a], -10))).toBeCloseTo(totalArea(offsetRegions([b], -10)), 3);
    expect(totalArea(offsetRegions([a], -10))).toBeCloseTo(180 * 180, -1);
  });

  it('erosion beyond the inradius leaves nothing', () => {
    expect(offsetRegions([{ points: square(0, 0, 20), holes: [] }], -25)).toEqual([]);
  });

  it('dilation (round join) of a square is a rounded square', () => {
    const grown = offsetRegions([{ points: square(0, 0, 50), holes: [] }], 10);
    expect(totalArea(grown)).toBeCloseTo(100 * 100 + 4 * 100 * 10 + Math.PI * 100, -2);
  });

  it('union, difference, intersection and xor agree on areas', () => {
    const a = [{ points: square(0, 0, 100), holes: [] }];
    const b = [{ points: square(100, 0, 100), holes: [] }];
    expect(totalArea(booleanRegions('union', [...a, ...b]))).toBeCloseTo(300 * 200, 3);
    expect(totalArea(booleanRegions('difference', a, b))).toBeCloseTo(100 * 200, 3);
    expect(totalArea(booleanRegions('intersect', a, b))).toBeCloseTo(100 * 200, 3);
    expect(totalArea(booleanRegions('xor', a, b))).toBeCloseTo(200 * 200, 3);
    expect(booleanRegions('intersect', a, [])).toEqual([]);
    expect(booleanRegions('difference', [], a)).toEqual([]);
    expect(totalArea(booleanRegions('xor', [], b))).toBeCloseTo(200 * 200, 3); // nothing xor b = b
  });

  it('a difference that punches a hole returns an ExPolygon with a hole', () => {
    const out = booleanRegions('difference', [{ points: square(0, 0, 100), holes: [] }], [{ points: square(0, 0, 20), holes: [] }]);
    expect(out).toHaveLength(1);
    expect(out[0].holes).toHaveLength(1);
    expect(exPolygonArea(out[0])).toBeCloseTo(200 * 200 - 40 * 40, 3);
  });

  it('the plain-polygon wrappers are regions without holes: winding never matters and overlap counts once', () => {
    const a = square(0, 0, 100), b = square(50, 0, 100).reverse();
    expect(totalArea(union([a, b]))).toBeCloseTo(250 * 200, 3);
    expect(totalArea(intersect([a], [b]))).toBeCloseTo(150 * 200, 3);
    expect(totalArea(difference([a], [b]))).toBeCloseTo(50 * 200, 3);
    expect(union([])).toEqual([]);
  });

  it('a bow tie is filled by its two lobes (shoelace would cancel them to ~0)', () => {
    const bow = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
    expect(totalArea(union([bow]))).toBeGreaterThan(4000);
  });
});

describe('regions: point and boundary queries', () => {
  it('pointInEx honours holes, and a tolerance lets boundary points count', () => {
    const exs = [ring(0, 0, 100, 50)];
    expect(pointInEx(exs, { x: 75, y: 0 })).toBe(0);
    expect(pointInEx(exs, { x: 0, y: 0 })).toBe(-1); // in the hole
    expect(pointInEx(exs, { x: 150, y: 0 })).toBe(-1);
    expect(pointInEx(exs, { x: 100.4, y: 0 }, 1)).toBe(0);
    expect(pointInEx(exs, { x: 101.5, y: 0 }, 1)).toBe(-1);
  });

  it('nearestOnEx returns the closest boundary point (outer ring or hole)', () => {
    const n = nearestOnEx([ring(0, 0, 100, 50)], { x: 0, y: 0 });
    expect(n.distance).toBeCloseTo(50, 6);
    expect(Math.abs(n.x) === 50 || Math.abs(n.y) === 50).toBe(true);
    expect(nearestOnEx([], { x: 0, y: 0 })).toBeNull();
  });

  it('distanceToExBoundary is the shortest distance to any ring edge', () => {
    expect(distanceToExBoundary(ring(0, 0, 100, 50), { x: 0, y: 0 })).toBeCloseTo(50, 9);
    expect(distanceToExBoundary(ring(0, 0, 100, 50), { x: 80, y: 0 })).toBeCloseTo(20, 9);
  });

  it('closestPointOnSegment agrees with the core distancePointToSegment and clamps to the ends', () => {
    const a = { x: 0, y: 0 }, b = { x: 10, y: 0 };
    expect(closestPointOnSegment({ x: 5, y: 3 }, a, b)).toEqual({ x: 5, y: 0, distance: 3 });
    expect(closestPointOnSegment({ x: -4, y: 3 }, a, b)).toMatchObject({ x: 0, y: 0, distance: 5 });
    expect(closestPointOnSegment({ x: 14, y: 3 }, a, b)).toMatchObject({ x: 10, y: 0, distance: 5 });
    expect(closestPointOnSegment({ x: 3, y: 4 }, a, a)).toMatchObject({ x: 0, y: 0, distance: 5 }); // degenerate segment
    for (const p of [{ x: 1.7, y: -2.2 }, { x: 33, y: 8 }, { x: -3, y: 0.5 }]) expect(closestPointOnSegment(p, a, b).distance).toBe(distancePointToSegment(p, a, b));
  });

  it('interiorPoint of a concave L shape lies inside it', () => {
    const L = { points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 300 }, { x: 0, y: 300 }], holes: [] };
    const p = interiorPoint([L]);
    expect(pointInEx([L], p)).toBe(0);
    // a C shape whose centroid is outside
    const C = { points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 50 }, { x: 50, y: 50 }, { x: 50, y: 250 }, { x: 300, y: 250 }, { x: 300, y: 300 }, { x: 0, y: 300 }], holes: [] };
    expect(pointInEx([C], interiorPoint([C]))).toBe(0);
    expect(interiorPoint([])).toBeNull();
  });

  it('exFromMultiPolygon drops the closing position and keeps holes', () => {
    const outer = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const hole = [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]];
    const [ex] = exFromMultiPolygon([[outer, hole]]);
    expect(ex.points).toHaveLength(4);
    expect(ex.holes[0]).toHaveLength(4);
  });

  it('localEx keeps only the polygons and holes that meet the box', () => {
    const far = { points: square(1000, 0, 10), holes: [] };
    const near = ring(0, 0, 100, 50);
    const farHole = { points: square(0, 0, 100), holes: [square(90, 90, 5)] };
    const index = indexEx([far, near, farHole]);
    const local = localEx(index, { minX: -10, minY: -10, maxX: 10, maxY: 10 });
    expect(local).toHaveLength(2);
    expect(local[0]).toBe(near); // untouched polygons are passed through as they are
    expect(local[1].holes).toEqual([]); // the hole at (90,90) does not meet the box
  });

  it('bounds, region wrappers and rings', () => {
    expect(boundsOfRegions([toRegion(square(0, 0, 10)), toRegion(square(100, 0, 5))])).toEqual({ minX: -10, minY: -10, maxX: 105, maxY: 10 });
    expect(boundsOfRegions([])).toBeNull();
    expect(ringsOf([ring(0, 0, 10, 5)])).toHaveLength(2);
    expect(toRegions([square(0, 0, 1)])).toEqual([{ points: square(0, 0, 1), holes: [] }]);
    expect(pathLength(square(0, 0, 5), true)).toBe(40);
  });
});
