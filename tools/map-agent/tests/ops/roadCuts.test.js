// road.repel, road.trim and the `roads` param of rocks.mass / forest.grow; the parameters stored on a feature (genParams).

import { describe, it, expect } from 'vitest';
import { engine } from './helpers.js';

const WALL = { op: 'rect.add', as: 'w', w: 80, h: 600, at: [0, 0], kind: 'Wall' };
const ROAD = (extra = {}) => ({ op: 'road.add', as: 'r', name: 'R', path: [[-600, 40], [600, 40]], width: 60, color: '#b59b6a', ...extra });
const roads = (out) => out.model.colorZones.filter((z) => z.road);
const xs = (z) => z.road.path.map((p) => p.x);

describe('road.trim', () => {
  it('cuts a road where it meets a wall: two stacks, none touching the wall', () => {
    const out = engine([WALL, ROAD(), { op: 'road.trim', target: '@r', margin: 20, minLength: 60 }]);
    const rs = roads(out);
    expect(rs.length).toBe(2);
    for (const r of rs) expect(xs(r).every((x) => Math.abs(x) >= 60)).toBe(true);
  });
});

describe('road.repel', () => {
  it('moves a road that runs close beside a wall away from it and keeps the ends', () => {
    const out = engine([WALL, ROAD({ path: [[60, -600], [60, 0], [60, 600]] }), { op: 'road.repel', target: '@r', clearance: 90 }]);
    const [r] = roads(out);
    expect(r.road.path[0].y).toBe(-600);
    expect(r.road.path[r.road.path.length - 1].y).toBe(600);
    const mid = r.road.path.reduce((best, p) => (Math.abs(p.y) < Math.abs(best.y) ? p : best));
    expect(mid.x).toBeGreaterThanOrEqual(120);       // 40 (the wall edge) + the clearance, less the smoothing
  });
});

describe('the roads param of the generators', () => {
  it('rocks.mass builds its cells around a road: the road strip stays free of the rock', () => {
    const out = engine([ROAD({ path: [[-500, 0], [500, 0]], width: 80 }), { op: 'rocks.mass', as: 'm', name: 'M', seed: 2, layers: 1, roads: ['@r'], shape: { type: 'rect', cx: 0, cy: 0, w: 1000, h: 700 } }]);
    const inside = (p, ring) => {
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        if ((ring[i].y > p.y) !== (ring[j].y > p.y) && p.x < ((ring[j].x - ring[i].x) * (p.y - ring[i].y)) / (ring[j].y - ring[i].y) + ring[i].x) c = !c;
      }
      return c;
    };
    expect(out.model.obstaclePolygons.length).toBeGreaterThan(0);
    for (const o of out.model.obstaclePolygons) for (const x of [-300, 0, 300]) expect(inside({ x, y: 0 }, o.points)).toBe(false);
  }, 120000);
});

describe('genParams', () => {
  it('a feature group keeps the params its op ran with and the batch seed, its owned children do not', () => {
    const out = engine([{ op: 'tree.add', as: 't', at: [0, 0], r: 50, layers: 3, seed: 2 }]);
    const root = out.model.groups.find((g) => g.genTag === 't');
    expect(root.genParams.r).toBe(50);
    expect(root.genParams.seed).toBe(2);
    expect(root.genBatchSeed).toBeDefined();
    const child = out.model.groups.find((g) => g.genTag === 't~l2');
    expect(child.genParams).toBeUndefined();
  });
});
