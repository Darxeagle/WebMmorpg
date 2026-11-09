// road.route: finds a path from A to B (through optional `via` stops) AROUND the obstacles above it in the batch and draws it as a smooth road.
//
// The world the route sees is the one a fresh build of the batch would see at this op (ctx.visibleModel(): only what is above it), baked into the
// navmesh walkable area (padded obstacles already subtracted, so no route can touch an obstacle). The road centre line must keep `margin` units from
// every obstacle edge: the walkable area is eroded by margin - padding and the route is the EXACT shortest path through that area (the visibility
// graph search of geom/visibility.js, the one `query path` uses). Where the area is too narrow for the margin (a gate, a ford) the leg is routed with
// half of it, then with none, and the op says so (OPS-149). The taut path is then smoothed (a Catmull-Rom curve through its corners, checked against
// the walkable area and for loops; a curve that fails is retried with less tension, and the taut path is the last resort), cut into pieces of a
// bounded length and emitted through the existing road emit: the result is an ordinary road feature (roads with road.path and width).
// Deterministic: the same world and stops always give the same bytes.

import { contextFor } from '../../validation/context.js';
import { Domain, shortestPath } from '../../geom/visibility.js';
import { booleanRegions, offsetRegions, simplifyRegions } from '../../geom/clip.js';
import { smoothPath, ellipsePolygon, toRegion, dedupePath, pathLength, firstCrossing } from '../../geom/poly.js';
import { densify } from '../../geom/path.js';
import { readSmooth } from '../points.js';
import { OPS_CODES } from '../codes.js';
import { WATER_CODES } from '../codes.water.js';

/** Default distance between the road centre line and an obstacle edge. */
export const DEFAULT_MARGIN = 30;
/** Pieces of a long road are at most this long (the strip of one piece stays under the 250 vertex limit). */
const PIECE_LENGTH = 700;
/** The smoothed curve must keep at least this far from the obstacles (the navmesh edge is `padding` away already). */
const SMOOTH_CLEARANCE = 5;
/** A smoothed curve may be at most this much longer than the taut path (a loop or an overshoot is much longer). */
const SMOOTH_STRETCH = 1.2;
/** A detour longer than this many times the straight distance is worth a warning. */
const DETOUR_WARN = 2.5;
/** Search caps of the exact path search (shortestPath defaults, but the heap is limited harder: the free area of a big map has thousands of corners). */
const CAPS = { maxPops: 6000, maxTests: 600000, maxHeap: 4000000 };

/** Static check: smooth is checked by its format (the colour is a required param). */
export function checkRoute(p, path, errors) {
  if (p.margin !== undefined && p.margin < 0) errors.push({ path: `${path}.margin`, message: 'expected a number >= 0' });
}

/** The area eroded by `e` (miter joins keep the number of corners of the free area low); `e` = 0 is the area itself. */
function erodeArea(area, e) {
  if (!(e > 0)) return area;
  return simplifyRegions(offsetRegions(area, -e, { join: 'miter' }), 0.5);
}

/** Splits a polyline into pieces of about `length` units that share their end points. */
function pieces(points, length) {
  const total = pathLength(points);
  const count = Math.max(1, Math.ceil(total / length));
  if (count === 1) return [points];
  const target = total / count;
  const out = [];
  let current = [points[0]];
  let run = 0;
  for (let i = 1; i < points.length; i++) {
    const seg = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    current.push(points[i]);
    run += seg;
    if (run >= target && out.length < count - 1 && i < points.length - 1) {
      out.push(current);
      current = [points[i]];
      run = 0;
    }
  }
  out.push(current);
  return out.filter((piece) => piece.length >= 2);
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of road.route
 * @returns {{ summary: string, details: object }}
 */
export function buildRoute(ctx, p) {
  ctx.requireTerritory('road.route');
  const world = contextFor(ctx.visibleModel(), ctx.territory, { decorRegistry: ctx.decorSource });
  if (!world.built.ok || world.walkable.length === 0) {
    ctx.fail(WATER_CODES.E_ROUTE_NONE, `there is no walkable area to route on (${world.built.ok ? 'it is empty' : world.built.error?.message ?? 'the map cannot be compiled'})`);
  }
  const padding = ctx.padding;
  const margin = p.margin ?? DEFAULT_MARGIN;
  const stops = [ctx.point(p.from, 'from'), ...(p.via ?? []).map((v, i) => ctx.point(v, `via[${i}]`)), ctx.point(p.to, 'to')];
  const names = ['from', ...(p.via ?? []).map((_, i) => `via[${i}]`), 'to'];
  if (stops.length === 2 && Math.hypot(stops[1].x - stops[0].x, stops[1].y - stops[0].y) < 1) ctx.fail(OPS_CODES.E_PARAM, 'from and to are the same point: a road needs two different ends');
  const avoid = (p.avoid ?? []).flatMap((spec, i) => ctx.shape(spec, `avoid[${i}]`));

  // ---- the free areas, from the roomiest to the tightest ------------------------------------------------------------
  const e0 = Math.max(0, margin - padding);
  const erosions = [...new Set([e0, Math.round(e0 / 2), 0])].sort((a, b) => b - a);
  const domains = new Map();
  const domainOf = (e) => {
    if (!domains.has(e)) {
      let area = erodeArea(world.walkable, e);
      if (avoid.length > 0) area = booleanRegions('difference', area, avoid);
      domains.set(e, e === 0 && avoid.length === 0 ? world.walkableDomain : new Domain(area));
    }
    return domains.get(e);
  };
  const maxSnap = e0 + padding + 25;
  const snapTo = (domain, pt) => {
    if (domain.contains(pt)) return { p: { x: pt.x, y: pt.y }, moved: 0 };
    const n = domain.nearestInside(pt);
    return n && n.distance <= maxSnap ? { p: { x: n.x, y: n.y }, moved: n.distance } : null;
  };

  const legs = [];
  const taut = [];
  let squeezed = 0;
  const snapped = new Map(); // stop name -> how far it was moved (a via stop is the end of one leg and the start of the next)
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    let found = null;
    for (const e of erosions) {
      const domain = domainOf(e);
      const sa = snapTo(domain, a);
      const sb = snapTo(domain, b);
      if (!sa || !sb) continue;
      const res = shortestPath(domain, sa.p, sb.p, CAPS);
      if (res.found) {
        found = { e, res, sa, sb };
        break;
      }
    }
    if (!found) {
      const stuck = [a, b].find((stop) => !world.walkableDomain.contains(stop));
      const ca = world.reach.compOf(a);
      const cb = world.reach.compOf(b);
      let why = 'no route exists within the search limits';
      let hint;
      if (stuck) {
        const where = ctx.territory.contains(stuck) ? `it lies inside an obstacle or within ${padding} units of one, or of the territory edge` : 'it lies outside the territory';
        why = `${stuck === a ? names[i] : names[i + 1]} is not on walkable ground (${where})`;
        hint = 'move the stop onto open ground inside the territory ("query at" with its coordinates says what is there)';
      } else if (ca >= 0 && cb >= 0 && ca !== cb) why = 'a wall or water separates them (they are in different walkable regions)';
      ctx.fail(WATER_CODES.E_ROUTE_NONE, `no route from ${names[i]} (${Math.round(a.x)},${Math.round(a.y)}) to ${names[i + 1]} (${Math.round(b.x)},${Math.round(b.y)}): ${why}`, { hint, where: { kind: 'point', x: Math.round(a.x), y: Math.round(a.y) } });
    }
    const wp = found.res.waypoints.map((w) => ({ x: w.x, y: w.y }));
    // the road starts and ends exactly at the stops when they are walkable; otherwise at the nearest free ground
    const onWalkable = (pt) => world.walkableDomain.contains(pt);
    if (found.sa.moved > 0) snapped.set(names[i], { x: Math.round(a.x), y: Math.round(a.y), distance: Math.round(found.sa.moved) });
    if (found.sb.moved > 0) snapped.set(names[i + 1], { x: Math.round(b.x), y: Math.round(b.y), distance: Math.round(found.sb.moved) });
    if (found.sa.moved > 0 && onWalkable(a)) wp.unshift({ x: a.x, y: a.y });
    if (found.sb.moved > 0 && onWalkable(b)) wp.push({ x: b.x, y: b.y });
    if (found.e < e0) squeezed += 1;
    legs.push({ from: names[i], to: names[i + 1], length: pathLength(wp), straight: Math.hypot(b.x - a.x, b.y - a.y), erosion: found.e });
    for (const w of wp) {
      const last = taut[taut.length - 1];
      if (!last || Math.hypot(last.x - w.x, last.y - w.y) > 1e-6) taut.push(w);
    }
  }

  // ---- smooth, check, fall back ---------------------------------------------------------------------------------------
  const smooth = readSmooth(p.smooth ?? true);
  let path = taut;
  let smoothed = false;
  if (smooth && taut.length >= 3) {
    const ring = (stop) => toRegion(ellipsePolygon({ cx: stop.x, cy: stop.y, rx: 12, ry: 12, n: 12 }));
    let ver = erodeArea(world.walkable, SMOOTH_CLEARANCE);
    ver = booleanRegions('union', ver, stops.map(ring));
    if (avoid.length > 0) ver = booleanRegions('difference', ver, avoid);
    const verDomain = new Domain(ver);
    const dense = densify(taut, false, 200);
    const tautLength = pathLength(taut);
    for (const tension of [...new Set([smooth.tension, 0.35, 0.2, 0.1])].filter((t) => t <= smooth.tension)) {
      const candidate = smoothPath(dense, { tension, step: smooth.step });
      let ok = pathLength(candidate) <= tautLength * SMOOTH_STRETCH + 20 && firstCrossing(candidate, { closed: false }) === null;
      for (let i = 0; ok && i + 1 < candidate.length; i++) ok = verDomain.segmentInside(candidate[i], candidate[i + 1]);
      if (ok) {
        path = candidate;
        smoothed = true;
        break;
      }
    }
  }

  // ---- the road -------------------------------------------------------------------------------------------------------------
  const rounded = dedupePath(path.map((q) => ({ x: Math.round(q.x), y: Math.round(q.y) })));
  if (rounded.length < 2) ctx.fail(OPS_CODES.E_PARAM, 'the routed road is shorter than one unit: the stops are on top of each other');
  const parts = pieces(rounded, PIECE_LENGTH);
  for (const piece of parts) ctx.emit.road({ path: piece, width: p.width, color: p.color, feather: p.feather, edge: p.edge, height: p.height, zoneOrder: p.zoneOrder, name: p.name, thin: p.thin, extra: p.extra });

  const length = pathLength(rounded);
  const straight = legs.reduce((n, l) => n + l.straight, 0);
  const detour = straight > 0 ? length / straight : 1;
  if (squeezed > 0) {
    ctx.warn(WATER_CODES.W_ROUTE_SQUEEZED, `${squeezed} leg(s) of the route could not keep the ${margin} units of clearance from the obstacles (a narrow gap on the way): they keep less`, { rank: squeezed });
  }
  if (detour > DETOUR_WARN && straight > 200) {
    ctx.warn(WATER_CODES.W_ROUTE_DETOUR, `the route is ${Math.round(length)} long, ${detour.toFixed(1)} times the straight distance ${Math.round(straight)}: obstacles force a long detour`, { rank: detour });
  }
  if (snapped.size > 0) {
    const list = [...snapped].map(([stop, s]) => `${stop} at ${s.x},${s.y}: ${s.distance}`).join('; ');
    ctx.warn(WATER_CODES.I_ROUTE_SNAPPED, `${snapped.size} stop(s) are closer to an obstacle than the clearance allows (${list}): the road meets the nearest free ground there`, { level: 'info' });
  }
  return {
    summary: `route: ${Math.round(length)} long (detour ${detour.toFixed(2)}), ${legs.length} leg(s), clearance ${margin}${squeezed > 0 ? ` (squeezed on ${squeezed})` : ''}, ${smoothed ? 'smoothed' : 'taut'}, ${parts.length} road piece(s)`,
    details: {
      length: Math.round(length),
      straight: Math.round(straight),
      detour: Math.round(detour * 1000) / 1000,
      margin,
      smoothed,
      legs: legs.map((l) => ({ from: l.from, to: l.to, length: Math.round(l.length), clearance: l.erosion + padding })),
      waypoints: taut.map((q) => [Math.round(q.x), Math.round(q.y)]),
      pieces: parts.length,
    },
  };
}
