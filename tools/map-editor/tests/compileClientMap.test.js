import { describe, it, expect } from 'vitest';
import { compileClientMap, visualKeys } from '../src/navmesh/compileClientMap.js';
import { MapModel } from '../src/model/MapModel.js';

function baseMapModel(overrides = {}) {
  return {
    mapId: 'test_map',
    name: 'Test Map',
    width: 200,
    height: 200,
    obstacleRects: [],
    obstaclePolygons: [],
    grids: [],
    colorZones: [],
    ...overrides,
  };
}

describe('compileClientMap', () => {
  it('carries kind and npc through for a house rect, and omits them for a plain rect', () => {
    const map = baseMapModel({
      obstacleRects: [
        { centerX: 50, centerY: 50, width: 20, height: 10, rotationDeg: 0, kind: 'House', npc: 'Hunter' },
        { centerX: 100, centerY: 100, width: 20, height: 10, rotationDeg: 0 },
      ],
    });

    const compiled = compileClientMap(map);

    expect(compiled.obstacles).toHaveLength(2);
    expect(compiled.obstacles[0].kind).toBe('House');
    expect(compiled.obstacles[0].npc).toBe('Hunter');
    expect(compiled.obstacles[0].points).toHaveLength(4);
    expect(compiled.obstacles[1].kind).toBeUndefined();
    expect(compiled.obstacles[1].npc).toBeUndefined();
  });

  it('carries kind through for obstaclePolygons too, without requiring npc', () => {
    const map = baseMapModel({
      obstaclePolygons: [
        { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }], kind: 'House' },
      ],
    });

    const compiled = compileClientMap(map);

    expect(compiled.obstacles).toHaveLength(1);
    expect(compiled.obstacles[0].kind).toBe('House');
    expect(compiled.obstacles[0].npc).toBeUndefined();
  });

  it('carries each grid wall cell through as its own plain (kind/npc-less) obstacle outline', () => {
    const map = baseMapModel({
      grids: [
        {
          centerX: 50, centerY: 50, width: 100, height: 50, rotationDeg: 0, cellSize: 50,
          walls: [true, false],
        },
      ],
    });

    const compiled = compileClientMap(map);

    expect(compiled.obstacles).toHaveLength(1);
    expect(compiled.obstacles[0].points).toHaveLength(4);
    expect(compiled.obstacles[0].kind).toBeUndefined();
    expect(compiled.obstacles[0].npc).toBeUndefined();
  });

  describe('obstacles: group key', () => {
    const sq = (x) => [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }];

    it('numbers the groups 1..n in order of first appearance and leaves ungrouped obstacles without a key', () => {
      const map = baseMapModel({
        obstacleRects: [
          { centerX: 5, centerY: 5, width: 10, height: 10, rotationDeg: 0, kind: 'Wall', groupId: 'uuid-B' },
        ],
        obstaclePolygons: [
          { points: sq(20), kind: 'Building', groupId: 'uuid-A' },
          { points: sq(40), kind: 'Building' },
          { points: sq(60), kind: 'Building', groupId: 'uuid-B' },
          { points: sq(80), groupId: 'uuid-A' },
        ],
      });

      const { obstacles } = compileClientMap(map);

      expect(obstacles.map((o) => o.group)).toEqual([1, 2, undefined, 1, 2]);
      expect('group' in obstacles[2]).toBe(false);
    });

    it('writes the keys in a stable order: points, kind, npc, group', () => {
      const map = baseMapModel({ obstaclePolygons: [{ points: sq(0), kind: 'House', npc: 'Hunter', groupId: 'g' }] });

      const [entry] = compileClientMap(map).obstacles;

      expect(Object.keys(entry)).toEqual(['points', 'kind', 'npc', 'group']);
    });

    it('does not number a group that only vegetation holds, and compiles a map without groups byte-identically', () => {
      const withVeg = baseMapModel({
        obstaclePolygons: [
          { points: sq(0), kind: 'Forest', groupId: 'forest-group' },
          { points: sq(20), kind: 'Building', groupId: 'house-group' },
        ],
      });
      expect(compileClientMap(withVeg).obstacles.map((o) => o.group)).toEqual([1]);

      const plain = baseMapModel({ obstaclePolygons: [{ points: sq(0), kind: 'House' }], obstacleRects: [{ centerX: 50, centerY: 50, width: 20, height: 10, rotationDeg: 0 }] });
      expect(JSON.stringify(compileClientMap(plain).obstacles)).not.toContain('group');
    });

    it('ignores an empty or non-string groupId', () => {
      const map = baseMapModel({ obstaclePolygons: [{ points: sq(0), groupId: '' }, { points: sq(20), groupId: 7 }] });

      expect(compileClientMap(map).obstacles.every((o) => !('group' in o))).toBe(true);
    });
  });

  describe('ground: a polygon and a colour', () => {
    const square = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];

    it('writes exactly points and color, in that order', () => {
      const map = baseMapModel({ colorZones: [{ id: 'a', points: square, color: '#6f8a51' }, { id: 'b', points: square, color: '#808080' }] });

      const { ground } = compileClientMap(map);

      expect(ground).toHaveLength(2);
      expect(Object.keys(ground[0])).toEqual(['points', 'color']);
      expect(JSON.stringify(ground[0])).toBe(JSON.stringify({ points: square, color: '#6f8a51' }));
    });

    it('does not leak any other field of the colour zone (id, name, role, road, groupId ...)', () => {
      const map = baseMapModel({
        colorZones: [{ id: 'a', name: 'Meadow 1', role: 'patch', groupId: 'g', points: square, color: '#6f8a51', road: { path: [], width: 4 } }],
      });

      const [entry] = compileClientMap(map).ground;

      expect(Object.keys(entry)).toEqual(['points', 'color']);
    });

    it('never emits a stale material from an old source (plain object input)', () => {
      const map = baseMapModel({
        colorZones: [
          { id: 'a', points: square, color: '#6f8a51', material: 'meadow' },
          { id: 'b', points: square, color: '#c19667', material: 'none' },
          { id: 'c', points: square, color: '#111111', material: 7 },
        ],
      });

      const { ground } = compileClientMap(map);

      expect(ground.map((g) => 'material' in g)).toEqual([false, false, false]);
      expect(ground.map((g) => g.color)).toEqual(['#6f8a51', '#c19667', '#111111']);
    });

    it('the MapModel loader drops a stale material on colour zones and roads (an old source is migrated by reading it)', () => {
      const model = MapModel.fromJSON({
        mapId: 'm',
        name: 'M',
        colorZones: [
          { id: 'z1', name: 'Meadow', color: '#6f8a51', material: 'meadow', points: square },
          { id: 'z2', name: 'Road', color: '#c19667', material: 'dirt_road', points: square, road: { path: [{ x: 0, y: 0 }, { x: 10, y: 10 }], width: 4 } },
          { id: 'z3', name: 'Plain', color: '#222222', points: square },
        ],
      });

      expect(model.colorZones.some((z) => 'material' in z)).toBe(false);
      expect(JSON.stringify(model.toJSON())).not.toContain('material');
      expect(model.colorZones[1].road.width).toBe(4);
      const { ground } = compileClientMap(model);
      expect(ground.map((g) => g.color)).toEqual(['#6f8a51', '#c19667', '#222222']);
      expect(ground.some((g) => 'material' in g)).toBe(false);
    });

    it('emits the optional feather and edge after color, each only when present (a zone without them stays points + color)', () => {
      const map = baseMapModel({
        colorZones: [
          { id: 'a', points: square, color: '#6f8a51', edge: 0.4, feather: 96 },
          { id: 'b', points: square, color: '#c19667', feather: 0 },
          { id: 'c', points: square, color: '#111111', edge: 1.2 },
          { id: 'd', points: square, color: '#222222' },
          { id: 'r', points: square, color: '#c19667', feather: 56, edge: 1, road: { path: [{ x: 0, y: 0 }, { x: 10, y: 0 }], width: 4 } },
        ],
      });

      const { ground } = compileClientMap(map);

      expect(ground.map((g) => Object.keys(g))).toEqual([
        ['points', 'color', 'feather', 'edge'],
        ['points', 'color', 'feather'],
        ['points', 'color', 'edge'],
        ['points', 'color'],
        ['points', 'color', 'feather', 'edge'],
      ]);
      expect(ground.map((g) => [g.feather, g.edge])).toEqual([[96, 0.4], [0, undefined], [undefined, 1.2], [undefined, undefined], [56, 1]]);
    });

    it('never emits a feather or edge that is not a number in range (255 / 1.2 are the upper limits)', () => {
      const bad = [{ feather: -1 }, { feather: 256 }, { feather: '56' }, { feather: NaN }, { feather: null }, { edge: -0.1 }, { edge: 1.21 }, { edge: '1' }, { edge: Infinity }, { feather: 255, edge: 1.2 }];
      const map = baseMapModel({ colorZones: bad.map((b, i) => ({ id: `z${i}`, points: square, color: '#6f8a51', ...b })) });

      const { ground } = compileClientMap(map);

      expect(ground.map((g) => Object.keys(g).join())).toEqual([...bad.slice(0, -1).map(() => 'points,color'), 'points,color,feather,edge']);
    });

    it('the MapModel loader keeps feather and edge in range (key order of the source kept) and drops anything else; clone keeps them', () => {
      const model = MapModel.fromJSON({
        mapId: 'm',
        name: 'M',
        colorZones: [
          { id: 'z1', color: '#6f8a51', feather: 96, edge: 0.4, points: square },
          { id: 'z2', color: '#c19667', points: square, feather: 56, edge: 1, road: { path: [{ x: 0, y: 0 }, { x: 10, y: 10 }], width: 4 } },
          { id: 'z3', color: '#222222', points: square, feather: 300, edge: 'a' },
          { id: 'z4', color: '#333333', points: square, feather: -5, edge: 2 },
          { id: 'z5', color: '#444444', points: square, feather: null, edge: NaN },
        ],
      });

      expect(model.colorZones.map((z) => [z.feather, z.edge])).toEqual([[96, 0.4], [56, 1], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
      expect(model.colorZones.map((z) => 'feather' in z || 'edge' in z)).toEqual([true, true, false, false, false]);
      expect(Object.keys(model.colorZones[1])).toEqual(['id', 'color', 'points', 'feather', 'edge', 'road']);
      expect(model.clone().colorZones.map((z) => [z.feather, z.edge])).toEqual([[96, 0.4], [56, 1], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
      expect(compileClientMap(model).ground.map((g) => Object.keys(g).join())).toEqual(['points,color,feather,edge', 'points,color,feather,edge', 'points,color', 'points,color', 'points,color']);
    });
  });
});

describe('compileClientMap: drawn-look keys (visualKeys) and the map look', () => {
  const sq = (x) => [{ x, y: 0 }, { x: x + 10, y: 0 }, { x: x + 10, y: 10 }, { x, y: 10 }];

  it('visualKeys maps heightCm / depthCm to height / depth in the order color, height, depth', () => {
    expect(Object.keys(visualKeys({ color: '#a1b2c3', heightCm: 300, depthCm: -40 }))).toEqual(['color', 'height', 'depth']);
    expect(visualKeys({ color: '#a1b2c3', heightCm: 300.6, depthCm: -40.4 })).toEqual({ color: '#a1b2c3', height: 301, depth: -40 });
    // a rect's own `height` is geometry and never leaks into the key
    expect(visualKeys({ color: '#a1b2c3', height: 99, heightCm: 120 })).toEqual({ color: '#a1b2c3', height: 120 });
    expect(visualKeys({ color: '#a1b2c3', height: 99 })).toEqual({});
  });

  it('height only when above 0, depth 0 is kept, non-finite and non-number values are dropped', () => {
    expect(visualKeys({ color: '#111111', heightCm: 0, depthCm: 0 })).toEqual({ color: '#111111', depth: 0 });
    expect(visualKeys({ color: '#111111', heightCm: -5 })).toEqual({});
    expect(visualKeys({ color: '#111111', heightCm: 0.4 })).toEqual({});
    expect(visualKeys({ color: '#111111', heightCm: NaN, depthCm: Infinity })).toEqual({});
    expect(visualKeys({ color: '#111111', heightCm: '300', depthCm: null })).toEqual({});
  });

  it('colour rides along only for a drawn-look object (height, depth or kind Hole); otherwise it is the old output', () => {
    expect(visualKeys({ color: '#5a463a' })).toEqual({});
    expect(visualKeys({ kind: 'Rock', color: '#5a463a' })).toEqual({});
    expect(visualKeys({ kind: 'Hole', color: '#968663' })).toEqual({ color: '#968663' });
    expect(visualKeys({ kind: 'hole', color: '#968663' })).toEqual({ color: '#968663' });
    expect(visualKeys({ kind: 'Hole' })).toEqual({});
    expect(visualKeys({ kind: 'Hole', color: '' })).toEqual({});
    expect(visualKeys({ heightCm: 200 })).toEqual({ height: 200 }); // no colour authored: none invented
  });

  it('obstacle key order is points, kind, npc, color, height, depth, group; rects, polygons and grid cells all use the helper', () => {
    const map = baseMapModel({
      obstacleRects: [{ centerX: 5, centerY: 5, width: 10, height: 10, rotationDeg: 0, kind: 'House', npc: 'Hunter', color: '#aa0000', heightCm: 250, depthCm: 0, groupId: 'g1' }],
      obstaclePolygons: [
        { points: sq(20), kind: 'Hole', color: '#968663', depthCm: 0, groupId: 'g1' },
        { points: sq(40), kind: 'Rock', color: '#5a463a' }, // a stray colour of an ordinary obstacle: not emitted
      ],
      grids: [{ centerX: 50, centerY: 50, width: 100, height: 50, rotationDeg: 0, cellSize: 50, walls: [true, false], color: '#00aa00', heightCm: 180 }],
    });
    const o = compileClientMap(map).obstacles;
    expect(Object.keys(o[0])).toEqual(['points', 'kind', 'npc', 'color', 'height', 'depth', 'group']);
    expect(o[0]).toMatchObject({ color: '#aa0000', height: 250, depth: 0, group: 1 });
    expect(Object.keys(o[1])).toEqual(['points', 'kind', 'color', 'depth', 'group']);
    expect(Object.keys(o[2])).toEqual(['points', 'kind']);
    expect(Object.keys(o[3])).toEqual(['points', 'color', 'height']);
    for (const ob of o) for (const k of ['height', 'depth']) if (k in ob) expect(Number.isInteger(ob[k])).toBe(true);
  });

  it('a map without the new fields compiles to exactly the old key sets (nothing new appears)', () => {
    const map = baseMapModel({
      obstacleRects: [{ centerX: 5, centerY: 5, width: 10, height: 10, rotationDeg: 0, kind: 'House', npc: 'Hunter', color: '#aa0000', groupId: 'g' }],
      obstaclePolygons: [{ points: sq(20), kind: 'Rock', color: '#5a463a' }, { points: sq(40), color: '#123456' }],
      grids: [{ centerX: 50, centerY: 50, width: 100, height: 50, rotationDeg: 0, cellSize: 50, walls: [true, false], color: '#00aa00' }],
    });
    const compiled = compileClientMap(map);
    expect(compiled.obstacles.map((o) => Object.keys(o))).toEqual([['points', 'kind', 'npc', 'group'], ['points', 'kind'], ['points'], ['points']]);
    expect(Object.keys(compiled)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground']);
  });

  it('top-level look comes right after center, only when it is a non-empty string', () => {
    const cells = [[{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]];
    expect(Object.keys(compileClientMap(baseMapModel({ look: 'parchment' }), cells)).slice(0, 4)).toEqual(['mapId', 'name', 'center', 'look']);
    expect(compileClientMap(baseMapModel({ look: 'parchment' }), cells).look).toBe('parchment');
    expect('look' in compileClientMap(baseMapModel({ look: '' }), cells)).toBe(false);
    expect('look' in compileClientMap(baseMapModel(), cells)).toBe(false);
  });

  it('works from a real MapModel and the compact stringify has no trailing newline', () => {
    const m = new MapModel();
    m.look = 'parchment';
    m.addPolygon?.(sq(0));
    const text = JSON.stringify(compileClientMap(m));
    expect(text.endsWith('\n')).toBe(false);
    expect(JSON.parse(text).look).toBe('parchment');
  });
});
