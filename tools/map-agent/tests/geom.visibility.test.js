import { describe, it, expect } from 'vitest';
import { Domain, shortestPath } from '../lib/geom/visibility.js';
import { pointInEx } from '../lib/geom/region.js';
import { mulberry32 } from '../lib/kernel/rng.js';
import { square } from './validation/helpers.js';

/** A 1000x1000 room with one square pillar of half-size 100 in the middle. */
const pillarRoom = () => new Domain([{ points: square(0, 0, 500), holes: [square(0, 0, 100).reverse()] }]);

describe('Domain: closed-region containment and segment tests', () => {
  it('contains: inside, in a hole, on the boundary, outside', () => {
    const d = pillarRoom();
    expect(d.contains({ x: 300, y: 0 })).toBe(true);
    expect(d.contains({ x: 0, y: 0 })).toBe(false); // inside the pillar
    expect(d.contains({ x: 100, y: 0 })).toBe(true); // on the pillar edge: the closed region includes its boundary
    expect(d.contains({ x: 500, y: 200 })).toBe(true); // on the outer edge
    expect(d.contains({ x: 501, y: 0 })).toBe(false);
  });

  it('segmentInside: blocked by the pillar, free around it, free along its edge, free when it only touches a corner', () => {
    const d = pillarRoom();
    expect(d.segmentInside({ x: -300, y: 0 }, { x: 300, y: 0 })).toBe(false);
    expect(d.segmentInside({ x: -300, y: 200 }, { x: 300, y: 200 })).toBe(true);
    expect(d.segmentInside({ x: -100, y: -100 }, { x: 100, y: -100 })).toBe(true); // along the top edge of the pillar
    expect(d.segmentInside({ x: -300, y: -300 }, { x: 300, y: 300 })).toBe(false); // diagonal through the pillar
    expect(d.segmentInside({ x: -200, y: 0 }, { x: 0, y: -200 })).toBe(true); // touches the pillar corner (-100,-100) exactly
    expect(d.segmentInside({ x: -300, y: 0 }, { x: -300, y: 0 })).toBe(true); // a point
    expect(d.segmentInside({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(false);
  });

  it('segmentInside rejects a segment that leaves through the outer wall', () => {
    const d = pillarRoom();
    expect(d.segmentInside({ x: 300, y: 300 }, { x: 700, y: 300 })).toBe(false);
  });

  it('firstExit: where a segment leaves the region (null when it never does)', () => {
    const d = pillarRoom();
    expect(d.firstExit({ x: -300, y: 200 }, { x: 300, y: 200 })).toBeNull();
    const t = d.firstExit({ x: -300, y: 0 }, { x: 300, y: 0 });
    expect(-300 + 600 * t).toBeCloseTo(-100, 6);
    expect(d.firstExit({ x: 0, y: 0 }, { x: 300, y: 0 })).toBe(0); // starts outside the region
  });

  it('firstTouch (obstacle semantics): an endpoint inside, a crossing or a mere touch all count', () => {
    const pillar = new Domain([{ points: square(0, 0, 100), holes: [] }]);
    expect(pillar.firstTouch({ x: -300, y: 200 }, { x: 300, y: 200 })).toBeNull();
    expect(pillar.firstTouch({ x: 0, y: 0 }, { x: 300, y: 0 })).toBe(0);
    expect(pillar.firstTouch({ x: -300, y: 0 }, { x: 300, y: 0 })).toBeCloseTo(200 / 600, 6);
    expect(pillar.firstTouch({ x: -300, y: 100 }, { x: 300, y: 100 })).not.toBeNull(); // grazes the top edge: touching counts
    expect(pillar.firstTouch({ x: -300, y: 0 }, { x: 0, y: 0 })).not.toBeNull(); // ends inside
  });

  it('nearestBoundary / nearestInside', () => {
    const d = pillarRoom();
    const n = d.nearestBoundary({ x: 0, y: 0 });
    expect(n.distance).toBeCloseTo(100, 6);
    expect(d.nearestInside({ x: 300, y: 0 })).toMatchObject({ x: 300, y: 0, distance: 0 });
    const out = d.nearestInside({ x: 0, y: 0 });
    expect(out.distance).toBeCloseTo(100, 6);
  });

  it('reflex vertices: the four pillar corners of the room, the single notch of an L', () => {
    expect(pillarRoom().reflex).toHaveLength(4);
    const L = new Domain([{ points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 100, y: 100 }, { x: 100, y: 300 }, { x: 0, y: 300 }], holes: [] }]);
    expect(L.reflex).toEqual([{ x: 100, y: 100 }]);
  });

  it('ownersNear reports which ExPolygon an edge belongs to', () => {
    const d = new Domain([{ points: square(0, 0, 10), holes: [] }, { points: square(100, 0, 10), holes: [] }]);
    expect(d.ownersNear({ x: 10, y: 0 }, 0.1)).toEqual([0]);
    expect(d.ownersNear({ x: 110, y: 0 }, 0.1)).toEqual([1]);
    expect(d.ownersNear({ x: 55, y: 0 }, 0.1)).toEqual([]);
  });

  it('an empty domain is harmless', () => {
    const d = new Domain([]);
    expect(d.contains({ x: 0, y: 0 })).toBe(false);
    expect(d.segmentInside({ x: 0, y: 0 }, { x: 1, y: 1 })).toBe(false);
    expect(d.nearestBoundary({ x: 0, y: 0 })).toBeNull();
    expect(d.reflex).toEqual([]);
  });
});

describe('shortestPath: exact visibility-graph A*', () => {
  it('goes straight when the segment is free, around a pillar otherwise', () => {
    const d = pillarRoom();
    const straight = shortestPath(d, { x: -300, y: 200 }, { x: 300, y: 200 });
    expect(straight.found).toBe(true);
    expect(straight.length).toBeCloseTo(600, 6);
    expect(straight.waypoints).toHaveLength(2);

    const around = shortestPath(d, { x: -300, y: 0 }, { x: 300, y: 0 });
    const expected = 2 * Math.hypot(200, 100) + 200;
    expect(around.found).toBe(true);
    expect(around.length).toBeCloseTo(expected, 4);
    expect(around.waypoints).toHaveLength(4);
  });

  it('reports not found (not capped) between two separate regions', () => {
    const d = new Domain([{ points: square(0, 0, 50), holes: [] }, { points: square(500, 0, 50), holes: [] }]);
    const r = shortestPath(d, { x: 0, y: 0 }, { x: 500, y: 0 });
    expect(r.found).toBe(false);
    expect(r.capped).toBe(false);
    expect(r.waypoints).toEqual([]);
  });

  it('reports capped when a search cap is hit', () => {
    const d = pillarRoom();
    const r = shortestPath(d, { x: -300, y: 0 }, { x: 300, y: 0 }, { maxPops: 1 });
    expect(r.found).toBe(false);
    expect(r.capped).toBe(true);
  });

  it('walks a snake of walls and matches an independent full visibility graph', () => {
    // a room with staggered pillars, endpoints on opposite sides
    const holes = [-300, -100, 100, 300].map((x, i) => square(x, i % 2 === 0 ? -150 : 150, 90).reverse());
    const d = new Domain([{ points: square(0, 0, 500), holes }]);
    const a = { x: -450, y: 0 }, b = { x: 450, y: 0 };
    const fast = shortestPath(d, a, b);
    const nodes = [a, b, ...d.reflex];
    const dist = new Array(nodes.length).fill(Infinity);
    dist[0] = 0;
    const done = new Set();
    for (;;) {
      let u = -1;
      for (let i = 0; i < nodes.length; i++) if (!done.has(i) && (u < 0 || dist[i] < dist[u])) u = i;
      if (u < 0 || dist[u] === Infinity) break;
      done.add(u);
      for (let v = 0; v < nodes.length; v++) if (!done.has(v) && d.segmentInside(nodes[u], nodes[v])) dist[v] = Math.min(dist[v], dist[u] + Math.hypot(nodes[u].x - nodes[v].x, nodes[u].y - nodes[v].y));
    }
    expect(fast.found).toBe(true);
    expect(fast.length).toBeCloseTo(dist[1], 6);
  });
});

describe('Domain grid traversal agrees with a brute-force sampler on random domains', () => {
  it('segmentInside == dense sampling for 400 random segments (seeded)', () => {
    const rnd = mulberry32(2026);
    const holes = [];
    for (let i = 0; i < 25; i++) {
      const cx = -900 + rnd() * 1800, cy = -900 + rnd() * 1800, h = 25 + rnd() * 70;
      holes.push(square(Math.round(cx), Math.round(cy), Math.round(h)).reverse());
    }
    // overlapping holes would make an invalid ExPolygon: keep only the ones that do not overlap each other
    const kept = [];
    for (const h of holes) {
      const b = (p) => ({ x0: Math.min(...p.map((q) => q.x)), x1: Math.max(...p.map((q) => q.x)), y0: Math.min(...p.map((q) => q.y)), y1: Math.max(...p.map((q) => q.y)) });
      const hb = b(h);
      if (kept.every((k) => { const kb = b(k); return hb.x1 + 5 < kb.x0 || kb.x1 + 5 < hb.x0 || hb.y1 + 5 < kb.y0 || kb.y1 + 5 < hb.y0; })) kept.push(h);
    }
    const exs = [{ points: square(0, 0, 1000), holes: kept }];
    const d = new Domain(exs);
    let mismatches = 0;
    for (let i = 0; i < 400; i++) {
      const a = { x: Math.round(-950 + rnd() * 1900), y: Math.round(-950 + rnd() * 1900) };
      const b = { x: Math.round(-950 + rnd() * 1900), y: Math.round(-950 + rnd() * 1900) };
      const steps = 8000; // dense enough that no clipped pillar corner slips between two samples
      let inside = pointInEx(exs, a, 1e-6) >= 0 && pointInEx(exs, b, 1e-6) >= 0;
      for (let s = 1; s < steps && inside; s++) inside = pointInEx(exs, { x: a.x + ((b.x - a.x) * s) / steps, y: a.y + ((b.y - a.y) * s) / steps }, 1e-6) >= 0;
      if (d.segmentInside(a, b) !== inside) mismatches++;
    }
    expect(mismatches).toBe(0);
  }, 30000);

  it('axis-aligned segments, including ones that run exactly along pillar edges and grid-cell borders', () => {
    // a lattice of 40x40 pillars every 100 units: their edges sit on multiples of 20, the domain grid borders on multiples of ~31
    const holes = [];
    for (let x = -400; x <= 400; x += 100) for (let y = -400; y <= 400; y += 100) holes.push(square(x, y, 20).reverse());
    const exs = [{ points: square(0, 0, 500), holes }];
    const d = new Domain(exs);
    let checked = 0;
    for (let y = -460; y <= 460; y += 20) {
      for (const [ax, bx] of [[-480, 480], [480, -480], [-250, 130]]) {
        const a = { x: ax, y }, b = { x: bx, y };
        let inside = true;
        for (let s = 0; s <= 800 && inside; s++) inside = pointInEx(exs, { x: a.x + ((b.x - a.x) * s) / 800, y }, 1e-6) >= 0;
        expect(d.segmentInside(a, b), `y=${y} ${ax}->${bx}`).toBe(inside);
        checked++;
      }
    }
    for (let x = -460; x <= 460; x += 20) {
      const a = { x, y: -480 }, b = { x, y: 480 };
      let inside = true;
      for (let s = 0; s <= 800 && inside; s++) inside = pointInEx(exs, { x, y: a.y + ((b.y - a.y) * s) / 800 }, 1e-6) >= 0;
      expect(d.segmentInside(a, b), `x=${x}`).toBe(inside);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  }, 30000);
});
