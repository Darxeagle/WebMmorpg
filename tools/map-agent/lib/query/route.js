// query `los` and `path`: line of sight and walkable path length between two positions.
//
// los mirrors the two server predicates:
//   movementClear  the segment lies inside the walkable area   (MapCollisionService.IsPathClear: walkable.Contains(segment))
//   sightClear     the segment does not touch the raw merged obstacles   (HasLineOfSight: !obstacles.Intersects(segment))
// path is the EXACT shortest path inside the walkable area (visibility-graph A*). It is not bit-identical to the
// server's triangulation + funnel path (the server picks its corridor with A* over triangles), expect small differences.
// Endpoints that are not on walkable ground are moved to the nearest walkable point first, like the server's
// destination clamp, and the move is reported.

import { AgentError } from '../kernel/errors.js';
import './codes.js';
import { shortestPath } from '../geom/visibility.js';
import { travelFieldOfContext, sampleField } from '../validation/field.js';
import { round1 } from './geometry.js';

/** @typedef {import('../geom/poly.js').Point} Point */

function needBuilt(ctx) {
  if (!ctx.built.ok || ctx.walkable.length === 0) {
    throw new AgentError('QRY-003', `there is no walkable area to search (${ctx.built.ok ? 'it is empty' : ctx.built.error?.message ?? 'compile failed'})`, { where: { kind: 'map' } });
  }
}

function checkPoint(p, name) {
  if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) throw new AgentError('QRY-001', `${name} needs finite coordinates`, { where: { kind: 'param', name } });
}

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {Point} a
 * @param {Point} b
 */
export function lineOfSight(ctx, a, b) {
  checkPoint(a, 'from');
  checkPoint(b, 'to');
  needBuilt(ctx);
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  const at = (t) => ({ x: round1(a.x + (b.x - a.x) * t), y: round1(a.y + (b.y - a.y) * t), t: Math.round(t * 1e4) / 1e4 });
  const exit = ctx.walkableDomain.firstExit(a, b);
  const touch = ctx.obstacleUnion.length > 0 ? ctx.obstacleDomain.firstTouch(a, b) : null;
  return {
    from: a,
    to: b,
    distance: round1(length),
    movementClear: exit === null,
    sightClear: touch === null,
    firstMovementBlock: exit === null ? null : at(exit),
    firstSightBlock: touch === null ? null : at(touch),
  };
}

/**
 * @param {import('../validation/context.js').MapContext} ctx
 * @param {Point} a
 * @param {Point} b
 * @param {{ clamp?: boolean, caps?: { maxPops?: number, maxTests?: number, maxHeap?: number } }} [opts]
 *   caps: limits of the exact search (default 4000 pops / 300000 tests); past them the raster travel field answers
 */
export function path(ctx, a, b, { clamp = true, caps } = {}) {
  checkPoint(a, 'from');
  checkPoint(b, 'to');
  needBuilt(ctx);
  const domain = ctx.walkableDomain;
  const snap = (p) => {
    if (domain.contains(p)) return { p: { x: p.x, y: p.y }, moved: false, distance: 0 };
    const n = domain.nearestBoundary(p);
    return { p: { x: n.x, y: n.y }, moved: true, distance: n.distance };
  };
  const sa = clamp ? snap(a) : { p: a, moved: false, distance: 0 };
  const sb = clamp ? snap(b) : { p: b, moved: false, distance: 0 };
  const clamped = { from: { moved: sa.moved, distance: round1(sa.distance) }, to: { moved: sb.moved, distance: round1(sb.distance) } };
  const straight = Math.hypot(b.x - a.x, b.y - a.y);
  const base = { from: a, to: b, straightLength: round1(straight), clamped };

  const insideA = domain.contains(sa.p), insideB = domain.contains(sb.p);
  if (!insideA || !insideB) return { ...base, reachable: false, reason: 'an endpoint is not on walkable ground (clamping was off)', length: null, detourRatio: null, waypoints: [], exact: true };

  const reach = ctx.reach;
  const ca = reach.compOf(sa.p), cb = reach.compOf(sb.p);
  if (ca < 0 || cb < 0 || ca !== cb) {
    return { ...base, reachable: false, reason: ca === cb && ca < 0 ? 'an endpoint stands in a sliver narrower than 1 unit' : 'the endpoints are in different walkable regions (a wall or water separates them)', length: null, detourRatio: null, waypoints: [], exact: true };
  }
  const res = shortestPath(domain, sa.p, sb.p, caps);
  if (res.found) {
    const length = res.length + sa.distance + sb.distance;
    return { ...base, reachable: true, length: round1(length), detourRatio: straight > 0 ? Math.round((length / straight) * 1000) / 1000 : 1, waypoints: res.waypoints.map((w) => ({ x: round1(w.x), y: round1(w.y) })), exact: true };
  }
  // search cap hit (or an exotic pinch the exact search could not cross): fall back to the raster travel field
  const field = travelFieldOfContext(ctx, sa.p, { cell: 25 });
  const d = sampleField(field, sb.p.x, sb.p.y);
  if (d !== null && Number.isFinite(d) && d >= 0) {
    const length = d + sa.distance + sb.distance;
    return { ...base, reachable: true, length: round1(length), detourRatio: straight > 0 ? Math.round((length / straight) * 1000) / 1000 : 1, waypoints: [], exact: false, approximate: 'raster travel field (the exact search hit its cap)' };
  }
  return { ...base, reachable: false, reason: res.capped ? 'the exact search hit its cap and the raster field found no route' : 'no route found', length: null, detourRatio: null, waypoints: [], exact: false };
}
