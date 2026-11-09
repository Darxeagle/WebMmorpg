import { describe, it, expect } from 'vitest';
import { VEGETATION_KINDS, FOREST_KIND, BUSHES_KIND, vegetationKind, isVegetation, isForest, isBushes, carriesKindFlags } from '../src/model/vegetation.js';
import { collectObstaclePolygons, collectWallPolygons, collectMovementPolygons, collectSightPolygons, collectVegetationSources } from '../src/navmesh/obstacleUnion.js';
import { bakeObstacles } from '../src/navmesh/bakeObstacles.js';
import { compileVegetation, compileVegetationKind, compileForests, compileBushes } from '../src/navmesh/compileVegetation.js';
import { compileClientMap } from '../src/navmesh/compileClientMap.js';
import { compileMap } from '../src/navmesh/compileMap.js';
import { signedArea } from '../src/navmesh/geometry.js';

// The vegetation table (model/vegetation.js): one row per kind, a polygon with the exact label is vegetation of that kind, the compile writes one client file
// key per kind through the same union function, and a Bushes polygon that carries `passable` and `shootThrough` blocks nothing (the one flag rule; the server
// code is not involved). forest.test.js covers the forest side in depth; this file is about the table and about Bushes.

const sq = (x, y, s) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
const area = (points) => Math.abs(signedArea(points));
const poly = (kind, points, extra = {}) => ({ id: `${kind ?? 'p'}${points[0].x},${points[0].y}`, name: '', points, ...(kind ? { kind } : {}), ...extra });
const forest = (points, extra = {}) => poly(FOREST_KIND, points, extra);
const bushes = (points, extra = {}) => poly(BUSHES_KIND, points, { passable: true, shootThrough: true, ...extra });
const CELL = [sq(-1000, -1000, 3000)];

function mapOf(overrides = {}) {
  return { mapId: 'm', name: 'M', navMeshPadding: 10, obstacleRects: [], obstaclePolygons: [], grids: [], zones: [], points: [], colorZones: [], bakedObstacles: [], ...overrides };
}

describe('the vegetation table', () => {
  it('has one row per kind: the exact label, the client file key, the word, the flags it is meant to carry', () => {
    expect(Object.keys(VEGETATION_KINDS)).toEqual(['Forest', 'Bushes']);
    expect(FOREST_KIND).toBe('Forest');
    expect(BUSHES_KIND).toBe('Bushes');
    expect(VEGETATION_KINDS.Forest).toMatchObject({ kind: 'Forest', key: 'forests', word: 'forest', flags: { passable: false, shootThrough: false } });
    expect(VEGETATION_KINDS.Bushes).toMatchObject({ kind: 'Bushes', key: 'bushes', word: 'bushes', flags: { passable: true, shootThrough: true } });
    for (const [label, row] of Object.entries(VEGETATION_KINDS)) expect(row.kind).toBe(label);
  });

  it('is frozen: nobody adds a kind at run time', () => {
    expect(Object.isFrozen(VEGETATION_KINDS)).toBe(true);
    expect(Object.isFrozen(VEGETATION_KINDS.Bushes)).toBe(true);
    expect(Object.isFrozen(VEGETATION_KINDS.Bushes.flags)).toBe(true);
  });

  it('vegetationKind answers the row of the exact label on a polygon, null for everything else', () => {
    expect(vegetationKind(forest(sq(0, 0, 10)))).toBe(VEGETATION_KINDS.Forest);
    expect(vegetationKind(bushes(sq(0, 0, 10)))).toBe(VEGETATION_KINDS.Bushes);
    for (const kind of ['forest', 'bushes', 'Bush', 'Bushes ', ' Bushes', 'BUSHES', 'Forests', 'Thicket', '', undefined, null, 7]) {
      expect(vegetationKind(poly(undefined, sq(0, 0, 10), { kind })), String(kind)).toBe(null);
    }
    // labels that are properties of every object are not kinds
    for (const kind of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) expect(vegetationKind(poly(undefined, sq(0, 0, 10), { kind })), kind).toBe(null);
  });

  it('is never true for a rect or a grid, whatever the label, and never for nothing', () => {
    for (const kind of [FOREST_KIND, BUSHES_KIND]) {
      expect(isVegetation({ id: 'r', centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0, kind })).toBe(false);
      expect(isVegetation({ id: 'g', centerX: 0, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], kind })).toBe(false);
    }
    expect(isVegetation(undefined)).toBe(false);
    expect(isVegetation(null)).toBe(false);
  });

  it('isForest and isBushes are the per-kind views of the same table', () => {
    expect([isForest(forest(sq(0, 0, 10))), isBushes(forest(sq(0, 0, 10))), isVegetation(forest(sq(0, 0, 10)))]).toEqual([true, false, true]);
    expect([isForest(bushes(sq(0, 0, 10))), isBushes(bushes(sq(0, 0, 10))), isVegetation(bushes(sq(0, 0, 10)))]).toEqual([false, true, true]);
    expect(isBushes({ kind: BUSHES_KIND, centerX: 0, centerY: 0, width: 10, height: 10 })).toBe(false);
  });

  it('carriesKindFlags tells flags set by design from flags set by mistake', () => {
    expect(carriesKindFlags(bushes(sq(0, 0, 10)))).toBe(true);
    expect(carriesKindFlags(poly(BUSHES_KIND, sq(0, 0, 10)))).toBe(false); // no flags: it would block
    expect(carriesKindFlags(bushes(sq(0, 0, 10), { shootThrough: false }))).toBe(false);
    expect(carriesKindFlags(forest(sq(0, 0, 10)))).toBe(true);
    expect(carriesKindFlags(forest(sq(0, 0, 10), { passable: true }))).toBe(false);
    expect(carriesKindFlags(poly('Wall', sq(0, 0, 10), { passable: true }))).toBe(false);
    expect(carriesKindFlags({ ...bushes(sq(0, 0, 10)), points: undefined })).toBe(false); // a rect is never vegetation
    expect(carriesKindFlags(undefined)).toBe(false);
  });

  it('lists the near-miss spellings in lower case, none of which is an exact label', () => {
    for (const row of Object.values(VEGETATION_KINDS)) {
      expect(row.aliases.length).toBeGreaterThan(0);
      for (const alias of row.aliases) expect(alias).toBe(alias.toLowerCase());
      expect(row.aliases).not.toContain(row.kind);
    }
  });
});

describe('collectors: Bushes block like any obstacle unless they carry the flags, and are never a drawn wall', () => {
  const model = mapOf({ obstaclePolygons: [poly(null, sq(0, 0, 100)), forest(sq(300, 0, 100)), bushes(sq(600, 0, 100))] });

  it('collectWallPolygons leaves out both kinds; collectObstaclePolygons keeps them', () => {
    expect(collectObstaclePolygons(model)).toHaveLength(3);
    expect(collectWallPolygons(model)).toHaveLength(1);
    expect(collectVegetationSources(model, BUSHES_KIND)).toHaveLength(1);
    expect(collectVegetationSources(model, BUSHES_KIND)[0].source.id).toBe('Bushes600,0');
    expect(collectVegetationSources(model, FOREST_KIND)).toHaveLength(1);
  });

  it('a Bushes with passable AND shootThrough is in neither the movement set nor the sight set', () => {
    expect(collectMovementPolygons(model)).toHaveLength(2); // the wall and the forest
    expect(collectSightPolygons(model)).toHaveLength(2);
  });

  it('a Bushes without the flags blocks both (the label alone changes nothing); with one flag it blocks the other', () => {
    const bare = mapOf({ obstaclePolygons: [poly(BUSHES_KIND, sq(0, 0, 100))] });
    expect(collectMovementPolygons(bare)).toHaveLength(1);
    expect(collectSightPolygons(bare)).toHaveLength(1);
    const walk = mapOf({ obstaclePolygons: [poly(BUSHES_KIND, sq(0, 0, 100), { passable: true })] });
    expect(collectMovementPolygons(walk)).toHaveLength(0);
    expect(collectSightPolygons(walk)).toHaveLength(1);
    const see = mapOf({ obstaclePolygons: [poly(BUSHES_KIND, sq(0, 0, 100), { shootThrough: true })] });
    expect(collectMovementPolygons(see)).toHaveLength(1);
    expect(collectSightPolygons(see)).toHaveLength(0);
  });

  it('bakeObstacles does not bake Bushes and does not merge a wall with them', () => {
    const baked = bakeObstacles(mapOf({ obstaclePolygons: [poly(null, sq(0, 0, 100)), bushes(sq(50, 0, 100))] }));
    expect(baked).toHaveLength(1);
    expect(baked[0].points.map((p) => p.x).sort((a, b) => a - b)).toEqual([0, 0, 100, 100]);
    expect(bakeObstacles(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 100)), forest(sq(500, 0, 100))] }))).toEqual([]);
  });
});

describe('compileClientMap: the bushes key', () => {
  it('a Bushes polygon is not in `obstacles`, not in the baked obstacles, and is in `bushes` with its colour (and not in `forests`)', () => {
    const map = mapOf({ obstaclePolygons: [poly('Wall', sq(0, 0, 100)), bushes(sq(300, 0, 200), { color: '#4b6b35' })] });
    map.bakedObstacles = bakeObstacles(map);
    const client = compileClientMap(map, CELL);
    expect(client.obstacles).toHaveLength(1);
    expect(client.obstacles[0].kind).toBe('Wall');
    expect(client.bakedObstacles).toHaveLength(1);
    expect(client.bushes).toHaveLength(1);
    expect(client.bushes[0].color).toBe('#4b6b35');
    expect(area(client.bushes[0].points)).toBe(200 * 200);
    expect(Object.keys(client.bushes[0])).toEqual(['points', 'color']);
    expect('forests' in client).toBe(false);
  });

  it('the keys come after decor in the order of the table: forests, then bushes; a key only for a kind that is there', () => {
    const decor = [{ id: 'd', type: 'bush', x: 5, y: 5 }];
    const both = compileClientMap(mapOf({ obstaclePolygons: [bushes(sq(500, 0, 100)), forest(sq(0, 0, 100))], decor }), CELL);
    expect(Object.keys(both)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'decor', 'forests', 'bushes']);
    expect(Object.keys(compileClientMap(mapOf({ obstaclePolygons: [bushes(sq(500, 0, 100))] }), CELL))).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'bushes']);
    expect(Object.keys(compileClientMap(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100))] }), CELL))).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'forests']);
  });

  it('a Forest and a Bushes that overlap stay in their own keys, each piece covering its whole polygon', () => {
    const client = compileClientMap(mapOf({ obstaclePolygons: [forest(sq(0, 0, 200), { color: '#111111' }), bushes(sq(100, 100, 200), { color: '#222222' })] }), CELL);
    expect(client.forests).toHaveLength(1);
    expect(client.bushes).toHaveLength(1);
    expect(area(client.forests[0].points)).toBe(200 * 200);
    expect(area(client.bushes[0].points)).toBe(200 * 200);
    expect([client.forests[0].color, client.bushes[0].color]).toEqual(['#111111', '#222222']);
  });

  it('a rect or a grid labelled Bushes is an ordinary wall: no `bushes` key', () => {
    const client = compileClientMap(mapOf({
      obstacleRects: [{ id: 'r', name: '', centerX: 0, centerY: 0, width: 100, height: 100, rotationDeg: 0, kind: BUSHES_KIND }],
      grids: [{ id: 'g', name: '', centerX: 500, centerY: 0, width: 40, height: 20, rotationDeg: 0, cellSize: 20, walls: [true, false], kind: BUSHES_KIND }],
    }), CELL);
    expect(client.obstacles).toHaveLength(2);
    expect('bushes' in client).toBe(false);
  });

  it('a map without Bushes compiles byte for byte as it did before (a forest map gains no key)', () => {
    const map = mapOf({
      obstaclePolygons: [poly('Thicket', sq(0, 0, 10)), forest(sq(300, 0, 100), { color: '#2b4725' })],
      colorZones: [{ id: 'z', points: sq(0, 0, 10), color: '#6f8a51' }],
      decor: [{ id: 'd', type: 'bush', x: 5, y: 6, scale: 1.2 }],
    });
    const client = compileClientMap(map, CELL);
    expect(JSON.stringify(client)).toBe(JSON.stringify({
      mapId: 'm',
      name: 'M',
      center: { x: 500, y: 500 },
      obstacles: [{ points: sq(0, 0, 10), kind: 'Thicket' }],
      bakedObstacles: [],
      ground: [{ points: sq(0, 0, 10), color: '#6f8a51' }],
      decor: [{ type: 'bush', x: 5, y: 6, scale: 1.2 }],
      forests: client.forests,
    }));
    expect(client.forests).toEqual(compileForests(map));
  });

  it('an invisible Bushes is not a piece (and still not a wall)', () => {
    const client = compileClientMap(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 100), { invisible: true })] }), CELL);
    expect(client.obstacles).toEqual([]);
    expect('bushes' in client).toBe(false);
  });
});

describe('the server file: Bushes with the flags leave the map walkable and see-through', () => {
  const layers = (server) => Object.fromEntries(server.features.map((f) => [f.properties.layer, f.geometry.coordinates]));

  it('no sight blocker and no hole in the walkable area; the same file as with no obstacle at all', () => {
    const withBushes = compileMap(mapOf({ obstaclePolygons: [bushes(sq(400, 400, 200))] }), CELL);
    const empty = compileMap(mapOf(), CELL);
    expect(JSON.stringify(withBushes)).toBe(JSON.stringify(empty));
    expect((layers(withBushes).obstacles ?? [])).toHaveLength(0);
    expect(layers(withBushes).walkable[0]).toHaveLength(1); // the outer ring alone
  });

  it('without the flags the same polygon blocks like a wall: a sight blocker and a hole', () => {
    const server = compileMap(mapOf({ obstaclePolygons: [poly(BUSHES_KIND, sq(400, 400, 200))] }), CELL);
    expect(layers(server).obstacles).toHaveLength(1);
    expect(layers(server).walkable[0]).toHaveLength(2);
  });

  it('relabelling a flagged obstacle to Bushes leaves the server file byte-identical; the client file changes only in obstacles and bushes', () => {
    const build = (kind) => {
      const map = mapOf({ obstaclePolygons: [poly('Wall', sq(0, 0, 200)), poly(kind, sq(500, 500, 300), { color: '#4b6b35', passable: true, shootThrough: true })] });
      map.bakedObstacles = bakeObstacles(map);
      return { server: JSON.stringify(compileMap(map, CELL)), client: compileClientMap(map, CELL) };
    };
    const before = build('Thicket');
    const after = build(BUSHES_KIND);
    expect(after.server).toBe(before.server);
    const { obstacles, bakedObstacles, bushes: pieces, ...rest } = after.client;
    const { obstacles: o0, bakedObstacles: b0, ...rest0 } = before.client;
    expect(rest).toEqual(rest0);
    expect(pieces).toHaveLength(1);
    expect(obstacles).toHaveLength(o0.length - 1);
    expect(bakedObstacles.length).toBeLessThan(b0.length);
  });
});

describe('compileVegetation: one union per kind', () => {
  it('gives only the keys of the kinds that have a visible piece, in table order, [] per kind when none', () => {
    expect(compileVegetation(mapOf())).toEqual({});
    expect(Object.keys(compileVegetation(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 50)), forest(sq(200, 0, 50))] })))).toEqual(['forests', 'bushes']);
    expect(compileVegetationKind(mapOf({ obstaclePolygons: [forest(sq(0, 0, 50))] }), BUSHES_KIND)).toEqual([]);
    expect(compileBushes(mapOf({ obstaclePolygons: [forest(sq(0, 0, 50))] }))).toEqual([]);
  });

  it('merges overlapping Bushes into one piece, keeps the apart ones apart, and a Forest touching a Bushes does not merge with it', () => {
    const merged = compileBushes(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 100)), bushes(sq(60, 0, 100)), bushes(sq(500, 500, 50))] }));
    expect(merged.map((p) => Math.round(area(p.points)))).toEqual([16000, 2500]);
    const mixed = compileVegetation(mapOf({ obstaclePolygons: [forest(sq(0, 0, 100)), bushes(sq(100, 0, 100))] }));
    expect(mixed.forests).toHaveLength(1);
    expect(mixed.bushes).toHaveLength(1);
    expect(Math.round(area(mixed.forests[0].points))).toBe(10000);
    expect(Math.round(area(mixed.bushes[0].points))).toBe(10000);
  });

  it('fills the holes of a thicket like those of a forest, and a thicket inside a ring of forest stays a piece of its own key', () => {
    const hollow = [
      bushes(sq(0, 0, 100)), bushes(sq(100, 0, 100)), bushes(sq(200, 0, 100)),
      bushes(sq(0, 100, 100)), bushes(sq(200, 100, 100)),
      bushes(sq(0, 200, 100)), bushes(sq(100, 200, 100)), bushes(sq(200, 200, 100)),
    ];
    const pieces = compileBushes(mapOf({ obstaclePolygons: hollow }));
    expect(pieces).toHaveLength(1);
    expect(Math.round(area(pieces[0].points))).toBe(90000); // the 100 x 100 hole is filled
    const inside = compileVegetation(mapOf({ obstaclePolygons: [...hollow.map((h) => ({ ...h, kind: FOREST_KIND })), bushes(sq(120, 120, 60))] }));
    expect(inside.forests).toHaveLength(1);
    expect(inside.bushes).toHaveLength(1);
    expect(Math.round(area(inside.bushes[0].points))).toBe(3600);
  });

  it('takes the colour of the largest member, normalised, and the default colour when there is none', () => {
    const [piece] = compileBushes(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 40), { color: '#111111' }), bushes(sq(30, 0, 200), { color: ' #ABC ' })] }));
    expect(piece.color).toBe('#aabbcc');
    expect(compileBushes(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 40))] }))[0].color).toBe('#5a463a');
  });

  it('does not depend on the order the polygons were authored in', () => {
    const polys = () => [bushes(sq(0, 0, 100)), bushes(sq(60, 0, 100)), bushes(sq(500, 500, 50)), bushes(sq(-300, 200, 80), { color: '#123456' })];
    const a = compileBushes(mapOf({ obstaclePolygons: polys() }));
    const b = compileBushes(mapOf({ obstaclePolygons: polys().reverse() }));
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  });

  it('ignores a degenerate or an invisible polygon', () => {
    expect(compileBushes(mapOf({ obstaclePolygons: [bushes([{ x: 0, y: 0 }, { x: 10, y: 10 }])] }))).toEqual([]);
    expect(compileBushes(mapOf({ obstaclePolygons: [bushes(sq(0, 0, 100), { invisible: true }), bushes(sq(50, 0, 100))] }))).toHaveLength(1);
  });
});
