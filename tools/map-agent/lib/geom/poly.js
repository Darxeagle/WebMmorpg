// Pure polygon helpers that the editor's navmesh/geometry.js does not have. Everything else (signedArea,
// polygonBounds, pointInPolygon, ensureClockwise, rectToPolygon ...) comes from the bridge: do not
// re-implement those here. The ops track EXTENDS this file (keep functions pure, documented, side-effect
// free; no I/O, no Clipper: boolean ops live in clip.js).
//
// Conventions (inherited from the editor): world units, Y points down on screen, a polygon is
// `Point[]` implicitly closed (no repeated first point), signedArea() > 0 means CLOCKWISE on screen.
// Authored coordinates are whole numbers: functions that CREATE authored geometry return integers.

import { signedArea, polygonBounds, distancePointToSegment, segmentsIntersect, roundPoints } from '../bridge/editorBridge.js';
import { createRng } from '../kernel/rng.js';
import { orient, segmentsCross } from './segment.js';

/**
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ minX: number, minY: number, maxX: number, maxY: number }} Bounds
 * @typedef {{ points: Point[], holes: Point[][] }} ExPolygon  a polygon with holes (Clipper output shape)
 */

/**
 * Axis-aligned rectangle as 4 integer points, clockwise on screen (top-left, top-right, bottom-right,
 * bottom-left), the same corner order as the editor's rectToPolygon. Width/height are exact:
 * x1 - x0 === width.
 * @param {number} width
 * @param {number} height
 * @param {number} [cx]
 * @param {number} [cy]
 * @returns {Point[]}
 */
export function rectPoints(width, height, cx = 0, cy = 0) {
  const x0 = Math.round(cx - width / 2);
  const y0 = Math.round(cy - height / 2);
  const x1 = x0 + width;
  const y1 = y0 + height;
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

/** The ring of an axis-aligned box given by its bounds (top-left, top-right, bottom-right, bottom-left: clockwise on screen). @param {Bounds} b @returns {Point[]} */
export const boxRing = (b) => [
  { x: b.minX, y: b.minY },
  { x: b.maxX, y: b.minY },
  { x: b.maxX, y: b.maxY },
  { x: b.minX, y: b.maxY },
];

/** Absolute polygon area (winding independent). @param {Point[]} points */
export function area(points) {
  return Math.abs(signedArea(points));
}

/** Area of a polygon with holes: outer minus holes. @param {ExPolygon} ex */
export function exPolygonArea(ex) {
  return area(ex.points) - (ex.holes ?? []).reduce((sum, hole) => sum + area(hole), 0);
}

/** Total area of a list of polygons-with-holes. @param {ExPolygon[]} exPolygons */
export function totalArea(exPolygons) {
  return exPolygons.reduce((sum, ex) => sum + exPolygonArea(ex), 0);
}

/**
 * Area-weighted centroid of a simple polygon; falls back to the vertex average for a zero-area polygon.
 * @param {Point[]} points
 * @returns {Point}
 */
export function centroid(points) {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    const cross = p.x * q.y - q.x * p.y;
    a += cross;
    cx += (p.x + q.x) * cross;
    cy += (p.y + q.y) * cross;
  }
  if (Math.abs(a) < 1e-9) {
    const n = points.length || 1;
    return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/**
 * Bounding box of several polygons together; null for an empty list.
 * @param {Point[][]} polygons
 * @returns {Bounds|null}
 */
export function boundsOfAll(polygons) {
  let out = null;
  for (const poly of polygons) {
    if (poly.length === 0) continue;
    const b = polygonBounds(poly);
    out = out ? unionBounds(out, b) : b;
  }
  return out;
}

/** The smallest box that holds both boxes. @param {Bounds} a @param {Bounds} b @returns {Bounds} */
export const unionBounds = (a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) });

/** How round a shape is: 4 pi A / P^2 (1 = a circle, near 0 = a sliver). 0 without a perimeter. @param {number} areaOf @param {number} perimeter */
export const compactness = (areaOf, perimeter) => (perimeter > 0 ? (4 * Math.PI * areaOf) / (perimeter * perimeter) : 0);

/** A ring rounded to whole numbers with consecutive duplicates (and a repeated closing vertex) dropped: how every authored ring is stored. @param {Point[]} points @returns {Point[]} */
export const roundRing = (points) => dedupeRing(roundPoints(points));

/** True for a ring with at least 3 vertices that are all finite points. @param {unknown} ring */
export const isFiniteRing = (ring) => Array.isArray(ring) && ring.length >= 3 && ring.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));

/** True when two boxes meet (touching counts). @param {Bounds} a @param {Bounds} b */
export const boundsOverlap = (a, b) => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** A simple polygon as a region (a polygon without holes). @param {Point[]} points @returns {ExPolygon} */
export const toRegion = (points) => ({ points, holes: [] });

/** Plain polygons as regions. @param {Point[][]} polygons @returns {ExPolygon[]} */
export const toRegions = (polygons) => polygons.map(toRegion);

/** Every ring (outer rings and holes) of a list of polygons-with-holes. @param {ExPolygon[]} regions @returns {Point[][]} */
export function ringsOf(regions) {
  const out = [];
  for (const ex of regions) {
    out.push(ex.points);
    for (const hole of ex.holes ?? []) out.push(hole);
  }
  return out;
}

/**
 * Bounding box of the outer rings of a list of polygons-with-holes (holes lie inside them); null for an empty list.
 * @param {ExPolygon[]} regions
 * @returns {Bounds|null}
 */
export function boundsOfRegions(regions) {
  return boundsOfAll(regions.map((r) => r.points));
}

/**
 * The point of segment ab closest to `p`, with its distance: { x, y, distance }. The same arithmetic as the core's
 * distancePointToSegment (which returns the distance only), so the two always agree to the last bit.
 * @param {Point} p
 * @param {Point} a
 * @param {Point} b
 * @returns {{ x: number, y: number, distance: number }}
 */
export function closestPointOnSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const x = a.x + t * dx, y = a.y + t * dy;
  return { x, y, distance: Math.hypot(p.x - x, p.y - y) };
}

/**
 * Shortest distance from `p` to the boundary (any edge) of the polygon, whether `p` is inside or outside.
 * @param {Point} p
 * @param {Point[]} points
 * @returns {number}
 */
export function distanceToBoundary(p, points) {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    best = Math.min(best, distancePointToSegment(p, points[i], points[(i + 1) % points.length]));
  }
  return best;
}

/**
 * First pair of non-adjacent edges of a closed ring that cross, or null: THE self-intersection predicate of the toolkit.
 *   touching: false (default)  only PROPER crossings: two edges that cross through each other. A vertex that merely
 *                              touches another edge or vertex is fine (what the server's zone reader and the merged
 *                              obstacles tolerate)
 *   touching: true             a touch counts too (a vertex on another edge, a pinched outline), through the editor's
 *                              inclusive segmentsIntersect: what authored geometry (territory, ops shapes) must avoid and
 *                              what the Godot client's ground builder is assumed to skip
 *   closed: false              the points are an OPEN path (no closing edge): does the path cross itself (a loop)?
 * O(n^2) with a bounding-box prefilter: meant for authored outlines.
 * @param {Point[]} ring finite points without consecutive duplicates (see dedupeRing)
 * @param {{ touching?: boolean, closed?: boolean }} [opts]
 * @returns {{ x: number, y: number, a: number, b: number }|null} the crossing (or touching) point and the two edge indices
 */
export function firstCrossing(ring, { touching = false, closed = true } = {}) {
  const n = ring.length;
  if (n < 4) return null;
  const edges = closed ? n : n - 1;
  const box = [];
  for (let i = 0; i < edges; i++) {
    const p = ring[i], q2 = ring[(i + 1) % n];
    box.push([Math.min(p.x, q2.x), Math.max(p.x, q2.x), Math.min(p.y, q2.y), Math.max(p.y, q2.y)]);
  }
  for (let i = 0; i < edges; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    for (let j = i + 2; j < edges; j++) {
      if (closed && i === 0 && j === edges - 1) continue; // adjacent edges share an endpoint by construction
      if (box[i][1] < box[j][0] || box[j][1] < box[i][0] || box[i][3] < box[j][2] || box[j][3] < box[i][2]) continue;
      const c = ring[j], d = ring[(j + 1) % n];
      if (segmentsCross(a, b, c, d)) {
        const d3 = orient(c, d, a), d4 = orient(c, d, b);
        const t = d3 / (d3 - d4); // where a -> b meets the line through c -> d
        return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, a: i, b: j };
      }
      if (touching && segmentsIntersect(a, b, c, d)) {
        const near = (v) => Math.abs(v) < 1e-9;
        const at = near(orient(a, b, c)) ? c : near(orient(a, b, d)) ? d : near(orient(c, d, a)) ? a : near(orient(c, d, b)) ? b : a; // a touching endpoint is a fine marker
        return { x: at.x, y: at.y, a: i, b: j };
      }
    }
  }
  return null;
}

/**
 * Everything that makes a polygon unusable as a territory/obstacle outline, as a list of short reason codes
 * (empty = fine): 'too-few-vertices', 'non-finite', 'duplicate-vertex' (consecutive equal points),
 * 'zero-area', 'self-intersection' (see firstCrossing for `touching`: the default `true` is the strict rule for
 * AUTHORED geometry). Meant for authored outlines (tens to hundreds of vertices).
 * @param {Point[]} points
 * @param {{ touching?: boolean }} [opts]
 * @returns {string[]}
 */
export function polygonProblems(points, { touching = true } = {}) {
  if (!Array.isArray(points) || points.length < 3) return ['too-few-vertices'];
  if (points.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return ['non-finite'];
  const problems = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    if (a.x === b.x && a.y === b.y) {
      problems.push('duplicate-vertex');
      break;
    }
  }
  if (problems.length === 0 && firstCrossing(points, { touching }) !== null) problems.push('self-intersection');
  // a symmetric bow tie also has signed area 0, so only report zero-area when nothing more specific was found
  if (problems.length === 0 && area(points) === 0) problems.push('zero-area');
  return problems;
}

/** @param {Point[]} points */
export function isSimplePolygon(points) {
  return polygonProblems(points).length === 0;
}

// ---- organic blob ---------------------------------------------------------------------------------

export const BLOB_MIN_SIZE = 100;

/**
 * A deterministic, organic, irregular SIMPLE polygon for a territory: 24 to 48 vertices, integer coordinates, bounding box
 * fitted to width x height and centred on (cx, cy). It is the ops blob generator (blobPolygon: radial noise around the centre,
 * strictly increasing angles, so star-shaped and never self-intersecting before rounding) on a unit circle, scaled to the box
 * (an affine fit keeps it star-shaped); the result is re-checked after rounding and throws a RangeError in the (practically
 * impossible for size >= 100) case that rounding broke it. Winding is clockwise on screen (signedArea > 0).
 *
 * The sequence of PRNG draws is part of the contract: same (width, height, seed, cx, cy) => byte-identical polygon on every
 * machine (one draw for the vertex count, then blobPolygon's: octave phases, one jitter per vertex).
 * @param {{ width: number, height: number, seed: number, cx?: number, cy?: number }} spec
 * @returns {Point[]}
 */
export function blob({ width, height, seed, cx = 0, cy = 0 }) {
  if (!(width >= BLOB_MIN_SIZE) || !(height >= BLOB_MIN_SIZE)) throw new RangeError(`blob size must be at least ${BLOB_MIN_SIZE}x${BLOB_MIN_SIZE}`);
  const rng = createRng(seed);
  const n = rng.int(24, 48);
  const raw = blobPolygon({ cx: 0, cy: 0, rx: 1, ry: 1, n, roughness: 0.3, octaves: 4, rng });
  const b = polygonBounds(raw);
  const sx = width / (b.maxX - b.minX);
  const sy = height / (b.maxY - b.minY);
  const x0 = Math.round(cx - width / 2);
  const y0 = Math.round(cy - height / 2);
  const out = dedupeRing(raw.map((p) => ({ x: Math.round(x0 + (p.x - b.minX) * sx), y: Math.round(y0 + (p.y - b.minY) * sy) })));
  const problems = polygonProblems(out);
  if (problems.length > 0) throw new RangeError(`blob seed ${seed} produced an invalid polygon (${problems.join(', ')})`);
  return out;
}

// =====================================================================================================
// Additions of the ops track (R1 O). Everything below is pure and returns UNROUNDED coordinates: shapes are
// rounded exactly once, by the emit layer (lib/ops/emit.js) through MapModel.add* / clip.roundAndRepair.
// Angles are degrees, clockwise on screen (y down), 0 = +x, 90 = +y, like the editor's rotationDeg.
// =====================================================================================================

/** Radians per degree. */
export const DEG = Math.PI / 180;

/** An angle in degrees normalised into [0, 360). @param {number} deg */
export const norm360 = (deg) => ((deg % 360) + 360) % 360;

/**
 * The compass words of the agent-facing vocabulary as angles: degrees clockwise on screen, 0 = east, 90 = south (y down). THE one table (gaps, doors, camps).
 * @type {Readonly<Record<'N'|'NE'|'E'|'SE'|'S'|'SW'|'W'|'NW', number>>}
 */
export const COMPASS = Object.freeze({ N: 270, NE: 315, E: 0, SE: 45, S: 90, SW: 135, W: 180, NW: 225 });

/**
 * cos/sin of an angle in degrees, exact for multiples of 90 (so a 90 degree rotation of integers stays integral).
 * @param {number} deg
 * @returns {{ cos: number, sin: number }}
 */
export function cosSin(deg) {
  const d = norm360(deg);
  if (d === 0) return { cos: 1, sin: 0 };
  if (d === 90) return { cos: 0, sin: 1 };
  if (d === 180) return { cos: -1, sin: 0 };
  if (d === 270) return { cos: 0, sin: -1 };
  return { cos: Math.cos(d * DEG), sin: Math.sin(d * DEG) };
}

/**
 * Rotates a point around a pivot (clockwise on screen). Float result.
 * @param {Point} p
 * @param {number} deg
 * @param {Point} [pivot]
 * @returns {Point}
 */
export function rotatePoint(p, deg, pivot = { x: 0, y: 0 }) {
  const { cos, sin } = cosSin(deg);
  const dx = p.x - pivot.x;
  const dy = p.y - pivot.y;
  return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
}

/** Normalises an angle into (-180, 180]. @param {number} deg */
export function normalizeDeg(deg) {
  let d = deg % 360;
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  return d;
}

/**
 * Regular polygon: vertex k sits at angle rotDeg + k * 360 / sides around (cx, cy). Clockwise on screen.
 * @param {{ cx: number, cy: number, r: number, sides: number, rotDeg?: number }} spec
 * @returns {Point[]}
 */
export function regularPolygon({ cx, cy, r, sides, rotDeg = 0 }) {
  const out = [];
  for (let i = 0; i < sides; i++) {
    const { cos, sin } = cosSin(rotDeg + (360 * i) / sides);
    out.push({ x: cx + r * cos, y: cy + r * sin });
  }
  return out;
}

/**
 * Ellipse as an n-gon (semi-axes rx along the rotated x axis, ry along y), clockwise on screen.
 * @param {{ cx: number, cy: number, rx: number, ry: number, rotDeg?: number, n?: number }} spec
 * @returns {Point[]}
 */
export function ellipsePolygon({ cx, cy, rx, ry, rotDeg = 0, n = 48 }) {
  const rot = cosSin(rotDeg);
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = cosSin((360 * i) / n);
    const lx = rx * t.cos;
    const ly = ry * t.sin;
    out.push({ x: cx + lx * rot.cos - ly * rot.sin, y: cy + lx * rot.sin + ly * rot.cos });
  }
  return out;
}

/**
 * Rectangle with rounded corners (quarter-circle arcs, vertex density from `arcTolerance`), clockwise on screen.
 * `radius` is clamped to half of the shorter side; radius 0 gives the plain rectangle.
 * @param {{ cx: number, cy: number, w: number, h: number, rotDeg?: number, radius?: number, arcTolerance?: number }} spec
 * @returns {Point[]}
 */
export function roundedRectPolygon({ cx, cy, w, h, rotDeg = 0, radius = 0, arcTolerance = 0.5 }) {
  const hw = w / 2;
  const hh = h / 2;
  const r = Math.max(0, Math.min(radius, hw, hh));
  const local = [];
  if (r === 0) {
    local.push({ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh });
  } else {
    const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - arcTolerance / r)));
    const segments = Math.max(2, Math.ceil(Math.PI / 2 / (step > 0 ? step : Math.PI / 2)));
    const corners = [
      { x: -hw + r, y: -hh + r, from: 180 }, // top-left
      { x: hw - r, y: -hh + r, from: 270 }, // top-right
      { x: hw - r, y: hh - r, from: 0 }, // bottom-right
      { x: -hw + r, y: hh - r, from: 90 }, // bottom-left
    ];
    for (const c of corners) {
      for (let s = 0; s <= segments; s++) {
        const a = cosSin(c.from + (90 * s) / segments);
        local.push({ x: c.x + r * a.cos, y: c.y + r * a.sin });
      }
    }
  }
  const rot = cosSin(rotDeg);
  return dedupeRing(local).map((p) => ({ x: cx + p.x * rot.cos - p.y * rot.sin, y: cy + p.x * rot.sin + p.y * rot.cos }));
}

/**
 * Organic SIMPLE polygon (radial noise): `n` vertices at strictly increasing polar angles around the centre, radius
 * factor `1 + roughness * f(theta)` with f a sum of `octaves` low-frequency sine harmonics in [-1, 1]. A star-shaped
 * polygon (every radius > 0, angles increasing) cannot self-intersect, and a linear map (the ellipse scaling and the
 * rotation) keeps it star-shaped. Unrounded; the emit layer rounds and repairs tiny shapes.
 * The sequence of rng draws (octaves phases, then one jitter per vertex) is part of the contract.
 * @param {{ cx: number, cy: number, rx: number, ry?: number, rotDeg?: number, n?: number, roughness?: number, octaves?: number, rng: { next: () => number } }} spec
 * @returns {Point[]}
 */
export function blobPolygon({ cx, cy, rx, ry = rx, rotDeg = 0, n = 48, roughness = 0.25, octaves = 3, rng }) {
  const harmonics = [];
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const amp = 1 / (o + 1);
    harmonics.push({ k: o + 2, amp, phase: rng.next() * 2 * Math.PI });
    total += amp;
  }
  const rough = Math.max(0, Math.min(0.7, roughness));
  const step = 360 / n;
  const rot = cosSin(rotDeg);
  const out = [];
  for (let i = 0; i < n; i++) {
    const thetaDeg = (i + (rng.next() - 0.5) * 0.4) * step; // +-0.2 step keeps the angles strictly increasing
    const theta = thetaDeg * DEG;
    let f = 0;
    for (const h of harmonics) f += h.amp * Math.sin(h.k * theta + h.phase);
    const factor = 1 + rough * (f / total);
    const lx = rx * factor * Math.cos(theta);
    const ly = ry * factor * Math.sin(theta);
    out.push({ x: cx + lx * rot.cos - ly * rot.sin, y: cy + lx * rot.sin + ly * rot.cos });
  }
  return out;
}

/**
 * Length of a polyline (or of a closed ring when `closed`).
 * @param {Point[]} path
 * @param {boolean} [closed]
 * @returns {number}
 */
export function pathLength(path, closed = false) {
  let sum = 0;
  const n = path.length;
  for (let i = 0; i + 1 < n; i++) sum += Math.hypot(path[i + 1].x - path[i].x, path[i + 1].y - path[i].y);
  if (closed && n > 1) sum += Math.hypot(path[0].x - path[n - 1].x, path[0].y - path[n - 1].y);
  return sum;
}

/**
 * Smooth curve THROUGH every control point (cardinal / Catmull-Rom spline), sampled so that no two samples are more
 * than about `step` apart. `tension` 0.5 is the standard Catmull-Rom curve, lower is tighter (straighter), higher
 * rounder. The control points themselves are among the returned points, so the curve visits them exactly.
 * @param {Point[]} path at least 2 points
 * @param {{ tension?: number, step?: number, closed?: boolean }} [opts]
 * @returns {Point[]}
 */
export function smoothPath(path, { tension = 0.5, step = 30, closed = false } = {}) {
  const n = path.length;
  if (n < 3 || !(step > 0)) return path.map((p) => ({ x: p.x, y: p.y }));
  const at = (i) => {
    if (closed) return path[((i % n) + n) % n];
    if (i < 0) return { x: 2 * path[0].x - path[1].x, y: 2 * path[0].y - path[1].y };
    if (i >= n) return { x: 2 * path[n - 1].x - path[n - 2].x, y: 2 * path[n - 1].y - path[n - 2].y };
    return path[i];
  };
  const segments = closed ? n : n - 1;
  const out = [];
  for (let i = 0; i < segments; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const m1 = { x: tension * (p2.x - p0.x), y: tension * (p2.y - p0.y) };
    const m2 = { x: tension * (p3.x - p1.x), y: tension * (p3.y - p1.y) };
    const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const count = Math.max(1, Math.ceil(chord / step));
    for (let k = 0; k < count; k++) {
      const t = k / count;
      const t2 = t * t;
      const t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;
      out.push({ x: h00 * p1.x + h10 * m1.x + h01 * p2.x + h11 * m2.x, y: h00 * p1.y + h10 * m1.y + h01 * p2.y + h11 * m2.y });
    }
  }
  if (!closed) out.push({ x: path[n - 1].x, y: path[n - 1].y });
  return out;
}

/**
 * Removes consecutive duplicate vertices and a repeated closing vertex (exact equality; round first for float input).
 * THE one dedupe of a ring; a non-array gives [] and entries that are not points never match.
 * @param {Point[]} points
 * @returns {Point[]} a new array of (the same) point objects
 */
export function dedupeRing(points) {
  if (!Array.isArray(points)) return [];
  const out = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || prev.x !== p?.x || prev.y !== p?.y) out.push(p);
  }
  while (out.length > 1 && out[0]?.x === out[out.length - 1]?.x && out[0]?.y === out[out.length - 1]?.y) out.pop();
  return out;
}

/**
 * Removes consecutive duplicates of an open path (no closing rule: an open path may legitimately end where it starts).
 * @param {Point[]} points
 * @returns {Point[]}
 */
export function dedupePath(points) {
  const out = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (!prev || prev.x !== p.x || prev.y !== p.y) out.push(p);
  }
  return out;
}

/**
 * Douglas-Peucker simplification of a closed ring: the result deviates from the input by at most `tolerance` world
 * units (every dropped vertex lies within `tolerance` of the kept outline). Rings with fewer than 5 vertices and a
 * non-positive tolerance are returned unchanged. Does not guarantee simplicity for tolerances close to the feature
 * size; callers re-check (clip.roundAndRepair).
 * @param {Point[]} points
 * @param {number} tolerance
 * @returns {Point[]}
 */
export function simplifyRing(points, tolerance) {
  const n = points.length;
  if (n < 5 || !(tolerance > 0)) return points;
  // anchor the ring at vertex 0 and the vertex farthest from it, then run Douglas-Peucker on the two chains
  let far = 1;
  let best = -1;
  for (let i = 1; i < n; i++) {
    const d = (points[i].x - points[0].x) ** 2 + (points[i].y - points[0].y) ** 2;
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const keep = new Array(n).fill(false);
  keep[0] = true;
  keep[far] = true;
  const stack = [[0, far], [far, n]]; // chain from a to b (b === n wraps to vertex 0)
  while (stack.length > 0) {
    const [a, b] = stack.pop();
    const pa = points[a];
    const pb = points[b % n];
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const d = distancePointToSegment(points[i], pa, pb);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > tolerance) {
      keep[at] = true;
      stack.push([a, at], [at, b]);
    }
  }
  const out = points.filter((_, i) => keep[i]);
  return out.length >= 3 ? out : points;
}
