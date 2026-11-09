// ShapeSpec type `edgeBand`: a band along the territory edge with windows, feather, flush clip and ragged bites.

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, findingIds, FORBIDDEN_FINDINGS, BLOB, RECT } from './shapeHelpers.js';
import { staticCheck, failure, makeCtx, emptyModel, engine } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { booleanRegions } from '../../../lib/geom/clip.js';
import { area, boundsOfAll } from '../../../lib/geom/poly.js';
import { pointInPolygon } from '../../../lib/bridge/editorBridge.js';
import { createRng } from '../../../lib/kernel/rng.js';
import { Territory } from '../../../lib/territory/Territory.js';

const DEG = Math.PI / 180;
const band = (extra = {}) => ({ type: 'edgeBand', depth: 110, window: { from: 215, to: 335, feather: 12 }, ...extra });
const resolve = (spec, territory = BLOB, seed = 1) => resolveShape(makeCtx(emptyModel(), { territory, seedKey: `${seed}:@x:0` }), spec, 'shape');
const centre = BLOB.center;
const angleFromCentre = (p) => (((Math.atan2(p.y - centre.y, p.x - centre.x) / DEG) % 360) + 360) % 360;
const edgeDist = (p) => BLOB.distanceToBoundary(p);

shapeContract('edgeBand', { make: (extra) => band(extra), territory: BLOB });

describe('edgeBand', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toContain('edgeBand');
  });

  it('static checks: depth is required, windows are checked, unknown properties are rejected', () => {
    const bad = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    expect(bad({ type: 'edgeBand' })).toMatch(/depth/);
    expect(bad({ type: 'edgeBand', depth: 3 })).toMatch(/depth/);
    expect(bad(band({ window: { from: 0 } }))).toMatch(/shape\.window: an angular window needs numeric "from" and "to"/);
    expect(bad(band({ window: { at: [0, 0] } }))).toMatch(/radius/);
    expect(bad(band({ window: [] }))).toMatch(/empty list of windows/);
    expect(bad(band({ window: [{ from: 0, to: 90 }, { size: 3 }] }))).toMatch(/window\[1\]/);
    expect(bad(band({ window: 'north' }))).toMatch(/window is an object/);
    expect(bad(band({ bleed: -1 }))).toMatch(/bleed/);
    expect(bad(band({ colour: 1 }))).toMatch(/colour/);
    expect(bad({ type: 'edgeBand', depth: 100 })).toBe('');
    expect(bad(band({ window: [{ from: 0, to: 90, around: [0, 0], feather: 20 }, { at: [100, 100], radius: 500 }] }))).toBe('');
  });

  it('is FLUSH: every point of the band is inside the territory, the outer side lies on its edge, and there is no OPS-101 overhang warning', () => {
    const out = run([polygonOp(band({ seed: 3 }))], { territory: BLOB });
    expectCleanRings(out.model);
    expect(out.diagnostics.map((d) => d.code)).not.toContain('OPS-101');
    for (const p of polys(out.model)) {
      for (const q of p.points) expect(pointInPolygon(q, BLOB.polygons[0]) || edgeDist(q) < 2.5).toBe(true);
    }
    const touching = polys(out.model).some((p) => p.points.some((q) => edgeDist(q) < 3));
    expect(touching).toBe(true);
  });

  it('reaches about `depth` into the map (bites make it vary), never much more', () => {
    const out = run([polygonOp(band({ depth: 120, window: undefined, seed: 5 }))], { territory: BLOB });
    const dists = polys(out.model).flatMap((p) => p.points.map(edgeDist));
    const maxDepth = Math.max(...dists);
    expect(maxDepth).toBeGreaterThan(120 * 0.8);
    expect(maxDepth).toBeLessThan(120 * 1.6);
    const mean = dists.reduce((s, d) => s + d, 0) / dists.length;
    expect(mean).toBeGreaterThan(15);
  });

  it('with no window it dresses the WHOLE edge: pieces that join up around a closed ring, each under the vertex limit', () => {
    const out = run([polygonOp(band({ depth: 100, window: undefined, seed: 2 }))], { territory: BLOB });
    expect(polys(out.model).length).toBeGreaterThanOrEqual(5);
    for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(240);
    const united = booleanRegions('union', polys(out.model).map((p) => ({ points: p.points, holes: [] })));
    expect(united).toHaveLength(1);
    expect(united[0].holes).toHaveLength(1); // a ring: the inside of the map is open
    // every stretch of the edge is covered: check 60 points along the territory outline
    const ring = BLOB.polygons[0];
    let covered = 0;
    for (let k = 0; k < 60; k++) {
      const a = ring[Math.floor((k / 60) * ring.length)];
      const nearest = Math.min(...polys(out.model).map((p) => Math.min(...p.points.map((q) => Math.hypot(q.x - a.x, q.y - a.y)))));
      if (nearest < 40) covered++;
    }
    expect(covered).toBeGreaterThanOrEqual(58);
  });

  it('an angular window limits the band to that stretch (clockwise from -> to, seen from the middle of the territory), with a feather at both ends', () => {
    const out = run([polygonOp(band({ window: { from: 215, to: 335, feather: 12 }, seed: 1 }))], { territory: BLOB });
    const all = polys(out.model).flatMap((p) => p.points);
    expect(all.length).toBeGreaterThan(30);
    for (const p of all) {
      const a = angleFromCentre(p);
      expect(a, `${p.x},${p.y}`).toBeGreaterThan(215 - 4);
      expect(a, `${p.x},${p.y}`).toBeLessThan(335 + 4);
    }
    // the feather: the band is shallower near the ends of the window than in the middle
    const depthNear = (lo, hi) => Math.max(0, ...all.filter((p) => angleFromCentre(p) >= lo && angleFromCentre(p) <= hi).map(edgeDist));
    expect(depthNear(260, 290)).toBeGreaterThan(depthNear(215, 222) * 1.4);
    expect(depthNear(260, 290)).toBeGreaterThan(depthNear(328, 335) * 1.4);
    // a window wrapping over 360 works
    const wrap = run([polygonOp(band({ window: { from: 340, to: 20, feather: 6 }, seed: 1 }))], { territory: BLOB });
    for (const p of polys(wrap.model).flatMap((q) => q.points)) {
      const a = angleFromCentre(p);
      expect(a > 336 || a < 24).toBe(true);
    }
  });

  it('a near-a-point window dresses the part of the edge near that point, an array of windows is their union, `around` moves the viewpoint', () => {
    const edgePoint = BLOB.polygons[0].reduce((best, q) => (q.y > best.y ? q : best), BLOB.polygons[0][0]); // the southernmost vertex
    const out = run([polygonOp(band({ window: { at: [edgePoint.x, edgePoint.y], radius: 700, feather: 350 }, seed: 1 }))], { territory: BLOB });
    for (const q of polys(out.model).flatMap((p) => p.points)) expect(Math.hypot(q.x - edgePoint.x, q.y - edgePoint.y)).toBeLessThan(700 + 110);
    const two = run([polygonOp(band({ window: [{ from: 215, to: 275, feather: 8 }, { from: 35, to: 95, feather: 8 }], seed: 1 }))], { territory: BLOB });
    const angles = polys(two.model).flatMap((p) => p.points).map(angleFromCentre);
    expect(angles.some((a) => a > 215 && a < 275)).toBe(true);
    expect(angles.some((a) => a > 35 && a < 95)).toBe(true);
    expect(angles.every((a) => (a > 211 && a < 279) || (a > 31 && a < 99))).toBe(true);
    // seen from a point far to the east, the same angles select another stretch of the edge
    const moved = run([polygonOp(band({ window: { from: 215, to: 335, feather: 12, around: [1500, 0] }, seed: 1 }))], { territory: BLOB });
    expect(JSON.stringify(polys(moved.model).map((p) => p.points))).not.toBe(JSON.stringify(polys(out.model).map((p) => p.points)));
  });

  it('bleed lets the band overhang the territory (it is cut to the territory GROWN by bleed)', () => {
    const flush = run([polygonOp(band({ window: undefined, seed: 1 }))], { territory: BLOB });
    const out = engine([polygonOp(band({ window: { from: 0, to: 360 }, bleed: 60, seed: 1 }))], { territory: BLOB });
    expect(out.ok).toBe(true);
    const outside = polys(out.model).flatMap((p) => p.points).filter((q) => !pointInPolygon(q, BLOB.polygons[0]));
    expect(outside.length).toBeGreaterThan(10);
    for (const q of outside) expect(edgeDist(q)).toBeLessThanOrEqual(62);
    expect(polys(flush.model).flatMap((p) => p.points).filter((q) => !pointInPolygon(q, BLOB.polygons[0]) && edgeDist(q) > 2.5)).toHaveLength(0);
  });

  it('the edge of overlapping territory polygons is the edge of their union: no band runs through the open overlap', () => {
    const two = Territory.fromPolygons([
      [{ x: -1500, y: -800 }, { x: 300, y: -800 }, { x: 300, y: 800 }, { x: -1500, y: 800 }],
      [{ x: -300, y: -800 }, { x: 1500, y: -800 }, { x: 1500, y: 800 }, { x: -300, y: 800 }],
    ]);
    const out = run([polygonOp({ type: 'edgeBand', depth: 100, seed: 3 })], { territory: two });
    expect(polys(out.model).length).toBeGreaterThan(2);
    for (const q of polys(out.model).flatMap((p) => p.points)) {
      expect(Math.min(1500 - Math.abs(q.x), 800 - Math.abs(q.y)), `${q.x},${q.y}`).toBeLessThan(150); // within the band depth (waver 0.3: up to 1.3 x) of the union's edge
      expect(Math.abs(q.x) < 300 && Math.abs(q.y) < 650, `${q.x},${q.y} lies in the open overlap`).toBe(false);
    }
  });

  it('needs a territory (OPS-017) and a window that misses the edge is an error with advice', () => {
    const noTerritory = engine([polygonOp(band())], { territory: null });
    expect(noTerritory.ok).toBe(false);
    expect(noTerritory.diagnostics.find((d) => d.level === 'error').code).toBe('OPS-017');
    const miss = failure([polygonOp(band({ window: { at: [0, 0], radius: 100, feather: 50 } }))], { territory: BLOB });
    expect(miss.code).toBe('OPS-008');
    expect(miss.message).toMatch(/window misses the territory edge/);
    expect(miss.hint).toMatch(/degrees clockwise on screen/);
  });

  it('works on a rectangular territory too, and the bites are the waver: no bites (waver 0, rough 0) gives a straight inner edge', () => {
    const rect = run([polygonOp({ type: 'edgeBand', depth: 100, window: { from: 200, to: 340, feather: 10 }, waver: 0, rough: 0 })], { territory: RECT });
    const depths = polys(rect.model).flatMap((p) => p.points).map((q) => Math.min(2000 - Math.abs(q.x), 2000 - Math.abs(q.y)));
    expect(Math.max(...depths)).toBeLessThanOrEqual(101);
    expect(Math.max(...depths)).toBeGreaterThan(90);
    const bitten = run([polygonOp({ type: 'edgeBand', depth: 100, window: { from: 200, to: 340, feather: 10 }, waver: 0.6, seed: 2 })], { territory: RECT });
    const d2 = polys(bitten.model).flatMap((p) => p.points).map((q) => Math.min(2000 - Math.abs(q.x), 2000 - Math.abs(q.y)));
    expect(Math.max(...d2) - Math.min(...d2.filter((d) => d > 8))).toBeGreaterThan(40);
  });

  it('PROPERTY: 40 random bands (depth 60-200, windows 60-300 degrees, feather 10-30) make clean pieces: no dust, no sliver, no op error', () => {
    const rng = createRng('edge-band-property');
    for (let i = 0; i < 40; i++) {
      const from = rng.int(0, 359);
      const spec = { type: 'edgeBand', depth: rng.int(60, 200), window: { from, to: (from + rng.int(60, 300)) % 360, feather: rng.int(10, 30) }, seed: i + 1 };
      const out = run([polygonOp(spec)], { territory: BLOB });
      expectCleanRings(out.model);
      for (const p of polys(out.model)) expect(p.points.length).toBeLessThanOrEqual(240);
    }
  });

  it('a validation of random bands finds no gap / passage / geometry finding (sealed gaps, narrow passages, self intersections, zero areas)', () => {
    const rng = createRng('edge-band-validate');
    for (let i = 0; i < 8; i++) {
      const from = rng.int(0, 359);
      const out = run([polygonOp({ type: 'edgeBand', depth: rng.int(80, 160), window: { from, to: (from + rng.int(90, 240)) % 360, feather: rng.int(10, 25) }, seed: 50 + i })], { territory: BLOB });
      expect(findingIds(out.model, BLOB).filter(FORBIDDEN_FINDINGS), `band ${i}`).toEqual([]);
    }
  });

  it('the area of a band follows its depth and window', () => {
    const whole = run([polygonOp({ type: 'edgeBand', depth: 100, seed: 1 })], { territory: BLOB });
    const half = run([polygonOp({ type: 'edgeBand', depth: 100, window: { from: 0, to: 180, feather: 10 }, seed: 1 })], { territory: BLOB });
    const total = (m) => polys(m).reduce((s, p) => s + area(p.points), 0);
    expect(total(half.model)).toBeLessThan(total(whole.model) * 0.75);
    expect(total(half.model)).toBeGreaterThan(total(whole.model) * 0.25);
    const b = boundsOfAll(polys(whole.model).map((p) => p.points));
    expect(b.maxX - b.minX).toBeGreaterThan(3800);
  });
});
