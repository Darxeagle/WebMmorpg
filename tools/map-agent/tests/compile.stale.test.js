// The one "saved baked obstacles are stale" predicate (preview PRV-101 and validation obst.baked_stale both ask it).

import { describe, it, expect } from 'vitest';
import { checkBakedStale, modelBakeStale, STALE_AREA_FRACTION } from '../lib/compile/stale.js';
import { bakeByColor } from '../lib/compile/bakeByColor.js';
import { emptyModel, seeded } from './preview/helpers.js';

describe('checkBakedStale', () => {
  const modelWithRects = () => seeded(emptyModel(), (m) => {
    m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 });
    m.addRect({ centerX: 500, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#2060ff' });
  });

  it('fresh when the saved baked set is exactly what the raw obstacles bake to (ids ignored)', () => {
    const model = modelWithRects();
    const fresh = bakeByColor(model);
    model.bakedObstacles = fresh.map((b, i) => ({ ...b, id: `other-${i}` }));
    const res = checkBakedStale(model, fresh);
    expect(res.stale).toBe(false);
    expect(res).toMatchObject({ differingArea: 0, colorsDiffer: false, diff: [] });
    expect(res.saved.polygons).toBe(2);
    expect(res.fresh.colors).toEqual({ '#2060ff': 1, '#5a463a': 1 });
  });

  it('fresh when only the vertex order / start vertex differs', () => {
    const model = modelWithRects();
    const fresh = bakeByColor(model);
    model.bakedObstacles = fresh.map((b) => ({ ...b, points: [...b.points.slice(1), b.points[0]] }));
    const res = checkBakedStale(model, fresh);
    expect(res.stale).toBe(false);
    expect(res.differingArea).toBe(0); // the same area, whatever the start vertex
  });

  it('colours are compared in their canonical spelling (#fff == #FFFFFF)', () => {
    const model = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, color: '#fff' }));
    const fresh = bakeByColor(model);
    model.bakedObstacles = fresh.map((b) => ({ ...b, color: '#FFFFFF' }));
    expect(checkBakedStale(model, fresh).stale).toBe(false);
  });

  it('stale when empty but obstacles exist, when obstacles are gone, when geometry moved or a colour changed', () => {
    const model = modelWithRects();
    const fresh = bakeByColor(model);
    model.bakedObstacles = [];
    expect(checkBakedStale(model, fresh)).toMatchObject({ stale: true, reason: 'none-saved', differingArea: 20000 });

    model.bakedObstacles = fresh;
    expect(checkBakedStale(model, [])).toMatchObject({ stale: true, reason: 'obstacles-removed', differingArea: 20000 });

    model.bakedObstacles = fresh.map((b) => ({ ...b, points: b.points.map((p) => ({ x: p.x + 40, y: p.y })) }));
    const moved = checkBakedStale(model, fresh);
    expect(moved).toMatchObject({ stale: true, reason: 'differs', colorsDiffer: false });
    expect(moved.differingArea).toBeCloseTo(2 * 2 * 40 * 100, 3); // each rect: 40 x 100 uncovered on one side, 40 x 100 covered wrongly on the other
    expect(moved.diff.length).toBeGreaterThan(0);

    model.bakedObstacles = fresh.map((b) => ({ ...b, color: '#ff0000' }));
    expect(checkBakedStale(model, fresh)).toMatchObject({ stale: true, reason: 'differs', colorsDiffer: true, differingArea: 0 });
  });

  it('a difference below ' + '0.1% of the fresh area is not stale, above it is (one threshold for preview and validation)', () => {
    const model = seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 2000, height: 100, rotationDeg: 0 })); // 200000 u^2
    const fresh = bakeByColor(model);
    expect(STALE_AREA_FRACTION).toBe(0.001);
    const grow = (dx) => fresh.map((b) => ({ ...b, points: b.points.map((p) => (p.x > 0 ? { x: p.x + dx, y: p.y } : p)) }));
    model.bakedObstacles = grow(1); // 100 u^2 = 0.05%
    expect(checkBakedStale(model, fresh)).toMatchObject({ stale: false, reason: null });
    model.bakedObstacles = grow(5); // 500 u^2 = 0.25%
    expect(checkBakedStale(model, fresh)).toMatchObject({ stale: true, reason: 'differs' });
  });

  it('nothing saved and nothing raw is fine', () => {
    expect(checkBakedStale(emptyModel(), [])).toMatchObject({ stale: false, reason: null });
  });

  it('reports polygon counts and areas of both sides', () => {
    const model = modelWithRects();
    const fresh = bakeByColor(model);
    model.bakedObstacles = [fresh[0]];
    const res = checkBakedStale(model, fresh);
    expect(res.stale).toBe(true);
    expect(res.saved.polygons).toBe(1);
    expect(res.fresh.polygons).toBe(2);
    expect(res.fresh.area).toBe(20000);
  });
});

describe('modelBakeStale (what apply reports as compileStale)', () => {
  const polygons = [[{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }]];
  const withRect = () => seeded(emptyModel(), (m) => m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 }));

  it('a map without obstacles is never stale; obstacles with nothing saved are; saved and matching is fresh; a change makes it stale again', () => {
    expect(modelBakeStale(emptyModel(), polygons)).toBe(false);
    const model = withRect();
    expect(modelBakeStale(model, polygons)).toBe(true); // nothing saved yet
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, polygons)).toBe(false);
    model.obstacleRects[0].centerX = 300;
    expect(modelBakeStale(model, polygons)).toBe(true);
    model.obstacleRects.length = 0;
    expect(modelBakeStale(model, polygons)).toBe(true); // obstacles removed after the bake
  });

  it('works without a territory (no cached bake can be matched) and agrees with the full predicate', () => {
    const model = withRect();
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, null)).toBe(false);
    expect(modelBakeStale(model, null)).toBe(checkBakedStale(model, bakeByColor(model)).stale);
  });
});

describe('a Hole is not baked (isVisualCut)', () => {
  const polygons = [[{ x: -1000, y: -1000 }, { x: 1000, y: -1000 }, { x: 1000, y: 1000 }, { x: -1000, y: 1000 }]];
  const hole = [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }];
  const withHole = () => seeded(emptyModel(), (m) => {
    m.addRect({ centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 });
    Object.assign(m.addPolygon(hole), { kind: 'Hole', color: '#968663', passable: true, shootThrough: true });
  });

  it('bakeByColor leaves the Hole out, so a bake made without it is fresh', () => {
    const model = withHole();
    expect(model.obstaclePolygons).toHaveLength(1);
    expect(bakeByColor(model)).toHaveLength(1); // only the rect
    model.bakedObstacles = bakeByColor(model);
    expect(modelBakeStale(model, polygons)).toBe(false);
  });

  it('a saved bake that still holds the Hole region is stale', () => {
    const model = withHole();
    const noHole = bakeByColor(model);
    model.obstaclePolygons[0].kind = 'Wall'; // as a wall it bakes
    model.bakedObstacles = bakeByColor(model);
    expect(model.bakedObstacles).toHaveLength(2);
    model.obstaclePolygons[0].kind = 'Hole';
    expect(modelBakeStale(model, polygons)).toBe(true);
    model.bakedObstacles = noHole;
    expect(modelBakeStale(model, polygons)).toBe(false);
  });
});
