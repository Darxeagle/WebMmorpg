import { describe, it, expect } from 'vitest';
import { MapModel } from '../src/model/MapModel.js';

describe('MapModel.moveToIndex (layers-list drag-and-drop reordering)', () => {
  it('moves a shape to an arbitrary position within its own kind\'s array', () => {
    const map = new MapModel();
    map.addColorZone([{ x: 0, y: 0 }], '#111');
    map.addColorZone([{ x: 1, y: 1 }], '#222');
    map.addColorZone([{ x: 2, y: 2 }], '#333');
    const [a, b, c] = map.colorZones;

    map.moveToIndex(a.id, 2); // drag "a" to the end
    expect(map.colorZones.map((z) => z.id)).toEqual([b.id, c.id, a.id]);
  });

  it('moves a shape toward the back', () => {
    const map = new MapModel();
    map.addColorZone([{ x: 0, y: 0 }], '#111');
    map.addColorZone([{ x: 1, y: 1 }], '#222');
    map.addColorZone([{ x: 2, y: 2 }], '#333');
    const [a, b, c] = map.colorZones;

    map.moveToIndex(c.id, 0); // drag "c" to the front of the array (= the back layer)
    expect(map.colorZones.map((z) => z.id)).toEqual([c.id, a.id, b.id]);
  });

  it('clamps an out-of-range index instead of throwing or corrupting the array', () => {
    const map = new MapModel();
    map.addColorZone([{ x: 0, y: 0 }], '#111');
    map.addColorZone([{ x: 1, y: 1 }], '#222');
    const [a, b] = map.colorZones;

    map.moveToIndex(a.id, 999);
    expect(map.colorZones.map((z) => z.id)).toEqual([b.id, a.id]);

    map.moveToIndex(a.id, -50);
    expect(map.colorZones.map((z) => z.id)).toEqual([a.id, b.id]);
  });

  it('reorders within the correct array for the shape\'s own kind, leaving other kinds untouched', () => {
    const map = new MapModel();
    map.addZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], 'Zone A', 'Generic');
    map.addZone([{ x: 2, y: 2 }, { x: 3, y: 2 }, { x: 3, y: 3 }], 'Zone B', 'Generic');
    map.addPoint({ x: 5, y: 5 }, 'Home', 'Home');
    const [zoneA] = map.zones;
    const pointsBefore = map.points.map((p) => p.id);

    map.moveToIndex(zoneA.id, 1);
    expect(map.zones.at(-1).id).toBe(zoneA.id);
    expect(map.points.map((p) => p.id)).toEqual(pointsBefore);
  });

  it('is a no-op for an unknown id', () => {
    const map = new MapModel();
    map.addColorZone([{ x: 0, y: 0 }], '#111');
    const before = map.colorZones.map((z) => z.id);

    expect(() => map.moveToIndex('does-not-exist', 0)).not.toThrow();
    expect(map.colorZones.map((z) => z.id)).toEqual(before);
  });
});

describe('MapModel add* methods default every kind to a nameable, empty name', () => {
  it('addRect/addPolygon/addGrid/addColorZone all start with name: \'\'', () => {
    const map = new MapModel();
    map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    map.addPolygon([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]);
    map.addGrid({ centerX: 0, centerY: 0, width: 50, height: 50 }, 50);
    map.addColorZone([{ x: 0, y: 0 }], '#7ec850');

    expect(map.obstacleRects[0].name).toBe('');
    expect(map.obstaclePolygons[0].name).toBe('');
    expect(map.grids[0].name).toBe('');
    expect(map.colorZones[0].name).toBe('');
  });

  it('addRect lets a caller-supplied name override the default', () => {
    const map = new MapModel();
    map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, name: 'Well House' });
    expect(map.obstacleRects[0].name).toBe('Well House');
  });
});

describe('MapModel rounds every coordinate/dimension to a whole number', () => {
  it('addRect rounds centerX/centerY/width/height/rotationDeg', () => {
    const map = new MapModel();
    map.addRect({ centerX: 10.4, centerY: 10.5, width: 20.6, height: 20.49, rotationDeg: 45.5 });
    const r = map.obstacleRects[0];
    expect(r).toMatchObject({ centerX: 10, centerY: 11, width: 21, height: 20, rotationDeg: 46 });
  });

  it('addPolygon rounds every point', () => {
    const map = new MapModel();
    map.addPolygon([{ x: 0.4, y: 0.6 }, { x: 10.5, y: 10.5 }]);
    expect(map.obstaclePolygons[0].points).toEqual([{ x: 0, y: 1 }, { x: 11, y: 11 }]);
  });

  it('addGrid rounds centerX/centerY and cellSize (width/height stay exact multiples of cellSize)', () => {
    const map = new MapModel();
    map.addGrid({ centerX: 5.6, centerY: 5.4, width: 100, height: 100 }, 25.4);
    const g = map.grids[0];
    expect(g.centerX).toBe(6);
    expect(g.centerY).toBe(5);
    expect(g.cellSize).toBe(25);
    expect(Number.isInteger(g.width)).toBe(true);
    expect(Number.isInteger(g.height)).toBe(true);
  });

  it('addZone/addColorZone round every point', () => {
    const map = new MapModel();
    map.addZone([{ x: 0.3, y: 0.7 }, { x: 5.5, y: 5.5 }, { x: 10.1, y: 0.9 }], 'Z', 'Generic');
    map.addColorZone([{ x: 0.2, y: 0.8 }], '#7ec850');
    expect(map.zones[0].points).toEqual([{ x: 0, y: 1 }, { x: 6, y: 6 }, { x: 10, y: 1 }]);
    expect(map.colorZones[0].points).toEqual([{ x: 0, y: 1 }]);
  });

  it('addPoint rounds x/y', () => {
    const map = new MapModel();
    map.addPoint({ x: 4.6, y: 4.4 }, 'Home', 'Home');
    expect(map.points[0]).toMatchObject({ x: 5, y: 4 });
  });

  it('fromJSON normalizes a legacy save with float coordinates on load', () => {
    const map = MapModel.fromJSON({
      obstacleRects: [{ id: 'r', centerX: 1.6, centerY: 1.4, width: 10.5, height: 10.5, rotationDeg: 0.5 }],
      obstaclePolygons: [{ id: 'p', points: [{ x: 1.5, y: 1.5 }] }],
      grids: [{ id: 'g', centerX: 1.6, centerY: 1.4, width: 100, height: 100, rotationDeg: 0, cellSize: 25.6, walls: [] }],
      zones: [{ id: 'z', name: 'Z', kind: 'Generic', points: [{ x: 1.5, y: 1.5 }] }],
      points: [{ id: 'pt', name: 'Home', kind: 'Home', x: 1.6, y: 1.4 }],
      colorZones: [{ id: 'c', name: '', color: '#fff', points: [{ x: 1.5, y: 1.5 }] }],
    });

    expect(map.obstacleRects[0]).toMatchObject({ centerX: 2, centerY: 1, width: 11, height: 11, rotationDeg: 1 });
    expect(map.obstaclePolygons[0].points).toEqual([{ x: 2, y: 2 }]);
    expect(map.grids[0]).toMatchObject({ centerX: 2, centerY: 1, cellSize: 26 });
    expect(map.zones[0].points).toEqual([{ x: 2, y: 2 }]);
    expect(map.points[0]).toMatchObject({ x: 2, y: 1 });
    expect(map.colorZones[0].points).toEqual([{ x: 2, y: 2 }]);
  });

  it('fromJSON leaves bakedObstacles untouched (Clipper-generated, not hand-positioned)', () => {
    const map = MapModel.fromJSON({
      bakedObstacles: [{ id: 'b', name: '', color: '#5a463a', points: [{ x: 1.23, y: 4.56 }], holes: [] }],
    });
    expect(map.bakedObstacles[0].points).toEqual([{ x: 1.23, y: 4.56 }]);
  });
});

describe('MapModel.addRoad (Part 1: hand-drawn decorative road)', () => {
  it('pushes into colorZones (not a separate array), with a road field and a strip polygon', () => {
    const map = new MapModel();
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20, '#888888');

    expect(map.colorZones).toHaveLength(1);
    expect(map.colorZones[0]).toBe(road);
    expect(road.name).toBe('Road');
    expect(road.color).toBe('#888888');
    expect(road.road).toEqual({ path: [{ x: 0, y: 0 }, { x: 100, y: 0 }], width: 20 });
    expect(road.points.length).toBeGreaterThan(0);
  });

  it('kindOf distinguishes road from an ordinary colorZone, purely for editor labeling', () => {
    const map = new MapModel();
    map.addColorZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], '#7ec850');
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 50, y: 0 }], 10, '#888');

    expect(map.kindOf(map.colorZones[0].id)).toBe('colorZone');
    expect(map.kindOf(road.id)).toBe('road');
  });

  it('rounds the centerline path and clamps width to a whole number >= 1', () => {
    const map = new MapModel();
    const road = map.addRoad([{ x: 0.4, y: 0.6 }, { x: 10.5, y: 0.5 }], 0.2, '#888');
    expect(road.road.path).toEqual([{ x: 0, y: 1 }, { x: 11, y: 1 }]);
    expect(road.road.width).toBe(1);
  });

  it('updateRoadWidth regenerates points from the STORED path, not from a hand-edited strip', () => {
    const map = new MapModel();
    const road = map.addRoad([{ x: 0, y: 0 }, { x: 200, y: 0 }], 20, '#888');
    const originalPoints = road.points.map((p) => ({ ...p }));

    // Simulate a manual vertex-drag on the strip itself.
    road.points[0] = { x: 9999, y: 9999 };

    map.updateRoadWidth(road.id, 40);
    expect(road.road.width).toBe(40);
    // Regenerated from the original centerline path, not from the hand-dragged point — so it should
    // look like a (wider) version of the original strip, not contain the hand-dragged coordinate.
    expect(road.points).not.toContainEqual({ x: 9999, y: 9999 });
    expect(road.points).not.toEqual(originalPoints); // it did actually change (wider strip)
  });

  it('updateRoadWidth is a no-op for an unknown id or a non-road colorZone id', () => {
    const map = new MapModel();
    const zone = map.addColorZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], '#7ec850');
    expect(() => map.updateRoadWidth('missing', 40)).not.toThrow();
    expect(() => map.updateRoadWidth(zone.id, 40)).not.toThrow();
    expect(zone.points).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]);
  });
});

describe('MapModel.groups (Part 2: generic shape-grouping primitive)', () => {
  it('addGroup stamps a matching groupId onto every member shape', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addGrid({ centerX: 100, centerY: 100, width: 50, height: 50 }, 50);

    const group = map.addGroup('My Group', [a.id, b.id]);
    expect(group.memberIds).toEqual([a.id, b.id]);
    expect(a.groupId).toBe(group.id);
    expect(b.groupId).toBe(group.id);
  });

  it('groupForShape finds the owning group by id', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const group = map.addGroup('G', [a.id]);
    expect(map.groupForShape(a.id)).toBe(group);

    const lone = map.addPoint({ x: 5, y: 5 }, 'P', 'Generic');
    expect(map.groupForShape(lone.id)).toBeNull();
  });

  it('setGroupMembers replaces membership wholesale and re-stamps groupId on the new set', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 20, centerY: 20, width: 10, height: 10 });
    const group = map.addGroup('G', [a.id]);

    map.setGroupMembers(group.id, [b.id]);
    expect(group.memberIds).toEqual([b.id]);
    expect(b.groupId).toBe(group.id);
  });

  it('removeGroup dissolves the grouping without deleting any member shape', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const group = map.addGroup('G', [a.id]);

    map.removeGroup(group.id);
    expect(map.groups).toEqual([]);
    expect(map.obstacleRects).toContain(a);
    expect(a.groupId).toBeUndefined();
  });

  it('removeById drops the deleted shape out of its group\'s memberIds, without touching the group otherwise', () => {
    const map = new MapModel();
    const a = map.addRect({ centerX: 0, centerY: 0, width: 10, height: 10 });
    const b = map.addRect({ centerX: 20, centerY: 20, width: 10, height: 10 });
    const group = map.addGroup('G', [a.id, b.id]);

    map.removeById(a.id);
    expect(group.memberIds).toEqual([b.id]);
    expect(map.groups).toHaveLength(1); // the group itself survives with fewer members
  });
});

describe('MapModel grid/zone optional color fields (Part 3 support)', () => {
  it('addGrid omits color entirely when not provided (no zero/default values written)', () => {
    const map = new MapModel();
    const grid = map.addGrid({ centerX: 0, centerY: 0, width: 50, height: 50 }, 50);
    expect('color' in grid).toBe(false);
  });

  it('addGrid sets color when the input rect carries one, and addGrid returns the created shape', () => {
    const map = new MapModel();
    const grid = map.addGrid({ centerX: 0, centerY: 0, width: 50, height: 50, color: '#8a6d4b' }, 50);
    expect(grid.color).toBe('#8a6d4b');
    expect(map.grids[0]).toBe(grid);
  });

  it('addZone omits color when not provided, and sets it when given', () => {
    const map = new MapModel();
    const plain = map.addZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], 'Z', 'Generic');
    expect('color' in plain).toBe(false);

    const colored = map.addZone([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], 'Plaza', 'Plaza', '#d8c398');
    expect(colored.color).toBe('#d8c398');
  });
});

describe('MapModel.look (the map-level drawing look)', () => {
  it('defaults to an empty string and is left out of toJSON, so a map without a look is byte-identical to before', () => {
    const map = new MapModel();
    expect(map.look).toBe('');
    expect('look' in map.toJSON()).toBe(false);
    expect(Object.keys(map.toJSON())).toEqual(['mapId', 'name', 'navMeshPadding', 'obstacleRects', 'obstaclePolygons', 'grids', 'zones', 'points', 'colorZones', 'navMesh', 'bakedObstacles', 'groups']);
    expect('look' in MapModel.fromJSON({ mapId: 'a', look: '' }).toJSON()).toBe(false);
  });

  it('is written right after name when set, read back by fromJSON, and survives clone', () => {
    const map = new MapModel();
    map.look = 'parchment';
    expect(Object.keys(map.toJSON()).slice(0, 3)).toEqual(['mapId', 'name', 'look']);
    const back = MapModel.fromJSON(JSON.parse(JSON.stringify(map.toJSON())));
    expect(back.look).toBe('parchment');
    expect(map.clone().look).toBe('parchment');
  });

  it('ignores a look that is not a string', () => {
    expect(MapModel.fromJSON({ look: 5 }).look).toBe('');
    expect(MapModel.fromJSON({ look: null }).look).toBe('');
  });
});

describe('MapModel colour zones: the optional feather / edge', () => {
  const sq = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];

  it('are kept when finite numbers in range (0 and the upper limits included) and survive a JSON round trip and clone', () => {
    const json = { mapId: 'a', colorZones: [{ id: 'z', color: '#112233', points: sq, feather: 0, edge: 1.2 }, { id: 'y', color: '#112233', points: sq, feather: 255, edge: 0 }] };
    const m = MapModel.fromJSON(json);
    expect(m.colorZones.map((z) => [z.feather, z.edge])).toEqual([[0, 1.2], [255, 0]]);
    expect(MapModel.fromJSON(JSON.parse(JSON.stringify(m.toJSON()))).colorZones).toEqual(m.colorZones);
    expect(m.clone().colorZones).toEqual(m.colorZones);
  });

  it('are dropped when out of range, not a number or not finite; the rest of the zone is untouched', () => {
    const m = MapModel.fromJSON({ mapId: 'a', colorZones: [{ id: 'z', name: 'n', color: '#112233', points: sq, feather: 256, edge: 1.3 }, { id: 'y', color: '#112233', points: sq, feather: '5', edge: null }, { id: 'x', color: '#112233', points: sq, feather: -1, edge: -0.01 }] });
    for (const z of m.colorZones) expect(Object.keys(z)).not.toEqual(expect.arrayContaining(['feather']));
    expect(m.colorZones.map((z) => 'edge' in z)).toEqual([false, false, false]);
    expect(m.colorZones[0]).toMatchObject({ id: 'z', name: 'n', color: '#112233' });
  });
});
