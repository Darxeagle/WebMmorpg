// Gaps: the openings (gates, doors, fords of a fence) of a wall, fence or room, as the agent writes them and as the builders need them.
//
// An agent writes a gap by ONE position key and a width:
//   { "dir": "S", "width": 90, "name": "Keep South Gate" }       compass ray from the outline centre (outermost crossing with the wall)
//   { "angle": 200 }   { "dist": 340 }   { "t": 0.25 }           ray at a degree angle / arc length from the start / fraction of the length
//   { "near": [0, 450] }   { "edge": 2, "along": 0.3 }           the wall point nearest to a point / on the edge between control points 2 and 3
//
// resolveGaps() turns that into arc-length intervals on the wall's centre line (the first estimate: build/wall.js then measures the finished geometry and widens
// an opening that came out narrower). The rules that keep the clear width what was asked for:
//   - an opening is cut WIDEN (1.5 units) wider: the cut faces are rounded to whole numbers afterwards and must never end up narrower than the request;
//   - a gap whose cut faces would lean towards each other (the interval contains a bend of the wall) is widened until the faces are the asked
//     distance apart, and a gap that sits over a SHARP corner is moved along the wall past the corner (OPS-133);
//   - a gap narrower than the minimum corridor (75) is built as asked and warned (OPS-122): the user's decision.

import { pointAt, rayHitS, nearestS, mergeIntervals, turnAt } from '../../geom/path.js';
import { segmentGap } from '../../geom/segment.js';
import { COMPASS } from '../../geom/poly.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';
import * as P from '../params.js';

export const DEFAULT_GAP_WIDTH = 90;
/** A requested opening is cut this much wider: rounding the cut faces to whole numbers can take up to about 1.4 units away (0.7 per face on a diagonal wall). */
export const WIDEN = 1.5;
/** A bend of the wall of at least this many degrees counts as a corner a gap should not sit on. */
export const CORNER_TURN = 30;

const POSITION_KEYS = ['dist', 't', 'near', 'dir', 'angle', 'edge'];

/**
 * The schema of one gap. `kind` is the kind of the marker point a NAMED gap gets (Gate for walls and fences, Door for rooms).
 * @param {{ kind?: string, what?: string }} [opts]
 */
export function gapItem({ kind = 'Gate', what = 'gate' } = {}) {
  return {
    type: 'object',
    properties: {
      dist: { type: 'number', min: 0, max: 1000000, description: 'Position: arc length in world units from the start of the path (an outline starts at its first vertex).' },
      t: { type: 'number', min: 0, max: 1, description: 'Position: fraction 0..1 of the wall length.' },
      near: P.point('Position: the wall point nearest to this point ([x, y], "@name" ...).'),
      dir: { type: 'string', enum: Object.keys(COMPASS), description: 'Position (outline only): compass direction from the outline centre (N NE E SE S SW W NW); the opening sits where that ray leaves the wall.' },
      angle: { type: 'number', description: 'Position (outline only): like dir, in degrees clockwise on screen, 0 = east, 90 = south.' },
      edge: { type: 'integer', min: 0, max: 100000, description: 'Position: the edge between control point edge and edge + 1 (of the path or outline points as given); with "along".' },
      along: { type: 'number', min: 0, max: 1, description: 'With "edge": where along that edge, 0..1 (default 0.5).' },
      width: { type: 'number', min: 1, max: 2000, default: DEFAULT_GAP_WIDTH, description: `Clear width of the opening between the wall faces (default ${DEFAULT_GAP_WIDTH}). Under 75 is built as asked and warned (OPS-122).` },
      name: { type: 'string', minLength: 1, maxLength: 120, description: `Names the ${what}: a point "${kind}" with this exact name is created at the centre of the opening (names are contract names). Without a name no marker is made.` },
      kind: { type: 'string', minLength: 1, maxLength: 60, default: kind, description: `Kind of the marker point (default ${kind}).` },
      guards: { type: 'integer', min: 0, max: 2, default: 0, description: 'GateGuard posts outside the opening (needs a name): 0 = none (default), 1 or 2. The server spawns one guard NPC per GateGuard point for every Guard-type NPC template of the map.' },
    },
  };
}

/** The `gaps` param of a wall or fence. */
export const gapsParam = (description, opts) => ({ type: 'array', maxItems: 64, items: gapItem(opts), description });

/**
 * Static cross-field check of a list of gaps: exactly one position key each, "along" only with "edge", guards need a name.
 * @param {any[]|undefined} gaps
 * @param {string} path
 * @param {{ message: string, path: string }[]} errors
 * @param {{ closedOnly?: boolean, namesOptional?: boolean }} [opts] `closedOnly`: dir / angle need an outline (the op was given a path); `namesOptional`: a gate without a name gets a derived one (settlement), so guards do not need one
 */
export function checkGaps(gaps, path, errors, { closedOnly = false, namesOptional = false } = {}) {
  (gaps ?? []).forEach((g, i) => {
    const here = `${path}[${i}]`;
    P.exactlyOne(g, POSITION_KEYS, here, errors, { what: 'position key' });
    if (g.along !== undefined && g.edge === undefined) errors.push({ path: `${here}.along`, message: '"along" only goes with "edge"' });
    if (g.guards > 0 && g.name === undefined && !namesOptional) errors.push({ path: `${here}.guards`, message: 'guards need a named gate ("name"): the guard posts are named after it' });
    if (closedOnly && (g.dir !== undefined || g.angle !== undefined)) errors.push({ path: here, message: 'dir and angle measure from the centre of an outline: give "outline" instead of "path", or use dist / t / near / edge' });
  });
}

/** Signed distance from arc position `b` to `a` on a ring of length `total` (or plain a - b on an open path), in (-total/2, total/2]. */
function delta(a, b, total, closed) {
  let d = a - b;
  if (closed) {
    d = ((d % total) + total) % total;
    if (d > total / 2) d -= total;
  }
  return d;
}

/**
 * Smallest distance between the two cut faces of the opening [s0, s1] of a wall of `thickness` along the path: the faces are the butt ends
 * of the two wall spans, perpendicular to the path where they end. For a straight wall it is s1 - s0; over a bend it is less.
 */
export function faceGap(path, closed, info, thickness, s0, s1) {
  if (!closed && (s0 <= 0 || s1 >= info.total)) return s1 - s0; // an end of the wall, not a gap between two spans
  const half = thickness / 2;
  // the span before the opening ends at s0 (heading of the segment just before it), the span after it starts at s1 (heading just after it)
  const face = (at, heading) => [
    { x: at.x - heading.ty * half, y: at.y + heading.tx * half },
    { x: at.x + heading.ty * half, y: at.y - heading.tx * half },
  ];
  const fa = face(pointAt(path, closed, s0, info), pointAt(path, closed, s0 - 1e-6, info));
  const fb = face(pointAt(path, closed, s1, info), pointAt(path, closed, s1 + 1e-6, info));
  return segmentGap(fa[0], fa[1], fb[0], fb[1]);
}

/** Moves the centre `s` of an opening of width `w` along the wall until it clears every sharp corner; null when it cannot (short sides). */
function nudgeFromCorners(s, w, thickness, path, closed, info) {
  const n = path.length;
  const corners = [];
  for (let i = 0; i < n; i++) {
    const turn = turnAt(path, closed, i);
    if (turn < CORNER_TURN) continue;
    const clear = (thickness / 2) * Math.max(1, Math.tan((Math.min(turn, 150) * Math.PI) / 360)) + 1;
    corners.push({ s: info.cum[i], clear });
  }
  if (corners.length === 0) return s;
  const hits = (c, at) => Math.abs(delta(at, c.s, info.total, closed)) < w / 2 + c.clear;
  let cur = s;
  for (let iter = 0; iter < 4; iter++) {
    const hit = corners.find((c) => hits(c, cur));
    if (!hit) return cur;
    const side = delta(cur, hit.s, info.total, closed) >= 0 ? 1 : -1;
    const need = w / 2 + hit.clear + 0.5;
    cur = hit.s + side * need;
    if (closed) cur = ((cur % info.total) + info.total) % info.total;
    else if (cur - w / 2 < 0 || cur + w / 2 > info.total) return null;
  }
  return corners.some((c) => hits(c, cur)) ? null : cur;
}

/**
 * Resolves every gap to an interval on the centre line of the wall.
 * @param {import('../context.js').OpContext} ctx
 * @param {any[]} gaps gaps with the schema defaults applied
 * @param {object} geo
 * @param {{ x: number, y: number }[]} geo.path the centre line (the smoothed one when the wall is smooth)
 * @param {boolean} geo.closed
 * @param {import('../../geom/path.js').PathInfo} geo.info
 * @param {{ x: number, y: number }} [geo.origin] centre of the rays of dir / angle (closed outlines)
 * @param {{ x: number, y: number }[]} [geo.control] the points as the agent gave them (for "edge")
 * @param {number} geo.thickness wall thickness
 * @param {string} [geo.rel] param path for messages
 * @returns {{ placed: object[], merged: { s0: number, s1: number }[] }}
 */
export function resolveGaps(ctx, gaps, geo) {
  const { path, closed, info, thickness, rel = 'gaps' } = geo;
  const placed = [];
  gaps.forEach((g, index) => {
    const here = `${rel}[${index}]`;
    const label = g.name ? `"${g.name}"` : `#${index}`;
    let s;
    let source;
    if (g.dist !== undefined) {
      if (!closed && g.dist > info.total) ctx.fail(C.E_GAP_PLACE, `${here}.dist: ${g.dist} is beyond the end of the path (length ${Math.round(info.total)})`);
      s = g.dist;
      source = `dist ${g.dist}`;
    } else if (g.t !== undefined) {
      s = g.t * info.total;
      source = `t ${g.t}`;
    } else if (g.near !== undefined) {
      const q = ctx.point(g.near, `${here}.near`);
      s = nearestS(path, closed, q, info);
      source = `near ${Math.round(q.x)},${Math.round(q.y)}`;
    } else if (g.dir !== undefined || g.angle !== undefined) {
      if (!closed || !geo.origin) ctx.fail(C.E_GAP_PLACE, `${here}: dir and angle measure from the centre of an outline, this wall is an open path`);
      const deg = g.dir !== undefined ? COMPASS[g.dir] : g.angle;
      s = rayHitS(path, closed, geo.origin, deg, info);
      if (s === null) ctx.fail(C.E_GAP_PLACE, `${here}: the ray ${g.dir ?? `at ${g.angle} degrees`} from ${Math.round(geo.origin.x)},${Math.round(geo.origin.y)} never meets the wall`, { hint: 'the centre of the rays must lie inside the outline; pass "origin" or use near / dist / t' });
      source = g.dir !== undefined ? `dir ${g.dir}` : `angle ${g.angle}`;
    } else {
      const control = geo.control ?? path;
      const nEdges = closed ? control.length : control.length - 1;
      if (g.edge >= nEdges) ctx.fail(C.E_GAP_PLACE, `${here}.edge: ${g.edge} but the wall has ${nEdges} edge(s) (0..${nEdges - 1})`);
      const a = control[g.edge];
      const b = control[(g.edge + 1) % control.length];
      const along = g.along ?? 0.5;
      s = nearestS(path, closed, { x: a.x + (b.x - a.x) * along, y: a.y + (b.y - a.y) * along }, info);
      source = `edge ${g.edge}${g.along !== undefined ? ` along ${g.along}` : ''}`;
    }
    if (closed) s = ((s % info.total) + info.total) % info.total;
    const asked = g.width + WIDEN;
    const nudged = nudgeFromCorners(s, asked, thickness, path, closed, info);
    let moved = 0;
    if (nudged !== null && Math.abs(delta(nudged, s, info.total, closed)) > 1e-6) {
      moved = Math.abs(delta(nudged, s, info.total, closed));
      ctx.warn(C.I_GAP_MOVED, `gap ${label} (${source}) sat on a corner of the wall and was moved ${Math.round(moved)} units along it`, { level: 'info' });
      s = nudged;
    }
    // widen until the two cut faces are `asked` apart (a bend inside the opening makes them lean towards each other)
    let half = asked / 2;
    let face = faceGap(path, closed, info, thickness, s - half, s + half);
    for (let iter = 0; iter < 8 && face < asked - 0.01; iter++) {
      half += (asked - face) / 2 + 0.25;
      face = faceGap(path, closed, info, thickness, s - half, s + half);
    }
    if (half * 2 > asked + 8 && moved === 0) {
      ctx.warn(C.I_GAP_MOVED, `gap ${label} (${source}) was widened from ${g.width} to ${Math.round(half * 2 - WIDEN)} along the wall because the wall bends inside the opening; the clear width between the faces is ${g.width}`, { level: 'info' });
    }
    const centre = pointAt(path, closed, s, info);
    if (g.width < ctx.minCorridor) {
      ctx.warn(C.W_GAP_NARROW, `gap ${label} (${source}) is ${g.width} wide, narrower than the minimum corridor ${ctx.minCorridor}: built as asked`, { hint: `use width ${ctx.minCorridor} or more (default ${DEFAULT_GAP_WIDTH}) unless the narrow opening is the point` });
    }
    placed.push({
      index,
      name: g.name,
      kind: g.kind,
      guards: g.guards ?? 0,
      width: g.width,
      s,
      s0: s - half,
      s1: s + half,
      x: centre.x,
      y: centre.y,
      tx: centre.tx,
      ty: centre.ty,
      source,
      face: Math.round(face * 100) / 100,
    });
  });
  const merged = mergeIntervals(placed.map((g) => ({ s0: g.s0, s1: g.s1 })), closed ? info.total : undefined);
  if (merged.length < placed.length) {
    const overlapping = placed.length - merged.length;
    ctx.warn(C.W_GAPS_MERGED, `${overlapping} gap(s) overlap another one and were merged into a single opening`, { hint: 'move one gap (dist / t / near) away from the other, or drop it' });
  }
  return { placed, merged };
}
