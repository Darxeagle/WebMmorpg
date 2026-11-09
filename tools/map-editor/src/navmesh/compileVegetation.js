import { VEGETATION_KINDS, FOREST_KIND, BUSHES_KIND, vegetationKind } from '../model/vegetation.js';
import { collectVegetationSources, unionPolygons } from './obstacleUnion.js';
import { DEFAULT_BAKED_OBSTACLE_COLOR } from './bakeObstacles.js';
import { ensureClockwise, pointInPolygon, signedArea } from './geometry.js';

/**
 * The VEGETATION layers of the client file (`forests`, `bushes`: one key per kind of model/vegetation.js VEGETATION_KINDS): the visible polygons of a kind
 * (`invisible` not true) merged into the pieces a client lays its plants out on. Pure geometry, no plants (the client places them), nothing about blocking (a
 * vegetation polygon blocks through the ordinary obstacle collectors, see obstacleUnion.js, and a Bushes polygon that carries `passable` and `shootThrough` blocks
 * nothing). Every kind is merged ON ITS OWN: a Forest and a Bushes that overlap stay in their own keys, each piece covers its whole polygon.
 *
 *   - overlapping or touching polygons of one kind merge into one piece (the shared unionPolygons, one Clipper ctUnion);
 *   - holes are FILLED: only outer rings are kept, because an area enclosed by forest cannot be reached, and a polygon standing inside such a hole is
 *     swallowed by the filled piece (a second union of the outer rings), never listed as a piece of its own. (Bushes are walkable, but a thicket drawn over a hole
 *     in a thicket reads as one thicket; the rule is the same for every kind so the client has one layout to write.);
 *   - a piece takes the colour of its largest member by area (the first one in map order on a tie), normalised like every obstacle colour; a member
 *     without a colour gives DEFAULT_BAKED_OBSTACLE_COLOR;
 *   - the order does not depend on the order the polygons were authored in: every ring is clockwise (the project convention) and starts at its
 *     topmost-then-leftmost vertex, and the pieces are sorted by that vertex. Coordinates are exactly what the union produced.
 *
 * @param {object} mapModel plain data is enough (obstaclePolygons, and the rects/grids the collector reads)
 * @param {string} kind a VEGETATION_KINDS label ("Forest", "Bushes")
 * @returns {{ points: { x: number, y: number }[], color: string }[]} empty for a map without a visible polygon of the kind
 */
export function compileVegetationKind(mapModel, kind) {
  if (!mapModel.obstaclePolygons.some((p) => vegetationKind(p)?.kind === kind)) return []; // the common case costs nothing
  const members = collectVegetationSources(mapModel, kind).filter((m) => m.source.invisible !== true);
  if (members.length === 0) return [];

  const merged = unionPolygons(members.map((m) => m.polygon));
  // Holes dropped. A polygon inside a hole is a separate piece of the first union, so when there were holes the outer rings are united once more.
  const rings = (merged.some((ex) => ex.holes.length > 0) ? unionPolygons(merged.map((ex) => ex.points)) : merged).map((ex) => canonicalRing(ex.points));

  const pieces = rings.map((points) => ({ points, source: null, area: -1 }));
  for (const m of members) {
    const inside = interiorPoint(m.polygon);
    const piece = inside && pieces.find((p) => pointInPolygon(inside, p.points));
    const area = Math.abs(signedArea(m.polygon));
    if (piece && area > piece.area) {
      piece.source = m.source;
      piece.area = area;
    }
  }

  return pieces
    .sort((a, b) => a.points[0].y - b.points[0].y || a.points[0].x - b.points[0].x || b.area - a.area)
    .map((p) => ({ points: p.points, color: pieceColor(p.source?.color) }));
}

/**
 * Every vegetation layer of the map as the client file wants it: `{ forests?: [...], bushes?: [...] }`, one key per kind in VEGETATION_KINDS order, a key only
 * for a kind that has at least one visible piece (so a map without vegetation gives `{}` and compiles exactly as before).
 * @param {object} mapModel
 * @returns {Record<string, { points: { x: number, y: number }[], color: string }[]>}
 */
export function compileVegetation(mapModel) {
  const out = {};
  for (const { kind, key } of Object.values(VEGETATION_KINDS)) {
    const pieces = compileVegetationKind(mapModel, kind);
    if (pieces.length > 0) out[key] = pieces;
  }
  return out;
}

/** The merged forest pieces (`forests` of the client file). */
export const compileForests = (mapModel) => compileVegetationKind(mapModel, FOREST_KIND);
/** The merged thicket pieces (`bushes` of the client file). */
export const compileBushes = (mapModel) => compileVegetationKind(mapModel, BUSHES_KIND);

// Clockwise, starting at the topmost vertex (the leftmost of several): the same ring whatever order or start the union gave it.
function canonicalRing(points) {
  const ring = ensureClockwise(points);
  let first = 0;
  for (let i = 1; i < ring.length; i++) {
    if (ring[i].y < ring[first].y || (ring[i].y === ring[first].y && ring[i].x < ring[first].x)) first = i;
  }
  return [...ring.slice(first), ...ring.slice(0, first)];
}

/**
 * A point strictly inside `polygon` (null for a degenerate one): the middle of the widest span of a horizontal line that runs between two vertex heights,
 * tried from the middle of the polygon outwards. A vertex is never used (it can lie on the boundary of the merged piece).
 */
function interiorPoint(polygon) {
  const ys = [...new Set(polygon.map((p) => p.y))].sort((a, b) => a - b);
  if (ys.length < 2) return null;
  const middle = (ys[0] + ys[ys.length - 1]) / 2;
  const lines = ys.slice(1).map((y, i) => (ys[i] + y) / 2).sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle) || a - b);
  for (const y of lines) {
    const xs = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      if ((a.y < y) !== (b.y < y)) xs.push(a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y));
    }
    xs.sort((a, b) => a - b);
    let best = null;
    for (let k = 0; k + 1 < xs.length; k += 2) {
      if (xs[k + 1] - xs[k] > (best?.span ?? 0)) best = { span: xs[k + 1] - xs[k], x: (xs[k] + xs[k + 1]) / 2 };
    }
    if (best && pointInPolygon({ x: best.x, y }, polygon)) return { x: best.x, y };
  }
  return null;
}

// Trimmed, lower-case, "#abc" expanded to "#aabbcc" (the toolkit's normalizeColor rule: one colour, one spelling); nothing usable gives the default obstacle colour.
function pieceColor(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === '') return DEFAULT_BAKED_OBSTACLE_COLOR;
  const short = /^#([0-9a-f]{3})$/.exec(s);
  return short ? `#${[...short[1]].map((c) => c + c).join('')}` : s;
}
