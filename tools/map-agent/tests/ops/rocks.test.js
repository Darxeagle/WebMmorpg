// rocks.mass: a rock mass from the Voronoi cells that lie in the rocks zone and miss the passages: the bottom floor an obstacle mass (kind Rock) drawn like a wall, the floors above ground zones.

import { describe, it, expect } from 'vitest';
import { engine } from './helpers.js';
import { booleanRegions } from '../../lib/geom/clip.js';
import { exPolygonArea, toRegion } from '../../lib/geom/poly.js';
import { compileClientMap } from '../../../map-editor/src/navmesh/compileClientMap.js';

const ROCKS = { type: 'points', points: [[-700, -500], [700, -500], [700, 500], [-700, 500]] };
const PASSAGE = { type: 'rect', cx: 0, cy: 0, w: 1000, h: 120, rot: 0 };
const OP = { op: 'rocks.mass', as: 'r', name: 'Cliffs', shape: ROCKS, passages: [PASSAGE], seed: 4, heightCm: 500, layers: 1 };

const inside = (p, ring) => {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    if ((ring[i].y > p.y) !== (ring[j].y > p.y) && p.x < ((ring[j].x - ring[i].x) * (p.y - ring[i].y)) / (ring[j].y - ring[i].y) + ring[i].x) c = !c;
  }
  return c;
};
const floorsOf = (out) => ['Cliffs', 'Cliffs layer 2', 'Cliffs layer 3', 'Cliffs layer 4'].map((n) => [
  ...out.model.obstaclePolygons.filter((o) => o.name === n),
  ...out.model.colorZones.filter((z) => z.name === n),
]).filter((list) => list.length > 0);

describe('rocks.mass', () => {
  it('one floor is an obstacle mass of kind Rock with a height, no ground zones, deterministic per seed', () => {
    const a = engine([OP]);
    expect(a.model.colorZones.filter((z) => z.name?.startsWith('Cliffs'))).toHaveLength(0);
    expect(a.model.obstaclePolygons.length).toBeGreaterThan(0);
    for (const o of a.model.obstaclePolygons) {
      expect(o.kind).toBe('Rock');
      expect(o.heightCm).toBe(500);
      expect(o.invisible).toBeFalsy();
    }
    const sig = (out) => JSON.stringify(out.model.obstaclePolygons.map((s) => s.points.length));
    expect(sig(engine([OP]))).toBe(sig(a));
    expect(sig(engine([{ ...OP, seed: 5 }]))).not.toBe(sig(a));
  }, 120000);

  it('never cuts into a passage: no part of the rock covers its middle line', () => {
    const out = engine([OP]);
    for (const s of out.model.obstaclePolygons) {
      for (const x of [-400, -200, 0, 200, 400]) expect(inside({ x, y: 0 }, s.points)).toBe(false);
    }
  }, 120000);

  it('takes a cell only if a quarter of it lies in the rocks zone: the rock stays near the zone', () => {
    const out = engine([{ ...OP, passages: [] }]);
    const xs = out.model.obstaclePolygons.flatMap((s) => s.points.map((p) => p.x));
    expect(Math.max(...xs)).toBeLessThan(700 + 200);
    expect(Math.min(...xs)).toBeGreaterThan(-700 - 200);
  }, 120000);

  it('joins a thin strip into one piece with bridges of smaller cells', () => {
    const strip = { op: 'rocks.mass', as: 's', name: 'Strip', shape: { type: 'rect', cx: 0, cy: 0, w: 1200, h: 90, rot: 10 }, seed: 3, layers: 1 };
    const out = engine([strip]);
    const parts = out.model.obstaclePolygons.filter((o) => o.name === 'Strip');
    expect(parts.length).toBeGreaterThan(0);
    const union = booleanRegions('union', parts.map((o) => toRegion(o.points)));
    expect(union).toHaveLength(1);
  }, 120000);

  it('makes floors while they fit: higher, lighter by one constant step, only the bottom blocks, each inside the one below', () => {
    const out = engine([{ ...OP, heightCm: 80, layers: 6 }]);
    const floors = floorsOf(out);
    expect(floors.length).toBeGreaterThanOrEqual(2);
    // the bottom is the wall, the floors above are colour zones with no ink line and no relaxation
    expect(out.model.obstaclePolygons.every((o) => o.name === 'Cliffs')).toBe(true);
    const colourZones = out.model.colorZones.filter((z) => z.name.startsWith('Cliffs layer'));
    expect(colourZones.length).toBeGreaterThan(0);
    expect(colourZones.every((z) => z.relax === 0 && z.outline === undefined)).toBe(true);
    const heights = floors.map((list) => list[0].heightCm ?? list[0].height);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(new Set(heights).size).toBe(heights.length);
    expect(heights).toEqual(heights.map((_, k) => 80 * (k + 1)));       // heightCm is the height of ONE floor
    const light = floors.map((list) => {
      const n = parseInt((list[0].color ?? '#000000').slice(1), 16);
      return ((n >> 16) & 255) + ((n >> 8) & 255) + (n & 255);
    });
    for (let k = 1; k < light.length; k++) expect(light[k]).toBeGreaterThan(light[k - 1]);
    // the same colour step per floor whatever the number of floors: the second floor of two floors is the second floor of six
    const two = floorsOf(engine([{ ...OP, heightCm: 80, layers: 2 }]));
    expect(two[1][0].color).toBe(floors[1][0].color);
    for (let k = 1; k < floors.length; k++) {
      const upper = floors[k].map((z) => toRegion(z.points));
      const lower = floors[k - 1].map((z) => toRegion(z.points));
      const out2 = booleanRegions('difference', upper, lower).reduce((n, ex) => n + exPolygonArea(ex), 0);
      expect(out2).toBeLessThan(1);
    }
  }, 240000);

  it('writes the look overrides into the client file: feather and wobble on the wall, relax 0 on the floors above', () => {
    const out = engine([{ ...OP, layers: 3 }]);
    const client = compileClientMap(out.model, []);
    const wall = client.obstacles.find((o) => o.kind === 'Rock');
    expect(wall.wobble).toBe(6);
    expect(wall.feather).toBe(0);
    const up = client.ground.filter((z) => z.relax === 0);
    expect(up.length).toBeGreaterThan(0);
    expect(up.every((z) => z.wobble === 6)).toBe(true);
  }, 120000);
});
