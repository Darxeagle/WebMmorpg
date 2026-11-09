import fs from 'node:fs';
import { describe, it, expect } from 'vitest';
import { MapModel, collectObstaclePolygons, rectToPolygon, gridWallPolygons } from '../lib/bridge/editorBridge.js';
import { iterShapes, iterObstacles, iterBlockers, shapeBounds, boundsOfShapes, countShapes, obstacleColor, DEFAULT_OBSTACLE_COLOR } from '../lib/doc/shapes.js';
// (not bridged: no production module of the toolkit calls it, only this pin test compares against it)
import { collectMovementPolygons } from '../../map-editor/src/navmesh/obstacleUnion.js';
import { fixtureDecor } from './helpers/decorRegistry.js';
import { parseMapText } from '../lib/doc/serialize.js';
import { withSeededIds } from '../lib/doc/ids.js';

const REAL_MAP = new URL('../../../shared/maps/hearthfield/hearthfield.json', import.meta.url);

function fullModel() {
  const m = new MapModel();
  withSeededIds('shapes', () => {
    m.addColorZone([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], '#336655');
    m.addRoad([{ x: 0, y: 0 }, { x: 200, y: 0 }], 30, '#aa8855');
    m.addRect({ centerX: 50, centerY: 50, width: 40, height: 20, rotationDeg: 30, color: '#8A8A8A', name: 'Wall' });
    m.addPolygon([{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 0 }]); // counter-clockwise on purpose
    m.addPolygon([{ x: 0, y: 0 }, { x: 10, y: 10 }]); // degenerate: ignored by the core
    const g = m.addGrid({ centerX: 300, centerY: 300, width: 100, height: 100, color: '#774433' }, 50);
    g.walls = [true, false, true, true];
    m.addZone([{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], 'Camp', 'Camp', '#ff0000');
    m.addPoint({ x: 7, y: 8 }, 'Spawn', 'Spawn');
  });
  m.bakedObstacles.push({ id: 'b1', name: '', points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }], holes: [], color: '#5a463a' });
  return m;
}

describe('countShapes / boundsOfShapes', () => {
  it('counts every kind, colour zones and roads apart, and tolerates a bare model', () => {
    expect(countShapes(fullModel())).toEqual({ rects: 1, polygons: 2, grids: 1, zones: 1, points: 1, colorZones: 1, roads: 1, bakedObstacles: 1, groups: 0 });
    expect(countShapes({})).toEqual({ rects: 0, polygons: 0, grids: 0, zones: 0, points: 0, colorZones: 0, roads: 0, bakedObstacles: 0, groups: 0 });
  });

  it('boundsOfShapes is the union of the shape bounds (a point counts as itself); null for none', () => {
    const shapes = [...iterShapes(fullModel())].filter((s) => s.kind === 'point' || s.kind === 'zone');
    expect(boundsOfShapes(shapes)).toEqual({ minX: 0, minY: 0, maxX: 9, maxY: 9 });
    expect(boundsOfShapes([])).toBeNull();
  });
});

describe('iterShapes', () => {
  it('yields every kind in painter order (ground, obstacles, baked, zones, points)', () => {
    const shapes = [...iterShapes(fullModel())];
    expect(shapes.map((s) => s.kind)).toEqual(['colorZone', 'road', 'rect', 'polygon', 'polygon', 'grid', 'bakedObstacle', 'zone', 'point']);
    expect(shapes.map((s) => s.layer)).toEqual(['ground', 'ground', 'obstacle', 'obstacle', 'obstacle', 'obstacle', 'baked', 'zone', 'point']);
    const layerOrder = ['ground', 'obstacle', 'baked', 'zone', 'point']; // painter order of the layers (bottom first)
    const layerRank = shapes.map((s) => layerOrder.indexOf(s.layer));
    expect(layerRank).toEqual([...layerRank].sort((a, b) => a - b));
  });

  it('orderIndex is the index inside the source array', () => {
    const shapes = [...iterShapes(fullModel())];
    expect(shapes.filter((s) => s.layer === 'ground').map((s) => s.orderIndex)).toEqual([0, 1]);
    expect(shapes.filter((s) => s.kind === 'polygon').map((s) => s.orderIndex)).toEqual([0, 1]);
  });

  it('carries polygon / holes / wallPolygons / point / color / name and the live raw object', () => {
    const model = fullModel();
    const byKind = Object.fromEntries([...iterShapes(model)].map((s) => [s.kind, s]));
    expect(byKind.rect.polygon).toEqual(rectToPolygon(model.obstacleRects[0]));
    expect(byKind.rect.name).toBe('Wall');
    expect(byKind.rect.color).toBe('#8A8A8A'); // raw colour, not normalised
    expect(byKind.rect.raw).toBe(model.obstacleRects[0]);
    expect(byKind.grid.polygon).toEqual(rectToPolygon(model.grids[0]));
    expect(byKind.grid.wallPolygons).toEqual(gridWallPolygons(model.grids[0]));
    expect(byKind.grid.wallPolygons).toHaveLength(3);
    expect(byKind.bakedObstacle.holes).toEqual([]);
    expect(byKind.point.point).toEqual({ x: 7, y: 8 });
    expect(byKind.point.polygon).toBeUndefined();
    expect(byKind.zone.color).toBe('#ff0000');
    expect(byKind.road.raw.road.width).toBe(30);
    expect(byKind.colorZone.name).toBe('');
  });

  it('works on an empty model', () => {
    expect([...iterShapes(new MapModel())]).toEqual([]);
  });

  it('shapeBounds covers polygons and points', () => {
    const shapes = [...iterShapes(fullModel())];
    expect(shapeBounds(shapes.find((s) => s.kind === 'point'))).toEqual({ minX: 7, minY: 8, maxX: 7, maxY: 8 });
    expect(shapeBounds(shapes.find((s) => s.kind === 'colorZone'))).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 100 });
  });
});

describe('iterObstacles', () => {
  it('flattens to EXACTLY the core collectObstaclePolygons (same order, same normalisation)', () => {
    const model = fullModel();
    expect([...iterObstacles(model)].map((o) => o.polygon)).toEqual(collectObstaclePolygons(model));
  });

  it('adds the source shape and the normalised colour', () => {
    const list = [...iterObstacles(fullModel())];
    expect(list.map((o) => o.kind)).toEqual(['rect', 'polygon', 'grid', 'grid', 'grid']);
    expect(list.map((o) => o.color)).toEqual(['#8a8a8a', DEFAULT_OBSTACLE_COLOR, '#774433', '#774433', '#774433']);
    expect(list[0].name).toBe('Wall');
  });

  it('grid wall cells report their row/col', () => {
    const cells = [...iterObstacles(fullModel())].filter((o) => o.kind === 'grid').map((o) => o.cell);
    expect(cells).toEqual([{ row: 0, col: 0 }, { row: 1, col: 0 }, { row: 1, col: 1 }]);
  });

  it('skips polygons with fewer than 3 vertices and forces clockwise winding like the core', () => {
    const list = [...iterObstacles(fullModel())];
    expect(list.filter((o) => o.kind === 'polygon')).toHaveLength(1);
    const poly = list.find((o) => o.kind === 'polygon').polygon;
    expect(poly).toEqual([...fullModel().obstaclePolygons[0].points].reverse());
  });

  it.skipIf(!fs.existsSync(REAL_MAP))('matches the core on the real hearthfield map', () => {
    const { model } = parseMapText(fs.readFileSync(REAL_MAP, 'utf8'));
    expect([...iterObstacles(model)].map((o) => o.polygon)).toEqual(collectObstaclePolygons(model));
  });
});

describe('iterBlockers', () => {
  const types = fixtureDecor().decorTypes;

  // rects, polygons and grids with and without the `passable` flag, and decor of every kind: type defaults, both overrides, a scale, a flip
  function blockingModel() {
    const m = new MapModel();
    withSeededIds('blockers', () => {
      m.addRect({ centerX: 0, centerY: 0, width: 60, height: 30, rotationDeg: 20 });
      m.addRect({ centerX: 100, centerY: 0, width: 40, height: 40, rotationDeg: 0 }).passable = true;
      m.addRect({ centerX: 200, centerY: 0, width: 40, height: 40, rotationDeg: 0 }).shootThrough = true; // still stops walking
      m.addPolygon([{ x: 0, y: 100 }, { x: 0, y: 140 }, { x: 40, y: 140 }, { x: 40, y: 100 }]); // counter-clockwise on purpose
      m.addPolygon([{ x: 100, y: 100 }, { x: 140, y: 100 }, { x: 140, y: 140 }]).passable = true;
      const solid = m.addGrid({ centerX: 300, centerY: 300, width: 100, height: 100 }, 50);
      solid.walls = [true, false, true, true];
      const open = m.addGrid({ centerX: 500, centerY: 300, width: 100, height: 100 }, 50);
      open.walls = [true, true, true, true];
      open.passable = true;
      m.addDecor('haystack', { x: 600, y: 0 });
      m.addDecor('bush', { x: 700, y: 0 }); // passable by default: not a blocker
      m.addDecor('bush', { x: 800, y: 0 }, { passable: false, scale: 1.4 });
      m.addDecor('haystack', { x: 900, y: 0 }, { passable: true }); // overridden to walk-through
      m.addDecor('signboard', { x: 1000, y: 0 }, { scale: 1.6, flip: true });
      m.addDecor('hay_bales', { x: 1100, y: 0 }, { scale: 0.7, shootThrough: true });
      m.addDecor('signpost', { x: 1200, y: 0 }, { name: 'Crossroads' });
    });
    return m;
  }

  it('yields EXACTLY the core movement set (collectMovementPolygons): same polygons, same order', () => {
    const model = blockingModel();
    const blockers = [...iterBlockers(model, types)];
    expect(blockers.map((b) => b.polygon)).toEqual(collectMovementPolygons(model, { decorTypes: types }));
    // the model really exercises every branch: 3 solid rect/polygon outlines + 3 grid cells + 5 decor blockers, none of the passable ones
    expect(blockers.map((b) => b.kind)).toEqual(['rect', 'rect', 'polygon', 'grid', 'grid', 'grid', 'decor', 'decor', 'decor', 'decor', 'decor']);
    expect(blockers.filter((b) => b.kind === 'decor').map((b) => b.raw.type)).toEqual(['haystack', 'bush', 'signboard', 'hay_bales', 'signpost']);
  });

  it('carries the source decor object, named by its type when it has no name of its own', () => {
    const decor = [...iterBlockers(blockingModel(), types)].filter((b) => b.kind === 'decor');
    expect(decor.map((b) => b.name)).toEqual(['haystack', 'bush', 'signboard', 'hay_bales', 'Crossroads']);
    expect(decor[1].raw.scale).toBe(1.4);
    expect(decor[0].color).toBe(types.get('haystack').color);
  });

  it('without a registry only the obstacles are listed, and a type the registry lacks is left out (the compile refuses it instead)', () => {
    const model = blockingModel();
    expect([...iterBlockers(model)].map((b) => b.kind)).toEqual(['rect', 'rect', 'polygon', 'grid', 'grid', 'grid']);
    model.decor[0].type = 'no_such_type';
    expect([...iterBlockers(model, types)].filter((b) => b.kind === 'decor')).toHaveLength(4);
    expect(() => collectMovementPolygons(model, { decorTypes: types })).toThrow();
  });
});

describe('obstacleColor', () => {
  it('trims and lower-cases; defaults to the editor brown', () => {
    expect(obstacleColor({ color: '  #ABCDEF ' })).toBe('#abcdef');
    expect(obstacleColor({})).toBe('#5a463a');
    expect(obstacleColor({ color: '' })).toBe('#5a463a');
    expect(obstacleColor({ color: 5 })).toBe('#5a463a');
  });
});
