// house.road: a road from the door of a house.add building to the nearest road, a child feature of the building; and the road.area magnet.

import { describe, it, expect } from 'vitest';
import { engine, failure } from './helpers.js';

const STREET = { op: 'road.add', as: 'street', name: 'Street', path: [[-900, 300], [900, 300]], width: 100, color: '#848a5a', edge: 1, feather: 56 };
const HOUSE = { op: 'house.add', as: 'h', name: 'Mill', at: [0, -80], w: 200, h: 120, wing: 'none', entrance: 'rect', bumps: 0, texture: 'none', porch: false, face: 'S', seed: 3 };
const ROAD = (extra = {}) => ({ op: 'house.road', as: 'hr', from: '@h', width: 56, ...extra });

describe('house.road', () => {
  it('runs from the doorstep to the nearest road, as a 3-tone stack, a child feature of the building', () => {
    const out = engine([STREET, HOUSE, ROAD()]);
    const tree = out.model.groups.map((g) => [g.genTag, g.genParent ?? null]);
    expect(tree).toEqual(expect.arrayContaining([['hr', 'h'], ['hr~body', 'hr'], ['hr~core', 'hr']]));
    const roads = out.model.colorZones.filter((z) => z.role === 'house-road');
    expect(roads.map((z) => z.name)).toEqual(['Mill Road', 'Mill Road body', 'Mill Road core']);
    expect(roads.map((z) => z.road.width)).toEqual([56, 43, 29]);
    expect(roads.map((z) => z.edge)).toEqual([1, 0, 0]);       // the ink rim on the outer edge only
    const door = out.model.obstaclePolygons.find((s) => s.name === 'Mill');
    const path = roads[0].road.path;
    expect(Math.hypot(path[0].x - door.entranceX, path[0].y - door.entranceY)).toBeLessThan(40);
    const last = path[path.length - 1];
    expect(Math.abs(last.y - 300)).toBeLessThan(20);       // it ends on the street's centre line
  });

  it('a "parent" you give wins over the building', () => {
    const out = engine([STREET, HOUSE, { op: 'colorZone.add', as: 'blk', name: 'Block', shape: { type: 'circle', at: [0, 0], r: 50 }, color: '#7a8a52' }, ROAD({ parent: '@blk' })]);
    expect(out.model.groups.find((g) => g.genTag === 'hr').genParent).toBe('blk');
  });

  it('fails without a building with a doorstep, and when there is no road to lead to', () => {
    expect(failure([STREET, { op: 'colorZone.add', as: 'z', name: 'Z', shape: { type: 'circle', at: [0, 0], r: 50 }, color: '#7a8a52' }, ROAD({ from: '@z' })]).message).toMatch(/no building made by house\.add/);
    expect(failure([HOUSE, ROAD()]).message).toMatch(/no road or road area/);
  });

  it('does not lead farther than its reach: a door with only a far road needs none', () => {
    const far = { ...HOUSE, at: [0, -600] };
    expect(failure([STREET, far, ROAD()]).message).toMatch(/over the reach of 300/);
    expect(engine([STREET, far, ROAD({ reach: 2000 })]).ok).toBe(true);
  });
});

describe('road paint order', () => {
  it('roads, house roads and road areas lie one above the ground (zoneOrder 1) unless told otherwise', () => {
    const area = { op: 'road.area', as: 'plaza', name: 'Place', shape: { type: 'points', points: [[-150, -150], [150, -150], [150, 150], [-150, 150]] } };
    const out = engine([STREET, { ...STREET, as: 'flat', name: 'Flat', path: [[-900, 600], [900, 600]], zoneOrder: 0 }, HOUSE, ROAD(), area]);
    const orderOf = (name) => out.model.colorZones.filter((z) => z.name.startsWith(name)).map((z) => z.order);
    expect(orderOf('Street')).toEqual([1]);
    expect(orderOf('Flat')).toEqual([0]);       // an explicit 0 opts out (the client file does not store it)
    expect(orderOf('Mill Road')).toEqual([1, 1, 1]);
    expect(orderOf('Place').length).toBeGreaterThanOrEqual(3);
    expect(orderOf('Place').every((o) => o === 1)).toBe(true);
  });
});

describe('road.area magnet', () => {
  const area = (extra = {}) => ({ op: 'road.area', as: 'plaza', name: 'Place', shape: { type: 'points', points: [[-150, -150], [150, -150], [150, 150], [-150, 150]] }, ...extra });
  const road = { op: 'road.add', as: 'r', name: 'Lane', path: [[400, 0], [1200, 0]], width: 100, color: '#848a5a', edge: 1, feather: 56 };
  const maxX = (ops) => Math.max(...engine(ops).model.colorZones.find((z) => z.name === 'Place').points.map((q) => q.x));

  it('grows towards a road near it so that the two meet; snap 0 or a far road leaves the area alone', () => {
    expect(maxX([road, area()])).toBeGreaterThan(380);
    expect(maxX([road, area({ snap: 0 })])).toBe(150);
    expect(maxX([{ ...road, path: [[900, 0], [1700, 0]] }, area()])).toBe(150);       // 750 away: out of the 240 reach
  });

  it('leaves a road that already overlaps the area alone, and the inner layers carry no ink rim', () => {
    const overlapping = engine([{ ...road, path: [[100, 0], [900, 0]] }, area()]);
    const place = overlapping.model.colorZones.filter((z) => z.name.startsWith('Place'));
    expect(place.map((z) => z.edge)).toEqual([1, 0, 0]);
    expect(Math.max(...place[0].points.map((q) => q.x))).toBe(150);
  });
});
