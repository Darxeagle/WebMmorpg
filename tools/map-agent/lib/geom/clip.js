// THE Clipper layer of the toolkit (on the editor's vendored Clipper, via the bridge): every boolean operation, offset and
// stroke of every track goes through here. Everything works on REGIONS (ExPolygon[]: outer ring + holes), so holes
// survive a chain of offset / boolean steps; plain polygon lists (union / intersect / difference) are regions without
// holes. Keep wrappers small and pure.
//
// Coordinates: Clipper works on integers, so points are scaled by SCALE (100, the same scale the core
// navmesh code uses) on the way in and divided on the way out. Results therefore have 0.01 resolution, i.e.
// they are generally NOT whole numbers: callers that store results as authored shapes round them (bridge
// roundPoints, or roundAndRepair below) and, if rounding could introduce a self-intersection, self-union once afterwards.
//
// Windings of the inputs never matter: every outer ring is normalised to one orientation and every hole to the opposite
// one before it reaches Clipper (nonzero fill), so overlapping polygons of different winding union instead of cancelling.

import { ClipperLib, ensureClockwise, polygonBounds } from '../bridge/editorBridge.js';
import { polygonProblems, area, dedupeRing, roundRing, simplifyRing, toRegions, boxRing, boundsOfRegions } from './poly.js';
import { PIECE_VERTICES } from '../kernel/limits.js';

/** @typedef {import('./poly.js').Point} Point */
/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

export const SCALE = 100;

const toIntPath = (points) => points.map((p) => new ClipperLib.IntPoint(Math.round(p.x * SCALE), Math.round(p.y * SCALE)));
const fromIntPath = (path) => path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));

function treeToExPolygons(tree) {
  return ClipperLib.JS.PolyTreeToExPolygons(tree)
    .map((ex) => ({ points: fromIntPath(ex.outer), holes: ex.holes.map(fromIntPath).filter((h) => h.length >= 3) }))
    .filter((ex) => ex.points.length >= 3);
}

/** @typedef {'union'|'intersect'|'difference'|'xor'} BooleanOp */

const CLIP_TYPES = () => ({
  union: ClipperLib.ClipType.ctUnion,
  intersect: ClipperLib.ClipType.ctIntersection,
  difference: ClipperLib.ClipType.ctDifference,
  xor: ClipperLib.ClipType.ctXor,
});

/** Scaled Clipper path with the requested orientation (outer rings: true, holes: false). */
function orientedIntPath(points, outer) {
  const path = toIntPath(points);
  if (ClipperLib.Clipper.Orientation(path) !== outer) path.reverse();
  return path;
}

/** All rings of a region list as consistently oriented Clipper paths (outer: +, holes: -). */
function regionPaths(regions) {
  const paths = [];
  for (const ex of regions) {
    if (!ex || !ex.points || ex.points.length < 3) continue;
    paths.push(orientedIntPath(ex.points, true));
    for (const hole of ex.holes ?? []) if (hole.length >= 3) paths.push(orientedIntPath(hole, false));
  }
  return paths;
}

/**
 * Boolean operation between two lists of polygons-with-holes. Each side is first treated as the UNION of its
 * members (overlapping members of one side merge), then `op` combines the two sides.
 * @param {BooleanOp} op
 * @param {ExPolygon[]} subject
 * @param {ExPolygon[]} [clip]
 * @returns {ExPolygon[]}
 */
export function booleanRegions(op, subject, clip = []) {
  const type = CLIP_TYPES()[op];
  if (type === undefined) throw new RangeError(`booleanRegions: unknown op "${op}"`);
  const subjectPaths = regionPaths(subject);
  const clipPaths = regionPaths(clip);
  if (subjectPaths.length === 0) {
    if (clipPaths.length === 0) return [];
    return op === 'union' || op === 'xor' ? booleanRegions('union', clip, []) : [];
  }
  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(subjectPaths, ClipperLib.PolyType.ptSubject, true);
  if (clipPaths.length > 0) clipper.AddPaths(clipPaths, ClipperLib.PolyType.ptClip, true);
  const tree = new ClipperLib.PolyTree();
  clipper.Execute(type, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return treeToExPolygons(tree);
}

/**
 * Union of plain polygons (winding independent: overlapping/touching polygons merge, enclosed courtyards become holes).
 * @param {Point[][]} polygons
 * @returns {ExPolygon[]}
 */
export function union(polygons) {
  return booleanRegions('union', toRegions(polygons));
}

/**
 * Intersection of the union of `subject` with the union of `clip` (plain polygons).
 * @param {Point[][]} subject
 * @param {Point[][]} clip
 * @returns {ExPolygon[]}
 */
export function intersect(subject, clip) {
  return booleanRegions('intersect', toRegions(subject), toRegions(clip));
}

/**
 * The part of `subject` (union) that is not covered by `clip` (union), plain polygons.
 * @param {Point[][]} subject
 * @param {Point[][]} clip
 * @returns {ExPolygon[]}
 */
export function difference(subject, clip) {
  return booleanRegions('difference', toRegions(subject), toRegions(clip));
}

/**
 * Offsets regions outward (delta > 0: outer rings grow, holes shrink) or inward (delta < 0). Overlapping results
 * merge; shrinking past the inradius yields [].
 * @param {ExPolygon[]} regions
 * @param {number} delta world units
 * @param {{ join?: 'miter'|'round'|'square', miterLimit?: number, arcTolerance?: number }} [opts]
 * @returns {ExPolygon[]}
 */
export function offsetRegions(regions, delta, { join = 'round', miterLimit = 2, arcTolerance = 0.5 } = {}) {
  const joinType = { miter: ClipperLib.JoinType.jtMiter, round: ClipperLib.JoinType.jtRound, square: ClipperLib.JoinType.jtSquare }[join];
  if (joinType === undefined) throw new RangeError(`offsetRegions: unknown join "${join}"`);
  const paths = regionPaths(regions);
  if (paths.length === 0) return [];
  const offsetter = new ClipperLib.ClipperOffset(miterLimit, arcTolerance * SCALE);
  offsetter.AddPaths(paths, joinType, ClipperLib.EndType.etClosedPolygon);
  const tree = new ClipperLib.PolyTree();
  offsetter.Execute(tree, delta * SCALE);
  return treeToExPolygons(tree);
}

/**
 * True when `regions` is thinner than `width` everywhere: eroding it by half of `width` leaves nothing. A sliver (a hairline strip left between two almost
 * coincident outlines) is not ground; the validator's cz.sliver and the paint ops use this one rule.
 * @param {ExPolygon[]} regions
 * @param {number} width world units; 0 or less never calls anything a sliver
 */
export function isSliver(regions, width) {
  return width > 0 && regions.length > 0 && offsetRegions(regions, -width / 2).length === 0;
}

/**
 * Turns a centre line into a stroke polygon of the given full `width`. An open path gives one strip (caps:
 * 'round' | 'butt' | 'square'); a CLOSED path gives the ring around the outline (an annulus: one outer + one hole,
 * or hole-free pieces where the stroke self-overlaps). Round joins/caps use `arcTolerance` as the maximum arc
 * deviation in world units (Clipper's own default would emit ~160 vertices for a 3-point road).
 * @param {Point[]} path 2+ points (3+ when closed)
 * @param {number} width > 0
 * @param {{ closed?: boolean, cap?: 'round'|'butt'|'square', join?: 'round'|'miter'|'square', miterLimit?: number, arcTolerance?: number }} [opts]
 * @returns {ExPolygon[]}
 */
export function strokePath(path, width, { closed = false, cap = 'round', join = 'round', miterLimit = 3, arcTolerance = 0.5 } = {}) {
  if (!(width > 0) || path.length < (closed ? 3 : 2)) return [];
  const joinType = { miter: ClipperLib.JoinType.jtMiter, round: ClipperLib.JoinType.jtRound, square: ClipperLib.JoinType.jtSquare }[join];
  const openEnd = { round: ClipperLib.EndType.etOpenRound, butt: ClipperLib.EndType.etOpenButt, square: ClipperLib.EndType.etOpenSquare }[cap];
  if (joinType === undefined) throw new RangeError(`strokePath: unknown join "${join}"`);
  if (openEnd === undefined) throw new RangeError(`strokePath: unknown cap "${cap}"`);
  const offsetter = new ClipperLib.ClipperOffset(miterLimit, arcTolerance * SCALE);
  offsetter.AddPaths([toIntPath(path)], joinType, closed ? ClipperLib.EndType.etClosedLine : openEnd);
  const tree = new ClipperLib.PolyTree();
  offsetter.Execute(tree, (width / 2) * SCALE);
  return treeToExPolygons(tree);
}

/**
 * poly.simplifyRing (Douglas-Peucker, maximum deviation `tolerance`) over every ring of a region list; rings that
 * collapse are dropped. Thins the over-dense output Clipper produces for strokes/offsets (Clipper's own
 * CleanPolygon is NOT used: it removes vertices cumulatively and eats arcs).
 * @param {ExPolygon[]} regions
 * @param {number} [tolerance] world units (default 1.5)
 * @returns {ExPolygon[]}
 */
export function simplifyRegions(regions, tolerance = 1.5) {
  return regions
    .map((ex) => ({ points: simplifyRing(ex.points, tolerance), holes: (ex.holes ?? []).map((h) => simplifyRing(h, tolerance)).filter((h) => h.length >= 3) }))
    .filter((ex) => ex.points.length >= 3);
}

/** A hole under this many square units is noise. */
const MIN_HOLE_AREA = 1;
/** A hole narrower than this in either direction is a hairline: nothing fits into it and the splitter cannot cut it cleanly. */
const MIN_HOLE_WIDTH = 3;

/**
 * THE tiny-hole rule: the region with its negligible holes filled. A hole is negligible when its area is under `minArea` or its bounding box is narrower than
 * `minWidth` in either direction (a hairline). The defaults are what every emitted shape follows (splitHoles); the roughening of an organic outline passes a
 * larger `minArea` (a displacement loop of a few dozen square units is an artefact, not a courtyard) and no width rule.
 * @param {ExPolygon} ex
 * @param {{ minArea?: number, minWidth?: number }} [opts]
 * @returns {ExPolygon} `ex` itself when nothing was filled
 */
export function fillHoles(ex, { minArea = MIN_HOLE_AREA, minWidth = MIN_HOLE_WIDTH } = {}) {
  const holes = ex.holes ?? [];
  const keep = holes.filter((h) => {
    if (h.length < 3 || area(h) < minArea) return false;
    const b = polygonBounds(h);
    return b.maxX - b.minX >= minWidth && b.maxY - b.minY >= minWidth;
  });
  return keep.length === holes.length ? ex : { points: ex.points, holes: keep };
}

/**
 * Decomposes a polygon with holes into HOLE-FREE pieces that together cover exactly its area (the pieces overlap by
 * a 1 unit sliver at each cut, which is harmless for obstacles/colour zones: they are unioned anyway). Every hole is
 * opened by a horizontal cut through the middle of its bounding box. A region without holes is returned as is;
 * negligible holes (fillHoles: under 1 square unit, or thinner than 3 units) are filled.
 * @param {ExPolygon} ex
 * @returns {ExPolygon[]}
 */
export function splitHoles(ex) {
  const out = [];
  const queue = [fillHoles(ex)];
  let guard = 0;
  while (queue.length > 0) {
    const cur = queue.shift();
    if (cur.holes.length === 0) {
      out.push(cur);
      continue;
    }
    if (++guard > 200) throw new RangeError('splitHoles: too many holes to decompose');
    const hb = polygonBounds(cur.holes[0]);
    const ob = polygonBounds(cur.points);
    const cy = (hb.minY + hb.maxY) / 2;
    // The two slabs overlap by 2*eps around the hole's middle line so no seam opens; eps must stay INSIDE the hole (a sliver hole
    // thinner than 1 unit used to lie wholly inside a +-0.5 overlap, stayed a hole in both halves and exhausted the guard).
    const eps = Math.min(0.5, Math.max((hb.maxY - hb.minY) / 4, 0.02));
    const slab = (y0, y1) => [{ points: boxRing({ minX: ob.minX - 10, minY: y0, maxX: ob.maxX + 10, maxY: y1 }), holes: [] }];
    const upper = booleanRegions('intersect', [cur], slab(ob.minY - 10, cy + eps));
    const lower = booleanRegions('intersect', [cur], slab(cy - eps, ob.maxY + 10));
    for (const piece of [...upper, ...lower]) queue.push(fillHoles(piece));
  }
  return out;
}

const vertexCount = (ex) => ex.points.length;

/** The part of `ex` (hole-free) on one side of an axis-aligned cut, overlapping the other side by 1 unit so the pieces leave no seam. */
function halfOf(ex, axis, cut, side) {
  const b = boundsOfRegions([ex]);
  const lo = side === 'low' ? (axis === 'x' ? b.minX : b.minY) - 10 : cut - 0.5;
  const hi = side === 'low' ? cut + 0.5 : (axis === 'x' ? b.maxX : b.maxY) + 10;
  const box = axis === 'x' ? boxRing({ minX: lo, minY: b.minY - 10, maxX: hi, maxY: b.maxY + 10 }) : boxRing({ minX: b.minX - 10, minY: lo, maxX: b.maxX + 10, maxY: hi });
  return booleanRegions('intersect', [ex], [{ points: box, holes: [] }]);
}

/**
 * Cuts a region into hole-free pieces of at most `max` vertices each: holes are opened first (splitHoles), then a piece that is still
 * too complex is cut in two by an axis-aligned line through the median vertex of its longer side (the halves overlap by 1 unit, which
 * is invisible for flat ground colour and for obstacles that are unioned anyway, and leaves no seam). A piece that cannot be reduced further (a cut that
 * does not remove vertices) is returned as it is and counted in `over`. THE chunker of the toolkit (walls, water, paint bands, patches).
 * @param {ExPolygon[]} regions
 * @param {number} [max] vertices per piece (default PIECE_VERTICES, kernel/limits.js: under the 250 the toolkit warns above)
 * @returns {{ pieces: ExPolygon[], over: number }}
 */
export function chunkByVertices(regions, max = PIECE_VERTICES) {
  const queue = [];
  for (const ex of regions) {
    if (ex.holes && ex.holes.some((h) => h.length >= 3)) queue.push(...splitHoles(ex));
    else queue.push({ points: ex.points, holes: [] });
  }
  const pieces = [];
  let over = 0;
  for (let i = 0; i < queue.length; i++) {
    const ex = queue[i];
    if (vertexCount(ex) <= max) {
      pieces.push(ex);
      continue;
    }
    const b = boundsOfRegions([ex]);
    const axis = b.maxX - b.minX >= b.maxY - b.minY ? 'x' : 'y';
    const coords = ex.points.map((p) => p[axis]).sort((p, q) => p - q);
    const cut = coords[Math.floor(coords.length / 2)];
    const low = halfOf(ex, axis, cut, 'low');
    const high = halfOf(ex, axis, cut, 'high');
    const parts = [...low, ...high];
    const reduces = parts.length > 0 && parts.every((p) => vertexCount(p) < vertexCount(ex));
    if (!reduces || queue.length > 4000) {
      pieces.push(ex);
      over += 1;
      continue;
    }
    queue.push(...parts);
  }
  return { pieces, over };
}

/**
 * Morphological closing: grown by `r`, then shrunk by `r` again. Gaps and notches narrower than 2r fill up, the outline keeps its size otherwise.
 * @param {ExPolygon[]} regions
 * @param {number} r world units
 * @param {Parameters<typeof offsetRegions>[2]} [opts] offsetRegions options (join, arcTolerance ...)
 * @returns {ExPolygon[]}
 */
export function closeRegions(regions, r, opts) {
  return offsetRegions(offsetRegions(regions, r, opts), -r, opts);
}

/**
 * Morphological opening: shrunk by `r`, then grown by `r` again. Spikes, tails and slits narrower than 2r disappear.
 * @param {ExPolygon[]} regions
 * @param {number} r world units
 * @param {Parameters<typeof offsetRegions>[2]} [opts] offsetRegions options (join, arcTolerance ...)
 * @returns {ExPolygon[]}
 */
export function openRegions(regions, r, opts) {
  return offsetRegions(offsetRegions(regions, -r, opts), r, opts);
}

/**
 * Morphological opening followed by closing with a disc of radius `r`: spikes, tails and slits narrower than 2r disappear and
 * the outline keeps its size otherwise. With r = 1.2 a rounding shift of at most 0.71 per axis can no longer make two edges cross,
 * which is what makes generated organic outlines (thin tails, slivers along the territory edge) safe to store as whole numbers.
 * Holes are kept (a hole narrower than 2r is filled). Returns [] when nothing wider than 2r is left.
 * @param {ExPolygon[]} regions
 * @param {number} [r] world units (default 1.2)
 * @returns {ExPolygon[]}
 */
export function openClose(regions, r = 1.2) {
  if (regions.length === 0) return regions;
  const opts = { join: 'round', arcTolerance: 0.2 };
  const opened = openRegions(regions, r, opts);
  if (opened.length === 0) return opened;
  return closeRegions(opened, r, opts);
}

/** Pieces (rounded, valid, clockwise, area >= 1) of a union result, or of a re-opened region. */
function roundedPieces(regions) {
  const pieces = [];
  for (const ex of regions) {
    const r2 = roundRing(ex.points);
    if (r2.length >= 3 && polygonProblems(r2).length === 0 && area(r2) >= 1) pieces.push(ensureClockwise(r2));
  }
  return pieces;
}

const sumArea = (rings) => rings.reduce((n, ring) => n + area(ring), 0);

/** A repaired outline may lose this share of its area to the repair before it counts as lost (rounding shifts every edge by up to 0.7 units). */
const LOSS_SHARE = 0.02;
/** ... and never less than this many square units. */
const LOSS_MIN_AREA = 2;

/**
 * Turns one (float) ring into authored geometry: rounds to whole numbers, drops duplicate vertices, winds it
 * clockwise, and repairs a ring that rounding (or a tiny self-touch) made invalid by one self-union followed by
 * a second rounding. When that repair still loses area (a generated outline with thin tails: the second rounding crosses again), a third
 * attempt removes everything narrower than 2.4 units first (openClose) and keeps the better result. Returns several rings when the
 * repair splits it, [] when nothing of at least 1 square unit remains.
 *
 * Never silent: pass a `report` object and it is filled with `{ lostArea }` (square units that the repair could not keep; only set when
 * it is significant: more than 2% of the outline and at least 2 square units). The emitter turns that into OPS-181.
 * @param {Point[]} points
 * @param {{ lostArea?: number }} [report]
 * @returns {Point[][]}
 */
export function roundAndRepair(points, report = null) {
  const ring = roundRing(points);
  if (ring.length < 3) return [];
  if (polygonProblems(ring).length === 0) return area(ring) >= 1 ? [ensureClockwise(ring)] : [];
  let best = roundedPieces(union([ring]));
  // what the outline should cover: the union of the float input (outer rings: the stored shapes have no holes)
  const exact = union([dedupeRing(points)]);
  const wanted = exact.reduce((n, ex) => n + area(ex.points), 0);
  let kept = sumArea(best);
  if (wanted - kept > Math.max(LOSS_MIN_AREA, wanted * LOSS_SHARE)) {
    const third = roundedPieces(openClose(exact));
    if (sumArea(third) > kept) {
      best = third;
      kept = sumArea(best);
    }
    if (report && wanted - kept > Math.max(LOSS_MIN_AREA, wanted * LOSS_SHARE)) report.lostArea = wanted - kept;
  }
  return best;
}
