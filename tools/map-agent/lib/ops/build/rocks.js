// A rock mass from a rocks zone and a zone of passages: the cells of a Voronoi field that lie in the rocks and miss the passages. The op (defs/rocks.js) draws their union as an obstacle mass,
// like a wall.

import { booleanRegions } from '../../geom/clip.js';
import { exPolygonArea } from '../../geom/poly.js';
import { nearestOnPath } from '../../geom/nearest.js';
import { voronoiField, regionBounds, insideRegion } from './trees.js';

const boxOfRing = (ring) => ({ minX: Math.min(...ring.map((q) => q.x)), minY: Math.min(...ring.map((q) => q.y)), maxX: Math.max(...ring.map((q) => q.x)), maxY: Math.max(...ring.map((q) => q.y)) });
const boxesMeet = (a, b) => !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);
/** The share (0..1) of the AREA of the cell `ring` that lies in `region` (whose bounds are `bounds`; null = no region: 0). */
function cellShare(ring, region, bounds) {
  if (!bounds) return 0;
  const box = boxOfRing(ring);
  if (!boxesMeet(box, bounds)) return 0;
  const whole = Math.max(1, exPolygonArea({ points: ring, holes: [] }));
  return booleanRegions('intersect', [{ points: ring, holes: [] }], region).reduce((n, ex) => n + exPolygonArea(ex), 0) / whole;
}

/**
 * The cells of a rock mass. A Voronoi field is laid over a territory bigger than the `rocks` zone and every cell is judged by how much of its AREA lies where:
 *   - more than `passageShare` (default 0.10) of it in the passages: REJECTED (a little of a cell may reach into a passage: the rock is cut off the passages exactly afterwards);
 *   - otherwise less than `insideShare` (default 0.25) of it in the rocks zone: unused; a cell with a quarter or more INSIDE the rocks is taken, so the rock may reach out of the zone by part of a cell;
 *   - otherwise TAKEN.
 * The rock is the union of the taken cells.
 * @returns {{ body: ExPolygon[], cells: { ring: Point[], state: 'taken'|'rejected'|'unused', rocks: number, passages: number }[] }} the shares are of the cell's area
 */
export function rockCells(rng, rocks, passages, { cell, passageShare = 0.1, insideShare = 0.25 }) {
  const rb = regionBounds(rocks);
  const pb = passages.length > 0 ? regionBounds(passages) : null;
  const cells = voronoiField(rng, rocks, cell).map((c) => {
    const inRocks = cellShare(c.ring, rocks, rb);
    const inPassages = cellShare(c.ring, passages, pb);
    let state = 'taken';
    if (inRocks <= 0) state = 'unused';
    else if (inPassages > passageShare) state = 'rejected';
    else if (inRocks < insideShare) state = 'unused';
    return { ring: c.ring, state, rocks: inRocks, passages: inPassages };
  });
  const taken = cells.filter((c) => c.state === 'taken').map((c) => ({ points: c.ring, holes: [] }));
  return { body: taken.length > 0 ? booleanRegions('union', taken) : [], cells };
}

/**
 * The next floor of a rock: a NEW Voronoi field is laid over the floor below (`below`), and the floor is the union of the cells that lie ENTIRELY inside it (a cell that sticks out by
 * more than a hair is left out), so every floor has its own cell pattern and stays inside the one below.
 * @returns {ExPolygon[]} [] when no cell fits
 */
export function floorOf(rng, below, { cell }) {
  const inside = [];
  for (const c of voronoiField(rng, below, cell)) {
    const ring = { points: c.ring, holes: [] };
    const out = booleanRegions('difference', [ring], below).reduce((n, ex) => n + exPolygonArea(ex), 0);
    if (out < 1) inside.push(ring);
  }
  return inside.length > 0 ? booleanRegions('union', inside) : [];
}

/**
 * Smooths the rings of a region WITHOUT changing their vertex count (Taubin smoothing: every pass moves each vertex towards the midpoint of its two neighbours by `lambda`, then back
 * out by `mu`, so the sharp teeth of the cell outline are blunted but the shape does not shrink). The vertices stay, only their places change.
 * @param {ExPolygon[]} region
 * @param {number} passes 0 = unchanged
 */
export function smoothRegion(region, passes, { lambda = 0.5, mu = -0.53 } = {}) {
  if (passes <= 0) return region;
  const step = (ring, k) => ring.map((q, i) => {
    const a = ring[(i + ring.length - 1) % ring.length];
    const b = ring[(i + 1) % ring.length];
    return { x: q.x + k * ((a.x + b.x) / 2 - q.x), y: q.y + k * ((a.y + b.y) / 2 - q.y) };
  });
  const smooth = (ring) => {
    let r = ring;
    for (let i = 0; i < passes; i++) r = step(step(r, lambda), mu);
    return r;
  };
  return region.map((ex) => ({ points: smooth(ex.points), holes: (ex.holes ?? []).map(smooth) }));
}

/**
 * Pushes the vertices of `region` away from the edge of `below` (the floor under it): a vertex that is outside `below` or closer to its edge than `gap` is moved along the line to the
 * nearest point of that edge, to exactly `gap` inside. The vertex count does not change; the floor keeps a clear margin from the floor below, so neither the smoothing nor the look's wobble
 * of the edges (the same noise on both) can push it over the lower edge. Two passes, because a push can bring a vertex near another stretch of the edge.
 * @param {ExPolygon[]} region
 * @param {ExPolygon[]} below
 */
export function pushInside(region, below, gap) {
  const nearest = (q) => {
    let best = null;
    for (const ex of below) {
      for (const ring of [ex.points, ...(ex.holes ?? [])]) {
        const hit = nearestOnPath(q, ring, true);
        if (hit && (best === null || hit.d < best.d)) best = hit;
      }
    }
    return best;
  };
  const push = (q) => {
    const inside = insideRegion(q, below);
    const hit = nearest(q);
    if (!hit) return q;
    if (inside && hit.d >= gap) return q;
    // direction from q towards the edge point and beyond when q is outside, from the edge point to q when it is inside; a vertex right on the edge has no direction: take the one into `below`
    let dx = inside ? q.x - hit.x : hit.x - q.x;
    let dy = inside ? q.y - hit.y : hit.y - q.y;
    let len = Math.hypot(dx, dy);
    if (len < 1e-6) {
      const probe = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }].find((d) => insideRegion({ x: hit.x + d.x * 2, y: hit.y + d.y * 2 }, below));
      dx = probe?.x ?? 0;
      dy = probe?.y ?? 0;
      len = 1;
    }
    return { x: hit.x + (dx / len) * gap, y: hit.y + (dy / len) * gap };
  };
  const pass = (ring) => ring.map(push);
  const twice = (ring) => pass(pass(ring));
  return region.map((ex) => ({ points: twice(ex.points), holes: (ex.holes ?? []).map(twice) }));
}

/**
 * Evens the strip between two floors: every vertex of `region` (the floor above) that lies inside `below` is moved along the line to the nearest point of the edge of `below` so that its
 * distance d becomes d + pull * (distance - d): a vertex exactly `distance` away stays, one far away (200 with the default 50) comes 20 % of the way closer (170), one on the edge (0) goes
 * out by 20 % of the `distance` (10). A few passes make the strip between the floors of an even width without moving the floor below. The vertex count does not change.
 * @param {ExPolygon[]} region the floor above
 * @param {ExPolygon[]} below the OTHER floor (its edge is not touched by this call)
 * @param {{ side?: 'inside'|'outside', reach?: number }} o `side`: the side of \`below\` the vertices are on ('inside' for the floor above, 'outside' for the floor below, which is called with the floor above as \`below\`); vertices
 *   further than `reach` from its edge are left alone (they belong to no pair)
 */
export function pullToDistance(region, below, { distance, pull, passes, reach = Infinity, side = 'inside' }) {
  const nearest = (q) => {
    let best = null;
    for (const ex of below) {
      for (const ring of [ex.points, ...(ex.holes ?? [])]) {
        const hit = nearestOnPath(q, ring, true);
        if (hit && (best === null || hit.d < best.d)) best = hit;
      }
    }
    return best;
  };
  const move = (q) => {
    if (insideRegion(q, below) !== (side === 'inside')) return q;
    const hit = nearest(q);
    if (!hit || hit.d < 1e-6 || hit.d > reach) return q;
    const target = hit.d + pull * (distance - hit.d);
    return { x: hit.x + ((q.x - hit.x) / hit.d) * target, y: hit.y + ((q.y - hit.y) / hit.d) * target };
  };
  let out = region;
  for (let i = 0; i < passes; i++) out = out.map((ex) => ({ points: ex.points.map(move), holes: (ex.holes ?? []).map((h) => h.map(move)) }));
  return out;
}

/**
 * BRIDGES for the parts of a rock that came apart: where the coarse cells left the rock in pieces (a thin strip, a cell too far out), a path of SMALL cells (a finer Voronoi field, `fine` units
 * apart, judged by the same two shares) is laid from the biggest part to the nearest other one, through cells that are allowed (enough in the rocks zone, hardly any in a passage), at most
 * `maxCells` cells long, and added to the rock. Repeated until the parts are one or no path is left (a passage, or the gap is outside the rocks zone, blocks it).
 * @returns {{ body: ExPolygon[], cells: { ring: Point[], state: 'bridge' }[] }} the rock with the bridges and the cells the bridges are made of
 */
export function rockBridges(rng, rocks, passages, body, { fine, passageShare = 0.1, insideShare = 0.25, maxCells = 14 }) {
  if (body.length < 2 || fine <= 0) return { body, cells: [] };
  const rb = regionBounds(rocks);
  const pb = passages.length > 0 ? regionBounds(passages) : null;
  const cells = voronoiField(rng, rocks, fine)
    .map((c) => ({ ring: c.ring, ok: cellShare(c.ring, rocks, rb) >= insideShare && cellShare(c.ring, passages, pb) <= passageShare }));
  const key = (q) => `${Math.round(q.x * 100)},${Math.round(q.y * 100)}`;
  const at = new Map();
  cells.forEach((c, i) => c.ring.forEach((q) => {
    const k = key(q);
    if (!at.has(k)) at.set(k, []);
    at.get(k).push(i);
  }));
  const neighbours = cells.map((c, i) => {
    const count = new Map();
    for (const q of c.ring) for (const j of at.get(key(q))) if (j !== i) count.set(j, (count.get(j) ?? 0) + 1);
    return [...count].filter(([j, n]) => n >= 2 && cells[j].ok).map(([j]) => j);
  });
  const boxes = cells.map((c) => boxOfRing(c.ring));
  let current = body;
  const used = new Set();
  for (let round = 0; round < 12 && current.length > 1; round++) {
    const parts = [...current].sort((x, y) => exPolygonArea(y) - exPolygonArea(x));
    const partBoxes = parts.map((ex) => boxOfRing(ex.points));
    // which part a cell overlaps (-1: none)
    const label = cells.map((c, i) => {
      if (!c.ok) return -1;
      for (let p = 0; p < parts.length; p++) {
        if (boxesMeet(boxes[i], partBoxes[p]) && cellShare(c.ring, [parts[p]], partBoxes[p]) > 0.01) return p;
      }
      return -1;
    });
    // breadth first from the cells of the biggest part to a cell of another part
    const from = new Map();
    const depth = new Map();
    const queue = [];
    label.forEach((l, i) => {
      if (l === 0) {
        from.set(i, -1);
        depth.set(i, 0);
        queue.push(i);
      }
    });
    let hit = -1;
    for (let h = 0; h < queue.length && hit < 0; h++) {
      const i = queue[h];
      if (depth.get(i) >= maxCells) continue;
      for (const j of neighbours[i]) {
        if (from.has(j)) continue;
        from.set(j, i);
        depth.set(j, depth.get(i) + 1);
        if (label[j] > 0) {
          hit = j;
          break;
        }
        queue.push(j);
      }
    }
    if (hit < 0) break;
    const path = [];
    for (let i = hit; i >= 0; i = from.get(i)) path.push(i);
    path.forEach((i) => used.add(i));
    current = booleanRegions('union', [...current, ...path.map((i) => ({ points: cells[i].ring, holes: [] }))]);
  }
  return { body: current, cells: [...used].map((i) => ({ ring: cells[i].ring, state: 'bridge' })) };
}
