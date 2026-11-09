// The wall builder shared by wall.add, fence.add, room.add, corridor.add and settlement.add: a centre line (open path or closed ring) with
// gaps becomes hole-free obstacle polygons, plus the marker points of the named gaps.
//
//   1. the gaps are resolved to intervals of arc length (gaps.js)
//   2. the wall is the complement: every span between two openings is stroked with BUTT caps, so the cut faces are exactly perpendicular and the
//      opening is a clean rectangle of the asked width; a ring without gaps is an annulus (split into hole-free pieces)
//   3. towers (squares or discs) and fence posts are unioned into the pieces, always OUTSIDE the openings
//   4. the pieces are thinned, split where they have holes, rounded and cut where they would exceed the vertex budget (PIECE_VERTICES)
//   5. every opening is MEASURED on that finished geometry (the distance between the faces, and the corridor the navmesh keeps once it pads the obstacles with miter
//      joins) and widened where it came out narrower than asked; then the pieces are created through ctx.emit
//
// The pure part (wallGeometry and friends) takes plain data; buildWall() is the part that talks to the op context.

import { pointAt, subPath, rectAround, cumulative, mergeIntervals, turnAt } from '../../geom/path.js';
import { regularPolygon, toRegion, smoothPath, dedupePath, dedupeRing, centroid, cosSin, closestPointOnSegment, DEG } from '../../geom/poly.js';
import { strokePath, booleanRegions, simplifyRegions, splitHoles, roundAndRepair, offsetRegions, chunkByVertices } from '../../geom/clip.js';
import { PIECE_VERTICES } from '../../kernel/limits.js';
import { MAX_HEIGHT_CM } from '../../kernel/look.js';
import { signedArea } from '../../bridge/editorBridge.js';
import { segmentGapSq } from '../../geom/segment.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';
import { readSmooth } from '../points.js';
import { resolveGaps, WIDEN } from './gaps.js';

export const DEFAULT_WALL_COLOR = '#7b7468';
/** The `towers` option of wall.add, fence.add and the wall of settlement.add (the builder reads: corners gates every size shape marker minTurn). */
export const TOWERS = {
  type: 'object',
  description:
    'Towers unioned into the wall: corners (every bend of at least minTurn degrees), gates (one on each side of every opening, flush with it), every (a tower each N units along the wall). ' +
    'size defaults to twice the thickness; marker: true also creates decorative "Tower" points (kind Tower, role tower).',
  properties: {
    heightCm: { type: 'integer', min: 1, max: MAX_HEIGHT_CM, description: 'Parchment look: the height of the towers in whole centimetres. With it the towers are separate masses over the wall (role tower, named "<name> Tower") instead of part of its outline. Leave it out and they are part of the wall at its own height.' },
    corners: { type: 'boolean', description: 'A tower on every corner.' },
    gates: { type: 'boolean', description: 'A tower on each side of every gap.' },
    every: { type: 'number', min: 40, max: 100000, description: 'A tower every N units along each stretch of wall.' },
    size: { type: 'number', min: 8, max: 400, description: 'Edge of the (square) tower, default twice the thickness.' },
    shape: { type: 'string', enum: ['square', 'round'], description: 'square (default, aligned with the wall) or round.' },
    marker: { type: 'boolean', description: 'Also create a decorative Tower point at every tower (named "<name> Tower N").' },
    minTurn: { type: 'number', min: 5, max: 170, description: 'Corners turning less than this many degrees get no tower (default 25).' },
  },
};

const MITER_LIMIT = 3;
const TOWER_MIN_TURN = 25;
/** The navmesh corridor of an opening must be at least min(asked width, minimum corridor) minus the padding of both faces, plus this much (validation measures with 0.5 of slack). */
const NAV_SLACK = 0.6;

// ---- spans ----------------------------------------------------------------------------------------------------------------

/**
 * The stretches of wall between the openings: the complement of the merged intervals on the ring (closed) or on [0, total] (open).
 * @param {{ s0: number, s1: number }[]} merged mergeIntervals() of the gaps
 * @param {number} total length of the centre line
 * @param {boolean} closed
 * @returns {{ s0: number, s1: number }[]} s1 may exceed total on a ring (the span runs through the start vertex)
 */
export function spansOf(merged, total, closed) {
  const MIN = 1;
  if (merged.length === 0) return closed ? [] : [{ s0: 0, s1: total }];
  const spans = [];
  if (closed) {
    for (let i = 0; i < merged.length; i++) {
      const from = merged[i].s1;
      let to = merged[(i + 1) % merged.length].s0;
      if (to <= from) to += total;
      if (merged.length === 1 && merged[0].s1 - merged[0].s0 >= total) break;
      if (to - from > MIN) spans.push({ s0: from, s1: to });
    }
  } else {
    let from = 0;
    for (const g of merged) {
      if (g.s0 - from > MIN) spans.push({ s0: from, s1: Math.min(g.s0, total) });
      from = Math.max(from, g.s1);
    }
    if (total - from > MIN) spans.push({ s0: from, s1: total });
  }
  return spans;
}

/** Is arc position `s` inside any of the intervals widened by `pad` (cyclic on a ring)? */
function insideIntervals(s, intervals, pad, total, closed) {
  const shifts = closed ? [-total, 0, total] : [0];
  return intervals.some((m) => shifts.some((k) => s > m.s0 - pad + k && s < m.s1 + pad + k));
}

// ---- towers and posts -----------------------------------------------------------------------------------------------------

/** Footprint of one tower or post: a square aligned with the wall, or a 12-sided disc. */
function bump(c, size, shape) {
  if (shape === 'round') return toRegion(regularPolygon({ cx: c.x, cy: c.y, r: (size / 2) * 1.04, sides: 12, rotDeg: 15 }));
  return toRegion(rectAround(c.x, c.y, c.tx, c.ty, size, size));
}

/**
 * Where the towers stand: beside every gate (flush with the opening, never inside it), on every sharp corner and every `every` units.
 * @returns {{ x: number, y: number, tx: number, ty: number, why: string }[]}
 */
export function towerSites({ path, closed, info, merged, placed, spans, towers, size }) {
  const sites = [];
  const at = (s, why) => {
    const p = pointAt(path, closed, s, info);
    sites.push({ x: p.x, y: p.y, tx: p.tx, ty: p.ty, why, s });
  };
  const half = size / 2;
  const clearOfGaps = (s) => !insideIntervals(s, merged, half, info.total, closed);
  const shifts = closed ? [-info.total, 0, info.total] : [0];
  const fits = (a, b) => (closed || (a >= -1e-6 && b <= info.total + 1e-6)) && !merged.some((m) => shifts.some((k) => a < m.s1 + k - 0.01 && b > m.s0 + k + 0.01));
  if (towers.gates) {
    // a tower beside an opening is flush with it (it spans [s0 - size, s0] or [s1, s1 + size]); it is left out when it would stick out of an open wall or overlap another opening
    for (const g of placed) {
      if (fits(g.s0 - size, g.s0)) at(g.s0 - half, 'gate');
      if (fits(g.s1, g.s1 + size)) at(g.s1 + half, 'gate');
    }
  }
  if (towers.corners) {
    const minTurn = towers.minTurn ?? TOWER_MIN_TURN;
    for (let i = 0; i < path.length; i++) {
      if (turnAt(path, closed, i) < minTurn) continue;
      if (clearOfGaps(info.cum[i])) at(info.cum[i], 'corner');
    }
  }
  if (towers.every > 0) {
    for (const sp of spans.length > 0 ? spans : [{ s0: 0, s1: info.total }]) {
      const len = sp.s1 - sp.s0;
      const count = Math.max(1, Math.round(len / towers.every));
      for (let k = 1; k < count; k++) {
        const s = sp.s0 + (k * len) / count;
        if (clearOfGaps(s)) at(s, 'every');
      }
    }
  }
  // two towers closer than three quarters of a tower are one tower (a gate beside a corner): keep the first
  const kept = [];
  for (const t of sites) {
    if (kept.some((k) => Math.hypot(k.x - t.x, k.y - t.y) < size * 0.75)) continue;
    kept.push(t);
  }
  return kept;
}

/** Positions of fence posts along the spans: flush with both ends of every span, evenly spaced in between. */
export function postSites({ path, closed, info, spans, size, spacing }) {
  const out = [];
  const add = (s) => {
    const p = pointAt(path, closed, s, info);
    out.push({ x: p.x, y: p.y, tx: p.tx, ty: p.ty });
  };
  if (spans.length === 0 && closed) {
    const count = Math.max(3, Math.round(info.total / spacing));
    for (let k = 0; k < count; k++) add((k * info.total) / count);
    return out;
  }
  for (const sp of spans) {
    const a = sp.s0 + size / 2;
    const b = sp.s1 - size / 2;
    if (b - a < size) {
      add((sp.s0 + sp.s1) / 2);
      continue;
    }
    const count = Math.max(1, Math.round((b - a) / spacing));
    for (let k = 0; k <= count; k++) add(a + ((b - a) * k) / count);
  }
  return out;
}

// ---- geometry ---------------------------------------------------------------------------------------------------------------

/**
 * The wall as regions (ExPolygon[]): spans stroked with butt caps, bumps (towers, posts) unioned in. Pure.
 * @param {object} o
 * @returns {{ regions: import('../../geom/poly.js').ExPolygon[], spans: { s0: number, s1: number }[] }}
 */
export function wallGeometry({ path, closed, info, merged, thickness, join = 'miter', bumps = [] }) {
  const spans = spansOf(merged, info.total, closed);
  let regions = [];
  if (closed && merged.length === 0) {
    // a sealed ring: the closed stroke is an annulus (one outer ring and one hole)
    regions = strokePath(path, thickness, { closed: true, join, miterLimit: MITER_LIMIT });
  } else {
    for (const sp of spans) {
      const sub = subPath(path, closed, sp.s0, sp.s1, info);
      if (sub.length < 2) continue;
      regions.push(...strokePath(sub, thickness, { cap: 'butt', join, miterLimit: MITER_LIMIT }));
    }
  }
  if (bumps.length > 0 && regions.length > 0) regions = booleanRegions('union', regions, bumps);
  return { regions, spans };
}

/** Rounds every region to whole numbers the way the emitter would (roundAndRepair): one hole-free region per resulting ring. `report` collects the area the repair lost. */
function roundedRegions(regions, report) {
  const out = [];
  for (const ex of regions) {
    const one = {};
    for (const ring of roundAndRepair(ex.points, one)) out.push({ points: ring, holes: [] });
    if (one.lostArea !== undefined) {
      report.lostRings += 1;
      report.lostArea += one.lostArea;
    }
  }
  return out;
}

/**
 * Thins, splits holes, rounds and cuts overlong pieces: what is ready for ctx.emit.polygons. The rounding happens HERE (the emitter's own rounding of an
 * already whole ring changes nothing) because rounding a thin outline can add vertices (the repair of a ring that rounding made invalid): the count that is
 * checked against the limit must be the count that will be stored.
 * @param {import('../../geom/poly.js').ExPolygon[]} regions
 * @param {{ tolerance?: number, max?: number, report?: { lostRings: number, lostArea: number } }} [opts] `report` is filled with the outlines whose repair lost area
 */
export function finishRegions(regions, { tolerance = 0.6, max = PIECE_VERTICES, report = { lostRings: 0, lostArea: 0 } } = {}) {
  const thin = simplifyRegions(regions, tolerance);
  const flat = thin.flatMap((ex) => (ex.holes.length > 0 ? splitHoles(ex) : [ex]));
  let out = roundedRegions(flat, report);
  for (let pass = 0; pass < 4 && out.some((ex) => ex.points.length > max); pass++) out = roundedRegions(chunkByVertices(out, max).pieces, report);
  return out;
}

/**
 * The clear width of the opening of gap `g` in finished regions: the smallest distance between the outline edges on the two sides of the opening (the edges
 * near its centre, split by which side of the centre they lie on along the wall). Infinity when one side has no edge (the end of an open wall).
 */
export function measureOpening(regions, g, reach, minAlong) {
  const sides = [[], []];
  for (const ex of regions) {
    for (const ring of [ex.points, ...ex.holes]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const q = closestPointOnSegment(g, a, b);
        if (q.distance > reach) continue;
        const along = (q.x - g.x) * g.tx + (q.y - g.y) * g.ty;
        if (Math.abs(along) < minAlong) continue; // the wall across a narrow room is not a jamb of this opening
        sides[along < 0 ? 0 : 1].push([a, b]);
      }
    }
  }
  let best = Infinity;
  for (const [a, b] of sides[0]) for (const [c, d] of sides[1]) best = Math.min(best, segmentGapSq(a, b, c, d));
  return Math.sqrt(best);
}

// ---- emission ---------------------------------------------------------------------------------------------------------------

/**
 * Creates the obstacle polygons of a finished wall.
 * @param {import('../context.js').OpContext} ctx
 * @param {import('../../geom/poly.js').ExPolygon[]} regions
 * @param {{ name?: string, color?: string, kind?: string, role: string, extra?: object, flags?: object, rel: string }} o
 * @returns {object[]} the created shapes
 */
export function emitPieces(ctx, regions, o) {
  const report = { lostRings: 0, lostArea: 0 };
  const ready = o.finished ? regions : finishRegions(regions, { report });
  // the rounding happened in finishRegions: the emitter must still say when the repair of a thin outline lost area (OPS-181)
  ctx.emit.lostRings += report.lostRings;
  ctx.emit.lostArea += report.lostArea;
  return ctx.emit.polygons(ready, { as: 'polygon', name: o.name, color: o.color, kind: o.kind, extra: { ...(o.extra ?? {}), role: o.role }, flags: o.flags, holes: 'split', rel: o.rel });
}

/**
 * One rotated rect per straight stretch of the wall (on request: `emit: "rects"`). The rotation is rounded to whole degrees, so the far end of a long
 * segment can be off sideways by up to 0.0044 x its length; stretches that meet at a joint are extended by half the thickness so the corner is closed.
 */
function emitRects(ctx, { path, closed, info, spans, thickness, name, color, kind, extra, flags }) {
  const made = [];
  let worst = 0;
  const lists = spans.length > 0 ? spans.map((sp) => subPath(path, closed, sp.s0, sp.s1, info).map((p) => ({ ...p }))) : closed ? [[...path, path[0]]] : [];
  const ringNoGap = closed && spans.length === 0;
  for (const pts of lists) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len < 1) continue;
      const extA = ringNoGap || i > 0 ? thickness / 2 : 0;
      const extB = ringNoGap || i + 2 < pts.length ? thickness / 2 : 0;
      const dx = (b.x - a.x) / len;
      const dy = (b.y - a.y) / len;
      const total = len + extA + extB;
      const cx = (a.x + b.x) / 2 + (dx * (extB - extA)) / 2;
      const cy = (a.y + b.y) / 2 + (dy * (extB - extA)) / 2;
      const deg = Math.atan2(dy, dx) / DEG;
      const rot = Math.round(deg);
      worst = Math.max(worst, Math.abs(Math.sin((deg - rot) * DEG)) * total);
      made.push(ctx.emit.rect({ cx, cy, w: total, h: thickness, rot, name, color, kind, extra: { ...(extra ?? {}), role: 'wall' }, flags }));
    }
  }
  return { made, worstOffset: worst };
}

/**
 * Builds a wall: resolves the gaps, strokes the spans, adds towers / posts and creates the polygons (or rects). Does NOT create the marker points
 * of named gaps and towers: the op does that in parts of its own (emitGateMarkers / emitTowerMarkers) so their ids stay stable.
 * @param {import('../context.js').OpContext} ctx
 * @param {object} o
 * @param {{ x: number, y: number }[]} o.path the centre line
 * @param {boolean} o.closed
 * @param {number} o.thickness
 * @param {'miter'|'round'|'square'} [o.join]
 * @param {any[]} [o.gaps] gaps with the schema defaults applied
 * @param {{ x: number, y: number }} [o.origin] centre of the rays of dir / angle
 * @param {{ x: number, y: number }[]} [o.control] the control points as given (for "edge")
 * @param {{ corners?: boolean, gates?: boolean, every?: number, size?: number, shape?: 'square'|'round', minTurn?: number }|null} [o.towers]
 * @param {{ size: number, spacing: number }|null} [o.posts] fence posts
 * @param {string} o.role role stamped on the pieces
 * @param {'polygons'|'rects'} [o.emit]
 * @param {{ placed: object[], merged: { s0: number, s1: number }[] }} [o.resolved] gaps resolved earlier with resolveGaps() (skips resolving them again)
 */
export function buildWall(ctx, o) {
  const { path, closed, thickness, join = 'miter', gaps = [], towers = null, posts = null, role = 'wall', rel = 'path' } = o;
  const info = cumulative(path, closed);
  if (path.length < (closed ? 3 : 2) || !(info.total > thickness)) {
    ctx.fail(C.E_PATH, `${rel}: the ${closed ? 'outline' : 'path'} is ${Math.round(info.total)} long, not longer than the wall thickness ${thickness}`, { hint: 'give a longer path (at least 2 distinct points) or a thinner wall' });
  }
  // a caller that already resolved the gaps (the settlement needs the gate positions before it builds anything) passes them in
  const { placed } = o.resolved ?? resolveGaps(ctx, gaps, { path, closed, info, origin: o.origin, control: o.control, thickness, rel: 'gaps' });
  const size = towers?.size ?? thickness * 2;
  // Build, then MEASURE the clear width of every opening on the finished geometry and widen the ones that came out narrower than asked (a miter tip beside the cut, a
  // bend, a tower on a curve can each take a little), and build again: the asked width is a promise about the faces, so it is checked on the faces. One round almost always suffices.
  let merged;
  let spans;
  let sites;
  let geo;
  let towerBumps = [];
  let postBumps = [];
  let finished = null;
  const report = { lostRings: 0, lostArea: 0 };
  for (let round = 0; ; round++) {
    merged = mergeIntervals(placed.map((g) => ({ s0: g.s0, s1: g.s1 })), closed ? info.total : undefined);
    spans = spansOf(merged, info.total, closed);
    if (spans.length === 0 && !(closed && merged.length === 0)) {
      ctx.fail(C.E_PATH, 'the gaps leave no wall at all', { hint: 'shorten the gaps or lengthen the path' });
    }
    sites = towers ? towerSites({ path, closed, info, merged, placed, spans, towers, size }) : [];
    towerBumps = sites.map((t) => bump(t, size, towers.shape ?? 'square'));
    postBumps = posts ? postSites({ path, closed, info, spans, size: posts.size, spacing: posts.spacing }).map((p) => bump(p, posts.size, 'square')) : [];
    const bumps = [...towerBumps, ...postBumps];
    geo = wallGeometry({ path, closed, info, merged, thickness, join, bumps });
    if (o.emit === 'rects' || placed.length === 0) break;
    report.lostRings = 0;
    report.lostArea = 0;
    finished = finishRegions(geo.regions, { report });
    const narrow = [];
    // the navmesh pads every obstacle by the actor radius with MITER joins (bakeNavMesh): a corner that points into the opening takes up to 4 units more than a flat face,
    // so the corridor the actors really get is measured too, on the same padded geometry
    const padded = offsetRegions(finished, ctx.padding, { join: 'miter' });
    for (const g of placed) {
      const need = g.width + WIDEN;
      const reach = (g.s1 - g.s0) / 2 + thickness + size + 30;
      const clear = measureOpening(finished, g, reach, need * 0.2);
      const nav = measureOpening(padded, g, reach + ctx.padding, need * 0.2 - ctx.padding);
      if (Number.isFinite(clear)) g.face = Math.round(clear * 100) / 100;
      const deficit = Math.max(Number.isFinite(clear) ? need - clear : 0, Number.isFinite(nav) ? Math.min(g.width, ctx.minCorridor) - 2 * ctx.padding + NAV_SLACK - nav : 0);
      if (deficit > 0.01) narrow.push([g, deficit / 2 + 0.1]);
    }
    if (narrow.length === 0 || round >= 5) break; // (after 5 rounds the geometry stays as it is: something else limits the opening)
    for (const [g, d] of narrow) {
      g.s0 -= d;
      g.s1 += d;
    }
    finished = null;
  }
  const common = { name: o.name, color: o.color, kind: o.kind, extra: o.extra, flags: o.flags, rel };
  let made;
  let worstOffset = 0;
  // towers / posts with a height of their own (the parchment look) are SEPARATE masses that overlap the wall, not part of its outline: the client draws each height level on its own
  const towerHeight = towers?.heightCm;
  const postHeight = posts?.heightCm;
  const separate = o.emit !== 'rects' && ((towerHeight !== undefined && towerBumps.length > 0) || (postHeight !== undefined && postBumps.length > 0));
  if (separate) {
    const ownTower = towerHeight !== undefined;
    const ownPost = postHeight !== undefined;
    const wallOnly = wallGeometry({ path, closed, info, merged, thickness, join, bumps: [...(ownTower ? [] : towerBumps), ...(ownPost ? [] : postBumps)] }).regions;
    made = emitPieces(ctx, wallOnly, { ...common, role });
    if (ownTower && towerBumps.length > 0) made.push(...emitPieces(ctx, booleanRegions('union', towerBumps), { ...common, name: `${o.name ?? 'Wall'} Tower`, flags: { ...o.flags, heightCm: towerHeight }, role: 'tower' }));
    if (ownPost && postBumps.length > 0) made.push(...emitPieces(ctx, booleanRegions('union', postBumps), { ...common, name: `${o.name ?? 'Fence'} Post`, flags: { ...o.flags, heightCm: postHeight }, role: 'post' }));
  } else if (o.emit === 'rects') {
    const r = emitRects(ctx, { path, closed, info, spans: geo.spans, thickness, ...common });
    made = r.made;
    worstOffset = r.worstOffset;
  } else if (finished) {
    ctx.emit.lostRings += report.lostRings;
    ctx.emit.lostArea += report.lostArea;
    made = emitPieces(ctx, finished, { ...common, role, finished: true });
  } else made = emitPieces(ctx, geo.regions, { ...common, role });
  const clockwise = closed ? signedArea(path) > 0 : true;
  return { gaps: placed, merged, towers: sites, shapes: made, info, clockwise, size, worstOffset };
}

/**
 * The centre line of a wall-like op from its params: `path` (an open line) or `outline` (the outer ring of a ShapeSpec), smoothed when asked.
 * @param {import('../context.js').OpContext} ctx
 * @param {{ path?: unknown, outline?: unknown, smooth?: unknown, origin?: unknown }} p
 * @returns {{ path: {x:number,y:number}[], closed: boolean, control: {x:number,y:number}[], origin: {x:number,y:number}|null }}
 */
export function readCentreLine(ctx, p) {
  const smooth = readSmooth(p.smooth);
  if (p.path !== undefined) {
    const control = dedupePath(ctx.path(p.path, 'path'));
    if (control.length < 2) ctx.fail(C.E_PATH, 'path: needs at least 2 distinct points', { hint: 'give 2 or more points that differ' });
    return { path: smooth ? smoothPath(control, { ...smooth, closed: false }) : control, closed: false, control, origin: null };
  }
  const region = ctx.shape(p.outline, 'outline');
  if (region.length !== 1) ctx.fail(C.E_PATH, `outline: the shape resolves to ${region.length} separate areas and a wall needs exactly one`, { hint: 'use one connected area, or one wall.add per area' });
  if (region[0].holes.length > 0) ctx.fail(C.E_PATH, 'outline: the shape has a hole; a wall follows the outer ring only', { hint: 'build the outer ring and the inner ring with two wall.add ops' });
  const control = dedupeRing(region[0].points);
  if (control.length < 3) ctx.fail(C.E_PATH, 'outline: needs at least 3 distinct points');
  const origin = p.origin !== undefined ? ctx.point(p.origin, 'origin') : centroid(control);
  return { path: smooth ? smoothPath(control, { ...smooth, closed: true }) : control, closed: true, control, origin };
}

/** A coordinate as a whole number (never -0: a marker at 0.0000001 must not become -0). */
const whole = (v) => Math.round(v) + 0;

/** Unit vector pointing out of the wall at a gap: away from the inside of a ring, to the left of the direction of travel on an open path. */
export function outwardOf(g, clockwise) {
  return clockwise ? { x: g.ty, y: -g.tx } : { x: -g.ty, y: g.tx };
}

/** The editor's guard-post convention (cityGenerator): 60 outward of the wall line, and 40 past the opening on each side. */
const GUARD_MARGIN = 60;
const GUARD_FLANK = 40;

/**
 * Creates the Gate point of every NAMED gap (and its GateGuard posts when guards > 0). Call it inside ctx.part('gates', ...).
 * @param {import('../context.js').OpContext} ctx
 * @param {object[]} gaps resolved gaps (buildWall().gaps)
 * @param {{ clockwise: boolean, thickness: number, towerSize?: number, role?: string }} o
 * @returns {{ gates: number, guards: number }}
 */
export function emitGateMarkers(ctx, gaps, { clockwise, thickness, towerSize = 0, role = 'gate' }) {
  let gates = 0;
  let guards = 0;
  for (const g of gaps) {
    if (g.name === undefined) continue;
    ctx.emit.point({ x: whole(g.x), y: whole(g.y), name: g.name, kind: g.kind, extra: { role } });
    gates += 1;
    if (!(g.guards > 0)) continue;
    const out = outwardOf(g, clockwise);
    const margin = Math.max(GUARD_MARGIN, thickness / 2 + 35, towerSize / 2 + 35);
    const flank = g.width / 2 + GUARD_FLANK;
    const sides = g.guards === 1 ? [-1] : [-1, 1];
    sides.forEach((side, k) => {
      ctx.emit.point({ x: whole(g.x + out.x * margin + g.tx * side * flank), y: whole(g.y + out.y * margin + g.ty * side * flank), name: `${g.name} Guard ${k + 1}`, kind: 'GateGuard' });
      guards += 1;
    });
  }
  return { gates, guards };
}

/** Decorative Tower points at the tower sites (kind Tower may repeat; the names are numbered anyway). Call it inside ctx.part('towers', ...). */
export function emitTowerMarkers(ctx, sites, { name }) {
  sites.forEach((t, i) => ctx.emit.point({ x: whole(t.x), y: whole(t.y), name: `${name} Tower ${i + 1}`, kind: 'Tower', extra: { role: 'tower' } }));
  return sites.length;
}

// ---- rooms and corridors -----------------------------------------------------------------------------------------------------

/**
 * The centre line of a rectangular room (a closed ring, clockwise on screen from the top-left corner) and the arc length where each side starts.
 * `w` x `h` is the OUTER size, so the centre line is inset by half the thickness; `rot` is any angle in degrees.
 * @returns {{ path: {x:number,y:number}[], sides: Record<'N'|'E'|'S'|'W', { start: number, len: number }>, inner: {x:number,y:number}[] }}
 */
export function roomCentreLine({ cx, cy, w, h, rot = 0, thickness }) {
  const hw = (w - thickness) / 2;
  const hh = (h - thickness) / 2;
  const { cos, sin } = cosSin(rot);
  const at = (x, y) => ({ x: cx + x * cos - y * sin, y: cy + x * sin + y * cos });
  const path = [at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)];
  const sides = {
    N: { start: 0, len: 2 * hw },
    E: { start: 2 * hw, len: 2 * hh },
    S: { start: 2 * hw + 2 * hh, len: 2 * hw },
    W: { start: 4 * hw + 2 * hh, len: 2 * hh },
  };
  return { path, sides, inner: path };
}

/** A copy of an open path with its first / last point moved outward along the end direction. */
export function extendPath(path, startExt, endExt) {
  const out = path.map((p) => ({ x: p.x, y: p.y }));
  if (startExt > 0) {
    const a = out[0];
    const b = out[1];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    out[0] = { x: a.x - ((b.x - a.x) / len) * startExt, y: a.y - ((b.y - a.y) / len) * startExt };
  }
  if (endExt > 0) {
    const a = out[out.length - 1];
    const b = out[out.length - 2];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    out[out.length - 1] = { x: a.x - ((b.x - a.x) / len) * endExt, y: a.y - ((b.y - a.y) / len) * endExt };
  }
  return out;
}

/**
 * The two side walls of a corridor (and an end wall at every closed end): the wide stroke minus the lane. The lane is `width` clear; an open end is a
 * butt cut straight through (the lane stroke reaches 5 units past it, so no sliver stays), a closed end gets a wall of the same thickness beyond the lane.
 * @returns {import('../../geom/poly.js').ExPolygon[]}
 */
export function corridorRegions({ path, width, wall, startClosed, endClosed, join = 'miter' }) {
  const outerPath = extendPath(path, startClosed ? wall : 0, endClosed ? wall : 0);
  const lanePath = extendPath(path, startClosed ? 0 : 5, endClosed ? 0 : 5);
  const outer = strokePath(outerPath, width + 2 * wall, { cap: 'butt', join, miterLimit: MITER_LIMIT });
  const lane = strokePath(lanePath, width, { cap: 'butt', join, miterLimit: MITER_LIMIT });
  return booleanRegions('difference', outer, lane);
}
