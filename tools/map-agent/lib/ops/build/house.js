// house.add: one building from above, built in the owner's seven steps. Everything is derived from the seed of the op (or pinned by a param).
//
//   1  the start rectangle: horizontal, vertical or nearly square, never more than 2:1; the TYPE of the building decides (a house lies, a church or a barn stands)
//   2  a T or L wing; where the wing crosses the body is the centre of the building (the `at` of the op)
//   3  an entrance on the perimeter, seen from the centre towards the front: a rect, a round bump, an arch, a stepped portal or a tower
//   4  bumps on the walls: a rect, an arch (half ellipse) or a triangle, over the whole wall or a part of it; or an extra ROOM, a square or a circle centred on the perimeter
//   5  a texture: log ends and posts on the MAIN corners (never on the bumps), columns, buttresses (the colour and height of the walls)
//   6  all of the above are the walls: ONE mass of one height and colour (a single polygon, the union of the pieces)
//   7  a porch: one low rect in front of the entrance that starts under the building (height 0-20, an outline, drawn only, you walk over it)
//
// Local frame: x runs to the right, y to the back (negative) / front (positive, where the entrance looks); rot 0 = the front looks south. The anchor (0, 0) is the centre of
// the building: the centre of the start rectangle, or of the crossing of body and wing.

import { facingRotation } from './building.js';
import { norm360, roundRing, ellipsePolygon, roundedRectPolygon } from '../../geom/poly.js';
import { union } from '../../geom/clip.js';
import { lookFlagsOf } from '../lookFlags.js';

export const HOUSE_ORIENTATIONS = ['auto', 'horizontal', 'vertical', 'square'];
export const HOUSE_WINGS = ['auto', 'none', 'T', 'L'];
export const HOUSE_ENTRANCES = ['auto', 'none', 'rect', 'round', 'arch', 'stepped', 'tower'];
export const HOUSE_TEXTURES = ['auto', 'none', 'logs', 'posts', 'columns', 'buttresses'];
export const HOUSE_BUMP_SHAPES = ['auto', 'rect', 'arch', 'triangle', 'room'];
export const HOUSE_ROOM_SHAPES = ['auto', 'square', 'circle'];
export const HOUSE_SIZES = { small: 0.75, medium: 1, large: 1.4 };

/** The longest side the start rectangle may be compared to the shortest. */
export const MAX_RATIO = 2;
const MIN_SIDE = 60;
/** The walls are one drawn polygon: it may have this many vertices (the look allows 250), the texture is thinned out to fit. */
const WALL_VERTICES = 230;

/**
 * What each type of building likes. `long`: the long side of the start rectangle at size medium; `orient`: weights of horizontal (h), vertical (v) and nearly square (sq);
 * `ratio`: long : short for a stretched body; `wing`: chance of a wing; `entrance`, `texture`, `porch`, `shapes` (of the bumps): weights of the options (`none` included); `bumps`: how many; `height`: roof height.
 */
export const HOUSE_TYPES = {
  house:     { long: [150, 230], orient: { h: 5, sq: 3, v: 1 }, ratio: [1.2, 1.7], height: [400, 550], color: '#8a6a48', wing: 0.45, bumps: [0, 2], bumpDepth: [12, 26], entrance: { rect: 5, round: 1, arch: 1, none: 1 }, texture: { none: 4, logs: 3, posts: 1 }, porch: { yes: 4, none: 3 }, shapes: { rect: 4, arch: 1, triangle: 1, room: 2 } },
  longhouse: { long: [240, 340], orient: { h: 1 }, ratio: [1.7, 2], height: [400, 500], color: '#7f6240', wing: 0.1, bumps: [0, 3], bumpDepth: [12, 22], entrance: { rect: 4, arch: 1, none: 1 }, texture: { logs: 4, none: 2 }, porch: { yes: 2, none: 3 }, shapes: { rect: 5, triangle: 1 } },
  tavern:    { long: [220, 320], orient: { h: 4, sq: 4, v: 1 }, ratio: [1.1, 1.5], height: [450, 600], color: '#8f6a45', wing: 0.55, bumps: [1, 3], bumpDepth: [14, 30], entrance: { rect: 4, arch: 2, stepped: 1 }, texture: { posts: 2, none: 3, logs: 1 }, porch: { yes: 5, none: 1 }, shapes: { rect: 3, arch: 2, triangle: 1, room: 3 } },
  workshop:  { long: [160, 240], orient: { h: 3, sq: 3, v: 1 }, ratio: [1.1, 1.6], height: [400, 520], color: '#7d6a55', wing: 0.3, bumps: [0, 2], bumpDepth: [12, 26], entrance: { rect: 4, arch: 2, none: 1 }, texture: { none: 3, posts: 2 }, porch: { yes: 2, none: 3 }, shapes: { rect: 4, room: 2, triangle: 1 } },
  warehouse: { long: [260, 380], orient: { h: 5, sq: 2, v: 1 }, ratio: [1.4, 2], height: [450, 600], color: '#7a6a52', wing: 0.2, bumps: [0, 3], bumpDepth: [14, 28], entrance: { arch: 3, rect: 3 }, texture: { buttresses: 3, none: 3, logs: 1 }, porch: { yes: 2, none: 3 }, shapes: { rect: 5, room: 1 } },
  barn:      { long: [260, 380], orient: { v: 5, h: 2, sq: 1 }, ratio: [1.4, 2], height: [500, 700], color: '#8a6240', wing: 0.15, bumps: [0, 2], bumpDepth: [12, 24], entrance: { arch: 4, rect: 3 }, texture: { logs: 3, none: 3, buttresses: 1 }, porch: { yes: 1, none: 4 }, shapes: { rect: 4, triangle: 1 } },
  stable:    { long: [220, 320], orient: { v: 4, h: 3, sq: 1 }, ratio: [1.4, 2], height: [420, 560], color: '#84613f', wing: 0.15, bumps: [0, 2], bumpDepth: [12, 22], entrance: { arch: 3, rect: 4 }, texture: { logs: 3, none: 3 }, porch: { yes: 1, none: 4 }, shapes: { rect: 4, room: 1 } },
  church:    { long: [320, 460], orient: { v: 8, sq: 1 }, ratio: [1.5, 2], height: [800, 1100], color: '#9a9488', wing: 0.6, bumps: [2, 5], bumpDepth: [14, 30], entrance: { stepped: 3, tower: 3, arch: 2, rect: 1 }, texture: { buttresses: 5, columns: 1, none: 1 }, porch: { yes: 6, none: 1 }, shapes: { rect: 3, arch: 3, triangle: 2, room: 1 } },
  temple:    { long: [260, 380], orient: { v: 5, sq: 3, h: 1 }, ratio: [1.2, 1.9], height: [650, 900], color: '#a39b8a', wing: 0.2, bumps: [0, 2], bumpDepth: [14, 26], entrance: { stepped: 4, arch: 2, rect: 2 }, texture: { columns: 6, buttresses: 1, none: 1 }, porch: { yes: 6, none: 0 }, shapes: { rect: 2, arch: 3, triangle: 2, room: 1 }, columnsAround: true },
  cathedral: { long: [520, 760], orient: { v: 9, sq: 0.5 }, ratio: [1.7, 2], height: [1200, 1600], color: '#9a9488', wing: 0.75, bumps: [3, 7], bumpDepth: [16, 34], entrance: { tower: 4, stepped: 3, arch: 2 }, texture: { buttresses: 6, columns: 1 }, porch: { yes: 6, none: 1 }, shapes: { rect: 3, arch: 4, triangle: 2, room: 2 } },
  tower:     { long: [100, 150], orient: { sq: 1 }, ratio: [1, 1.15], height: [1000, 1400], color: '#8f8a80', wing: 0.05, bumps: [0, 2], bumpDepth: [10, 20], entrance: { rect: 3, arch: 2 }, texture: { posts: 3, none: 2, buttresses: 1 }, porch: { yes: 3, none: 3 }, shapes: { rect: 2, arch: 1, room: 3 } },
};
export const HOUSE_TYPE_NAMES = Object.keys(HOUSE_TYPES);
export const DEFAULT_HOUSE_COLOR = HOUSE_TYPES.house.color;

const P = (x, y) => ({ x, y });
const box = (x0, y0, x1, y1) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];     // clockwise on screen
const round10 = (v) => Math.round(v / 10) * 10;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/** Static check of the params that need more than the schema. */
export function checkHouse(p, path, errors) {
  if (p.w !== undefined && p.w < MIN_SIDE) errors.push({ path: `${path}.w`, message: `a building body is at least ${MIN_SIDE} wide` });
  if (p.h !== undefined && p.h < MIN_SIDE) errors.push({ path: `${path}.h`, message: `a building body is at least ${MIN_SIDE} deep` });
  if (p.w !== undefined && p.h !== undefined && Math.max(p.w, p.h) > MAX_RATIO * Math.min(p.w, p.h) + 0.01) {
    errors.push({ path: `${path}.w`, message: `the start rectangle is at most ${MAX_RATIO}:1, got ${p.w} x ${p.h}` });
  }
}

/** A hex colour lightened (factor > 1) or darkened (< 1). */
export function tone(hex, factor) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v * factor))));
  return '#' + ch.map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** A weighted pick from { name: weight }. */
function pickWeighted(rng, weights) {
  const entries = Object.entries(weights).filter(([, w]) => w > 0);
  let x = rng.next() * entries.reduce((n, [, w]) => n + w, 0);
  for (const [name, w] of entries) {
    x -= w;
    if (x <= 0) return name;
  }
  return entries[entries.length - 1][0];
}

// ---- outline helpers (rings of {x, y}) --------------------------------------------------------------------------------------------------------------------------

const signedArea = (ring) => ring.reduce((s, a, i) => { const b = ring[(i + 1) % ring.length]; return s + (a.x * b.y - b.x * a.y); }, 0) / 2;

/** The ring without repeated and collinear vertices. */
function cleanRing(ring) {
  const out = [...ring];
  let again = true;
  while (again && out.length > 3) {
    again = false;
    for (let i = 0; i < out.length; i++) {
      const a = out[(i + out.length - 1) % out.length];
      const b = out[i];
      const c = out[(i + 1) % out.length];
      if (Math.abs((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x)) < 1e-6 || (a.x === b.x && a.y === b.y)) {
        out.splice(i, 1);
        again = true;
        break;
      }
    }
  }
  return out;
}

/** The edges of a ring with their outward unit normal: [{ a, b, len, tx, ty, nx, ny }]. */
function edgesOf(ring) {
  const sign = signedArea(ring) >= 0 ? 1 : -1;
  return ring.map((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const tx = (b.x - a.x) / len;
    const ty = (b.y - a.y) / len;
    return { a, b, len, tx, ty, nx: sign * ty, ny: -sign * tx };
  });
}

/** The biggest outer ring of a union, cleaned. */
function mainRing(polygons) {
  const regions = union(polygons);
  const best = [...regions].sort((u, v) => Math.abs(signedArea(v.points)) - Math.abs(signedArea(u.points)))[0];
  return cleanRing(best.points);
}

// ---- 1 + 2: the body --------------------------------------------------------------------------------------------------------------------------------------------

/** Step 1: the start rectangle { w, h, orientation } (w along x). */
function startRect(rng, type, p) {
  const spec = HOUSE_TYPES[type];
  let orientation = p.orientation && p.orientation !== 'auto' ? p.orientation : null;
  if (p.w !== undefined && p.h !== undefined) {
    const ratio = Math.max(p.w, p.h) / Math.min(p.w, p.h);
    return { w: p.w, h: p.h, orientation: ratio < 1.2 ? 'square' : p.w > p.h ? 'horizontal' : 'vertical' };
  }
  orientation ??= { h: 'horizontal', v: 'vertical', sq: 'square' }[pickWeighted(rng, spec.orient)];
  const scale = HOUSE_SIZES[p.size ?? 'medium'];
  const long = Math.round(rng.int(spec.long[0], spec.long[1]) * scale);
  const ratio = orientation === 'square' ? rng.range(1, 1.15) : rng.range(spec.ratio[0] < 1.25 ? 1.25 : spec.ratio[0], Math.max(spec.ratio[1], 1.3));
  const side = (known) => Math.max(MIN_SIDE, Math.round(known));
  if (p.w !== undefined) return { w: p.w, h: side(orientation === 'vertical' ? p.w * ratio : p.w / ratio), orientation };
  if (p.h !== undefined) return { w: side(orientation === 'horizontal' ? p.h * ratio : p.h / ratio), h: p.h, orientation };
  const swap = orientation === 'square' && rng.chance();
  const w = orientation === 'vertical' ? side(long / ratio) : long;
  const h = orientation === 'vertical' ? long : side(long / ratio);
  return swap ? { w: h, h: w, orientation } : { w, h, orientation };
}

/**
 * Step 2: a T or L wing on a long side. Returns { pieces: [rect rings], anchor: {x, y}, wing: { kind, side } | null } in the frame of the start rectangle centre.
 * The wing runs from the far wall of the body out past the near wall, so the crossing is `ww` wide and as deep as the body.
 */
function addWing(rng, spec, p, w, h) {
  const main = box(-w / 2, -h / 2, w / 2, h / 2);
  const asked = p.wing && p.wing !== 'auto' ? p.wing : null;
  const kind = asked ?? (rng.chance(spec.wing) ? (rng.chance() ? 'T' : 'L') : 'none');
  const none = { pieces: [main], anchor: P(0, 0), wing: null };
  if (kind === 'none') return none;
  const square = Math.abs(w - h) < 0.1 * Math.max(w, h);
  const normals = square ? [[0, -1], [0, 1], [-1, 0], [1, 0]] : w >= h ? [[0, -1], [0, 1]] : [[-1, 0], [1, 0]];
  const [ax, ay] = normals[rng.int(0, normals.length - 1)];
  const alongY = ay !== 0;
  const Ma = alongY ? h : w;     // extent of the body along the wing's axis
  const Mt = alongY ? w : h;     // extent along the wall the wing sits on
  if (Mt < 120) return none;
  const ww = Math.round(clamp(Mt * (kind === 'T' ? rng.range(0.28, 0.42) : rng.range(0.3, 0.48)), 56, Mt * 0.6));
  const wl = Math.round(Math.max(44, rng.range(0.45, 1) * Ma));
  const sideSign = rng.chance() ? 1 : -1;
  const vc = kind === 'T' ? Math.round(rng.range(-0.12, 0.12) * Mt) : sideSign * Math.round(Mt / 2 - ww / 2 - (rng.chance(0.7) ? 0 : rng.range(0.03, 0.1) * Mt));
  const at = (u, v) => (alongY ? P(v, u * ay) : P(u * ax, v));
  const c0 = at(-Ma / 2, vc - ww / 2);
  const c1 = at(Ma / 2 + wl, vc + ww / 2);
  const wing = box(Math.min(c0.x, c1.x), Math.min(c0.y, c1.y), Math.max(c0.x, c1.x), Math.max(c0.y, c1.y));
  return { pieces: [main, wing], anchor: at(0, vc), wing: { kind, side: alongY ? (ay > 0 ? 'front' : 'back') : (ax > 0 ? 'right' : 'left') } };
}

// ---- 3: the entrance ---------------------------------------------------------------------------------------------------------------------------------------------

/**
 * The first wall seen from the centre towards the front, and the entrance on it. Returns { kind, ring pieces, ex, y, hw, depth, edge } or a bare { ex, y, hw } when there is none.
 */
function addEntrance(rng, spec, p, ring) {
  const edges = edgesOf(ring);
  const hit = edges
    .filter((e) => e.ny > 0.99 && Math.min(e.a.x, e.b.x) <= 0 && Math.max(e.a.x, e.b.x) >= 0 && e.a.y > 0)
    .sort((u, v) => u.a.y - v.a.y)[0];
  if (!hit) return null;
  const x0 = Math.min(hit.a.x, hit.b.x);
  const x1 = Math.max(hit.a.x, hit.b.x);
  const y = hit.a.y;
  const asked = p.entrance && p.entrance !== 'auto' ? p.entrance : null;
  const kind = asked ?? pickWeighted(rng, spec.entrance);
  const room = (x1 - x0 - 20) / 2;                       // the largest half width the wall can carry
  const half = { rect: [22, 38], round: [20, 32], arch: [28, 45], stepped: [40, 60], tower: [45, 65] }[kind];
  const bare = { kind: 'none', pieces: [], ex: clamp(0, x0 + 20, x1 - 20), y, hw: 18, depth: 0, edge: hit };
  if (kind === 'none' || !half || room < 18) return bare;
  const hw = Math.min(rng.int(half[0], half[1]), Math.floor(room));
  const ex = clamp(0, x0 + hw + 10, x1 - hw - 10);
  let pieces;
  let depth;
  if (kind === 'rect') {
    depth = rng.int(18, 36);
    pieces = [box(ex - hw, y - 2, ex + hw, y + depth)];
  } else if (kind === 'round') {
    depth = Math.round(hw * 0.9);
    pieces = [ellipsePolygon({ cx: ex, cy: y, rx: hw, ry: depth, n: 20 })];
  } else if (kind === 'arch') {
    depth = rng.int(24, 40);
    pieces = [roundedRectPolygon({ cx: ex, cy: y + (depth - hw) / 2, w: 2 * hw, h: depth + hw, radius: hw * 0.9 })];
  } else if (kind === 'stepped') {
    const d1 = rng.int(14, 22);
    depth = d1 + rng.int(14, 22);
    pieces = [box(ex - hw, y - 2, ex + hw, y + d1), box(ex - hw * 0.6, y - 2, ex + hw * 0.6, y + depth)];
  } else {
    depth = rng.int(55, 85);
    pieces = [box(ex - hw, y - 2, ex + hw, y + depth)];
  }
  return { kind, pieces, ex, y, hw, depth, edge: hit };
}

// ---- 4: bumps on the walls --------------------------------------------------------------------------------------------------------------------------------------------

/** The half-ellipse bump: points from the wall out and back, `s0`..`s1` along the edge, `depth` out. */
function archRing(at, s0, s1, depth) {
  const pts = [at(s0, -2)];
  for (let i = 0; i <= 14; i++) {
    const th = (Math.PI * i) / 14;
    pts.push(at(s0 + ((s1 - s0) * (1 - Math.cos(th))) / 2, depth * Math.sin(th)));
  }
  pts.push(at(s1, -2));
  return pts;
}

/**
 * Step 4: bumps on the walls of the body, away from the entrance and from each other. A bump is a rect, an arch (a half ellipse) or a triangle, over a PART of a wall or (chance
 * 0.25, or `bumpFull`) over the WHOLE wall from corner to corner; or an extra ROOM, a square or a circle whose centre is on the perimeter (on a wall or on a corner).
 * Returns [{ ring, shape, full, len, depth, room? }].
 */
function addBumps(rng, spec, p, ring, entrance) {
  const want = p.bumps ?? rng.int(spec.bumps[0], spec.bumps[1]);
  const all = edgesOf(ring);
  const taken = new Map();       // edge start point -> [[s0, s1]]
  let entranceEdge = null;
  if (entrance) {
    entranceEdge = all.find((q) => q.a === entrance.edge.a);
    const s = (entrance.ex - entranceEdge.a.x) * entranceEdge.tx + (entrance.y - entranceEdge.a.y) * entranceEdge.ty;
    const half = Math.max(entrance.hw + 14, 62);     // the entrance and the porch in front of it
    taken.set(entranceEdge.a, [[s - half, s + half]]);
  }
  const free = (e, s0, s1) => !(taken.get(e.a) ?? []).some(([u0, u1]) => s0 < u1 + 10 && s1 > u0 - 10);
  const take = (e, s0, s1) => taken.set(e.a, [...(taken.get(e.a) ?? []), [s0, s1]]);
  const sign = signedArea(ring) >= 0 ? 1 : -1;
  const corners = all.map((e, i) => ({ e, prev: all[(i + all.length - 1) % all.length] })).filter(({ e, prev }) => (prev.tx * e.ty - prev.ty * e.tx) * sign > 0.5);
  const shapes = p.bumpShape && p.bumpShape !== 'auto' ? { [p.bumpShape]: 1 } : spec.shapes;
  const roomR = spec.long[0] >= 260 ? [32, 62] : [26, 52];
  const weighted = (list) => {
    let pick = rng.next() * list.reduce((n, e) => n + e.len, 0);
    return list.find((q) => (pick -= q.len) <= 0) ?? list[0];
  };
  const out = [];
  for (let attempt = 0; out.length < want && attempt < 40; attempt++) {
    const shape = pickWeighted(rng, shapes);
    if (shape === 'room') {
      const r = rng.int(roomR[0], roomR[1]);
      const circle = p.roomShape && p.roomShape !== 'auto' ? p.roomShape === 'circle' : rng.chance();
      let c;
      if (corners.length && rng.chance(0.3)) {
        const { e, prev } = corners[rng.int(0, corners.length - 1)];
        if (!free(prev, prev.len - r - 6, prev.len) || !free(e, 0, r + 6)) continue;
        take(prev, prev.len - r - 6, prev.len);
        take(e, 0, r + 6);
        c = e.a;
      } else {
        const e = weighted(all.filter((q) => q.len >= 40));
        const s = rng.range(Math.min(r, e.len / 2), e.len - Math.min(r, e.len / 2));
        if (!free(e, s - r, s + r)) continue;
        take(e, s - r, s + r);
        c = P(e.a.x + e.tx * s, e.a.y + e.ty * s);
      }
      out.push({ ring: circle ? ellipsePolygon({ cx: c.x, cy: c.y, rx: r, ry: r, n: 20 }) : box(c.x - r, c.y - r, c.x + r, c.y + r), shape: 'room', room: circle ? 'circle' : 'square', full: false, len: 2 * r, depth: r });
      continue;
    }
    const full = p.bumpFull ?? rng.chance(0.25);
    const depth0 = rng.int(spec.bumpDepth[0], spec.bumpDepth[1]);
    const depth = Math.round(shape === 'triangle' ? depth0 * 1.5 : shape === 'arch' ? depth0 * 1.2 : depth0);
    let e;
    let s0;
    let s1;
    if (full) {
      const walls = all.filter((q) => q.len >= 70 && q.len <= 320 && q !== entranceEdge && !(taken.get(q.a) ?? []).length);
      if (!walls.length) continue;
      e = walls[rng.int(0, walls.length - 1)];
      s0 = 0;
      s1 = e.len;
    } else {
      e = weighted(all.filter((q) => q.len >= 70));
      if (!e) continue;
      const len = rng.int(36, Math.max(36, Math.min(120, Math.floor(e.len * 0.6))));
      if (e.len < len + 28) continue;
      s0 = rng.range(14, e.len - 14 - len);
      s1 = s0 + len;
    }
    if (!free(e, s0, s1)) continue;
    take(e, s0, s1);
    const at = (s, d) => P(e.a.x + e.tx * s + e.nx * d, e.a.y + e.ty * s + e.ny * d);
    const bump = shape === 'rect' ? [at(s0, -2), at(s1, -2), at(s1, depth), at(s0, depth)] : shape === 'triangle' ? [at(s0, -2), at(s1, -2), at((s0 + s1) / 2, depth)] : archRing(at, s0, s1, depth);
    out.push({ ring: bump, shape, full, len: Math.round(s1 - s0), depth });
  }
  return out;
}

// ---- 5: texture ----------------------------------------------------------------------------------------------------------------------------------------------------

/** The corners of a ring that turn by about 90 degrees between two real walls: [{ v, sx, sy }] with the outward diagonal. */
function squareCorners(ring) {
  const edges = edgesOf(ring);
  const sign = signedArea(ring) >= 0 ? 1 : -1;
  const out = [];
  edges.forEach((next, i) => {
    const prev = edges[(i + edges.length - 1) % edges.length];
    const convex = prev.tx * next.ty - prev.ty * next.tx;
    if (convex * sign > 0.9 && prev.len >= 16 && next.len >= 16 && Math.abs(prev.tx * next.tx + prev.ty * next.ty) < 0.2) {
      out.push({ v: next.a, sx: Math.sign(prev.nx + next.nx), sy: Math.sign(prev.ny + next.ny) });
    }
  });
  return out;
}

/**
 * Step 5: the texture pieces [{ ring }]: they have the colour and height of the walls and join their polygon. `ring` is the finished outline, `baseRing` the outline of the
 * body and wing alone: log ends and posts go only on the MAIN corners (the corners of `baseRing` that are still corners of the finished outline), never on bumps.
 */
function addTexture(rng, spec, p, ring, baseRing) {
  const asked = p.texture && p.texture !== 'auto' ? p.texture : null;
  const kind = asked ?? pickWeighted(rng, spec.texture);
  const pieces = [];
  const edges = edgesOf(ring);
  const mainCorners = () => squareCorners(baseRing).filter(({ v }) => ring.some((q) => Math.hypot(q.x - v.x, q.y - v.y) < 1.5));
  if (kind === 'posts') {
    for (const { v } of mainCorners()) {
      const s = rng.int(14, 20);
      pieces.push({ ring: box(v.x - s / 2, v.y - s / 2, v.x + s / 2, v.y + s / 2) });
    }
  } else if (kind === 'logs') {
    for (const { v, sx, sy } of mainCorners()) {
      const l1 = rng.int(9, 17);
      const l2 = rng.int(9, 17);
      pieces.push({ ring: box(Math.min(v.x, v.x + sx * l1), Math.min(v.y, v.y - sy * 12), Math.max(v.x, v.x + sx * l1), Math.max(v.y, v.y - sy * 12)) });
      pieces.push({ ring: box(Math.min(v.x, v.x - sx * 12), Math.min(v.y, v.y + sy * l2), Math.max(v.x, v.x - sx * 12), Math.max(v.y, v.y + sy * l2)) });
    }
  } else if (kind === 'columns') {
    const spacing = rng.int(34, 50);
    for (const e of edges) {
      if (e.len < 80 || (!spec.columnsAround && e.ny < 0.99)) continue;
      const n = Math.max(1, Math.round(e.len / spacing));
      const r = rng.range(6, 8);
      for (let i = 0; i <= n; i++) {
        const s = (e.len * i) / n;
        pieces.push({ ring: ellipsePolygon({ cx: e.a.x + e.tx * s, cy: e.a.y + e.ty * s, rx: r, ry: r, n: 10 }) });
      }
    }
  } else if (kind === 'buttresses') {
    for (const e of edges) {
      if (e.len < 90 || e.ny > 0.99) continue;
      const n = Math.floor(e.len / rng.int(55, 80));
      for (let i = 0; i < n; i++) {
        const s = (e.len * (i + 0.5)) / n;
        const at = (ds, d) => P(e.a.x + e.tx * (s + ds) + e.nx * d, e.a.y + e.ty * (s + ds) + e.ny * d);
        pieces.push({ ring: [at(-7, -2), at(7, -2), at(7, 12), at(-7, 12)] });
      }
    }
  }
  return { kind: pieces.length ? kind : 'none', pieces };
}

// ---- 7: the porch ----------------------------------------------------------------------------------------------------------------------------------------------------

/** Step 7: one low rect in front of the entrance, starting under the building, not long (it is not a square): { ring, width, depth, height } or null. */
function addPorch(rng, spec, p, entrance) {
  const want = p.porch ?? pickWeighted(rng, spec.porch) === 'yes';
  if (!entrance || !want) return null;
  const front = entrance.y + entrance.depth;
  const width = Math.round(clamp(2 * Math.max(entrance.hw, 18) + 16, 56, 110));
  const depth = rng.int(18, 34);
  return { ring: box(entrance.ex - width / 2, entrance.y - 24, entrance.ex + width / 2, front + depth), width, depth, height: rng.int(6, 20) };
}

// ---- the op ----------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of house.add
 * @param {{ x: number, y: number }} c the centre of the building (see the top of the file)
 * @returns {{ summary: string, details: object }}
 */
export function buildHouse(ctx, p, c) {
  const rng = ctx.pinnedRng('house', p.seed, 'plan');
  const type = p.type ?? 'house';
  const spec = HOUSE_TYPES[type];
  const color = p.color ?? spec.color;
  const rot = p.rot !== undefined ? norm360(Math.round(p.rot)) : norm360(facingRotation(ctx, p, c) + 180);
  const bodyHeight = p.heightCm ?? round10(rng.int(spec.height[0], spec.height[1]));

  // 1 + 2: the start rectangle and the wing, moved so that the centre of the building is the origin
  const start = startRect(rng, type, p);
  const wing = addWing(rng, spec, p, start.w, start.h);
  const shift = (ring) => ring.map((q) => P(q.x - wing.anchor.x, q.y - wing.anchor.y));
  const base = wing.pieces.map(shift);
  const baseRing = mainRing(base);

  // 3 + 4: the entrance and the bumps; 6: one body
  const entrance = addEntrance(rng, spec, p, baseRing);
  const bumps = addBumps(rng, spec, p, baseRing, entrance);
  const body = mainRing([...base, ...(entrance?.pieces ?? []), ...bumps.map((b) => b.ring)]);

  // 5: texture on the outline, the same colour and height as the walls: it joins the one polygon (thinned out when the polygon would get too many vertices)
  const texture = addTexture(rng, spec, p, body, baseRing);
  let used = texture.pieces;
  let walls = mainRing([body, ...used.map((t) => t.ring)]);
  while (walls.length > WALL_VERTICES && used.length > 0) {
    used = used.filter((_, i) => i % 2 === 0);
    walls = mainRing([body, ...used.map((t) => t.ring)]);
  }
  if (walls.length > WALL_VERTICES) walls = body;
  // 7: the porch
  const porch = addPorch(rng, spec, p, entrance);

  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const world = (ring) => roundRing(ring.map((q) => P(c.x + q.x * cos - q.y * sin, c.y + q.x * sin + q.y * cos)));
  const name = p.name ?? 'House';
  // The doorstep: the middle of the outer end of the entrance (the wall itself when there is no entrance piece), in world units. The walls carry it as `entranceX` / `entranceY`, which
  // the validation check road.entrance_unreached reads to see whether a road leads to the door.
  const doorstep = entrance
    ? { entranceX: Math.round(c.x + entrance.ex * cos - (entrance.y + entrance.depth) * sin), entranceY: Math.round(c.y + entrance.ex * sin + (entrance.y + entrance.depth) * cos), entranceNX: Math.round(-sin * 1000) / 1000, entranceNY: Math.round(cos * 1000) / 1000 }
    : {};
  const emit = (ring, { part, color: col, height, drawnOnly, extra = {} }) => ctx.emit.polygons([{ points: world(ring), holes: [] }], {
    as: 'polygon', name: part ? `${name} ${part}` : name, color: col, kind: 'Building', extra: { ...p.extra, role: 'house', ...extra },
    flags: lookFlagsOf(ctx, { heightCm: height, ...(drawnOnly ? { drawnOnly: true } : {}) }, { kind: 'Building' }), rel: 'house',
  });

  emit(walls, { color, height: bodyHeight, extra: doorstep });
  if (porch) ctx.part('porch', () => emit(porch.ring, { part: 'Porch', color: tone(color, 0.78), height: porch.height, drawnOnly: true }));

  const ratio = Math.round((Math.max(start.w, start.h) / Math.min(start.w, start.h)) * 100) / 100;
  return {
    summary: `${type} "${name}": ${start.orientation} ${start.w} x ${start.h}${wing.wing ? `, ${wing.wing.kind} wing (${wing.wing.side})` : ''}, entrance ${entrance?.kind ?? 'none'}, ${bumps.length} bump(s), texture ${used.length ? texture.kind : 'none'}, porch ${porch ? `${porch.width} x ${porch.depth}` : 'none'}, height ${bodyHeight}, rot ${rot}`,
    details: {
      type, orientation: start.orientation, body: [start.w, start.h], ratio, wing: wing.wing, entrance: entrance ? { kind: entrance.kind, width: entrance.hw * 2, depth: entrance.depth } : null,
      bumps: bumps.map((b) => ({ shape: b.shape, ...(b.room ? { room: b.room } : {}), full: b.full, length: b.len, depth: b.depth })), texture: used.length ? texture.kind : 'none', texturePieces: used.length, porch: porch ? { width: porch.width, depth: porch.depth, heightCm: porch.height } : null, heightCm: bodyHeight, rot,
    },
  };
}
