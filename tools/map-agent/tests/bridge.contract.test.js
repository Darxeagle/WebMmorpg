// Contract test for lib/bridge/editorBridge.js: one smoke assertion per re-exported symbol, so an upstream
// rename/move/behaviour change in tools/map-editor/src shows up as ONE failing test with a precise message
// ("editor bridge symbol X changed upstream ...") instead of dozens of scattered failures.

import { describe, it, expect } from 'vitest';
import * as bridge from '../lib/bridge/editorBridge.js';

const square = (x, y, s) => [
  { x, y },
  { x: x + s, y },
  { x: x + s, y: y + s },
  { x, y: y + s },
];
const rect = { id: 'r', name: '', centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0 };

function modelWithRect() {
  const m = new bridge.MapModel();
  m.obstacleRects.push({ ...rect });
  return m;
}

/** symbol name -> smoke check (receives the exported value). */
const CHECKS = {
  MapModel(MapModel) {
    const m = new MapModel();
    const json = m.toJSON();
    for (const key of ['mapId', 'name', 'navMeshPadding', 'obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'colorZones', 'navMesh', 'bakedObstacles', 'groups']) {
      expect(Object.keys(json), `toJSON() lost key ${key}`).toContain(key);
    }
    const back = MapModel.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(back.toJSON()).toEqual(json);
    for (const method of ['addRect', 'addPolygon', 'addGrid', 'addZone', 'addPoint', 'addDecor', 'addColorZone', 'addRoad', 'addGroup', 'findById', 'kindOf', 'removeById', 'moveToIndex', 'clone']) {
      expect(typeof m[method], `MapModel.${method}`).toBe('function');
    }
    const shape = m.addColorZone(square(0, 0, 10), '#112233');
    expect(m.kindOf(shape.id)).toBe('colorZone');
    expect(m.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20, '#aa8855').road.width).toBe(20);
    // decor: a first-class array, written only when it has an entry (a map without decor is byte-identical to before)
    expect(json).not.toHaveProperty('decor');
    const d = m.addDecor('bush', { x: 1.4, y: 2.6 }, { scale: 1.2 });
    expect(m.kindOf(d.id)).toBe('decor');
    expect(Object.keys(m.toJSON())).toContain('decor');
    expect(MapModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON()))).decor).toEqual([{ id: d.id, type: 'bush', x: 1, y: 3, scale: 1.2 }]);
  },
  KIND_TO_ARRAY(map) {
    expect(map).toMatchObject({ rect: 'obstacleRects', polygon: 'obstaclePolygons', grid: 'grids', zone: 'zones', point: 'points', decor: 'decor', colorZone: 'colorZones', road: 'colorZones', bakedObstacle: 'bakedObstacles' });
  },
  compileMap(compileMap) {
    const geo = compileMap(modelWithRect(), [square(-500, -500, 1000)]);
    expect(geo.type).toBe('FeatureCollection');
    expect(geo.features[0].properties.layer).toBe('walkable');
    expect(geo.features[1].properties.layer).toBe('obstacles');
    expect(geo.features.at(-1).properties.layer).toBe('meta');
  },
  compileClientMap(compileClientMap) {
    const client = compileClientMap(modelWithRect(), [square(-500, -500, 1000)]);
    expect(Object.keys(client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground']);
    expect(client.center).toEqual({ x: 0, y: 0 });
    // a forest polygon is no drawn wall: it leaves `obstacles` and comes out as the optional `forests` key (after `decor`), which a map without one lacks
    const wood = modelWithRect();
    Object.assign(wood.addPolygon(square(200, 200, 100)), { kind: bridge.FOREST_KIND, color: '#2b4725' });
    const withForest = compileClientMap(wood, [square(-500, -500, 1000)]);
    expect(Object.keys(withForest)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests']);
    expect(withForest.obstacles).toHaveLength(1);
    expect(withForest.forests.map((f) => [Object.keys(f), f.color])).toEqual([[['points', 'color'], '#2b4725']]);
    // a Bushes polygon the same, into its own second key `bushes` (after `forests`); a map without any Bushes has no such key
    Object.assign(wood.addPolygon(square(-300, -300, 100)), { kind: bridge.BUSHES_KIND, color: '#4b6b35', passable: true, shootThrough: true });
    const withBoth = compileClientMap(wood, [square(-500, -500, 1000)]);
    expect(Object.keys(withBoth)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests', 'bushes']);
    expect(withBoth.obstacles).toHaveLength(1);
    expect(withBoth.bushes.map((f) => [Object.keys(f), f.color])).toEqual([[['points', 'color'], '#4b6b35']]);
    // a ground zone is a polygon and a colour: a stale `material` is never emitted (published maps depend on the key order)
    const m = modelWithRect();
    m.addColorZone(square(0, 0, 10), '#112233').material = 'meadow';
    m.addColorZone(square(20, 0, 10), '#445566');
    expect(compileClientMap(m, [square(-500, -500, 1000)]).ground.map((g) => Object.keys(g))).toEqual([['points', 'color'], ['points', 'color']]);
    // the optional watercolour-edge tuning rides after color, a key only when the zone has it in range
    Object.assign(m.colorZones[1], { feather: 56, edge: 1 });
    expect(compileClientMap(m, [square(-500, -500, 1000)]).ground.map((g) => Object.keys(g))).toEqual([['points', 'color'], ['points', 'color', 'feather', 'edge']]);
  },
  compileVegetationKind(compileVegetationKind) {
    // the merged, hole-filled pieces of the visible polygons of one kind that the client file carries under the key of the kind (the preview layer draws exactly these)
    const wood = modelWithRect();
    expect(compileVegetationKind(wood, bridge.FOREST_KIND)).toEqual([]);
    Object.assign(wood.addPolygon(square(200, 200, 100)), { kind: bridge.FOREST_KIND, color: '#2b4725' });
    Object.assign(wood.addPolygon(square(250, 200, 100)), { kind: bridge.FOREST_KIND, color: '#2b4725' });
    const pieces = compileVegetationKind(wood, bridge.FOREST_KIND);
    expect(pieces.map((p) => [Object.keys(p), p.color])).toEqual([[['points', 'color'], '#2b4725']]); // two overlapping forests are one piece
    expect(pieces[0].points.length).toBeGreaterThanOrEqual(4);
    Object.assign(wood.addPolygon(square(900, 900, 100)), { kind: bridge.FOREST_KIND, color: '#2b4725', invisible: true });
    expect(compileVegetationKind(wood, bridge.FOREST_KIND)).toHaveLength(1); // an invisible forest is not a piece
    expect(compileVegetationKind(wood, bridge.BUSHES_KIND)).toEqual([]); // the kinds are merged apart
    Object.assign(wood.addPolygon(square(200, 200, 100)), { kind: bridge.BUSHES_KIND, color: '#4b6b35', passable: true, shootThrough: true });
    expect(compileVegetationKind(wood, bridge.BUSHES_KIND)).toHaveLength(1);
    expect(compileVegetationKind(wood, bridge.FOREST_KIND)).toHaveLength(1); // a Bushes over a forest changes nothing in the forest
  },
  FOREST_KIND(kind) {
    expect(kind).toBe('Forest');
  },
  BUSHES_KIND(kind) {
    expect(kind).toBe('Bushes');
  },
  VEGETATION_KINDS(kinds) {
    // THE table of the vegetation kinds (editor core model/vegetation.js): label -> { kind, key (client file), word, flags it is meant to carry, near-miss aliases }
    expect(Object.keys(kinds)).toEqual([bridge.FOREST_KIND, bridge.BUSHES_KIND]);
    expect(kinds.Forest).toMatchObject({ kind: 'Forest', key: 'forests', word: 'forest', flags: { passable: false, shootThrough: false } });
    expect(kinds.Bushes).toMatchObject({ kind: 'Bushes', key: 'bushes', word: 'bushes', flags: { passable: true, shootThrough: true } });
    expect(kinds.Bushes.aliases).toContain('bush');
  },
  vegetationKind(vegetationKind) {
    const polygon = { id: 'p', name: '', points: square(0, 0, 10) };
    expect(vegetationKind({ ...polygon, kind: 'Bushes' })).toBe(bridge.VEGETATION_KINDS.Bushes);
    expect(vegetationKind({ ...polygon, kind: 'Forest' })).toBe(bridge.VEGETATION_KINDS.Forest);
    for (const kind of ['bushes', 'Bush', 'Thicket', 'constructor', undefined]) expect(vegetationKind({ ...polygon, kind })).toBe(null);
    expect(vegetationKind({ ...rect, kind: 'Bushes' })).toBe(null); // a rect is never vegetation
  },
  polygonsOfKind(polygonsOfKind) {
    // THE predicate of "the polygons of one kind": the exact label and a ring of at least 3 points (validate, query and the preview count through it)
    const polygon = { id: 'p', name: '', points: square(0, 0, 10) };
    const model = { obstaclePolygons: [{ ...polygon, id: 'f1', kind: 'Forest' }, { ...polygon, id: 'b1', kind: 'Bushes' }, { ...polygon, id: 'f2', kind: 'Forest', invisible: true }, { ...polygon, id: 'w', kind: 'Wall' }] };
    expect(polygonsOfKind(model, bridge.VEGETATION_KINDS.Forest).map((p) => p.id)).toEqual(['f1', 'f2']);
    expect(polygonsOfKind(model, bridge.VEGETATION_KINDS.Bushes).map((p) => p.id)).toEqual(['b1']);
    const odd = { obstaclePolygons: [{ ...polygon, kind: 'Forest', points: square(0, 0, 10).slice(0, 2) }, { ...polygon, kind: 'forest' }, { ...polygon, kind: 'Forest', points: undefined }] };
    expect(polygonsOfKind(odd, bridge.VEGETATION_KINDS.Forest)).toEqual([]); // fewer than 3 points, another spelling, no ring
    expect(polygonsOfKind({}, bridge.VEGETATION_KINDS.Forest)).toEqual([]);
  },
  isVegetation(isVegetation) {
    const polygon = { id: 'p', name: '', points: square(0, 0, 10) };
    expect([isVegetation({ ...polygon, kind: 'Forest' }), isVegetation({ ...polygon, kind: 'Bushes' }), isVegetation({ ...polygon, kind: 'Wall' }), isVegetation(undefined)]).toEqual([true, true, false, false]);
  },
  isForest(isForest) {
    // THE predicate of the forest (editor core model/vegetation.js): the exact label on a polygon; never a rect or a grid
    const polygon = { id: 'p', name: '', points: square(0, 0, 10), kind: bridge.FOREST_KIND };
    expect(isForest(polygon)).toBe(true);
    for (const kind of ['forest', 'Forest ', 'Thicket', undefined]) expect(isForest({ ...polygon, kind })).toBe(false);
    expect(isForest({ ...polygon, kind: bridge.BUSHES_KIND })).toBe(false);
    expect(isForest({ ...rect, kind: bridge.FOREST_KIND })).toBe(false);
    expect(isForest({ id: 'g', centerX: 0, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], kind: bridge.FOREST_KIND })).toBe(false);
    expect(isForest(undefined)).toBe(false);
  },
  isBushes(isBushes) {
    const polygon = { id: 'p', name: '', points: square(0, 0, 10), kind: bridge.BUSHES_KIND };
    expect(isBushes(polygon)).toBe(true);
    for (const kind of ['bushes', 'Bush', 'Bushes ', 'Forest', undefined]) expect(isBushes({ ...polygon, kind })).toBe(false);
    expect(isBushes({ ...rect, kind: bridge.BUSHES_KIND })).toBe(false);
    expect(isBushes(undefined)).toBe(false);
  },
  carriesKindFlags(carriesKindFlags) {
    // "set by design": a Bushes with passable AND shootThrough, a Forest with neither; nothing else is vegetation
    const polygon = { id: 'p', name: '', points: square(0, 0, 10) };
    expect(carriesKindFlags({ ...polygon, kind: 'Bushes', passable: true, shootThrough: true })).toBe(true);
    expect(carriesKindFlags({ ...polygon, kind: 'Bushes', passable: true })).toBe(false);
    expect(carriesKindFlags({ ...polygon, kind: 'Forest' })).toBe(true);
    expect(carriesKindFlags({ ...polygon, kind: 'Forest', passable: true })).toBe(false);
    expect(carriesKindFlags({ ...polygon, kind: 'Wall', passable: true })).toBe(false);
    expect(carriesKindFlags(undefined)).toBe(false);
  },
  DecorRegistry(DecorRegistry) {
    const reg = bridge.parseDecorRegistry({ version: 1, groups: [{ id: 'g', label: 'G', types: [{ id: 't', label: 'T', description: 'A test type.', color: '#112233', passable: false, shootThrough: true, footprint: { shape: 'rect', w: 10, h: 20 } }] }] });
    expect(reg).toBeInstanceOf(DecorRegistry);
    expect(reg.decorTypes.get('t')).toMatchObject({ passable: false, shootThrough: true, footprint: { shape: 'rect', w: 10, h: 20 }, group: 'g' });
    expect(typeof reg.collisionText).toBe('string');
  },
  DecorRegistryError(DecorRegistryError) {
    expect(() => bridge.parseDecorRegistry({ version: 9, groups: [] })).toThrow(DecorRegistryError);
    try {
      bridge.parseDecorRegistry({ version: 9, groups: [] });
    } catch (err) {
      expect(err.reason).toBe('invalid');
    }
  },
  parseDecorRegistry(parseDecorRegistry) {
    expect(parseDecorRegistry({ version: 1, groups: [] }).ids()).toEqual([]);
  },
  DECOR_REGISTRY_FILE(file) {
    expect(file).toBe('decor_registry.json');
  },
  GROUND_FEATHER_MIN(min) {
    expect(min).toBe(0);
  },
  GROUND_FEATHER_MAX(max) {
    expect(max).toBe(255);
  },
  GROUND_EDGE_MIN(min) {
    expect(min).toBe(0);
  },
  GROUND_EDGE_MAX(max) {
    expect(max).toBe(1.2);
  },
  isGroundFeather(isGroundFeather) {
    expect([0, 96, 255].map(isGroundFeather)).toEqual([true, true, true]);
    expect([-1, 256, '5', NaN, null, undefined].map(isGroundFeather)).toEqual([false, false, false, false, false, false]);
  },
  isGroundEdge(isGroundEdge) {
    expect([0, 0.5, 1.2].map(isGroundEdge)).toEqual([true, true, true]);
    expect([-0.1, 1.21, '1', Infinity, null, undefined].map(isGroundEdge)).toEqual([false, false, false, false, false, false]);
  },
  GROUND_HEIGHT_MIN(min) {
    expect(min).toBe(-2000);
  },
  GROUND_HEIGHT_MAX(max) {
    expect(max).toBe(2000);
  },
  GROUND_ORDER_MIN(min) {
    expect(min).toBe(-1000);
  },
  GROUND_ORDER_MAX(max) {
    expect(max).toBe(1000);
  },
  isGroundHeight(isGroundHeight) {
    expect([-2000, 0, 450.5, 2000].map(isGroundHeight)).toEqual([true, true, true, true]);
    expect([-2001, 2001, '5', NaN, Infinity, null, undefined].map(isGroundHeight)).toEqual([false, false, false, false, false, false, false]);
  },
  isGroundOrder(isGroundOrder) {
    expect([-1000, 0, 7, 1000].map(isGroundOrder)).toEqual([true, true, true, true]);
    expect([-1001, 1001, 1.5, '1', NaN, null, undefined].map(isGroundOrder)).toEqual([false, false, false, false, false, false, false]);
  },
  groundPaintOrder(groundPaintOrder) {
    const a = { n: 'a' };
    const b = { n: 'b', height: 100 };
    const c = { n: 'c', order: -1 };
    const d = { n: 'd', height: -50, order: 9 };
    const e = { n: 'e', height: 5000 }; // out of range counts as 0
    expect(groundPaintOrder([a, b, c, d, e]).map((z) => z.n)).toEqual(['d', 'c', 'a', 'e', 'b']);
    expect(groundPaintOrder([{ z: b }, { z: a }], (x) => x.z).map((x) => x.z.n)).toEqual(['a', 'b']);
  },
  DECOR_SCALE_MIN(min) {
    expect(min).toBe(0.6);
  },
  DECOR_SCALE_MAX(max) {
    expect(max).toBe(1.6);
  },
  ID_PATTERN(pattern) {
    expect(pattern.test('dirt_road')).toBe(true);
    expect(pattern.test('Dirt Road')).toBe(false);
  },
  MAX_PROBLEMS(max) {
    expect(max).toBe(8);
  },
  RegistryFileError(RegistryFileError) {
    const err = new RegistryFileError('nope', { reason: 'missing', file: 'x.json' });
    expect(err).toBeInstanceOf(Error);
    expect([err.message, err.reason, err.file]).toEqual(['nope', 'missing', 'x.json']);
    // both public registries' errors are this one shape
    expect(new bridge.DecorRegistryError('d', { reason: 'invalid' })).toBeInstanceOf(RegistryFileError);
  },
  parseGroupedRegistry(parseGroupedRegistry) {
    const spec = {
      version: 3,
      layout: '{ "version": 3, "groups": [...] }',
      itemsKey: 'things',
      itemShape: '{ id, label }',
      examples: { group: 'g', item: 't' },
      parseItem: () => ({}),
      fail: (message) => {
        throw new Error(message);
      },
    };
    const groups = parseGroupedRegistry({ version: 3, groups: [{ id: 'g', label: ' G ', things: [{ id: 't', label: 'T' }] }] }, spec);
    expect(groups).toEqual([{ id: 'g', label: 'G', things: [{ id: 't', label: 'T' }] }]);
    expect(() => parseGroupedRegistry({ version: 2, groups: [] }, spec)).toThrow(/version 2 is not supported/);
  },
  decorFootprintPolygon(decorFootprintPolygon) {
    const square = decorFootprintPolygon({ x: 10, y: 20 }, { shape: 'rect', w: 20, h: 10 });
    expect(square).toHaveLength(4);
    expect(bridge.signedArea(square)).toBeGreaterThan(0); // clockwise like every obstacle
    expect(decorFootprintPolygon({ x: 0, y: 0 }, { shape: 'ellipse', rx: 30, ry: 15 })).toHaveLength(12);
  },
  effectiveDecorFlags(effectiveDecorFlags) {
    expect(effectiveDecorFlags({}, { passable: true, shootThrough: false })).toEqual({ passable: true, shootThrough: false });
    expect(effectiveDecorFlags({ passable: false }, { passable: true, shootThrough: false })).toEqual({ passable: false, shootThrough: false });
  },
  DEFAULT_BAKED_OBSTACLE_COLOR(color) {
    expect(color).toBe('#5a463a');
  },
  collectObstaclePolygons(collect) {
    const polys = collect(modelWithRect());
    expect(polys).toHaveLength(1);
    expect(polys[0]).toHaveLength(4);
    expect(bridge.signedArea(polys[0])).toBeGreaterThan(0); // clockwise convention
  },
  unionPolygons(unionPolygons) {
    const merged = unionPolygons([square(0, 0, 100), square(50, 0, 100)]);
    expect(merged).toHaveLength(1);
    expect(Object.keys(merged[0])).toEqual(['points', 'holes']);
  },
  roundPoints(roundPoints) {
    expect(roundPoints([{ x: 1.4, y: 2.6 }])).toEqual([{ x: 1, y: 3 }]);
  },
  pointInPolygon(pointInPolygon) {
    expect(pointInPolygon({ x: 5, y: 5 }, square(0, 0, 10))).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, square(0, 0, 10))).toBe(false);
  },
  pointInPolygonWithHoles(pointInPolygonWithHoles) {
    expect(pointInPolygonWithHoles({ x: 50, y: 50 }, square(0, 0, 100), [square(40, 40, 20)])).toBe(false);
    expect(pointInPolygonWithHoles({ x: 10, y: 10 }, square(0, 0, 100), [square(40, 40, 20)])).toBe(true);
  },
  distancePointToSegment(distancePointToSegment) {
    expect(distancePointToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
  },
  rectToPolygon(rectToPolygon) {
    expect(rectToPolygon(rect)).toEqual([{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }]);
  },
  gridDimensions(gridDimensions) {
    expect(gridDimensions({ width: 100, height: 50, cellSize: 25 })).toEqual({ cols: 4, rows: 2 });
  },
  gridWallPolygons(gridWallPolygons) {
    const grid = { centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, cellSize: 50, walls: [true, false, false, true] };
    expect(gridWallPolygons(grid)).toHaveLength(2);
  },
  signedArea(signedArea) {
    expect(signedArea(square(0, 0, 10))).toBe(100); // top-left, top-right, bottom-right, bottom-left = positive
  },
  ensureClockwise(ensureClockwise) {
    const ccw = [...square(0, 0, 10)].reverse();
    expect(bridge.signedArea(ensureClockwise(ccw))).toBeGreaterThan(0);
  },
  segmentsIntersect(segmentsIntersect) {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 5 }, { x: 1, y: 5 })).toBe(false);
  },
  polygonBounds(polygonBounds) {
    expect(polygonBounds(square(2, 3, 10))).toEqual({ minX: 2, minY: 3, maxX: 12, maxY: 13 });
  },
  ClipperLib(ClipperLib) {
    for (const name of ['Clipper', 'ClipperOffset', 'PolyTree', 'Paths', 'IntPoint', 'ClipType', 'PolyFillType', 'PolyType', 'JoinType', 'EndType', 'JS']) {
      expect(ClipperLib[name], `ClipperLib.${name}`).toBeDefined();
    }
    expect(typeof ClipperLib.JS.PolyTreeToExPolygons).toBe('function');
    for (const name of ['ctIntersection', 'ctUnion', 'ctDifference']) expect(ClipperLib.ClipType[name], `ClipType.${name}`).toBeDefined();
    for (const name of ['jtMiter', 'jtRound', 'jtSquare']) expect(ClipperLib.JoinType[name], `JoinType.${name}`).toBeDefined();
    expect(ClipperLib.EndType.etClosedPolygon).toBeDefined();
  },
  encodePng(encodePng) {
    const png = encodePng(2, 2, Buffer.alloc(12, 200)); // input must be a Buffer (uses Buffer.copy)
    expect(Buffer.isBuffer(png)).toBe(true);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.subarray(12, 16).toString('ascii')).toBe('IHDR');
  },
};

describe('editorBridge contract', () => {
  it('every exported symbol has a smoke check below (and vice versa)', () => {
    const exported = Object.keys(bridge).sort();
    const checked = Object.keys(CHECKS).sort();
    expect(exported.filter((n) => !checked.includes(n)), 'exports WITHOUT a smoke check').toEqual([]);
    expect(checked.filter((n) => !exported.includes(n)), 'smoke checks for symbols the bridge no longer exports').toEqual([]);
  });

  for (const [name, check] of Object.entries(CHECKS)) {
    it(name, () => {
      expect(bridge[name], `editor bridge symbol "${name}" is no longer exported (tools/map-editor/src changed?)`).toBeDefined();
      try {
        check(bridge[name]);
      } catch (err) {
        err.message = `editor bridge symbol "${name}" changed upstream in tools/map-editor/src: ${err.message}`;
        throw err;
      }
    });
  }
});
