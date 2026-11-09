// Silhouette metrics: "do these two outlines look alike?". The camp placer enforces a MEASURED variety rule with this (every pair of camps
// differs by at least 0.12), the validation can reuse the same numbers. Pure functions on rings (Point[], any winding).
//
//   convexHull / minAreaRect / across      the hull, the Feret length and breadth, the longest vertex-to-vertex distance ("across")
//   metrics(ring)                          area, compactness (4 pi A / P^2), aspect (breadth / length), across, fill of the bounding box
//   radialSignature(ring, n)               n rays from the centroid, the farthest boundary hit per ray, divided by the mean (scale invariant)
//   silhouetteDistance(sigA, sigB)         min over rotations and the mirror image of the RMS difference of two signatures (0 = same outline up to
//                                          turning, flipping and scale; two clearly different families are 0.1 to 0.3 apart)
//
// Calibration (R2 design measurements over 60 draws per family, camps 300-450 across): the same family with other seeds 0.079 on average
// (10th percentile 0.028); two different families 0.163 (10th percentile 0.093); the pilot's three near-identical ovals 0.034 to 0.048.

import { area, centroid, pathLength, compactness } from './poly.js';
import { polygonBounds } from '../bridge/editorBridge.js';
import { rayHits } from './segment.js';

/** @typedef {{ x: number, y: number }} Point */

export const SIGNATURE_RAYS = 32;

/** Convex hull (Andrew's monotone chain). The orientation is irrelevant for the metrics. @param {Point[]} points @returns {Point[]} */
export function convexHull(points) {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/**
 * The minimum-area bounding rectangle (rotating calipers over the hull edges): { w, h } with w >= h, the Feret length and breadth.
 * @param {Point[]} points
 * @returns {{ w: number, h: number }}
 */
export function minAreaRect(points) {
  const hull = convexHull(points);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len === 0) continue;
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const q of hull) {
      const u = (q.x - a.x) * ux + (q.y - a.y) * uy;
      const v = -(q.x - a.x) * uy + (q.y - a.y) * ux;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const w = maxU - minU;
    const h = maxV - minV;
    if (!best || w * h < best.w * best.h) best = { w, h };
  }
  if (!best) return { w: 0, h: 0 };
  return best.w >= best.h ? best : { w: best.h, h: best.w };
}

/** The longest distance between two vertices of the ring: how many units "across" the shape is. @param {Point[]} points */
export function across(points) {
  const h = convexHull(points);
  let best = 0;
  for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) best = Math.max(best, Math.hypot(h[i].x - h[j].x, h[i].y - h[j].y));
  return best;
}

/**
 * Shape numbers of a ring.
 * @param {Point[]} points
 * @returns {{ area: number, compactness: number, aspect: number, feret: number, across: number, fill: number }}
 *   compactness 1 = a circle; aspect = breadth / length of the minimum rectangle; fill = area / bounding box (what the server's sampling in the zone's box depends on)
 */
export function metrics(points) {
  const a = area(points);
  const per = pathLength(points, true);
  const rect = minAreaRect(points);
  const b = polygonBounds(points);
  const box = (b.maxX - b.minX) * (b.maxY - b.minY);
  return { area: a, compactness: compactness(a, per), aspect: rect.w > 0 ? rect.h / rect.w : 0, feret: rect.w, across: across(points), fill: box > 0 ? a / box : 0 };
}

/**
 * For each of `n` rays from the centroid (angles k * 360 / n, clockwise on screen) the farthest point where the ray meets the boundary,
 * divided by the mean of all of them: a scale-invariant description of the outline.
 * @param {Point[]} points
 * @param {number} [n]
 * @returns {number[]}
 */
export function radialSignature(points, n = SIGNATURE_RAYS) {
  const c = centroid(points);
  const sig = new Array(n).fill(0);
  for (let k = 0; k < n; k++) {
    const ang = (2 * Math.PI * k) / n;
    let far = 0;
    for (const h of rayHits(points, true, c, Math.cos(ang), Math.sin(ang))) if (h.t > far) far = h.t;
    sig[k] = far;
  }
  const mean = sig.reduce((s, v) => s + v, 0) / n || 1;
  return sig.map((v) => v / mean);
}

/**
 * Distance between two radial signatures: the smallest RMS difference over every rotation (a cyclic shift of the rays) and the mirror image.
 * @param {number[]} sa
 * @param {number[]} sb same length as sa
 * @returns {number}
 */
export function silhouetteDistance(sa, sb) {
  const n = sa.length;
  let best = Infinity;
  for (const mirror of [false, true]) {
    const b = mirror ? [...sb].reverse() : sb;
    for (let s = 0; s < n; s++) {
      let sum = 0;
      for (let k = 0; k < n; k++) sum += (sa[k] - b[(k + s) % n]) ** 2;
      best = Math.min(best, Math.sqrt(sum / n));
    }
  }
  return best;
}
