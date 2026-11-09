// Pure polyline helpers: arc-length addressing of an OPEN path or a CLOSED ring. A wall, a fence, a river and a corridor are
// all "something along a path", and every one of them needs the same few operations: how long is it, where is the point 120
// units along, which part lies between two arc lengths, where is the point of the path nearest to a position, where does a ray
// from the centre leave the outline. They live here once (R2 S owns this file; W's curve.js builds on it).
//
// Conventions (poly.js): world units, y down, a ring is Point[] implicitly closed (no repeated first point), angles in degrees
// clockwise on screen with 0 = +x. Everything is a pure function of its arguments and returns UNROUNDED coordinates.
//
// `closed` selects the ring semantics: the closing segment (last -> first) exists and arc lengths wrap around `total`.
// `info` is the optional result of cumulative(path, closed): pass it when you call several of these on one path.

import { closestPointOnSegment, DEG } from './poly.js';
import { rayHits } from './segment.js';

/** @typedef {import('./poly.js').Point} Point */
/** @typedef {{ cum: number[], total: number }} PathInfo cumulative arc length at every vertex (closed: one extra entry for the closing segment) */
/** @typedef {{ x: number, y: number, tx: number, ty: number, seg: number, s: number }} PathPoint position, unit tangent, index of the segment and the arc length actually used */

const hyp = Math.hypot;
const EPS = 1e-9;

/**
 * Cumulative arc length at every vertex. `cum[i]` is the length from the start to vertex i; a closed path has one more entry
 * (`cum[n]` = the full perimeter, the closing segment included). `total` is the last entry.
 * @param {Point[]} path
 * @param {boolean} [closed]
 * @returns {PathInfo}
 */
export function cumulative(path, closed = false) {
  const n = path.length;
  const m = closed ? n : Math.max(0, n - 1);
  const cum = [0];
  for (let i = 0; i < m; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    cum.push(cum[i] + hyp(b.x - a.x, b.y - a.y));
  }
  return { cum, total: cum[m] };
}

/** Index of the last segment that starts at or before arc length `s` (binary search over cum). */
function segmentAt(cum, s) {
  let lo = 0;
  let hi = cum.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * The point at arc length `s` with the unit tangent of the segment it lies on. A closed path wraps (any s, negative too); an open path
 * clamps to [0, total]. At a vertex the tangent is the one of the segment that STARTS there (the last segment at the very end).
 * @param {Point[]} path at least 2 points
 * @param {boolean} closed
 * @param {number} s
 * @param {PathInfo} [info]
 * @returns {PathPoint}
 */
export function pointAt(path, closed, s, info = cumulative(path, closed)) {
  const { cum, total } = info;
  const n = path.length;
  let u = closed ? (total > 0 ? ((s % total) + total) % total : 0) : Math.max(0, Math.min(total, s));
  let i = segmentAt(cum, u);
  // a zero-length segment has no direction: take the nearest segment that has one (the path was not de-duplicated)
  if (cum[i + 1] - cum[i] < EPS) {
    let j = i;
    while (j + 1 < cum.length - 1 && cum[j + 1] - cum[j] < EPS) j++;
    if (cum[j + 1] - cum[j] < EPS) {
      j = i;
      while (j > 0 && cum[j + 1] - cum[j] < EPS) j--;
    }
    i = j;
    u = Math.max(cum[i], Math.min(cum[i + 1], u));
  }
  const a = path[i];
  const b = path[(i + 1) % n];
  const len = cum[i + 1] - cum[i];
  if (len < EPS) return { x: a.x, y: a.y, tx: 1, ty: 0, seg: i, s: u };
  const t = (u - cum[i]) / len;
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, tx: (b.x - a.x) / len, ty: (b.y - a.y) / len, seg: i, s: u };
}

/**
 * The part of the path between arc lengths s0 and s1 as a polyline: the start point, every vertex strictly in between, the end point.
 * Open: both are clamped to [0, total]. Closed: s0 is normalised into [0, total) and s1 may exceed `total` (up to s0 + total) to wrap
 * through the start vertex. [] when the interval is empty (s1 <= s0).
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {number} s0
 * @param {number} s1
 * @param {PathInfo} [info]
 * @returns {Point[]}
 */
export function subPath(path, closed, s0, s1, info = cumulative(path, closed)) {
  const { cum, total } = info;
  const n = path.length;
  if (closed && total > 0) {
    const k = Math.floor(s0 / total);
    s0 -= k * total;
    s1 -= k * total;
    s1 = Math.min(s1, s0 + total);
  } else {
    s0 = Math.max(0, s0);
    s1 = Math.min(total, s1);
  }
  if (!(s1 - s0 > EPS)) return [];
  const out = [];
  const p0 = pointAt(path, closed, s0, info);
  out.push({ x: p0.x, y: p0.y });
  const laps = closed ? 2 : 1;
  for (let lap = 0; lap < laps; lap++) {
    for (let idx = 0; idx < n; idx++) {
      const cs = lap * total + cum[idx];
      if (cs > s0 + EPS && cs < s1 - EPS) out.push({ x: path[idx].x, y: path[idx].y });
    }
  }
  const p1 = pointAt(path, closed, s1, info);
  const last = out[out.length - 1];
  if (hyp(last.x - p1.x, last.y - p1.y) > 1e-6) out.push({ x: p1.x, y: p1.y });
  return out;
}

/**
 * The point of the path nearest to `p`: its arc length, position and distance. Ties go to the smaller arc length.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {Point} p
 * @param {PathInfo} [info]
 * @returns {{ s: number, x: number, y: number, distance: number }}
 */
export function nearestOnPath(path, closed, p, info = cumulative(path, closed)) {
  const n = path.length;
  const m = closed ? n : n - 1;
  let best = { s: 0, x: path[0].x, y: path[0].y, distance: Infinity };
  for (let i = 0; i < m; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const c = closestPointOnSegment(p, a, b);
    if (c.distance < best.distance - 1e-12) best = { s: info.cum[i] + hyp(c.x - a.x, c.y - a.y), x: c.x, y: c.y, distance: c.distance };
  }
  return best;
}

/**
 * Arc length of the point of the path nearest to `p`.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {Point} p
 * @param {PathInfo} [info]
 * @returns {number}
 */
export function nearestS(path, closed, p, info = cumulative(path, closed)) {
  return nearestOnPath(path, closed, p, info).s;
}

/**
 * Arc length of the OUTERMOST crossing of the ray from `origin` in direction `angleDeg` with the path (the farthest one: on a concave
 * outline a ray from the centre can cross the outline several times and the wall is where it finally leaves). null when it never crosses.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {Point} origin
 * @param {number} angleDeg clockwise on screen, 0 = +x (east), 90 = south
 * @param {PathInfo} [info]
 * @returns {number|null}
 */
export function rayHitS(path, closed, origin, angleDeg, info = cumulative(path, closed)) {
  const rad = angleDeg * DEG;
  let far = null;
  for (const h of rayHits(path, closed, origin, Math.cos(rad), Math.sin(rad))) if (!far || h.t > far.t) far = h;
  if (!far) return null;
  const a = path[far.i];
  const b = path[(far.i + 1) % path.length];
  return info.cum[far.i] + far.u * hyp(b.x - a.x, b.y - a.y);
}

/**
 * Merges overlapping intervals { s0, s1 } (sorted by s0; touching intervals merge too). With `total` the intervals live on a ring of that
 * length: s0 is normalised into [0, total), an interval longer than `total` covers the whole ring, and an interval that wraps past `total`
 * is merged with the ones at the start (the result may then have s1 > total for the last interval; the covered ring is the same).
 * Extra fields of an interval are dropped.
 * @param {{ s0: number, s1: number }[]} list
 * @param {number} [total] ring length (closed paths)
 * @returns {{ s0: number, s1: number }[]}
 */
export function mergeIntervals(list, total) {
  const ring = total !== undefined && total > 0;
  const parts = [];
  for (const g of list) {
    if (!(g.s1 > g.s0)) continue;
    if (!ring) {
      parts.push({ s0: g.s0, s1: g.s1 });
      continue;
    }
    if (g.s1 - g.s0 >= total) return [{ s0: 0, s1: total }];
    const k = Math.floor(g.s0 / total);
    const a = g.s0 - k * total;
    const b = g.s1 - k * total;
    if (b <= total) parts.push({ s0: a, s1: b });
    else parts.push({ s0: a, s1: total }, { s0: 0, s1: b - total }); // wraps past the end: two pieces, joined again below
  }
  parts.sort((x, y) => x.s0 - y.s0 || x.s1 - y.s1);
  const out = [];
  for (const g of parts) {
    const last = out[out.length - 1];
    if (last && g.s0 <= last.s1) last.s1 = Math.max(last.s1, g.s1);
    else out.push({ s0: g.s0, s1: g.s1 });
  }
  // a ring: the interval that ends at the end of the ring continues into the one that starts at 0
  if (ring && out.length > 1 && out[0].s0 <= 0 && out[out.length - 1].s1 >= total) {
    const first = out.shift();
    const last = out[out.length - 1];
    out[out.length - 1] = { s0: last.s0, s1: total + first.s1 };
  }
  return out;
}

/**
 * A rectangle centred at (cx, cy), `len` long along the unit direction (tx, ty) and `wid` wide across it, as 4 points
 * (start-left, end-left, end-right, start-right in the frame of the direction; clockwise on screen for a +x direction).
 * @param {number} cx
 * @param {number} cy
 * @param {number} tx
 * @param {number} ty
 * @param {number} len
 * @param {number} wid
 * @returns {Point[]}
 */
export function rectAround(cx, cy, tx, ty, len, wid) {
  const nx = -ty;
  const ny = tx;
  const hl = len / 2;
  const hw = wid / 2;
  return [
    { x: cx - tx * hl - nx * hw, y: cy - ty * hl - ny * hw },
    { x: cx + tx * hl - nx * hw, y: cy + ty * hl - ny * hw },
    { x: cx + tx * hl + nx * hw, y: cy + ty * hl + ny * hw },
    { x: cx - tx * hl + nx * hw, y: cy - ty * hl + ny * hw },
  ];
}

/**
 * The path resampled at an equal arc-length spacing close to `step` (at least 2 samples per open path, 3 per ring). The first sample is the
 * first vertex; an open path keeps its last vertex as the last sample; a ring does not repeat the first.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {number} step world units > 0
 * @returns {Point[]}
 */
export function resample(path, closed, step) {
  const info = cumulative(path, closed);
  if (!(info.total > 0)) return path.map((p) => ({ x: p.x, y: p.y }));
  const count = Math.max(closed ? 3 : 1, Math.round(info.total / step));
  const out = [];
  const lim = closed ? count : count + 1;
  for (let k = 0; k < lim; k++) {
    const p = pointAt(path, closed, (k / count) * info.total, info);
    out.push({ x: p.x, y: p.y });
  }
  return out;
}

/**
 * Splits every segment into ceil(length / max) equal parts: the corners stay among the points and no two neighbours are more than `max` apart (the
 * shape of the path does not change). An open path ends on its last vertex, a ring does not repeat its first. Repeated points collapse (a segment of length
 * 0 adds nothing). With `along` every point also carries `s`, the arc length from the first vertex. Unlike `resample` the corners are kept.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {number} max world units > 0
 * @param {{ along?: boolean }} [opts]
 * @returns {(Point & { s?: number })[]}
 */
export function densify(path, closed, max, { along = false } = {}) {
  const n = path.length;
  const m = closed ? n : n - 1;
  const out = [];
  let walked = 0;
  for (let i = 0; i < m; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const len = hyp(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const k = max > 0 ? Math.max(1, Math.ceil(len / max)) : 1;
    for (let j = 0; j < k; j++) {
      const p = { x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k };
      if (along) p.s = walked + (len * j) / k;
      out.push(p);
    }
    walked += len;
  }
  if (!closed && n > 0) out.push(along ? { x: path[n - 1].x, y: path[n - 1].y, s: walked } : { x: path[n - 1].x, y: path[n - 1].y });
  return out;
}

/**
 * The turning angle in degrees (0 = straight on, 180 = a U-turn) of the path at vertex `i`: the angle between the direction of the incoming
 * and the outgoing segment. Vertices without both neighbours (the ends of an open path) turn 0.
 * @param {Point[]} path
 * @param {boolean} closed
 * @param {number} i
 * @returns {number}
 */
export function turnAt(path, closed, i) {
  const n = path.length;
  if (!closed && (i <= 0 || i >= n - 1)) return 0;
  const prev = path[(i + n - 1) % n];
  const here = path[i];
  const next = path[(i + 1) % n];
  const ax = here.x - prev.x;
  const ay = here.y - prev.y;
  const bx = next.x - here.x;
  const by = next.y - here.y;
  if (hyp(ax, ay) < EPS || hyp(bx, by) < EPS) return 0;
  return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) / DEG;
}
