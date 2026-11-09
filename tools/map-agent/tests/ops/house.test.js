// house.add: a building from above in seven steps (start rectangle by type, T/L wing, entrance, bumps incl. extra rooms, texture, one wall polygon, porch), deterministic per seed.

import { describe, it, expect } from 'vitest';
import { engine, staticCheck } from './helpers.js';
import { HOUSE_TYPE_NAMES } from '../../lib/ops/build/house.js';

const BARE = { wing: 'none', entrance: 'none', bumps: 0, texture: 'none', porch: false };
const house = (extra = {}) => ({ op: 'house.add', as: 'h', name: 'Hut', at: [0, 0], ...extra });
const polys = (ops) => engine(ops).model.obstaclePolygons;
const walls = (extra) => polys([house(extra)]).find((s) => s.name === 'Hut');
const bbox = (pts) => {
  const xs = pts.map((q) => q.x ?? q[0]);
  const ys = pts.map((q) => q.y ?? q[1]);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

describe('house.add', { timeout: 120000 }, () => {
  it('makes only Building polygons: no rect, zone, point or grid', () => {
    const out = engine([house({ type: 'church', seed: 3, wing: 'T', entrance: 'tower', texture: 'buttresses', porch: true })]);
    expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(2);
    expect(out.model.obstaclePolygons.every((s) => s.kind === 'Building')).toBe(true);
    expect(out.model.obstacleRects ?? []).toHaveLength(0);
    expect(out.model.colorZones ?? []).toHaveLength(0);
    expect(out.model.points ?? []).toHaveLength(0);
    expect(out.model.grids ?? []).toHaveLength(0);
  });

  it('1: the start rectangle is never stretched more than 2:1, for every type and seed', () => {
    for (const type of HOUSE_TYPE_NAMES) {
      for (let seed = 1; seed <= 8; seed++) {
        const b = bbox(walls({ type, seed, ...BARE }).points);
        const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
        expect(Math.max(w, h) / Math.min(w, h), `${type} seed ${seed}`).toBeLessThanOrEqual(2.02);
        expect(Math.min(w, h), `${type} seed ${seed}`).toBeGreaterThanOrEqual(55);
      }
    }
  });

  it('1: a church stands, a longhouse lies, a house is mostly lying or squarish', () => {
    const share = (type, test) => {
      let n = 0;
      for (let seed = 1; seed <= 20; seed++) {
        const b = bbox(walls({ type, seed, ...BARE }).points);
        if (test(b.x1 - b.x0, b.y1 - b.y0)) n++;
      }
      return n / 20;
    };
    expect(share('church', (w, h) => h > w)).toBeGreaterThan(0.8);
    expect(share('barn', (w, h) => h > w)).toBeGreaterThan(0.5);
    expect(share('longhouse', (w, h) => w > h * 1.5)).toBe(1);
    expect(share('house', (w, h) => h <= w * 1.1)).toBeGreaterThan(0.75);
  });

  it('1: an orientation and sizes can be pinned; a body over 2:1 is refused', () => {
    const b = bbox(walls({ type: 'house', orientation: 'vertical', seed: 5, ...BARE }).points);
    expect(b.y1 - b.y0).toBeGreaterThan(b.x1 - b.x0);
    const f = bbox(walls({ w: 200, h: 120, ...BARE }).points);
    expect([f.x1 - f.x0, f.y1 - f.y0]).toEqual([200, 120]);
    expect(staticCheck([house({ w: 300, h: 100 })]).errors.map((e) => e.path)).toContain('ops[0].w');
    expect(staticCheck([house({ w: 20 })]).errors.map((e) => e.path)).toContain('ops[0].w');
  });

  it('2: an L wing makes a 6 corner outline, a T wing 8, and the centre is where the wing crosses the body', () => {
    for (const [wing, corners] of [['T', 8], ['L', 6]]) {
      const body = walls({ w: 240, h: 130, ...BARE, wing, seed: 4 });
      expect(body.points, wing).toHaveLength(corners);
      const b = bbox(body.points);
      expect(Math.hypot((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2), wing).toBeGreaterThan(8);     // the origin ("at") is not the middle of the bounding box
    }
    const plain = walls({ w: 240, h: 130, ...BARE });
    expect(plain.points).toHaveLength(4);
    const b = bbox(plain.points);
    expect([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]).toEqual([0, 0]);
  });

  it('3: the entrance sticks out of the first wall in front of the centre; none leaves a plain rectangle', () => {
    for (const entrance of ['rect', 'round', 'arch', 'stepped', 'tower']) {
      const body = walls({ w: 240, h: 130, ...BARE, entrance, seed: 2 });
      expect(body.points.length, entrance).toBeGreaterThan(4);
      expect(bbox(body.points).y1, entrance).toBeGreaterThan(65 + 10);
      expect(bbox(body.points).x1, entrance).toBe(120);       // it does not widen the body
    }
  });

  it('face turns the whole building: the entrance looks east when face is E', () => {
    const b = bbox(walls({ w: 240, h: 130, ...BARE, entrance: 'rect', face: 'E', seed: 2 }).points);
    expect(b.x1).toBeGreaterThan(65 + 10);
    expect(b.y1 - b.y0).toBeCloseTo(240, -1);
  });

  it('4: a rect, arch and triangle bump on part of a wall add corners; an arch is rounder than a rect', () => {
    const count = (bumpShape) => walls({ w: 260, h: 160, ...BARE, bumps: 1, bumpShape, bumpFull: false, seed: 6 }).points.length;
    expect(count('rect')).toBe(8);
    expect(count('triangle')).toBe(7);
    expect(count('arch')).toBeGreaterThan(count('rect'));
  });

  it('4: a bump over the WHOLE wall runs from corner to corner (the outline keeps 4 corners but grows)', () => {
    const plain = bbox(walls({ w: 260, h: 160, ...BARE }).points);
    const full = walls({ w: 260, h: 160, ...BARE, bumps: 1, bumpShape: 'rect', bumpFull: true, seed: 6 });
    const f = bbox(full.points);
    expect(full.points).toHaveLength(4);
    expect((f.x1 - f.x0) * (f.y1 - f.y0)).toBeGreaterThan((plain.x1 - plain.x0) * (plain.y1 - plain.y0) + 500);
    const arch = walls({ w: 260, h: 160, ...BARE, bumps: 1, bumpShape: 'arch', bumpFull: true, seed: 6 });
    expect(arch.points.length).toBeGreaterThan(8);
  });

  it('4: an extra room is a square or a circle centred on the perimeter: half of it is outside the wall', () => {
    const square = walls({ w: 260, h: 160, ...BARE, bumps: 1, bumpShape: 'room', roomShape: 'square', seed: 3 });
    const circle = walls({ w: 260, h: 160, ...BARE, bumps: 1, bumpShape: 'room', roomShape: 'circle', seed: 3 });
    const plain = bbox(walls({ w: 260, h: 160, ...BARE }).points);
    for (const room of [square, circle]) {
      const b = bbox(room.points);
      const grew = Math.max(plain.x0 - b.x0, b.x1 - plain.x1, plain.y0 - b.y0, b.y1 - plain.y1);
      expect(grew).toBeGreaterThanOrEqual(24);       // the radius reaches out of the wall
      expect(grew).toBeLessThanOrEqual(53);
    }
    expect(circle.points.length).toBeGreaterThan(10);
    expect(square.points.length).toBeGreaterThanOrEqual(6);
  });

  it('5: log ends and posts sit only on the main corners, never on the bumps', () => {
    const corners = [[-130, -80], [130, -80], [130, 80], [-130, 80]];
    for (const texture of ['logs', 'posts']) {
      for (const seed of [8, 9, 10]) {
        const extra = { w: 260, h: 160, ...BARE, bumps: 3, bumpShape: 'rect', bumpFull: false, seed };
        const plain = walls(extra).points;
        const textured = walls({ ...extra, texture }).points;
        const fresh = textured.filter((q) => !plain.some((r) => Math.hypot(q.x - r.x, q.y - r.y) < 1.5));
        expect(fresh.length, `${texture} ${seed}`).toBeGreaterThan(0);
        for (const q of fresh) expect(corners.some(([cx, cy]) => Math.hypot(q.x - cx, q.y - cy) < 24), `${texture} ${seed} (${q.x}, ${q.y})`).toBe(true);
      }
    }
  });

  it('5, 6: every texture joins the one wall polygon (more corners, one shape, within the vertex budget)', () => {
    const plain = walls({ type: 'temple', w: 260, h: 170, ...BARE });
    for (const texture of ['logs', 'posts', 'columns', 'buttresses']) {
      const shapes = polys([house({ type: 'temple', w: 260, h: 170, ...BARE, texture, seed: 1 })]);
      expect(shapes, texture).toHaveLength(1);
      expect(shapes[0].points.length, texture).toBeGreaterThan(plain.points.length);
      expect(shapes[0].points.length, texture).toBeLessThanOrEqual(250);
    }
    for (const type of ['temple', 'cathedral']) {
      for (let seed = 1; seed <= 6; seed++) expect(polys([house({ type, seed, size: 'large', texture: 'columns' })])[0].points.length, `${type} ${seed}`).toBeLessThanOrEqual(250);
    }
  });

  it('7: the porch is one low rect in front of the entrance that starts under the building; the walls stay one polygon', () => {
    const out = engine([house({ w: 220, h: 140, ...BARE, entrance: 'rect', porch: true, seed: 3 })]);
    const shapes = out.model.obstaclePolygons;
    const body = shapes.find((s) => s.name === 'Hut');
    const porch = shapes.filter((s) => s.name === 'Hut Porch');
    expect(shapes).toHaveLength(2);
    expect(porch).toHaveLength(1);
    const pb = bbox(porch[0].points);
    const bb = bbox(body.points);
    expect(pb.y1).toBeGreaterThan(bb.y1);                 // it reaches out in front of the entrance
    expect(pb.y0).toBeLessThan(bb.y1);                    // and starts under the building
    expect(pb.y1 - bb.y1).toBeLessThanOrEqual(36);        // not long: it is not a square
    expect(pb.x1 - pb.x0).toBeLessThanOrEqual(110);
    expect(porch[0].heightCm).toBeGreaterThanOrEqual(6);
    expect(porch[0].heightCm).toBeLessThanOrEqual(20);
    expect(porch[0].passable).toBe(true);
    expect(body.passable).not.toBe(true);
    const tree = out.model.groups.map((g) => [g.genTag, g.genParent ?? null]);
    expect(tree).toEqual(expect.arrayContaining([['h~porch', 'h']]));
    expect(tree.some(([tag]) => /texture|steps|apron/.test(tag))).toBe(false);
  });

  it('7: porch false leaves only the walls', () => {
    expect(polys([house({ w: 220, h: 140, ...BARE, entrance: 'rect', porch: false, seed: 3 })])).toHaveLength(1);
  });

  it('the same seed gives the same building, other seeds other ones; every type builds', () => {
    const sig = (seed, type = 'house') => JSON.stringify(polys([house({ seed, type })]).map((s) => s.points));
    expect(sig(7)).toBe(sig(7));
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => sig(s))).size).toBeGreaterThan(6);
    for (const type of HOUSE_TYPE_NAMES) for (let seed = 1; seed <= 5; seed++) expect(() => sig(seed, type), `${type} ${seed}`).not.toThrow();
  });
});
