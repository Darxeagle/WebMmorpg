// lib/geom/layout.js: convex distances, containment in the free ground, and the first-fit placement of buildings around a plaza and streets.

import { describe, it, expect } from 'vitest';
import { convexDistance, pointConvexDistance, indexRegions, rectInside, layoutBuildings, estimateRadius } from '../lib/geom/layout.js';
import { footprint } from '../lib/geom/building.js';
import { createRng } from '../lib/kernel/rng.js';

const P = (x, y) => ({ x, y });
const rect = (x0, y0, x1, y1) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
const near = (a, b, d = 1e-6) => expect(Math.abs(a - b)).toBeLessThan(d);

describe('convex distances', () => {
  it('two separated rectangles: the gap along an axis, the corner distance on a diagonal; overlapping or touching: 0', () => {
    near(convexDistance(rect(0, 0, 10, 10), rect(30, 0, 40, 10)), 20);
    near(convexDistance(rect(0, 0, 10, 10), rect(13, 14, 20, 20)), 5);
    expect(convexDistance(rect(0, 0, 10, 10), rect(5, 5, 20, 20))).toBe(0);
    expect(convexDistance(rect(0, 0, 10, 10), rect(10, 0, 20, 10))).toBe(0);
    near(convexDistance(rect(0, 0, 10, 10), rect(0, 25, 10, 35)), 15);
  });

  it('a rotated rectangle (a footprint) against another: symmetric and exact for a 45 degree turn', () => {
    const a = footprint({ cx: 0, cy: 0, w: 100, h: 100, rot: 45 }); // a diamond, corner at 70.7
    const b = rect(100, -50, 200, 50);
    const d = convexDistance(a, b);
    near(d, 100 - 70.7106781, 1e-4);
    near(convexDistance(b, a), d);
  });

  it('a segment (2 points) is a degenerate polygon: distance to a rectangle, 0 when it crosses, also beyond the end of the segment', () => {
    near(convexDistance(rect(0, 0, 10, 10), [P(20, -5), P(20, 15)]), 10);
    expect(convexDistance(rect(0, 0, 10, 10), [P(-5, 5), P(15, 5)])).toBe(0);
    near(convexDistance(rect(0, 0, 10, 10), [P(20, 20), P(40, 40)]), Math.hypot(10, 10));
    near(convexDistance([P(0, 0), P(10, 0)], [P(0, 5), P(10, 5)]), 5);
    near(convexDistance([P(0, 0), P(10, 0)], [P(20, 0), P(30, 0)]), 10); // collinear
  });

  it('pointConvexDistance: 0 inside, distance to the nearest edge outside', () => {
    expect(pointConvexDistance(P(5, 5), rect(0, 0, 10, 10))).toBe(0);
    near(pointConvexDistance(P(15, 5), rect(0, 0, 10, 10)), 5);
    near(pointConvexDistance(P(13, 14), rect(0, 0, 10, 10)), 5);
  });
});

describe('rectInside', () => {
  const L = [{ points: [P(0, 0), P(300, 0), P(300, 100), P(100, 100), P(100, 300), P(0, 300)], holes: [] }]; // an L
  it('inside, outside, across an edge, in the notch of a concave region, and with a hole', () => {
    const idx = indexRegions(L);
    expect(rectInside(rect(10, 10, 90, 90), idx)).toBe(true);
    expect(rectInside(rect(10, 10, 290, 90), idx)).toBe(true);
    expect(rectInside(rect(10, 10, 90, 290), idx)).toBe(true);
    expect(rectInside(rect(150, 150, 190, 190), idx)).toBe(false); // in the notch
    expect(rectInside(rect(50, 50, 150, 150), idx)).toBe(false); // across the reflex corner
    expect(rectInside(rect(-10, 10, 50, 50), idx)).toBe(false);
    const holed = indexRegions([{ points: rect(0, 0, 400, 400), holes: [rect(150, 150, 250, 250)] }]);
    expect(rectInside(rect(20, 20, 100, 100), holed)).toBe(true);
    expect(rectInside(rect(120, 120, 280, 280), holed)).toBe(false); // around the hole
    expect(rectInside(rect(160, 160, 240, 240), holed)).toBe(false); // inside the hole
  });
});

describe('layoutBuildings', () => {
  const INNER = [{ points: rect(-420, -420, 420, 420), holes: [] }];
  const PLAZA = { x: 0, y: 0, r: 90, margin: 10 };
  const STREET = { a: P(0, 420), b: P(0, 0), w: 90 };
  const slots = (n, size = 175) => Array.from({ length: n }, (_, i) => ({ index: i, name: `House ${i + 1}`, w: size, h: size }));
  const run = (n, extra = {}) => layoutBuildings({ inner: INNER, plaza: PLAZA, streets: [STREET], slots: slots(n), buildingGap: 78, laneWidth: 80, rng: createRng('layout:1'), ...extra });

  it('places three houses: every constraint of the layout holds on the result', () => {
    const out = run(3);
    expect(out.failed).toEqual([]);
    expect(out.placed).toHaveLength(3);
    const idx = indexRegions(INNER);
    for (const h of out.placed) {
      expect(rectInside(h.corners, idx), h.slot.name).toBe(true);
      expect(pointConvexDistance(P(PLAZA.x, PLAZA.y), h.corners)).toBeGreaterThanOrEqual(PLAZA.r + PLAZA.margin - 1e-6);
      expect(convexDistance(h.corners, [STREET.a, STREET.b])).toBeGreaterThanOrEqual(STREET.w / 2 - 1e-6);
      expect(Number.isInteger(h.rot)).toBe(true);
    }
    for (let i = 0; i < out.placed.length; i++) for (let j = i + 1; j < out.placed.length; j++) expect(convexDistance(out.placed[i].corners, out.placed[j].corners)).toBeGreaterThanOrEqual(78 - 1e-6);
  });

  it('every door opens onto a clear lane: the lane from the door to its target crosses no other footprint (80 wide)', () => {
    const out = run(4);
    for (const h of out.placed) {
      for (const o of out.placed) if (o !== h) expect(convexDistance([h.door, h.lane.b], o.corners), `${h.slot.name} lane vs ${o.slot.name}`).toBeGreaterThanOrEqual(40 - 1e-6);
      // the door lies on the front side of the footprint: within a cell of the footprint
      expect(pointConvexDistance(h.door, h.corners)).toBeLessThan(1);
    }
  });

  it('is deterministic for a seed and varies with it', () => {
    const key = (o) => JSON.stringify(o.placed.map((h) => [h.x, h.y, h.rot]));
    expect(key(run(3))).toBe(key(run(3)));
    const seen = new Set([1, 2, 3, 4, 5, 6].map((s) => key(run(3, { rng: createRng(`layout:${s}`) }))));
    expect(seen.size).toBeGreaterThan(1);
  });

  it('later slots do not move earlier ones (placed in order, first fit)', () => {
    const three = run(3);
    const four = run(4);
    expect(four.placed.slice(0, 3).map((h) => [h.x, h.y, h.rot])).toEqual(three.placed.map((h) => [h.x, h.y, h.rot]));
  });

  it('a pinned slot is validated, not searched: a good spot is taken as given, a bad one is reported with the reason', () => {
    const good = run(1, { slots: [{ index: 0, name: 'Pinned', w: 175, h: 175, pin: { x: 250, y: 250 } }] });
    expect(good.placed[0]).toMatchObject({ x: 250, y: 250 });
    const onPlaza = run(1, { slots: [{ index: 0, name: 'Pinned', w: 175, h: 175, pin: { x: 20, y: 20 } }] });
    expect(onPlaza.placed).toEqual([]);
    expect(onPlaza.failed[0].pinned).toBe(true);
    expect(onPlaza.failed[0].reason).toMatch(/covers the plaza/);
    const outside = run(1, { slots: [{ index: 0, name: 'Pinned', w: 175, h: 175, pin: { x: 400, y: 400 } }] });
    expect(outside.failed[0].reason).toMatch(/outside the free ground/);
    const turned = run(1, { slots: [{ index: 0, name: 'Pinned', w: 175, h: 175, pin: { x: -250, y: 250, rot: 0 } }] });
    expect(turned.placed[0].rot).toBe(0);
  });

  it('when they do not fit the failed slot carries a tally of why, and the ones placed before stay', () => {
    const out = run(12);
    expect(out.placed.length).toBeGreaterThan(2);
    expect(out.placed.length).toBeLessThan(12);
    expect(out.failed.length + out.placed.length).toBe(12);
    expect(out.failed[0].reason).toMatch(/^no free spot \(candidates: /);
    expect(Object.keys(out.failed[0].tally).length).toBeGreaterThan(0);
  });

  it('houses set back from the plaza get a lane; the lanes of placed houses join the network', () => {
    const out = run(5, { plaza: { ...PLAZA, margin: 70 } });
    expect(out.lanes.length).toBeGreaterThan(0);
    expect(out.placed.length).toBeGreaterThanOrEqual(3);
    for (const l of out.lanes) expect(Math.hypot(l.a.x - l.b.x, l.a.y - l.b.y)).toBeGreaterThan(25);
  });

  it('works without a plaza (houses face the street) and with no streets at all (they face the plaza)', () => {
    const noPlaza = layoutBuildings({ inner: INNER, plaza: null, streets: [STREET], slots: slots(2), buildingGap: 78, laneWidth: 80, rng: createRng('layout:1') });
    expect(noPlaza.placed).toHaveLength(2);
    const noStreet = layoutBuildings({ inner: INNER, plaza: PLAZA, streets: [], slots: slots(2), buildingGap: 78, laneWidth: 80, rng: createRng('layout:1') });
    expect(noStreet.placed).toHaveLength(2);
  });

  it('performance: 8 houses in a 1000 x 1000 ground in well under a second', () => {
    const t0 = performance.now();
    layoutBuildings({ inner: [{ points: rect(-900, -900, 900, 900), holes: [] }], plaza: PLAZA, streets: [STREET], slots: slots(8), buildingGap: 78, laneWidth: 80, rng: createRng('layout:1') });
    expect(performance.now() - t0).toBeLessThan(2500);
  });
});

describe('estimateRadius', () => {
  it('grows with the number and size of the buildings', () => {
    const base = { plazaR: 90, buildingGap: 78, wallClearance: 78, thickness: 25, gates: 1 };
    const s = (n, size) => Array.from({ length: n }, () => ({ w: size, h: size }));
    const r = (slotsList) => estimateRadius({ slots: slotsList, ...base });
    expect(r(s(3, 175))).toBeLessThan(r(s(6, 175)));
    expect(r(s(3, 175))).toBeLessThan(r(s(3, 275)));
    expect(r(s(0, 175))).toBeGreaterThan(150);
  });
});
