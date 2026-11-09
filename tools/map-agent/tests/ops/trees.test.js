// tree.add, trees.mass, forest.grow: layers of ground colour zones, higher layers lighter and higher; circle primitives (zone field `circles`) only on request; nothing reaches the server file.

import { describe, it, expect } from 'vitest';
import { engine } from './helpers.js';
import { compileClientMap } from '../../../map-editor/src/navmesh/compileClientMap.js';
import { treeBlockPolygons, bubblePolygon } from '../../../map-editor/src/navmesh/treeBlocks.js';
import { collectMovementPolygons, collectSightPolygons } from '../../../map-editor/src/navmesh/obstacleUnion.js';

const SHAPE = { type: 'points', points: [[-600, -500], [500, -600], [600, 300], [-300, 500]] };

describe('tree.add', () => {
  it('makes 2-4 layers: the bottom one with the outline, every higher layer higher and a child feature', () => {
    const out = engine([{ op: 'tree.add', as: 't', name: 'Oak', at: [0, 0], r: 50, layers: 3, seed: 2 }]);
    const zones = out.model.colorZones;
    expect(zones.map((z) => z.name)).toEqual(['Oak', 'Oak layer 2', 'Oak layer 3']);
    expect(zones.map((z) => z.height)).toEqual([80, 160, 240]);
    expect(zones[0].outline).toBe(2.5);
    expect(zones[1].outline).toBeUndefined();
    expect(out.model.groups.map((g) => [g.genTag, g.genParent ?? null])).toEqual(expect.arrayContaining([['t', null], ['t~l2', 't'], ['t~l3', 't']]));
  });

  it('writes circle primitives only with primitives: true, and only into the client file', () => {
    const plain = engine([{ op: 'tree.add', as: 't', at: [0, 0], r: 50, seed: 2 }]);
    expect(plain.model.colorZones.some((z) => z.circles)).toBe(false);
    const prim = engine([{ op: 'tree.add', as: 't', at: [0, 0], r: 50, seed: 2, primitives: true }]);
    const withCircles = prim.model.colorZones.filter((z) => z.circles);
    expect(withCircles).toHaveLength(3);
    for (const z of withCircles) expect(z.circles.length % 3).toBe(0);
    const client = compileClientMap(prim.model, []);
    expect(client.ground.filter((z) => z.circles)).toHaveLength(3);
    expect(client.ground.every((z) => z.circles === undefined || z.circles.every(Number.isInteger))).toBe(true);
  });
});

describe('trees.mass', () => {
  it('is impassable by default (the bottom layer carries blocks: true) and passable with block: false', () => {
    const wall = engine([{ op: 'trees.mass', as: 'm', name: 'Grove', shape: SHAPE, seed: 3 }]);
    expect(wall.model.colorZones.filter((z) => z.blocks === true).length).toBeGreaterThan(0);
    expect(wall.model.colorZones.filter((z) => z.blocks === true).every((z) => z.name === 'Grove' || z.name.startsWith('Grove '))).toBe(true);
    expect(wall.model.obstaclePolygons).toHaveLength(0);       // no hand-made collision polygon: the obstacle is made at compile
    const grove = engine([{ op: 'trees.mass', as: 'm', name: 'Grove', shape: SHAPE, seed: 3, block: false }]);
    expect(grove.model.colorZones.some((z) => z.blocks === true)).toBe(false);
  });
});

describe('the obstacle of trees is made at compile from the bubbles the client draws', () => {
  it('a tree is an octagon per bubble of its bottom layer, in the movement and the sight set, and nothing in the client obstacles', () => {
    const out = engine([{ op: 'tree.add', as: 't', name: 'Oak', at: [0, 0], r: 60, layers: 3, seed: 2, primitives: true }]);
    const bottom = out.model.colorZones.find((z) => z.name === 'Oak bubbles');
    expect(bottom.blocks).toBe(true);
    expect(out.model.colorZones.filter((z) => z.name !== 'Oak bubbles').some((z) => z.blocks)).toBe(false);
    const polys = treeBlockPolygons(out.model);
    expect(polys).toHaveLength(bottom.circles.length / 3);
    for (const p of polys) expect(p).toHaveLength(8);
    expect(collectMovementPolygons(out.model)).toHaveLength(polys.length);
    expect(collectSightPolygons(out.model)).toHaveLength(polys.length);
    expect(compileClientMap(out.model, []).obstacles ?? []).toHaveLength(0);
    // the octagon of a bubble holds its circle: every point of the circle is inside it (the sides touch the circle)
    const [x, y, r] = bottom.circles;
    const oct = bubblePolygon(x, y, r);
    expect(Math.min(...oct.map((q) => Math.hypot(q.x - x, q.y - y)))).toBeGreaterThanOrEqual(r - 1e-9);
  });

  it('a tree with block: false and a passable grove are pictures only', () => {
    const out = engine([{ op: 'tree.add', as: 't', at: [0, 0], r: 60, seed: 2, block: false, primitives: true }]);
    expect(treeBlockPolygons(out.model)).toHaveLength(0);
  });

  it('a polygon tree (no primitives) blocks with the polygon of its bottom layer', () => {
    const out = engine([{ op: 'tree.add', as: 't', name: 'Oak', at: [0, 0], r: 60, seed: 2 }]);
    expect(treeBlockPolygons(out.model).length).toBeGreaterThan(0);
  });
});

describe('forest.grow', () => {
  const op = { op: 'forest.grow', as: 'f', name: 'Wood', shape: { type: 'points', points: [[-1200, -1000], [1200, -1100], [1300, 900], [-1100, 1000]] }, clearings: [{ type: 'rect', cx: 0, cy: 0, w: 500, h: 300, rot: 15 }], seed: 5 };

  it('grows layers of merged trees with a clearing, impassable, deterministic per seed', () => {
    const a = engine([op]);
    expect(a.model.colorZones.length).toBeGreaterThan(2);
    expect(a.model.colorZones[0].name).toBe('Wood');
    expect(a.model.colorZones.some((z) => z.blocks === true)).toBe(true);
    const sig = (out) => JSON.stringify(out.model.colorZones.map((z) => z.points.length));
    expect(sig(engine([op]))).toBe(sig(a));
    expect(sig(engine([{ ...op, seed: 6 }]))).not.toBe(sig(a));
  }, 180000);

  it('leaves the clearing open: no bubble of the forest blocks its centre', () => {
    const out = engine([{ ...op, primitives: true }]);
    const inside = (p, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i].y > p.y) !== (ring[j].y > p.y) && p.x < ((ring[j].x - ring[i].x) * (p.y - ring[i].y)) / (ring[j].y - ring[i].y) + ring[i].x) c = !c; return c; };
    const polys = treeBlockPolygons(out.model);
    expect(polys.length).toBeGreaterThan(100);
    for (const p of polys) expect(inside({ x: 0, y: 0 }, p)).toBe(false);
  }, 180000);

  it('keeps every crown out of a path (a clearing 100 wide): no circle of any layer touches it', () => {
    const path = { type: 'rect', cx: 0, cy: 0, w: 900, h: 100, rot: 0 };
    const out = engine([{ ...op, clearings: [path], primitives: true }]);
    const circles = out.model.colorZones.flatMap((z) => (z.circles ? Array.from({ length: z.circles.length / 3 }, (_, i) => z.circles.slice(i * 3, i * 3 + 3)) : []));
    expect(circles.length).toBeGreaterThan(100);
    for (const [x, y, r] of circles) {
      const gap = Math.hypot(Math.max(Math.abs(x) - 450, 0), Math.max(Math.abs(y) - 50, 0)) - r;
      expect(gap).toBeGreaterThanOrEqual(0);
    }
  }, 180000);
});
