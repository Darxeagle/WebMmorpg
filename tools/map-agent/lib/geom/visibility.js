// Exact point-to-point geometry inside a polygon-with-holes domain (the walkable area, or the merged obstacles):
// closed-region containment, "does this segment stay inside", nearest boundary point and the shortest path through
// the visibility graph of the domain's reflex vertices.
//
// Semantics mirror the server: movement is `walkable.Contains(segment)` (the closed region: touching or running
// along the boundary is fine), line of sight is `!obstacles.Intersects(segment)` (touching counts as a hit).
//
// Scalability: the domain keeps a uniform edge grid so a segment test only looks at the edges near it; the path
// search is a LAZY A* over the reflex vertices (the visibility of an edge is tested only when the search pops it),
// with caps on pops, tests and heap size. A capped search reports `capped: true` and the caller falls back to the
// raster travel field. A dense 3000-obstacle map would need ~1e11 tests for a full graph; lazy A* does not.

import { signedArea, distancePointToSegment, polygonBounds } from '../bridge/editorBridge.js';
import { boundsOfRegions, closestPointOnSegment } from './poly.js';
import { pointInEx } from './region.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

const EPS_T = 1e-9;
const BOUNDARY_TOL = 1e-6;

/** Binary min-heap of [key, ...payload] entries keyed by element 0. */
class MinHeap {
  constructor() {
    this.items = [];
  }
  get size() {
    return this.items.length;
  }
  push(item) {
    const a = this.items;
    let i = a.length;
    a.push(item);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p][0] <= item[0]) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = item;
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    const n = a.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && a[c + 1][0] < a[c][0]) c++;
        if (a[c][0] >= last[0]) break;
        a[i] = a[c];
        i = c;
      }
      a[i] = last;
    }
    return top;
  }
}

export class Domain {
  /**
   * @param {ExPolygon[]} exs the region (outer rings + holes)
   */
  constructor(exs) {
    this.exs = exs;
    this.exBounds = exs.map((ex) => polygonBounds(ex.points));
    const edges = [];
    const owners = [];
    exs.forEach((ex, exIndex) => {
      for (const ring of [ex.points, ...(ex.holes ?? [])]) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length];
          if (a.x === b.x && a.y === b.y) continue;
          edges.push(a.x, a.y, b.x, b.y);
          owners.push(exIndex);
        }
      }
    });
    /** flat [ax, ay, bx, by] per edge */
    this.edges = Float64Array.from(edges);
    /** index into `exs` of the ExPolygon each edge belongs to */
    this.owner = Int32Array.from(owners);
    this.edgeCount = this.edges.length / 4;
    const b = boundsOfRegions(exs);
    this.bounds = b;
    if (b) {
      const span = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1);
      this.cellSize = Math.max(32, span / 96);
      this.gw = Math.max(1, Math.floor((b.maxX - b.minX) / this.cellSize) + 1);
      this.gh = Math.max(1, Math.floor((b.maxY - b.minY) / this.cellSize) + 1);
      this.cells = new Array(this.gw * this.gh);
      for (let e = 0; e < this.edgeCount; e++) {
        const ax = this.edges[4 * e], ay = this.edges[4 * e + 1], bx = this.edges[4 * e + 2], by = this.edges[4 * e + 3];
        const c0 = this._cx(Math.min(ax, bx) - BOUNDARY_TOL), c1 = this._cx(Math.max(ax, bx) + BOUNDARY_TOL);
        const r0 = this._cy(Math.min(ay, by) - BOUNDARY_TOL), r1 = this._cy(Math.max(ay, by) + BOUNDARY_TOL);
        for (let r = r0; r <= r1; r++) {
          for (let c = c0; c <= c1; c++) {
            const k = r * this.gw + c;
            (this.cells[k] ??= []).push(e);
          }
        }
      }
    }
    this._stamp = new Int32Array(this.edgeCount);
    this._stampValue = 0;
    this._reflex = null;
  }

  _cx(x) {
    return Math.max(0, Math.min(this.gw - 1, Math.floor((x - this.bounds.minX) / this.cellSize)));
  }
  _cy(y) {
    return Math.max(0, Math.min(this.gh - 1, Math.floor((y - this.bounds.minY) / this.cellSize)));
  }

  /** Edge ids whose grid cells the segment a-b passes through (deduplicated). */
  _candidates(a, b) {
    if (!this.bounds) return [];
    const out = [];
    const stamp = ++this._stampValue;
    const visit = (c, r) => {
      const list = this.cells[r * this.gw + c];
      if (!list) return;
      for (const e of list) {
        if (this._stamp[e] !== stamp) {
          this._stamp[e] = stamp;
          out.push(e);
        }
      }
    };
    const { minX, minY } = this.bounds;
    const cs = this.cellSize;
    let c = this._cx(a.x), r = this._cy(a.y);
    const cEnd = this._cx(b.x), rEnd = this._cy(b.y);
    visit(c, r);
    if (c === cEnd && r === rEnd) return out;
    // Amanatides-Woo traversal in grid space
    const dx = b.x - a.x, dy = b.y - a.y;
    const stepC = dx > 0 ? 1 : -1, stepR = dy > 0 ? 1 : -1;
    const nextX = minX + (dx > 0 ? c + 1 : c) * cs;
    const nextY = minY + (dy > 0 ? r + 1 : r) * cs;
    let tMaxX = dx !== 0 ? (nextX - a.x) / dx : Infinity;
    let tMaxY = dy !== 0 ? (nextY - a.y) / dy : Infinity;
    const tDeltaX = dx !== 0 ? Math.abs(cs / dx) : Infinity;
    const tDeltaY = dy !== 0 ? Math.abs(cs / dy) : Infinity;
    let guard = this.gw + this.gh + 4;
    while ((c !== cEnd || r !== rEnd) && guard-- > 0) {
      if (tMaxX < tMaxY) {
        c += stepC;
        tMaxX += tDeltaX;
      } else {
        r += stepR;
        tMaxY += tDeltaY;
      }
      if (c < 0 || c >= this.gw || r < 0 || r >= this.gh) break;
      visit(c, r);
      // a segment that grazes a cell corner also touches the diagonal neighbours: visit them too
      if (tMaxX === tMaxY) {
        if (c + stepC >= 0 && c + stepC < this.gw) visit(c + stepC, r);
        if (r + stepR >= 0 && r + stepR < this.gh) visit(c, r + stepR);
      }
    }
    return out;
  }

  /** Parameters t in [0,1] where segment a-b touches or crosses a boundary edge (collinear overlaps contribute their ends). */
  _hits(a, b, out) {
    const rx = b.x - a.x, ry = b.y - a.y;
    const rLen2 = rx * rx + ry * ry;
    if (rLen2 === 0) return;
    const rLen = Math.sqrt(rLen2);
    for (const e of this._candidates(a, b)) {
      const e1x = this.edges[4 * e], e1y = this.edges[4 * e + 1], e2x = this.edges[4 * e + 2], e2y = this.edges[4 * e + 3];
      const sx = e2x - e1x, sy = e2y - e1y;
      const denom = rx * sy - ry * sx;
      const qx = e1x - a.x, qy = e1y - a.y;
      const sLen = Math.sqrt(sx * sx + sy * sy);
      if (Math.abs(denom) <= 1e-12 * rLen * sLen) {
        // parallel: only collinear edges matter
        if (Math.abs(qx * ry - qy * rx) / rLen > BOUNDARY_TOL) continue;
        const t1 = (qx * rx + qy * ry) / rLen2;
        const t2 = ((e2x - a.x) * rx + (e2y - a.y) * ry) / rLen2;
        const lo = Math.min(t1, t2), hi = Math.max(t1, t2);
        if (hi < -EPS_T || lo > 1 + EPS_T) continue;
        out.push(Math.max(0, lo), Math.min(1, hi));
        continue;
      }
      const t = (qx * sy - qy * sx) / denom;
      const u = (qx * ry - qy * rx) / denom;
      if (t >= -EPS_T && t <= 1 + EPS_T && u >= -EPS_T && u <= 1 + EPS_T) out.push(Math.max(0, Math.min(1, t)));
    }
  }

  /** True when `p` lies within `tol` of a boundary edge. */
  onBoundary(p, tol = BOUNDARY_TOL) {
    if (!this.bounds) return false;
    const b = this.bounds;
    if (p.x < b.minX - tol || p.x > b.maxX + tol || p.y < b.minY - tol || p.y > b.maxY + tol) return false;
    const list = this.cells[this._cy(p.y) * this.gw + this._cx(p.x)];
    if (!list) return false;
    for (const e of list) {
      if (distancePointToSegment(p, { x: this.edges[4 * e], y: this.edges[4 * e + 1] }, { x: this.edges[4 * e + 2], y: this.edges[4 * e + 3] }) <= tol) return true;
    }
    return false;
  }

  /**
   * Indices (into the ExPolygon list the domain was built from) of every ExPolygon with an edge within `tol` of `p`.
   * @param {Point} p
   * @param {number} tol
   * @returns {number[]}
   */
  ownersNear(p, tol) {
    if (!this.bounds) return [];
    const found = new Set();
    const c0 = this._cx(p.x - tol), c1 = this._cx(p.x + tol), r0 = this._cy(p.y - tol), r1 = this._cy(p.y + tol);
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const list = this.cells[r * this.gw + c];
        if (!list) continue;
        for (const e of list) {
          if (found.has(this.owner[e])) continue;
          if (distancePointToSegment(p, { x: this.edges[4 * e], y: this.edges[4 * e + 1] }, { x: this.edges[4 * e + 2], y: this.edges[4 * e + 3] }) <= tol) found.add(this.owner[e]);
        }
      }
    }
    return [...found].sort((a, b) => a - b);
  }

  /** Closed-region containment: inside an outer ring and not inside a hole, or on the boundary. @param {Point} p */
  contains(p) {
    if (pointInEx(this.exs, p, 0, this.exBounds) >= 0) return true;
    return this.onBoundary(p);
  }

  /**
   * True when the whole segment a-b lies in the closed region (what `walkable.Contains(segment)` means).
   * @param {Point} a
   * @param {Point} b
   */
  segmentInside(a, b) {
    if (a.x === b.x && a.y === b.y) return this.contains(a);
    const ts = [0, 1];
    this._hits(a, b, ts);
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; i++) {
      if (ts[i + 1] - ts[i] <= 1e-7) continue;
      const m = (ts[i] + ts[i + 1]) / 2;
      if (!this.contains({ x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m })) return false;
    }
    return this.contains(a) && this.contains(b);
  }

  /**
   * Smallest t in [0,1] at which the segment leaves the closed region (0 when it starts outside), or null when the
   * whole segment stays inside.
   * @param {Point} a
   * @param {Point} b
   * @returns {number|null}
   */
  firstExit(a, b) {
    if (!this.contains(a)) return 0;
    if (a.x === b.x && a.y === b.y) return null;
    const ts = [0, 1];
    this._hits(a, b, ts);
    ts.sort((x, y) => x - y);
    for (let i = 0; i + 1 < ts.length; i++) {
      if (ts[i + 1] - ts[i] <= 1e-7) continue;
      const m = (ts[i] + ts[i + 1]) / 2;
      if (!this.contains({ x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m })) return ts[i];
    }
    return this.contains(b) ? null : 1;
  }

  /**
   * Smallest t in [0,1] at which the segment touches the region (an endpoint inside, or a boundary touch/crossing),
   * or null when it does not intersect it (what `!Intersects(segment)` means for the obstacles).
   * @param {Point} a
   * @param {Point} b
   * @returns {number|null}
   */
  firstTouch(a, b) {
    if (this.contains(a)) return 0;
    if (a.x === b.x && a.y === b.y) return null;
    const ts = [];
    this._hits(a, b, ts);
    if (ts.length > 0) return Math.min(...ts);
    return this.contains(b) ? 1 : null;
  }

  /**
   * The boundary point closest to `p` (exact scan over every edge; the region may not contain `p`).
   * @param {Point} p
   * @returns {{ x: number, y: number, distance: number }|null}
   */
  nearestBoundary(p) {
    let best = null;
    const E = this.edges;
    const a = { x: 0, y: 0 };
    const b = { x: 0, y: 0 };
    for (let e = 0; e < this.edgeCount; e++) {
      a.x = E[4 * e];
      a.y = E[4 * e + 1];
      b.x = E[4 * e + 2];
      b.y = E[4 * e + 3];
      const c = closestPointOnSegment(p, a, b);
      if (best === null || c.distance < best.distance) best = c;
    }
    return best;
  }

  /** The point of the region closest to `p`: `p` itself when inside, else the nearest boundary point. @param {Point} p */
  nearestInside(p) {
    if (this.contains(p)) return { x: p.x, y: p.y, distance: 0 };
    return this.nearestBoundary(p);
  }

  /**
   * Vertices where the free-space angle exceeds 180 degrees (concave corners of an outer ring, convex corners of a
   * hole): the only places a shortest path can bend.
   * @returns {Point[]}
   */
  get reflex() {
    if (this._reflex) return this._reflex;
    const out = [];
    for (const ex of this.exs) {
      const doRing = (ring, isHole) => {
        const n = ring.length;
        const orientation = signedArea(ring) >= 0 ? 1 : -1;
        for (let i = 0; i < n; i++) {
          const a = ring[(i - 1 + n) % n], b = ring[i], c = ring[(i + 1) % n];
          const cr = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
          if (Math.abs(cr) < 1e-9) continue;
          const convexOfRing = cr * orientation > 0;
          if (isHole ? convexOfRing : !convexOfRing) out.push({ x: b.x, y: b.y });
        }
      };
      doRing(ex.points, false);
      for (const hole of ex.holes ?? []) doRing(hole, true);
    }
    this._reflex = out;
    return out;
  }
}

/**
 * @typedef {object} PathResult
 * @property {boolean} found a path exists (within the caps)
 * @property {boolean} capped a search cap was hit: `found: false` then means "gave up", not "unreachable"
 * @property {number} length path length in world units (Infinity when not found)
 * @property {Point[]} waypoints start, bends, end ([] when not found)
 * @property {number} tests number of segment visibility tests performed
 */

/**
 * Shortest path from a to b inside `domain` (both must lie inside it). Lazy A* over the visibility graph of the
 * reflex vertices: the straight segment is tried first; otherwise candidate edges are pushed optimistically and a
 * visibility test happens only when an entry is popped, so only edges the search really needs are tested.
 * @param {Domain} domain
 * @param {Point} a
 * @param {Point} b
 * @param {{ maxPops?: number, maxTests?: number, maxHeap?: number }} [caps]
 * @returns {PathResult}
 */
export function shortestPath(domain, a, b, { maxPops = 4000, maxTests = 300000, maxHeap = 3000000 } = {}) {
  let tests = 1;
  if (domain.segmentInside(a, b)) return { found: true, capped: false, length: Math.hypot(a.x - b.x, a.y - b.y), waypoints: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }], tests };
  const reflex = domain.reflex;
  const N = reflex.length;
  const START = N, GOAL = N + 1;
  const pos = (i) => (i === START ? a : i === GOAL ? b : reflex[i]);
  const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const visCache = new Map();
  const visible = (i, j) => {
    const lo = Math.min(i, j), hi = Math.max(i, j);
    const key = lo * (N + 2) + hi;
    let v = visCache.get(key);
    if (v === undefined) {
      tests++;
      v = domain.segmentInside(pos(i), pos(j));
      visCache.set(key, v);
    }
    return v;
  };
  const heap = new MinHeap();
  const closed = new Uint8Array(N + 2);
  const parent = new Int32Array(N + 2).fill(-1);
  const gScore = new Float64Array(N + 2).fill(Infinity);
  const h = (i) => dist(pos(i), b);
  const expand = (u, gu) => {
    for (let v = 0; v < N; v++) {
      if (v === u || closed[v]) continue;
      const g = gu + dist(pos(u), reflex[v]);
      heap.push([g + h(v), g, v, u]);
    }
    const g = gu + dist(pos(u), b);
    heap.push([g, g, GOAL, u]);
  };
  closed[START] = 1;
  gScore[START] = 0;
  expand(START, 0);
  let pops = 0;
  while (heap.size > 0) {
    if (pops >= maxPops || tests >= maxTests || heap.size > maxHeap) return { found: false, capped: true, length: Infinity, waypoints: [], tests };
    const [, g, node, from] = heap.pop();
    if (closed[node]) continue;
    if (!visible(from, node)) continue;
    pops++;
    closed[node] = 1;
    parent[node] = from;
    gScore[node] = g;
    if (node === GOAL) {
      const waypoints = [];
      for (let c = GOAL; c !== -1; c = c === START ? -1 : parent[c]) waypoints.push({ x: pos(c).x, y: pos(c).y });
      waypoints.reverse();
      return { found: true, capped: false, length: g, waypoints, tests };
    }
    expand(node, g);
  }
  return { found: false, capped: false, length: Infinity, waypoints: [], tests };
}
