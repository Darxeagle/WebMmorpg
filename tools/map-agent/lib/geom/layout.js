// First-fit placement of buildings inside a settlement: where do N named houses go so that every door opens onto a clear lane to the plaza or a street,
// and everything keeps the clear ground the navmesh needs (the 75 minimum corridor, with a little slack: 78).
//
// The free ground for houses is the wall outline shrunk by half the wall plus the wall clearance (computed by the caller: `inner`). The plaza (a disc) and the
// streets (strips from every gate to the plaza centre) are forbidden to houses. A candidate position is a point on a grid; the house there turns its front to the
// nearest target (the plaza edge, a street centre line or the lane of an earlier house) and is kept when
//   - its footprint (a rotated rectangle) lies inside the free ground,
//   - it keeps clear of the plaza and the streets, and `buildingGap` from every placed footprint,
//   - the lane from its door to the target (a strip `laneWidth` wide) crosses no placed footprint.
// The best candidate (door close to its target, away from the other houses, plus a seeded jitter) is taken; slots are placed one after the other in the given
// order and every placed lane joins the network the later houses can face. By construction every door opens onto ground that is at least a corridor wide all
// the way to the street, so reachability needs no separate proof.
//
// Pure: plain data in, plain data out. The seeded jitter comes from the rng the caller passes. Units: world units, degrees, y down.

import { closestPointOnSegment, unionBounds, DEG } from './poly.js';
import { segmentsCross } from './segment.js';
import { pointInPolygonWithHoles, polygonBounds } from '../bridge/editorBridge.js';
import { footprint, rotationFacing, frontDir } from './building.js';

/** @typedef {{ x: number, y: number }} Point */

// ---- small convex geometry (footprints are rectangles; a lane is a 2-point polygon) ---------------------------------------

/** Distance from a point to a convex polygon (0 inside). */
export function pointConvexDistance(p, poly) {
  let inside = true;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) inside = false;
    best = Math.min(best, closestPointOnSegment(p, a, b).distance);
  }
  return inside ? 0 : best;
}

/** Candidate separating axes of a convex polygon: the normal of every edge; a segment (2 points) also has its own direction. */
function axesOf(poly) {
  const axes = [];
  const n = poly.length;
  for (let i = 0; i < (n === 2 ? 1 : n); i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-12) continue;
    axes.push({ x: (b.y - a.y) / len, y: (a.x - b.x) / len });
    if (n === 2) axes.push({ x: (b.x - a.x) / len, y: (b.y - a.y) / len });
  }
  return axes;
}

/** Separation along the axes of both polygons: > 0 when a separating axis exists (a gap of at least that much along it), else <= 0. */
function separation(P, Q) {
  let best = -Infinity;
  for (const axis of [...axesOf(P), ...axesOf(Q)]) {
    let pmin = Infinity;
    let pmax = -Infinity;
    for (const p of P) {
      const d = p.x * axis.x + p.y * axis.y;
      pmin = Math.min(pmin, d);
      pmax = Math.max(pmax, d);
    }
    let qmin = Infinity;
    let qmax = -Infinity;
    for (const q of Q) {
      const d = q.x * axis.x + q.y * axis.y;
      qmin = Math.min(qmin, d);
      qmax = Math.max(qmax, d);
    }
    best = Math.max(best, Math.max(qmin - pmax, pmin - qmax));
  }
  return best;
}

/** Distance between two convex polygons (or segments given as 2 points): 0 when they overlap or touch. */
export function convexDistance(P, Q) {
  if (separation(P, Q) <= 0) return 0;
  let best = Infinity;
  for (const [A, B] of [[P, Q], [Q, P]]) {
    for (const p of A) {
      for (let i = 0; i < B.length; i++) {
        if (B.length === 2 && i === 1) break;
        best = Math.min(best, closestPointOnSegment(p, B[i], B[(i + 1) % B.length]).distance);
      }
    }
  }
  return best;
}

// ---- containment in the free ground ----------------------------------------------------------------------------------------

/** Edge list of regions with a bounding box each, for fast "does this rectangle lie inside". */
export function indexRegions(regions) {
  return regions.map((ex) => {
    const rings = [ex.points, ...(ex.holes ?? [])];
    const edges = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        edges.push({ a, b, minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
      }
    }
    return { ex, edges, bounds: polygonBounds(ex.points) };
  });
}

/** Is the point inside (or on) a convex polygon given clockwise on screen? */
function insideConvex(p, poly) {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) return false;
  }
  return true;
}

/** Does the rectangle (4 corners) lie completely inside one of the indexed regions (holes respected)? */
export function rectInside(corners, index) {
  const { minX, minY, maxX, maxY } = polygonBounds(corners);
  for (const r of index) {
    if (minX < r.bounds.minX || maxX > r.bounds.maxX || minY < r.bounds.minY || maxY > r.bounds.maxY) continue;
    if (!corners.every((c) => pointInPolygonWithHoles(c, r.ex.points, r.ex.holes ?? []))) continue;
    if ((r.ex.holes ?? []).some((h) => h.some((v) => insideConvex(v, corners)))) continue; // a hole completely inside the rectangle
    let clear = true;
    for (const e of r.edges) {
      if (e.maxX < minX || e.minX > maxX || e.maxY < minY || e.minY > maxY) continue;
      for (let i = 0; i < 4 && clear; i++) if (segmentsCross(e.a, e.b, corners[i], corners[(i + 1) % 4])) clear = false;
      if (!clear) break;
    }
    if (clear) return true;
  }
  return false;
}

// ---- the search -----------------------------------------------------------------------------------------------------------------

/**
 * @typedef {object} Slot
 * @property {number} index position in the list of buildings
 * @property {string} name
 * @property {number} w outer width (along the local x axis: the side with... the front is the local top, so the depth towards the door is h)
 * @property {number} h outer depth
 * @property {{ x: number, y: number, rot?: number }} [pin] a fixed centre (and facing): validated, not searched
 */

/**
 * Places the slots one after the other.
 * @param {object} o
 * @param {import('./poly.js').ExPolygon[]} o.inner the ground a footprint may cover
 * @param {{ x: number, y: number, r: number, margin: number }|null} o.plaza
 * @param {{ a: Point, b: Point, w: number }[]} o.streets centre lines (gate to plaza) and the clear width houses must keep from them
 * @param {Slot[]} o.slots
 * @param {number} o.buildingGap clear ground between two footprints
 * @param {number} o.laneWidth clear width of the lane from a door to its target
 * @param {{ next: () => number }} o.rng jitter source
 * @param {number} [o.step] candidate spacing (30)
 * @param {number} [o.maxDoorDist] farthest a door may be from its target (260)
 * @returns {{ placed: object[], failed: { slot: Slot, reason: string, tally: Record<string, number> }[], lanes: { a: Point, b: Point }[] }}
 */
export function layoutBuildings({ inner, plaza, streets, slots, buildingGap, laneWidth, rng, step = 30, maxDoorDist = 260 }) {
  const index = indexRegions(inner);
  const box = index.map((r) => r.bounds).reduce(unionBounds);
  const network = streets.map((s) => ({ a: s.a, b: s.b, w: s.w })); // lines houses face; lanes are added as they are placed
  const forbidden = streets.map((s) => ({ poly: [s.a, s.b], half: s.w / 2 })); // strips houses keep out of
  const placed = [];
  const failed = [];
  const lanes = [];

  const targetOf = (p) => {
    let best = null;
    if (plaza) {
      const dx = p.x - plaza.x;
      const dy = p.y - plaza.y;
      const dc = Math.hypot(dx, dy) || 1;
      best = { d: Math.max(0, dc - plaza.r), x: plaza.x + (dx / dc) * plaza.r, y: plaza.y + (dy / dc) * plaza.r };
    }
    for (const l of network) {
      const c = closestPointOnSegment(p, l.a, l.b);
      const d = c.distance - l.w / 2;
      if (!best || d < best.d - 1e-9) best = { d, x: c.x, y: c.y };
    }
    return best;
  };

  /** Checks one placement; returns { ok, ...} or { ok: false, why }. */
  const evaluate = (slot, x, y, forcedRot, pinned = false) => {
    const p = { x, y };
    const T = targetOf(p);
    if (!T) return { ok: false, why: 'no target' };
    const dx = T.x - x;
    const dy = T.y - y;
    if (Math.hypot(dx, dy) < 1e-6) return { ok: false, why: 'target' };
    const rot = forcedRot ?? rotationFacing(Math.atan2(dy, dx) / DEG);
    const frontDist = T.d - slot.h / 2;
    if (!pinned && (frontDist < 0 || frontDist > maxDoorDist)) return { ok: false, why: frontDist < 0 ? 'target' : 'far' };
    const corners = footprint({ cx: x, cy: y, w: slot.w, h: slot.h, rot });
    if (!rectInside(corners, index)) return { ok: false, why: 'outside' };
    if (plaza && pointConvexDistance({ x: plaza.x, y: plaza.y }, corners) < plaza.r + plaza.margin) return { ok: false, why: 'plaza' };
    // a footprint lies within its circumscribed circle: far enough by the circles means far enough, and the exact (slower) distance is only computed near
    const R = Math.hypot(slot.w, slot.h) / 2;
    for (const f of forbidden) {
      if (closestPointOnSegment(p, f.poly[0], f.poly[1]).distance - R >= f.half) continue;
      if (convexDistance(corners, f.poly) < f.half) return { ok: false, why: 'street' };
    }
    let nearest = Infinity;
    for (const o of placed) {
      const centres = Math.hypot(o.x - x, o.y - y);
      nearest = Math.min(nearest, centres);
      if (centres - R - o.R >= buildingGap) continue;
      if (convexDistance(corners, o.corners) < buildingGap) return { ok: false, why: 'neighbour', other: o.slot.name };
    }
    const fd = frontDir(rot) * DEG;
    const door = { x: x + Math.cos(fd) * (slot.h / 2), y: y + Math.sin(fd) * (slot.h / 2) };
    const lane = { a: door, b: { x: T.x, y: T.y } };
    for (const o of placed) {
      if (closestPointOnSegment(o, lane.a, lane.b).distance - o.R >= laneWidth / 2) continue;
      if (convexDistance([lane.a, lane.b], o.corners) < laneWidth / 2) return { ok: false, why: 'lane', other: o.slot.name };
    }
    return { ok: true, rot, corners, door, lane, frontDist, nearest, R };
  };

  const accept = (slot, x, y, r) => {
    const entry = { slot, x, y, R: r.R, rot: r.rot, corners: r.corners, door: r.door, lane: r.lane, frontDist: r.frontDist };
    placed.push(entry);
    if (r.frontDist > 25) {
      network.push({ a: r.lane.a, b: r.lane.b, w: laneWidth });
      forbidden.push({ poly: [r.lane.a, r.lane.b], half: laneWidth / 2 });
      lanes.push({ a: r.lane.a, b: r.lane.b });
    }
  };

  for (const slot of slots) {
    if (slot.pin) {
      const r = evaluate(slot, slot.pin.x, slot.pin.y, slot.pin.rot, true);
      if (r.ok) accept(slot, slot.pin.x, slot.pin.y, r);
      else failed.push({ slot, reason: `the pinned position ${slot.pin.x},${slot.pin.y} ${REASONS[r.why] ?? r.why}${r.other ? ` ("${r.other}")` : ''}`, tally: { [r.why]: 1 }, pinned: true });
      continue;
    }
    const tally = {};
    let best = null;
    for (let y = box.minY + step / 2; y <= box.maxY; y += step) {
      for (let x = box.minX + step / 2; x <= box.maxX; x += step) {
        const cx = Math.round(x);
        const cy = Math.round(y);
        const r = evaluate(slot, cx, cy, undefined);
        if (!r.ok) {
          tally[r.why] = (tally[r.why] ?? 0) + 1;
          continue;
        }
        const score = r.frontDist + 0.35 * Math.max(0, 330 - r.nearest) + rng.next() * 12;
        if (!best || score < best.score - 1e-9) best = { score, x: cx, y: cy, r };
      }
    }
    if (best) accept(slot, best.x, best.y, best.r);
    else failed.push({ slot, reason: summariseTally(tally), tally });
  }
  return { placed, failed, lanes };
}

const REASONS = {
  outside: 'is outside the free ground (the wall keeps clear ground all round)',
  plaza: 'covers the plaza',
  street: 'is on a street',
  neighbour: 'is too close to another building',
  lane: 'has no clear lane from its door',
  target: 'is on top of the plaza or a street',
  far: 'is too far from the plaza and the streets',
};

/** "no spot: 300 outside the wall clearance, 150 too close to other buildings ..." */
function summariseTally(tally) {
  const parts = Object.entries(tally)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([why, n]) => `${n} ${{ outside: 'outside the free ground', plaza: 'on the plaza', street: 'on a street', neighbour: 'too close to another building', lane: 'without a clear lane', target: 'on the plaza or a street', far: 'too far from the plaza and the streets' }[why] ?? why}`);
  return parts.length > 0 ? `no free spot (candidates: ${parts.join(', ')})` : 'no free spot';
}

/**
 * A rough first guess of the wall radius that holds the slots: the footprints with their clear ground, the plaza and the streets as area, over the share
 * of a round wall that a layout can really use. Only a starting point for the search of the radius that fits.
 */
export function estimateRadius({ slots, plazaR, buildingGap, wallClearance, thickness, gates }) {
  let area = Math.PI * (plazaR + 10) ** 2 * 1.1;
  for (const s of slots) area += (s.w + buildingGap) * (s.h + buildingGap);
  area += gates * 90 * 300;
  return Math.ceil(Math.sqrt(area / (Math.PI * 0.55)) + wallClearance + thickness / 2);
}
