import { describe, it, expect } from 'vitest';
import { FOREST_KIND, isForest } from '../src/model/vegetation.js';
import { MapModel } from '../src/model/MapModel.js';
import { collectObstaclePolygons, collectWallPolygons, collectMovementPolygons, collectSightPolygons, collectVegetationSources } from '../src/navmesh/obstacleUnion.js';
import { bakeObstacles, DEFAULT_BAKED_OBSTACLE_COLOR } from '../src/navmesh/bakeObstacles.js';
import { compileForests } from '../src/navmesh/compileVegetation.js';
import { compileClientMap } from '../src/navmesh/compileClientMap.js';
import { compileMap } from '../src/navmesh/compileMap.js';
import { signedArea } from '../src/navmesh/geometry.js';

// The forest is an obstacle POLYGON labelled kind "Forest". It leaves the drawn walls (bakeObstacles, client `obstacles`), comes out as the client file's
// `forests` (merged, holes filled, coloured), and keeps blocking through the ordinary movement and sight collectors (the server file does not change).

const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const area = (points) => Math.abs(signedArea(points));
const forest = (points, extra = {}) => ({ id: `f${points[0].x},${points[0].y}`, name: '', points, kind: FOREST_KIND, ...extra });
const plain = (points, extra = {}) => ({ id: `p${points[0].x},${points[0].y}`, name: '', points, ...extra });
const CELL = [sq(-1000, -1000, 3000)];

function mapOf(overrides = {}) {
  return { mapId: 'm', name: 'M', navMeshPadding: 10, obstacleRects: [], obstaclePolygons: [], grids: [], zones: [], points: [], colorZones: [], bakedObstacles: [], ...overrides };
}

describe('the forest predicate', () => {
  it('is the exact label "Forest" on a polygon (an obstacle with points)', () => {
    expect(FOREST_KIND).toBe('Forest');
    expect(isForest(forest(sq(0, 0, 10)))).toBe(true);
    for (const kind of ['forest', 'FOREST', 'Forest ', ' Forest', 'Thicket', '', undefined, null, 7]) expect(isForest(plain(sq(0, 0, 10), { kind })), String(kind)).toBe(false);
  });

  it('is never true for a rect or a grid, whatever the label', () => {
    expect(isForest({ id: 'r', centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0, kind: FOREST_KIND })).toBe(false);
    expect(isForest({ id: 'g', centerX: 0, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], kind: FOREST_KIND })).toBe(false);
    expect(isForest(undefined)).toBe(false);
    expect(isForest(null)).toBe(false);
  });
});

describe('collectors: a forest blocks like any obstacle but is not a drawn wall', () => {
  const model = mapOf({
    obstacleRects: [{ id: 'r', name: '', centerX: 500, centerY: 500, width: 100, height: 100, rotationDeg: 0, kind: FOREST_KIND }],
    obstaclePolygons: [plain(sq(0, 0, 100)), forest(sq(300, 0, 100))],
  });

  it('collectObstaclePolygons keeps it, collectWallPolygons leaves it out', () => {
    expect(collectObstaclePolygons(model)).toHaveLength(3);
    expect(collectWallPolygons(model)).toHaveLength(2); // the rect that carries the label is no forest: it stays a wall
    expect(collectVegetationSources(model, FOREST_KIND)).toHaveLength(1);
    expect(collectVegetationSources(model, FOREST_KIND)[0].source.id).toBe('f300,0');
  });

  it('movement and sight see it (no special case)', () => {
    expect(collectMovementPolygons(model)).toHaveLength(3);
    expect(collectSightPolygons(model)).toHaveLength(3);
  });

  it('its flags follow the one rule: passable leaves the navmesh set, shootThrough leaves the sight set (D7)', () => {
    const passable = mapOf({ obstaclePolygons: [forest(sq(0, 0, 100), { passable: true })] });
    expect(collectMovementPolygons(passable)).toHaveLength(0);
    expect(collectSightPolygons(passable)).toHaveLength(1);
    const through = mapOf({ obstaclePolygons: [forest(sq(0, 0, 100), { shootThrough: true })] });
    expect(collectMovementPolygons(through)).toHaveLength(1);
    expect(collectSightPolygons(through)).toHaveLength(0);
  });
});

describe('bakeObstacles (the editor bake)', () => {
  it('does not bake a forest, and does not merge a wall with it', () => {
    const baked = bakeObstacles(mapOf({ obstaclePolygons: [plain(sq(0, 0, 100)), forest(sq(50, 0, 100))] }));
    expect(baked).toHaveLength(1);
    expect(baked[0].points.map((p) => p.x).sort((a, b) => a - b)).toEqual([0, 0, 100, 100]); // the wall alone, not 0..150
  });

  it('a map of forests only bakes to nothing', () => {
    expect(bakeObstacles(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100)), forest(sq(500, 0, 100))] }))).toEqual([]);
  });
});

describe('compileClientMap: obstacles, bakedObstacles and the forests key', () => {
  it('a forest is not in `obstacles`, not in the baked obstacles, and is in `forests` with its colour', () => {
    const map = mapOf({
      obstaclePolygons: [plain(sq(0, 0, 100), { kind: 'Wall' }), forest(sq(300, 0, 200), { color: '#2b4725' })],
    });
    map.bakedObstacles = bakeObstacles(map);

    const client = compileClientMap(map, CELL);

    expect(client.obstacles).toHaveLength(1);
    expect(client.obstacles[0].kind).toBe('Wall');
    expect(client.bakedObstacles).toHaveLength(1);
    expect(client.bakedObstacles[0].color).toBe(DEFAULT_BAKED_OBSTACLE_COLOR);
    expect(client.forests).toHaveLength(1);
    expect(client.forests[0].color).toBe('#2b4725');
    expect(area(client.forests[0].points)).toBe(200 * 200);
    expect(Object.keys(client.forests[0])).toEqual(['points', 'color']);
  });

  it('the key comes after decor, in a fixed order', () => {
    const map = mapOf({ obstaclePolygons: [forest(sq(0, 0, 100))], decor: [{ id: 'd', type: 'bush', x: 5, y: 5 }] });
    expect(Object.keys(compileClientMap(map, CELL))).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'decor', 'forests']);
  });

  it('a forest alone leaves `obstacles` empty (nothing else is drawn as a wall)', () => {
    const client = compileClientMap(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100))] }), CELL);
    expect(client.obstacles).toEqual([]);
    expect(client.bakedObstacles).toEqual([]);
    expect(client.forests).toHaveLength(1);
  });

  it('a rect or a grid labelled Forest is an ordinary wall: no `forests` key', () => {
    const client = compileClientMap(mapOf({
      obstacleRects: [{ id: 'r', name: '', centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, kind: FOREST_KIND }],
      grids: [{ id: 'g', name: '', centerX: 500, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], kind: FOREST_KIND }],
    }), CELL);
    expect(client.obstacles).toHaveLength(2);
    expect(client.obstacles[0].kind).toBe(FOREST_KIND);
    expect('forests' in client).toBe(false);
  });

  it('a map without any forest compiles byte for byte as it did before (no `forests` key)', () => {
    const map = mapOf({
      obstacleRects: [{ id: 'r', name: '', centerX: 50, centerY: 50, width: 20, height: 10, rotationDeg: 0, kind: 'House', npc: 'Hunter' }],
      obstaclePolygons: [plain(sq(0, 0, 10), { kind: 'Thicket' })],
      colorZones: [{ id: 'z', points: sq(0, 0, 10), color: '#6f8a51' }],
      decor: [{ id: 'd', type: 'bush', x: 5, y: 6, scale: 1.2 }],
    });
    const rect = [{ x: 40, y: 45 }, { x: 60, y: 45 }, { x: 60, y: 55 }, { x: 40, y: 55 }];
    expect(JSON.stringify(compileClientMap(map, CELL))).toBe(JSON.stringify({
      mapId: 'm',
      name: 'M',
      center: { x: 500, y: 500 },
      obstacles: [{ points: rect, kind: 'House', npc: 'Hunter' }, { points: sq(0, 0, 10), kind: 'Thicket' }],
      bakedObstacles: [],
      ground: [{ points: sq(0, 0, 10), color: '#6f8a51' }],
      decor: [{ type: 'bush', x: 5, y: 6, scale: 1.2 }],
    }));
  });

  it('relabelling an obstacle to Forest leaves the server file byte-identical; the client file changes only in obstacles, bakedObstacles and forests', () => {
    const build = (kind) => {
      const map = mapOf({ obstaclePolygons: [plain(sq(0, 0, 200), { kind: 'Wall' }), plain(sq(500, 500, 300), { kind, color: '#2b4725' })] });
      map.bakedObstacles = bakeObstacles(map);
      return { server: JSON.stringify(compileMap(map, CELL)), client: compileClientMap(map, CELL) };
    };
    const before = build('Thicket');
    const after = build(FOREST_KIND);

    expect(after.server).toBe(before.server);
    const { obstacles, bakedObstacles, forests, ...rest } = after.client;
    const { obstacles: o0, bakedObstacles: b0, ...rest0 } = before.client;
    expect(rest).toEqual(rest0);
    expect(forests).toHaveLength(1);
    expect(obstacles).toHaveLength(o0.length - 1);
    expect(bakedObstacles.length).toBeLessThan(b0.length);
  });

  it('the forest still blocks in the server file: it is part of the sight union and carves the navmesh', () => {
    const map = mapOf({ obstaclePolygons: [forest(sq(400, 400, 200))] });
    const server = compileMap(map, CELL);
    const obstacleLayer = server.features.find((f) => f.properties.layer === 'obstacles').geometry.coordinates;
    const walkable = server.features.find((f) => f.properties.layer === 'walkable').geometry.coordinates;
    expect(obstacleLayer).toHaveLength(1);
    expect(obstacleLayer[0][0]).toHaveLength(5); // 4 corners + the closing point
    expect(walkable[0]).toHaveLength(2); // the outer ring and one hole (the forest + padding)
  });
});

describe('compileForests: the pieces', () => {
  it('two overlapping forests merge into one piece', () => {
    const forests = compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100)), forest(sq(60, 0, 100))] }));
    expect(forests).toHaveLength(1);
    expect(area(forests[0].points)).toBe(160 * 100);
  });

  it('forests that merely touch along an edge merge; separate ones stay separate, in a fixed order', () => {
    const forests = compileForests(mapOf({ obstaclePolygons: [forest(sq(500, 500, 50)), forest(sq(100, 0, 100)), forest(sq(0, 0, 100))] }));
    expect(forests).toHaveLength(2);
    expect(forests.map((f) => area(f.points))).toEqual([200 * 100, 50 * 50]); // sorted top to bottom: the touching pair first
  });

  it('a ring of forests becomes ONE solid piece: the hole is filled', () => {
    const ring = [forest(sq(0, 0, 40)), forest(sq(40, 0, 40)), forest(sq(80, 0, 40)), forest(sq(0, 40, 40)), forest(sq(80, 40, 40)), forest(sq(0, 80, 40)), forest(sq(40, 80, 40)), forest(sq(80, 80, 40))];
    const forests = compileForests(mapOf({ obstaclePolygons: ring }));
    expect(forests).toHaveLength(1);
    expect(area(forests[0].points)).toBe(120 * 120); // the 40x40 courtyard is part of the piece
    expect(forests[0]).not.toHaveProperty('holes');
  });

  it('a forest standing inside the filled courtyard is swallowed, not listed as a piece of its own', () => {
    const ring = [forest(sq(0, 0, 40)), forest(sq(40, 0, 40)), forest(sq(80, 0, 40)), forest(sq(0, 40, 40)), forest(sq(80, 40, 40)), forest(sq(0, 80, 40)), forest(sq(40, 80, 40)), forest(sq(80, 80, 40))];
    const forests = compileForests(mapOf({ obstaclePolygons: [...ring, forest(sq(50, 50, 20), { color: '#112233' })] }));
    expect(forests).toHaveLength(1);
    expect(area(forests[0].points)).toBe(120 * 120);
  });

  it('an invisible forest is not in `forests` (and not in the client obstacles either); the key is omitted when nothing visible is left', () => {
    const only = mapOf({ obstaclePolygons: [forest(sq(0, 0, 100), { invisible: true })] });
    expect(compileForests(only)).toEqual([]);
    const client = compileClientMap(only, CELL);
    expect('forests' in client).toBe(false);
    expect(client.obstacles).toEqual([]);
    const mixed = compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100), { invisible: true }), forest(sq(50, 0, 100))] }));
    expect(mixed).toHaveLength(1);
    expect(area(mixed[0].points)).toBe(100 * 100); // the visible one alone, not merged with the invisible one
  });

  it('polygons with fewer than 3 vertices are ignored', () => {
    expect(compileForests(mapOf({ obstaclePolygons: [forest([{ x: 0, y: 0 }, { x: 10, y: 10 }])] }))).toEqual([]);
  });

  it('a winding that is not clockwise merges like any other (normalised before the union)', () => {
    const forests = compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100)), forest([...sq(50, 0, 100)].reverse())] }));
    expect(forests).toHaveLength(1);
    expect(area(forests[0].points)).toBe(150 * 100);
  });

  describe('colour', () => {
    it('a merged piece takes the colour of its largest member by area', () => {
      const forests = compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 50), { color: '#111111' }), forest(sq(40, 0, 200), { color: '#222222' }), forest(sq(200, 150, 30), { color: '#333333' })] }));
      expect(forests).toHaveLength(1);
      expect(forests[0].color).toBe('#222222');
    });

    it('the largest member wins whatever the authoring order, and the first one wins an exact tie', () => {
      const big = forest(sq(0, 0, 100), { color: '#aaaaaa' });
      const small = forest(sq(90, 0, 50), { color: '#bbbbbb' });
      expect(compileForests(mapOf({ obstaclePolygons: [small, big] }))[0].color).toBe('#aaaaaa');
      const a = forest(sq(0, 0, 100), { color: '#aaaaaa' });
      const b = forest(sq(100, 0, 100), { color: '#bbbbbb' });
      expect(compileForests(mapOf({ obstaclePolygons: [a, b] }))[0].color).toBe('#aaaaaa');
      expect(compileForests(mapOf({ obstaclePolygons: [b, a] }))[0].color).toBe('#bbbbbb');
    });

    it('a member that is concave still counts with its own area (U shape against a small square on its arm)', () => {
      const u = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 70 }, { x: 70, y: 70 }, { x: 70, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
      const forests = compileForests(mapOf({ obstaclePolygons: [forest(sq(80, -10, 40), { color: '#999999' }), forest(u, { color: '#777777' })] }));
      expect(forests).toHaveLength(1);
      expect(forests[0].color).toBe('#777777');
    });

    it('without a colour the editor default obstacle colour is used; a colour is trimmed, lower-cased and a short hex expanded', () => {
      expect(compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 10))] }))[0].color).toBe(DEFAULT_BAKED_OBSTACLE_COLOR);
      expect(compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 10), { color: '' })] }))[0].color).toBe(DEFAULT_BAKED_OBSTACLE_COLOR);
      expect(compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 10), { color: ' #2B4725 ' })] }))[0].color).toBe('#2b4725');
      expect(compileForests(mapOf({ obstaclePolygons: [forest(sq(0, 0, 10), { color: '#ABC' })] }))[0].color).toBe('#aabbcc');
    });
  });

  describe('determinism', () => {
    const polys = () => [
      forest([{ x: 300, y: 300 }, { x: 420, y: 280 }, { x: 460, y: 380 }, { x: 330, y: 420 }], { color: '#101010' }),
      forest(sq(0, 0, 100), { color: '#202020' }),
      forest(sq(80, 40, 90), { color: '#303030' }),
      forest(sq(600, 0, 60), { color: '#404040' }),
    ];

    it('the output does not depend on the order the forests were authored in (bar the colour of an exact area tie)', () => {
      const a = compileForests(mapOf({ obstaclePolygons: polys() }));
      const b = compileForests(mapOf({ obstaclePolygons: polys().reverse() }));
      const c = compileForests(mapOf({ obstaclePolygons: [polys()[2], polys()[0], polys()[3], polys()[1]] }));
      expect(JSON.stringify(b)).toBe(JSON.stringify(a));
      expect(JSON.stringify(c)).toBe(JSON.stringify(a));
    });

    it('rings are clockwise and start at the topmost (then leftmost) vertex; pieces are sorted by that vertex', () => {
      const forests = compileForests(mapOf({ obstaclePolygons: polys() }));
      expect(forests.length).toBe(3);
      for (const f of forests) {
        expect(signedArea(f.points)).toBeGreaterThan(0);
        expect(f.points.every((p) => p.y > f.points[0].y || (p.y === f.points[0].y && p.x >= f.points[0].x))).toBe(true);
      }
      const starts = forests.map((f) => f.points[0]);
      expect(starts).toEqual([...starts].sort((p, q) => p.y - q.y || p.x - q.x));
    });
  });

  it('works on the real MapModel (fromJSON keeps kind, colour and the invisible flag)', () => {
    const model = MapModel.fromJSON({
      mapId: 'm',
      name: 'M',
      obstaclePolygons: [
        { id: 'a', name: 'North Wood', points: sq(0, 0, 100), kind: 'Forest', color: '#2b4725' },
        { id: 'b', name: 'Hidden', points: sq(500, 0, 100), kind: 'Forest', invisible: true },
        { id: 'c', name: 'Cliff', points: sq(900, 0, 100), kind: 'Cliff' },
      ],
    });
    const client = compileClientMap(model, CELL);
    expect(client.forests).toEqual([{ points: expect.any(Array), color: '#2b4725' }]);
    expect(client.obstacles.map((o) => o.kind)).toEqual(['Cliff']);
  });

  it('a Forest polygon round-trips through MapModel (kind, colour, invisible, name survive toJSON/fromJSON)', () => {
    const model = MapModel.fromJSON({ mapId: 'm', name: 'M', obstaclePolygons: [{ id: 'a', name: 'North Wood', points: sq(0, 0, 100), kind: 'Forest', color: '#2b4725', invisible: true }] });
    const back = MapModel.fromJSON(JSON.parse(JSON.stringify(model.toJSON())));
    expect(back.toJSON().obstaclePolygons).toEqual([{ id: 'a', name: 'North Wood', points: sq(0, 0, 100), kind: 'Forest', color: '#2b4725', invisible: true }]);
    expect(isForest(back.obstaclePolygons[0])).toBe(true);
  });
});
