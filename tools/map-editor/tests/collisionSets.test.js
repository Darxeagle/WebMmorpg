import { describe, it, expect } from 'vitest';
import { collectObstaclePolygons, collectMovementPolygons, collectSightPolygons } from '../src/navmesh/obstacleUnion.js';
import { bakeNavMesh } from '../src/navmesh/bakeNavMesh.js';
import { bakeObstacles } from '../src/navmesh/bakeObstacles.js';
import { compileMap } from '../src/navmesh/compileMap.js';
import { decorFootprintPolygon } from '../src/navmesh/decorFootprint.js';
import { DecorRegistryError } from '../src/model/decorRegistry.js';
import { polygonBounds } from '../src/navmesh/geometry.js';
import { testRegistry, plainMap, rectAt, decorAt, territorySquare } from './decorFixtures.js';

// The movement set (navmesh) and the sight set (server "obstacles" layer) are two different collections of the same shapes:
//   movement = every obstacle that is not `passable` + the footprint of the decor that is not passable
//   sight    = every obstacle that is not `shootThrough` + the footprint of the decor that is not shootThrough
// collectObstaclePolygons stays the VISUAL set and ignores the flags.

const registry = testRegistry();
const options = { decorTypes: registry.decorTypes };
const square = (cx, cy, s) => [{ x: cx - s / 2, y: cy - s / 2 }, { x: cx + s / 2, y: cy - s / 2 }, { x: cx + s / 2, y: cy + s / 2 }, { x: cx - s / 2, y: cy + s / 2 }];
const polygonShape = (cx, cy, s, extra = {}) => ({ id: `p${cx}`, name: '', points: square(cx, cy, s), ...extra });
const gridShape = (extra = {}) => ({ id: 'g', name: '', centerX: 0, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], ...extra });

const FLAG_COMBOS = [
  ['no flags', {}, { movement: 1, sight: 1 }],
  ['passable only', { passable: true }, { movement: 0, sight: 1 }],
  ['shootThrough only', { shootThrough: true }, { movement: 1, sight: 0 }],
  ['passable and shootThrough', { passable: true, shootThrough: true }, { movement: 0, sight: 0 }],
];

describe('obstacle flags are effective in the movement and sight collectors', () => {
  const sources = {
    rect: (flags) => plainMap({ obstacleRects: [rectAt(0, 0, 40, 40, flags)] }),
    polygon: (flags) => plainMap({ obstaclePolygons: [polygonShape(0, 0, 40, flags)] }),
    grid: (flags) => plainMap({ grids: [gridShape(flags)] }),
  };
  for (const [kind, build] of Object.entries(sources)) {
    describe(kind, () => {
      it.each(FLAG_COMBOS)('%s', (_, flags, expected) => {
        const map = build(flags);
        expect(collectObstaclePolygons(map)).toHaveLength(1); // drawn whatever its flags
        expect(collectMovementPolygons(map)).toHaveLength(expected.movement);
        expect(collectSightPolygons(map)).toHaveLength(expected.sight);
      });
    });
  }

  it('only an exact true counts: false, "true", 1 and null leave the obstacle solid', () => {
    for (const value of [false, 'true', 1, null, undefined]) {
      const map = plainMap({ obstacleRects: [rectAt(0, 0, 40, 40, { passable: value, shootThrough: value })] });
      expect(collectMovementPolygons(map)).toHaveLength(1);
      expect(collectSightPolygons(map)).toHaveLength(1);
    }
  });

  it('the flags of a grid apply to every wall cell, the flags of one shape do not leak to its neighbours', () => {
    const map = plainMap({
      grids: [gridShape({ walls: [true, true], passable: true })],
      obstacleRects: [rectAt(200, 0, 40, 40), rectAt(300, 0, 40, 40, { passable: true })],
    });
    expect(collectObstaclePolygons(map)).toHaveLength(4);
    expect(collectMovementPolygons(map)).toHaveLength(1); // only the plain rect
    expect(collectSightPolygons(map)).toHaveLength(4);
  });

  it('keeps the polygons clockwise and in the order of the visual collector (rects, polygons, grid cells)', () => {
    const map = plainMap({ obstacleRects: [rectAt(0, 0, 10, 10)], obstaclePolygons: [polygonShape(100, 0, 10)], grids: [gridShape({ walls: [true, true] })] });
    expect(collectMovementPolygons(map)).toEqual(collectObstaclePolygons(map));
    expect(collectSightPolygons(map)).toEqual(collectObstaclePolygons(map));
  });

  it('works on a model that has no decor array and no grids (plain JSON, as compile-map.mjs reads it)', () => {
    const raw = { obstacleRects: [rectAt(0, 0, 10, 10)], obstaclePolygons: [] };
    expect(collectMovementPolygons(raw)).toHaveLength(1);
    expect(collectSightPolygons(raw)).toHaveLength(1);
  });
});

describe('decor footprints in the collectors', () => {
  const at = (type, extra = {}) => plainMap({ decor: [decorAt(type, 100, 50, extra)] });

  it.each([
    ['bush (passable, shoot-through)', 'bush', {}, { movement: 0, sight: 0 }],
    ['haystack (solid)', 'haystack', {}, { movement: 1, sight: 1 }],
    ['signpost (blocks walking, not shots)', 'signpost', {}, { movement: 1, sight: 0 }],
    ['hay_bales rect (solid)', 'hay_bales', {}, { movement: 1, sight: 1 }],
    ['a solid haystack made passable by the instance', 'haystack', { passable: true }, { movement: 0, sight: 1 }],
    ['a solid haystack made shoot-through by the instance', 'haystack', { shootThrough: true }, { movement: 1, sight: 0 }],
    ['a bush made solid by the instance', 'bush', { passable: false, shootThrough: false }, { movement: 1, sight: 1 }],
    ['a bush made to block walking only', 'bush', { passable: false }, { movement: 1, sight: 0 }],
    ['a bush made to block shots only', 'bush', { shootThrough: false }, { movement: 0, sight: 1 }],
    ['a signpost with an explicit true that equals its default', 'signpost', { shootThrough: true }, { movement: 1, sight: 0 }],
  ])('%s', (_, type, extra, expected) => {
    const map = at(type, extra);
    expect(collectMovementPolygons(map, options)).toHaveLength(expected.movement);
    expect(collectSightPolygons(map, options)).toHaveLength(expected.sight);
    expect(collectObstaclePolygons(map)).toHaveLength(0); // never part of the drawn walls
  });

  it('the polygon is the footprint of the type at the foot point, scaled by the instance', () => {
    const map = at('hay_bales', { scale: 1.6 }); // (the top of the allowed range: the compile refuses a larger one)
    const [poly] = collectMovementPolygons(map, options);
    expect(poly).toEqual(decorFootprintPolygon({ x: 100, y: 50, scale: 1.6 }, registry.get('hay_bales').footprint));
    const b = polygonBounds(poly);
    expect([b.minX, b.maxX, b.minY, b.maxY].map((v, i) => v - [100, 100, 50, 50][i])).toEqual([-46.4, 46.4, -33.6, 33.6].map((v) => expect.closeTo(v, 9)));
  });

  it('lists obstacles first, then the decor footprints in array order', () => {
    const map = plainMap({ obstacleRects: [rectAt(0, 0, 10, 10)], decor: [decorAt('haystack', 300, 0), decorAt('hay_bales', 400, 0)] });
    const polys = collectMovementPolygons(map, options);
    expect(polys).toHaveLength(3);
    expect(polys[0]).toHaveLength(4);
    expect(polys[1]).toHaveLength(12); // the haystack ellipse
    expect(polys[2]).toHaveLength(4); // the bales rect
  });

  it('fails loudly: decor without a registry table, or with an unknown type, never silently gives an empty footprint', () => {
    expect(() => collectMovementPolygons(at('bush'))).toThrow(DecorRegistryError);
    expect(() => collectSightPolygons(at('bush'), {})).toThrow(/needs the decor registry/);
    expect(() => collectMovementPolygons(at('oak'), options)).toThrow(/"oak".*not in the decor registry/);
    // even when the unknown instance would not have contributed a polygon
    expect(() => collectSightPolygons(plainMap({ decor: [decorAt('bush', 0, 0), decorAt('oak', 5, 5)] }), options)).toThrow(DecorRegistryError);
  });

  it('a map without decor needs no registry at all', () => {
    expect(() => collectMovementPolygons(plainMap({ obstacleRects: [rectAt(0, 0, 10, 10)] }))).not.toThrow();
  });
});

describe('compileMap and bakeNavMesh read the two sets', () => {
  const cells = [territorySquare(1000)];
  const layerOf = (geo, name) => geo.features.find((f) => f.properties.layer === name);
  const holes = (geo) => layerOf(geo, 'walkable').geometry.coordinates.reduce((n, poly) => n + poly.length - 1, 0);
  const sightPolygons = (geo) => layerOf(geo, 'obstacles').geometry.coordinates.length;

  it.each(FLAG_COMBOS)('an obstacle with %s', (_, flags, expected) => {
    const geo = compileMap(plainMap({ obstacleRects: [rectAt(0, 0, 100, 100, flags)] }), cells);
    expect(holes(geo)).toBe(expected.movement); // a hole in the walkable layer
    expect(sightPolygons(geo)).toBe(expected.sight); // a polygon in the sight layer
  });

  it.each([
    ['bush', 0, 0],
    ['haystack', 1, 1],
    ['signpost', 1, 0],
  ])('a %s instance', (type, movement, sight) => {
    const geo = compileMap(plainMap({ decor: [decorAt(type, 0, 0)] }), cells, options);
    expect(holes(geo)).toBe(movement);
    expect(sightPolygons(geo)).toBe(sight);
  });

  it('a decor footprint carves exactly its polygon out of the walkable layer, grown by the padding like an obstacle', () => {
    const map = plainMap({ navMeshPadding: 10, decor: [decorAt('hay_bales', 0, 0)] });
    const geo = compileMap(map, cells, options);
    const hole = layerOf(geo, 'walkable').geometry.coordinates[0][1].map(([x, y]) => ({ x, y }));
    const b = polygonBounds(hole);
    expect(b.minX).toBeCloseTo(-29 - 10, 1);
    expect(b.maxX).toBeCloseTo(29 + 10, 1);
    expect(b.minY).toBeCloseTo(-21 - 10, 1);
    expect(b.maxY).toBeCloseTo(21 + 10, 1);
    // the sight layer is not padded
    const sight = polygonBounds(layerOf(geo, 'obstacles').geometry.coordinates[0][0].map(([x, y]) => ({ x, y })));
    expect(sight).toEqual({ minX: -29, maxX: 29, minY: -21, maxY: 21 });
  });

  it('a passable obstacle and a decor footprint that overlap each other merge in the sight layer only where both block sight', () => {
    const map = plainMap({ obstacleRects: [rectAt(0, 0, 100, 100, { shootThrough: true })], decor: [decorAt('haystack', 0, 0)] });
    const geo = compileMap(map, cells, options);
    expect(holes(geo)).toBe(1); // one merged hole in the navmesh
    const [sightPoly] = layerOf(geo, 'obstacles').geometry.coordinates;
    expect(polygonBounds(sightPoly[0].map(([x, y]) => ({ x, y })))).toMatchObject({ minX: -32, maxX: 32 }); // just the haystack, not the 100 wide rect
  });

  it('bakeNavMesh takes the same options and the same movement set', () => {
    const map = plainMap({ obstacleRects: [rectAt(300, 0, 50, 50, { passable: true })], decor: [decorAt('haystack', 0, 0), decorAt('bush', 100, 0)] });
    const { polygons } = bakeNavMesh(map, 0, cells, options);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(1);
  });

  it('compiling decor without a registry, or with an unknown type, throws instead of baking a wrong navmesh', () => {
    const map = plainMap({ decor: [decorAt('bush', 0, 0)] });
    expect(() => compileMap(map, cells)).toThrow(DecorRegistryError);
    expect(() => bakeNavMesh(map, 0, cells)).toThrow(/needs the decor registry/);
    expect(() => compileMap(plainMap({ decor: [decorAt('oak', 0, 0)] }), cells, options)).toThrow(/"oak"/);
  });

  it('a map without decor compiles to the same bytes with or without the options', () => {
    const map = plainMap({ obstacleRects: [rectAt(0, 0, 100, 100), rectAt(200, 0, 60, 60, { rotationDeg: 30 })], obstaclePolygons: [polygonShape(-200, 0, 80)] });
    expect(JSON.stringify(compileMap(map, cells, options))).toBe(JSON.stringify(compileMap(map, cells)));
  });

  it('the visual geometry is unchanged: bakeObstacles keeps passable and shoot-through obstacles and never draws decor', () => {
    const map = plainMap({
      obstacleRects: [rectAt(0, 0, 100, 100, { passable: true, shootThrough: true }), rectAt(300, 0, 60, 60)],
      decor: [decorAt('haystack', 600, 0)],
    });
    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(2);
    expect(baked.every((b) => b.points.length === 4)).toBe(true);
  });
});
