// ShapeSpec types `circle` and `contour`: drawn circles, ovals, pies, D shapes, curved bands and chained outlines. The cases are those of the --selftest of
// the (since deleted) Python stand-in apply_visual_layer.py, in WORLD units; the item-by-item comparison with its output is in
// circleReproduce.test.js.

import { describe, it, expect } from 'vitest';
import { shapeContract, polygonOp, run, polys, expectCleanRings, RECT } from './shapeHelpers.js';
import { staticCheck, makeCtx, emptyModel, engine, failure } from '../helpers.js';
import { resolveShape } from '../../../lib/ops/shapeSpec.js';
import { allShapeTypeNames } from '../../../lib/ops/shapeRegistry.js';
import { arcPoints } from '../../../lib/ops/shapes/circle.js';
import { signedArea } from '../../../lib/bridge/editorBridge.js';
import { totalArea } from '../../../lib/geom/poly.js';
import { SHAPE_CODES } from '../../../lib/ops/codes.shapes.js';

const resolve = (spec) => resolveShape(makeCtx(emptyModel(), { territory: RECT }), spec, 'shape');
const ring = (spec) => {
  const region = resolve(spec);
  expect(region).toHaveLength(1);
  expect(region[0].holes).toEqual([]);
  return region[0].points;
};
const rad = (deg) => (deg * Math.PI) / 180;
const near = (p, x, y, eps = 1e-9) => expect([Math.abs(p.x - x) < eps, Math.abs(p.y - y) < eps], `(${p.x}, ${p.y}) vs (${x}, ${y})`).toEqual([true, true]);
const errorsOf = (shape) => staticCheck([polygonOp(shape)]).errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
const clockwise = (pts) => signedArea(pts) > 0;

shapeContract('circle', { make: (extra) => ({ type: 'circle', cx: 100, cy: -50, r: 600, r2: 400, rot: 20, from: 30, to: 300, mode: 'chord', ...extra }), seedable: false });
shapeContract('contour', {
  make: () => ({ type: 'contour', path: [
    { arc: { c: [-300, -200], r: 80, from: 180, to: 270 } }, { arc: { c: [300, -200], r: 80, from: 270, to: 360 } },
    { arc: { c: [300, 200], r: 80, from: 0, to: 90 } }, { arc: { c: [-300, 200], r: 80, from: 90, to: 180 } }] }),
  seedable: false,
});

describe('circle', () => {
  it('is a registered shape type', () => {
    expect(allShapeTypeNames()).toEqual(expect.arrayContaining(['circle', 'contour']));
  });

  it('arc points of a unit circle quarter match the analytic values (0 = east, 90 = south, y down)', () => {
    const pts = arcPoints({ c: { x: 0, y: 0 }, r: 1, r2: 1, rot: 0, from: 0, to: 90, step: 10 });
    expect(pts).toHaveLength(10);
    pts.forEach((p, i) => near(p, Math.cos(rad(10 * i)), Math.sin(rad(10 * i))));
    near(pts[0], 1, 0);
    near(pts[9], 0, 1);
  });

  it('modes: pie closes through the centre, chord adds nothing, band is the outer arc plus the reversed inner arc', () => {
    const a = { cx: 10, cy: 20, r: 4, from: 0, to: 180, step: 30 };
    const pie = ring({ type: 'circle', ...a, mode: 'pie' });
    const chord = ring({ type: 'circle', ...a, mode: 'chord' });
    const band = ring({ type: 'circle', ...a, mode: 'band', inner: 3 });
    expect([chord.length, pie.length, band.length]).toEqual([7, 8, 14]);
    near(pie[7], 10, 20);
    near(chord[0], 14, 20);
    near(chord[6], 6, 20);
    near(band[7], 7, 20);
    near(band[13], 13, 20);
    expect(ring({ type: 'circle', ...a })).toEqual(pie); // pie is the default mode
  });

  it('a pie of a quarter is a quarter of the disc (area), an oval band shrinks both radii by r - inner', () => {
    const quarter = resolve({ type: 'circle', cx: 0, cy: 0, r: 1000, from: 0, to: 90, step: 1 });
    expect(totalArea(quarter) / ((Math.PI * 1000 * 1000) / 4)).toBeGreaterThan(0.999);
    const band = ring({ type: 'circle', cx: 0, cy: 0, r: 100, r2: 60, inner: 90, from: 0, to: 180, step: 90, mode: 'band' });
    // outer 0, 90, 180 degrees: (100,0) (0,60) (-100,0); inner radii (90, 50): (-90,0) (0,50) (90,0)
    expect(band).toHaveLength(6);
    near(band[3], -90, 0);
    near(band[4], 0, 50);
    near(band[5], 90, 0);
  });

  it('an oval turned by rot: the x radius becomes the y extent at rot 90', () => {
    const pts = arcPoints({ c: { x: 0, y: 0 }, r: 4, r2: 2, rot: 90, from: 0, to: 90, step: 90 });
    near(pts[0], 0, 4);
    near(pts[1], -2, 0);
  });

  it('a signed sweep: 270 -> 90 goes north, west, south; 270 -> 450 goes north, east, south; the ring is made clockwise either way', () => {
    const ccw = arcPoints({ c: { x: 0, y: 0 }, r: 1, r2: 1, rot: 0, from: 270, to: 90, step: 90 });
    near(ccw[0], 0, -1);
    near(ccw[1], -1, 0);
    near(ccw[2], 0, 1);
    const west = ring({ type: 'circle', cx: 0, cy: 0, r: 100, from: 270, to: 90, step: 90, mode: 'chord' });
    expect(clockwise(west)).toBe(true);
    expect(Math.min(...west.map((p) => p.x))).toBeCloseTo(-100);
    const east = ring({ type: 'circle', cx: 0, cy: 0, r: 100, from: 270, to: 450, step: 90, mode: 'chord' });
    expect(clockwise(east)).toBe(true);
    expect(Math.max(...east.map((p) => p.x))).toBeCloseTo(100);
  });

  it('a full sweep is the plain disc / oval without a repeated first point; from and to default to a full circle', () => {
    const full = ring({ type: 'circle', cx: 0, cy: 0, r: 1, from: 0, to: 360, step: 90 });
    expect(full).toHaveLength(4);
    expect(ring({ type: 'circle', cx: 0, cy: 0, r: 50, step: 90, mode: 'chord' })).toHaveLength(4);
    expect(ring({ type: 'circle', cx: 0, cy: 0, r: 50, from: 90, to: -270, step: 90 })).toHaveLength(4); // -360 is a full turn the other way
    expect(ring({ type: 'circle', cx: 0, cy: 0, r: 50 })).toHaveLength(40); // default step 9
    expect(ring({ type: 'circle', cx: 0, cy: 0, r: 50, r2: 30, rot: 45 })).toHaveLength(40);
  });

  it('every mode is wound clockwise on screen', () => {
    const a = { cx: 0, cy: 0, r: 100, from: 30, to: 200 };
    for (const shape of [{ ...a, mode: 'pie' }, { ...a, mode: 'chord' }, { ...a, mode: 'band', inner: 70 }, { cx: 0, cy: 0, r: 100 }, { ...a, from: 200, to: 30, mode: 'pie' }, { ...a, from: 200, to: 30, mode: 'band', inner: 70 }]) {
      expect(clockwise(ring({ type: 'circle', ...shape })), JSON.stringify(shape)).toBe(true);
    }
  });

  it('takes @refs as its centre and works wherever a ShapeSpec goes', () => {
    const out = run([
      { op: 'spawn.set', as: 'spawn', at: [200, 300] },
      polygonOp({ type: 'circle', at: '@spawn', r: 150 }),
      { op: 'colorZone.add', as: 'cut', color: '#778899', shape: { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 200, cy: 300, w: 600, h: 600 }], b: [{ type: 'circle', at: '@spawn', r: 150, from: 270, to: 450, mode: 'chord' }] } },
    ]);
    expect(polys(out.model)).toHaveLength(1);
    expect(polys(out.model)[0].points.every((p) => Math.hypot(p.x - 200, p.y - 300) < 151)).toBe(true);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
    expectCleanRings(out.model);
  });

  it('stores whole numbers, no neighbouring duplicates, at most 250 vertices', () => {
    const out = run([polygonOp({ type: 'circle', cx: 0, cy: 0, r: 24, step: 1 })]);
    const pts = polys(out.model)[0].points;
    expect(pts.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
    expect(pts.every((p, i) => p.x !== pts[(i + 1) % pts.length].x || p.y !== pts[(i + 1) % pts.length].y)).toBe(true);
    expect(pts.length).toBeLessThanOrEqual(250);
    expect(pts.length).toBeLessThan(360); // rounding merged the neighbours that fell on the same whole point
  });

  it('refuses a ring over 240 vertices with OPS-165 and the step that fits', () => {
    const err = failure([polygonOp({ type: 'circle', cx: 0, cy: 0, r: 300, step: 1 })]);
    expect(err.code).toBe(SHAPE_CODES.E_RING_VERTICES);
    expect(err.message).toMatch(/360 vertices.*budget is 240/);
    expect(err.hint).toMatch(/"step" to 1\.5 degrees/);
    expect(run([polygonOp({ type: 'circle', cx: 0, cy: 0, r: 300, step: 1.5 })]).model.obstaclePolygons[0].points).toHaveLength(240);
    // a tiny step still gets the smallest step that fits
    expect(failure([polygonOp({ type: 'circle', cx: 0, cy: 0, r: 300, step: 0.1 })]).hint).toMatch(/"step" to 1\.5/);
  });

  it('refuses an outline that collapses when rounded with OPS-166', () => {
    const err = failure([polygonOp({ type: 'contour', path: [{ line: [0, 0] }, { line: [0.2, 0.2] }, { line: [0.4, 0.1] }] })]);
    expect(err.code).toBe(SHAPE_CODES.E_RING_COLLAPSED);
    expect(err.message).toMatch(/collapses to 1 vertex/);
    expect(failure([polygonOp({ type: 'circle', cx: 0, cy: 0, r: 1, from: 0, to: 1, mode: 'chord', step: 1 })]).code).toBe(SHAPE_CODES.E_RING_COLLAPSED);
  });

  it('static checks: every input error of the Python stand-in is refused with a path-qualified message', () => {
    const c = { type: 'circle', cx: 0, cy: 0, r: 10 };
    expect(errorsOf(c)).toBe('');
    expect(errorsOf({ ...c, from: 0 })).toMatch(/"from" and "to" together/);
    expect(errorsOf({ ...c, to: 90 })).toMatch(/"from" and "to" together/);
    expect(errorsOf({ ...c, from: 0, to: 90, mode: 'wedge' })).toMatch(/mode: expected one of "pie", "chord", "band"/);
    expect(errorsOf({ ...c, from: 0, to: 90, mode: 'band' })).toMatch(/inner: a band needs 0 < "inner" < "r"/);
    expect(errorsOf({ ...c, from: 0, to: 90, mode: 'band', inner: 10 })).toMatch(/a band needs 0 < "inner" < "r"/);
    expect(errorsOf({ ...c, from: 0, to: 90, mode: 'band', inner: 4 })).toBe('');
    expect(errorsOf({ ...c, from: 0, to: 90, bogus: 1 })).toMatch(/bogus: unknown property/);
    expect(errorsOf({ ...c, from: 0, to: 0 })).toMatch(/non-zero/);
    expect(errorsOf({ ...c, from: 0, to: 361 })).toMatch(/at most 360/);
    expect(errorsOf({ ...c, from: 400, to: 30 })).toMatch(/at most 360/);
    expect(errorsOf({ ...c, from: 400, to: 40 })).toBe(''); // -360: one full turn the other way
    expect(errorsOf({ ...c, from: 0, to: 360 })).toBe('');
    expect(errorsOf({ ...c, from: 360, to: 0 })).toBe('');
    expect(errorsOf({ ...c, r: -1, from: 0, to: 9 })).toMatch(/r: expected >= 1/);
    expect(errorsOf({ ...c, r2: 0 })).toMatch(/r2: expected >= 1/);
    expect(errorsOf({ type: 'circle', cx: 0, cy: 0 })).toMatch(/r: required/);
    expect(errorsOf({ ...c, step: 0 })).toMatch(/step: expected >= 0.1/);
    expect(errorsOf({ ...c, step: 91 })).toMatch(/step: expected <= 90/);
    expect(errorsOf({ ...c, inner: 5 })).toMatch(/inner: "inner" is only for mode "band"/);
    expect(errorsOf({ ...c, mode: 'band', inner: 5 })).toMatch(/band needs a sweep below 360/);
    expect(errorsOf({ ...c, from: 0, to: 360, mode: 'band', inner: 5 })).toMatch(/band needs a sweep below 360/);
    expect(errorsOf({ ...c, r2: 4, from: 0, to: 90, mode: 'band', inner: 5 })).toMatch(/inner edge of an oval band/);
    expect(errorsOf({ type: 'circle', r: 10 })).toMatch(/centre is missing/);
  });
});

describe('contour', () => {
  const rounded = [
    { arc: { c: [342, 162], r: 3, from: 180, to: 270 } }, { arc: { c: [348, 162], r: 3, from: 270, to: 360 } },
    { arc: { c: [348, 170], r: 3, from: 0, to: 90 } }, { arc: { c: [342, 170], r: 3, from: 90, to: 180 } },
  ];

  it('a rounded rectangle is four quarter arcs, joined by straight edges and closed to the first point', () => {
    const pts = ring({ type: 'contour', path: rounded });
    expect(pts).toHaveLength(4 * 11);
    near(pts[0], 339, 162);
    near(pts[10], 342, 159);
    near(pts[11], 348, 159);
    expect(clockwise(pts)).toBe(true);
    // a 12 x 14 box minus the four corner pieces (4 - pi) r^2 each: 160.27 (the polygon is a hair smaller)
    const a = totalArea([{ points: pts, holes: [] }]);
    expect(a).toBeGreaterThan(159.9);
    expect(a).toBeLessThan(160.28);
  });

  it('an arc then a line: the winding is normalised to clockwise whichever way the outline is drawn', () => {
    const ccw = ring({ type: 'contour', path: [{ arc: { c: [0, 0], r: 50, from: 270, to: 90 } }, { line: [0, -50] }] });
    expect(clockwise(ccw)).toBe(true);
    const cw = ring({ type: 'contour', path: [{ arc: { c: [0, 0], r: 50, from: 270, to: 450 } }, { line: [0, -50] }] });
    expect(clockwise(cw)).toBe(true);
    expect(Math.min(...ccw.map((p) => p.x))).toBeCloseTo(-50);
    expect(Math.max(...cw.map((p) => p.x))).toBeCloseTo(50);
  });

  it('a pointed (ogive) end: two arcs of radius 16 on different centres meet at the apex (40, 5.17)', () => {
    const og = ring({ type: 'contour', path: [{ line: [30, 40] }, { arc: { c: [46, 20], r: 16, from: 180, to: 248.02 } }, { arc: { c: [34, 20], r: 16, from: 291.98, to: 360 } }, { line: [50, 40] }] });
    const apex = og.reduce((best, p) => (p.y < best.y ? p : best));
    near(og[1], 30, 20, 1e-6);
    expect(Math.abs(apex.x - 40)).toBeLessThan(0.05);
    expect(Math.abs(apex.y - 5.163)).toBeLessThan(0.01);
    near(og[og.length - 1], 50, 40);
  });

  it('takes @refs for its corners and arc centres', () => {
    const out = run([
      { op: 'spawn.set', as: 'spawn', at: [100, 100] },
      polygonOp({ type: 'contour', path: [{ line: '@spawn' }, { line: [300, 100] }, { arc: { at: '@spawn', r: 100, from: 0, to: 90 } }] }),
    ]);
    expect(polys(out.model)).toHaveLength(1);
    expectCleanRings(out.model, { minArea: 100 });
  });

  it('static checks: an element is a line or an arc, an arc has a centre, no mode / inner in a path', () => {
    const bad = (path) => errorsOf({ type: 'contour', path });
    expect(bad(rounded)).toBe('');
    expect(bad([{ circle: 1 }])).toMatch(/path\[0\]\.circle: unknown property/);
    expect(bad([{}])).toMatch(/path\[0\]: an element is/);
    expect(bad([{ line: [0, 0], arc: { c: [0, 0], r: 5, from: 0, to: 9 } }])).toMatch(/both/);
    expect(bad([{ arc: { r: 5, from: 0, to: 9 } }])).toMatch(/exactly one of "c", "at"/);
    expect(bad([{ arc: { c: [0, 0], at: [1, 1], r: 5, from: 0, to: 9 } }])).toMatch(/exactly one of "c", "at"/);
    expect(bad([{ arc: { c: [0, 0], r: 5, from: 0, to: 9, mode: 'chord' } }])).toMatch(/arc\.mode: unknown property/);
    expect(bad([{ arc: { c: [0, 0], r: 5, from: 0, to: 9, inner: 2 } }])).toMatch(/arc\.inner: unknown property/);
    expect(bad([{ arc: { c: [0, 0], r: 5, from: 0 } }])).toMatch(/arc\.to: required/);
    expect(bad([{ arc: { c: [0, 0], r: 5, from: 0, to: 0 } }])).toMatch(/non-zero/);
    expect(bad([{ arc: { c: [0, 0], r: 5, from: 0, to: 400 } }])).toMatch(/at most 360/);
    expect(bad([{ arc: { c: [0, 0], r: -5, from: 0, to: 9 } }])).toMatch(/arc\.r: expected >= 1/);
    expect(bad([{ line: [0] }])).toMatch(/line/);
    expect(bad([])).toMatch(/at least 1 item/);
    expect(errorsOf({ type: 'contour' })).toMatch(/path: required/);
    expect(errorsOf({ type: 'contour', path: [{ line: [0, 0] }], cx: 1 })).toMatch(/cx: unknown property/);
  });

  it('refuses a contour over 240 vertices with the step that fits in the hint', () => {
    const path = [{ arc: { c: [0, 0], r: 400, from: 0, to: 270, step: 1 } }, { line: [0, 0] }];
    const err = failure([polygonOp({ type: 'contour', path })]);
    expect(err.code).toBe(SHAPE_CODES.E_RING_VERTICES);
    expect(err.message).toMatch(/271 vertices|272 vertices/);
    expect(err.hint).toMatch(/"step" to 1\.5 degrees/);
    expect(engine([polygonOp({ type: 'contour', path: [{ arc: { c: [0, 0], r: 400, from: 0, to: 270, step: 1.5 } }, { line: [0, 0] }] })]).ok).toBe(true);
  });
});
