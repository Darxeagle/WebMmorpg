import { describe, it, expect } from 'vitest';
import { MapModel, KIND_TO_ARRAY } from '../src/model/MapModel.js';
import { compileClientMap } from '../src/navmesh/compileClientMap.js';
import { plainMap, decorAt, territorySquare } from './decorFixtures.js';

describe('MapModel decor', () => {
  it('starts empty and is not written by toJSON until it has an entry: maps without decor stay byte-identical', () => {
    const map = new MapModel();
    expect(map.decor).toEqual([]);
    expect(Object.keys(map.toJSON())).not.toContain('decor');
    expect(JSON.stringify(map.toJSON())).not.toMatch(/decor/);
  });

  it('writes the array between points and colorZones once it has an entry, and reads it back', () => {
    const map = new MapModel();
    map.addDecor('bush', { x: 10, y: 20 });
    const json = map.toJSON();
    const keys = Object.keys(json);
    expect(keys.indexOf('decor')).toBe(keys.indexOf('points') + 1);
    expect(keys.indexOf('colorZones')).toBe(keys.indexOf('decor') + 1);
    const back = MapModel.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(back.decor).toEqual(map.decor);
    expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(json));
  });

  it('round-trips a hand-written decor array exactly (every optional key, explicit false flags)', () => {
    const decor = [
      { id: 'a', type: 'haystack', x: 120, y: -455, color: '#b78c52', scale: 1.2, flip: true, name: 'Big stack', groupId: 'g1', passable: false, shootThrough: true },
      { id: 'b', type: 'bush', x: 0, y: 0 },
      { id: 'c', type: 'bush', x: 1, y: 1, passable: false, shootThrough: false },
    ];
    const loaded = MapModel.fromJSON({ decor });
    expect(loaded.decor).toEqual(decor);
    expect(loaded.toJSON().decor).toEqual(decor);
  });

  it('rounds x and y on load, like points', () => {
    const loaded = MapModel.fromJSON({ decor: [{ id: 'a', type: 'bush', x: 10.6, y: -3.4 }], points: [{ id: 'p', name: 'p', kind: 'k', x: 10.6, y: -3.4 }] });
    expect(loaded.decor[0]).toMatchObject({ x: 11, y: -3 });
    expect(loaded.points[0]).toMatchObject({ x: 11, y: -3 });
  });

  it('addDecor stores only what is set: no scale at 1, no flip unless true, flags only when given as booleans', () => {
    const map = new MapModel();
    expect(map.addDecor('bush', { x: 1.4, y: 2.6 })).toMatchObject({ type: 'bush', x: 1, y: 3 });
    expect(Object.keys(map.decor[0])).toEqual(['id', 'type', 'x', 'y']);
    const full = map.addDecor('haystack', { x: 0, y: 0 }, { color: '#aabbcc', scale: 1.234, flip: true, name: 'Stack', passable: false, shootThrough: true });
    expect(Object.keys(full)).toEqual(['id', 'type', 'x', 'y', 'color', 'scale', 'flip', 'name', 'passable', 'shootThrough']);
    expect(full.scale).toBe(1.23);
    const plain = map.addDecor('bush', { x: 0, y: 0 }, { scale: 1, flip: false, name: '', passable: undefined });
    expect(Object.keys(plain)).toEqual(['id', 'type', 'x', 'y']);
    expect(new Set(map.decor.map((d) => d.id)).size).toBe(3);
  });

  it('is a kind of its own: findById, kindOf, removeById, moveToIndex all know it', () => {
    expect(KIND_TO_ARRAY.decor).toBe('decor');
    const map = new MapModel();
    const a = map.addDecor('bush', { x: 0, y: 0 });
    const b = map.addDecor('bush', { x: 5, y: 5 });
    expect(map.findById(a.id)).toBe(a);
    expect(map.kindOf(a.id)).toBe('decor');
    map.moveToIndex(a.id, 1);
    expect(map.decor.map((d) => d.id)).toEqual([b.id, a.id]);
    map.removeById(a.id);
    expect(map.decor.map((d) => d.id)).toEqual([b.id]);
    expect(map.findById(a.id)).toBeNull();
    expect(map.kindOf(a.id)).toBeNull();
  });

  it('can be grouped: the group stamps its groupId on decor, removing the shape drops it from the group', () => {
    const map = new MapModel();
    const a = map.addDecor('bush', { x: 0, y: 0 });
    const b = map.addDecor('bush', { x: 5, y: 5 });
    const group = map.addGroup('hedge', [a.id, b.id]);
    expect(a.groupId).toBe(group.id);
    expect(map.groupForShape(b.id)).toBe(group);
    map.removeById(a.id);
    expect(map.groups[0].memberIds).toEqual([b.id]);
    map.removeGroup(group.id);
    expect(map.decor[0].groupId).toBeUndefined();
  });

  it('clone keeps decor', () => {
    const map = new MapModel();
    map.addDecor('bush', { x: 3, y: 4 }, { color: '#112233' });
    const copy = map.clone();
    expect(copy.decor).toEqual(map.decor);
    expect(copy.decor).not.toBe(map.decor);
  });
});

describe('compileClientMap decor', () => {
  const cells = [territorySquare(1000)];

  it('adds no key at all for a map without decor (the file is unchanged)', () => {
    expect(Object.keys(compileClientMap(plainMap(), cells))).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground']);
    expect(Object.keys(compileClientMap({ ...plainMap(), decor: undefined }, cells))).not.toContain('decor');
  });

  it('writes type, x, y, then color, scale, flip when present: no ids, no names, no flags', () => {
    const map = plainMap({
      decor: [
        decorAt('haystack', 120, -455, { color: '#b78c52', scale: 1.2, flip: true, name: 'n', groupId: 'g', passable: false, shootThrough: true }),
        decorAt('bush', 1, 2),
        decorAt('bush', 3, 4, { scale: 1, flip: false, color: '' }),
      ],
    });
    const client = compileClientMap(map, cells);
    expect(Object.keys(client)).toEqual(['mapId', 'name', 'center', 'obstacles', 'bakedObstacles', 'ground', 'decor']);
    expect(client.decor).toEqual([{ type: 'haystack', x: 120, y: -455, color: '#b78c52', scale: 1.2, flip: true }, { type: 'bush', x: 1, y: 2 }, { type: 'bush', x: 3, y: 4 }]);
    expect(Object.keys(client.decor[0])).toEqual(['type', 'x', 'y', 'color', 'scale', 'flip']);
  });

  it('keeps the order of the array and does not draw footprints as obstacles', () => {
    const map = plainMap({ decor: [decorAt('b', 9, 9), decorAt('a', 1, 1)] });
    const client = compileClientMap(map, cells);
    expect(client.decor.map((d) => d.type)).toEqual(['b', 'a']);
    expect(client.obstacles).toEqual([]);
    expect(client.bakedObstacles).toEqual([]);
  });
});
