// Passages, pockets and gaps: the "looks fine in a drawing, bad in the navmesh" detectors.
//
// findNarrowPassages(ctx, { minCorridor })
//   The server has NO actor radius: the baked navMeshPadding IS the radius, so an authored gap g leaves a navmesh
//   corridor of g - 2 * padding. We erode the walkable area by r = (minCorridor - 2 * padding) / 2 - 0.5 (the 0.5
//   keeps a corridor of EXACTLY the minimum from being flagged), which splits every too-narrow neck into separate
//   "pieces". The neck itself is what the opening (erode then grow back) leaves behind: residue fragments of the
//   walkable area that touch >= 2 distinct pieces of the SAME connected component. (Corner wedges and dead-end
//   alcoves touch one piece only: they are findThinPockets' business.) The authored width is bracketed with an erosion ladder.
//
// findThinPockets(ctx, { minCorridor })
//   The other half of the same residue: fragments that touch ONE piece, are at least a corridor long (a rounded room corner
//   is not) and reachable from Spawn: thin dead-end strips and wedges, e.g. a cliff that leaves a sliver against the territory edge.
//
// findSealedGaps(ctx)
//   closing(obstacles, padding) - obstacles, keeping fragments that touch >= 2 DISTINCT merged obstacle polygons: an
//   authored gap narrower than 2 * padding that looks open but is sealed in the navmesh.

import { Domain } from '../geom/visibility.js';
import { ringsOf, exPolygonArea, closestPointOnSegment } from '../geom/poly.js';
import { offsetRegions, booleanRegions, closeRegions } from '../geom/clip.js';
import { interiorPoint, pointInEx } from '../geom/region.js';
import { polygonBounds } from '../bridge/editorBridge.js';
import { MIN_CORRIDOR } from '../kernel/limits.js';

/** @typedef {import('../geom/poly.js').Point} Point */
/** @typedef {import('../geom/poly.js').ExPolygon} ExPolygon */

/** Erosion radii used to bracket a passage width (nav width in (2 * r_k, 2 * r_k+1]). */
export const LADDER = Object.freeze([0.5, 2, 5, 10, 15, 20, 25, 30, 40, 50, 60]);

/** Default minimum corridor width in authored world units (decision: 75). */
export const DEFAULT_MIN_CORRIDOR = MIN_CORRIDOR;

const round1 = (v) => Math.round(v * 10) / 10;

/** Up to `limit` named zones/points inside a piece, nearest to `near` first (so the side is described by what is close to the neck). */
function namesInside(ctx, piece, near, limit = 3) {
  const found = [];
  const exs = [piece];
  for (const z of ctx.model.zones) {
    if (z.name && z.points.length >= 3) {
      const c = zoneAnchor(z);
      if (pointInEx(exs, c) >= 0) found.push({ name: `zone "${z.name}"`, d: Math.hypot(c.x - near.x, c.y - near.y) });
    }
  }
  for (const p of ctx.model.points) {
    if (p.name && pointInEx(exs, p, 1) >= 0) found.push({ name: `point "${p.name}"`, d: Math.hypot(p.x - near.x, p.y - near.y) });
  }
  found.sort((a, b) => a.d - b.d || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return found.slice(0, limit).map((e) => e.name);
}

function zoneAnchor(zone) {
  const n = zone.points.length;
  return { x: zone.points.reduce((s, p) => s + p.x, 0) / n, y: zone.points.reduce((s, p) => s + p.y, 0) / n };
}

/**
 * The OPENING of the walkable area by the minimum corridor, shared by the neck finder (findNarrowPassages) and the pocket
 * finder (findThinPockets): erode by r = (minCorridor - 2 * padding) / 2 - 0.5 -> `pieces` (the parts at least a corridor wide);
 * grow every piece back by r -> `open`; what the walkable area keeps outside that is the RESIDUE, i.e. everything thinner than the
 * corridor: necks between pieces, dead-end strips and wedges, rounded-off corners. Each residue fragment lists the pieces it
 * touches. Memoised per context and corridor. Returns null when there is nothing to analyse (no walkable area, a corridor below
 * the 1-unit reach threshold, or no piece wide enough at all).
 * @param {import('./context.js').MapContext} ctx
 * @param {number} minCorridor authored units
 * @returns {{ minNav: number, radius: number, pieces: ExPolygon[], interior: Point[], pieceComp: number[], open: ExPolygon[], openOwner: number[], domain: Domain, fragments: Array<{ frag: ExPolygon, touched: Set<number> }> }|null}
 */
export function openingResidue(ctx, minCorridor) {
  return ctx.memo(`opening:${minCorridor}`, () => {
    const minNav = minCorridor - 2 * ctx.padding;
    const radius = minNav / 2 - 0.5;
    if (!(radius > ctx.reach.eps) || ctx.walkable.length === 0) return null;
    const pieces = ctx.eroded(radius);
    if (pieces.length === 0) return null;
    const interior = pieces.map((p) => interiorPoint([p]));
    const pieceComp = interior.map((p) => ctx.reach.compOf(p));
    // the open region around each piece (piece grown back by r), one offset per piece so edges keep their owner
    const open = [];
    const openOwner = [];
    pieces.forEach((piece, i) => {
      for (const ex of offsetRegions([piece], radius)) {
        open.push(ex);
        openOwner.push(i);
      }
    });
    const domain = new Domain(open);
    const fragments = booleanRegions('difference', ctx.walkable, open)
      .filter((f) => exPolygonArea(f) > 1)
      .map((frag) => {
        const touched = new Set();
        for (const ring of ringsOf([frag])) for (const v of ring) for (const o of domain.ownersNear(v, 0.1)) touched.add(openOwner[o]);
        return { frag, touched };
      });
    return { minNav, radius, pieces, interior, pieceComp, open, openOwner, domain, fragments };
  });
}

/** Residue fragments smaller than this (u^2) are rounding of a corner, never a pocket. */
const POCKET_MIN_AREA = 20;

/**
 * @typedef {object} ThinPocket
 * @property {number} x marker position (inside the pocket)
 * @property {number} y
 * @property {{ x: number, y: number }} tip the dead end: the point of the pocket farthest from the area it opens into
 * @property {number} area navmesh area of the pocket (u^2)
 * @property {number} length longest extent of the pocket (u)
 * @property {number} meanNavWidth area / length: the mean navmesh width (u); every part is narrower than the navmesh corridor
 * @property {{ minX: number, minY: number, maxX: number, maxY: number }} bbox
 * @property {number} mouthArea area of the piece it opens into
 */

/**
 * Dead-end strips and wedges of the walkable area thinner than `minCorridor` and at least `minCorridor` long: ground a player
 * (or a mob) can walk into but that is too thin to be a corridor or a room, and that leads nowhere. They are the opening's
 * residue (see openingResidue) that is NOT a neck (it does not join two pieces of one component: that is findNarrowPassages),
 * is not a rounded-off corner (a wedge shorter than the minimum corridor: the 90 degree corner of any room is r * 1.4 long) and is
 * reachable from Spawn (a pocket of a sealed island is reach.island's business). Typical causes: a cliff that leaves a
 * sliver against the territory edge, two walls converging at a sharp angle, a gap between two obstacles that is open on one side only.
 * @param {import('./context.js').MapContext} ctx
 * @param {{ minCorridor?: number }} [opts]
 * @returns {{ minNav: number, radius: number, pockets: ThinPocket[] }}
 */
export function findThinPockets(ctx, { minCorridor = DEFAULT_MIN_CORRIDOR } = {}) {
  const pad = ctx.padding;
  const minNav = minCorridor - 2 * pad;
  const result = { minNav, radius: minNav / 2 - 0.5, pockets: [] };
  const opening = openingResidue(ctx, minCorridor);
  if (!opening) return result;
  const { pieces, pieceComp, openOwner, domain, fragments } = opening;
  const reach = ctx.reach;
  // The raw residue holds zero-width bridges: wherever the walkable boundary is a straight line that the opened region also
  // follows (every flush wall, the whole territory edge), Clipper joins the corner wedges at both ends of it into ONE fragment.
  // Shrinking by the reach threshold (a strip under 1 unit is a wall anyway) cuts those bridges and drops hairlines.
  const cleaned = [];
  for (const { frag, touched: rawTouched } of fragments) {
    // a pocket is at least a corridor long: a fragment whose box diagonal is shorter (every rounded room corner) is out before any Clipper work
    const raw = polygonBounds(frag.points);
    if (Math.hypot(raw.maxX - raw.minX, raw.maxY - raw.minY) < minCorridor) continue;
    for (const sub of offsetRegions([frag], -reach.eps)) {
      const touched = new Set();
      const mouthVerts = []; // the vertices on the opened region's edge: where the pocket opens into the area
      for (const ring of ringsOf([sub])) {
        for (const v of ring) {
          const owners = domain.ownersNear(v, 0.8);
          if (owners.length === 0) continue;
          mouthVerts.push(v);
          for (const o of owners) touched.add(openOwner[o]);
        }
      }
      cleaned.push({ frag: sub, touched: touched.size > 0 ? touched : rawTouched, mouthVerts });
    }
  }
  for (const { frag, touched, mouthVerts } of cleaned) {
    if (touched.size === 0) continue; // not attached to any piece: a thin separate component (reach.island, or nothing)
    const byComp = new Map();
    for (const i of touched) if (pieceComp[i] >= 0) byComp.set(pieceComp[i], (byComp.get(pieceComp[i]) ?? 0) + 1);
    if ([...byComp.values()].some((n) => n >= 2)) continue; // a neck between two pieces of one component (findNarrowPassages)
    const area = exPolygonArea(frag);
    if (area < POCKET_MIN_AREA) continue;
    const verts = ringsOf([frag]).flat();
    // longest extent: farthest vertex pair (cheap enough: a residue fragment has a few dozen vertices; huge ones use the box diagonal)
    let length = 0;
    if (verts.length <= 400) {
      for (let i = 0; i < verts.length; i++) for (let j = i + 1; j < verts.length; j++) length = Math.max(length, Math.hypot(verts[i].x - verts[j].x, verts[i].y - verts[j].y));
    } else {
      const bb = polygonBounds(frag.points);
      length = Math.hypot(bb.maxX - bb.minX, bb.maxY - bb.minY);
    }
    if (length < minCorridor) continue;
    const anchor = interiorPoint([frag]);
    const comp = reach.compOf(anchor);
    if (comp < 0) continue; // narrower than 1 unit: effectively a wall
    if (reach.spawnComp >= 0 && comp !== reach.spawnComp) continue;
    // the dead end: the vertex farthest from the mouth (the middle of the vertices on the opened region's edge)
    const at = mouthVerts.length > 0 ? mouthVerts : verts;
    const mouthAt = { x: at.reduce((t, v) => t + v.x, 0) / at.length, y: at.reduce((t, v) => t + v.y, 0) / at.length };
    let tip = verts[0], tipD = -1;
    for (const v of verts) {
      const d = Math.hypot(v.x - mouthAt.x, v.y - mouthAt.y);
      if (d > tipD) {
        tipD = d;
        tip = v;
      }
    }
    const bbox = polygonBounds(frag.points);
    const mouth = [...touched].sort((a, b) => exPolygonArea(pieces[b]) - exPolygonArea(pieces[a]) || a - b)[0];
    result.pockets.push({
      x: Math.round(anchor.x),
      y: Math.round(anchor.y),
      tip: { x: Math.round(tip.x), y: Math.round(tip.y) },
      area: Math.round(area),
      length: round1(length),
      meanNavWidth: round1(area / length),
      bbox: { minX: Math.round(bbox.minX), minY: Math.round(bbox.minY), maxX: Math.round(bbox.maxX), maxY: Math.round(bbox.maxY) },
      mouthArea: Math.round(exPolygonArea(pieces[mouth])),
    });
  }
  result.pockets.sort((p, q) => p.y - q.y || p.x - q.x);
  return result;
}

/**
 * @typedef {object} Passage
 * @property {number} x marker position
 * @property {number} y
 * @property {number} area area of the neck fragment (square units)
 * @property {{ minX: number, minY: number, maxX: number, maxY: number }} bbox
 * @property {[number, number]} navWidth bracket of the navmesh corridor width
 * @property {[number, number]} authoredWidth the same plus 2 * padding: what the author drew
 * @property {Array<{ area: number, names: string[] }>} sides the pieces it connects (largest first)
 */

/**
 * Necks of the walkable area narrower than `minCorridor` (authored units).
 * @param {import('./context.js').MapContext} ctx
 * @param {{ minCorridor?: number }} [opts]
 * @returns {{ minNav: number, radius: number, passages: Passage[] }}
 */
export function findNarrowPassages(ctx, { minCorridor = DEFAULT_MIN_CORRIDOR } = {}) {
  const pad = ctx.padding;
  const minNav = minCorridor - 2 * pad;
  const radius = minNav / 2 - 0.5;
  const result = { minNav, radius, passages: [] };
  const opening = openingResidue(ctx, minCorridor);
  if (!opening || opening.pieces.length < 2) return result;
  const { pieces, interior, pieceComp, fragments } = opening;
  const reach = ctx.reach;

  const accepted = [];
  for (const { frag, touched } of fragments) {
    // group the touched pieces by connected component: a neck joins >= 2 pieces of one component
    const byComp = new Map();
    for (const i of touched) {
      if (pieceComp[i] < 0) continue;
      (byComp.get(pieceComp[i]) ?? byComp.set(pieceComp[i], []).get(pieceComp[i])).push(i);
    }
    let group = null;
    for (const [, list] of [...byComp.entries()].sort((a, b) => a[0] - b[0])) if (list.length >= 2 && (!group || list.length > group.length)) group = list;
    if (!group) continue;
    group.sort((a, b) => exPolygonArea(pieces[b]) - exPolygonArea(pieces[a]) || a - b);
    const anchor = interiorPoint([frag]);
    const key = `${group.join('-')}`;
    if (accepted.some((a) => a.key === key && Math.hypot(a.x - anchor.x, a.y - anchor.y) < 150)) continue;
    accepted.push({ key, x: anchor.x, y: anchor.y, frag, group });
  }

  // bracket each neck's width by the largest ladder radius at which its two biggest sides stay connected
  const ladder = LADDER.filter((r) => r < radius);
  for (const a of accepted) {
    const [pi, pj] = a.group;
    let connected = reach.eps;
    for (const r of ladder) {
      const er = ctx.eroded(r);
      const ci = pointInEx(er, interior[pi]);
      const cj = pointInEx(er, interior[pj]);
      if (ci >= 0 && ci === cj) connected = r;
      else break;
    }
    const next = ladder.find((r) => r > connected) ?? radius;
    const navLo = round1(2 * connected), navHi = round1(2 * Math.min(next, radius));
    const bbox = polygonBounds(a.frag.points);
    result.passages.push({
      x: Math.round(a.x),
      y: Math.round(a.y),
      area: Math.round(exPolygonArea(a.frag)),
      bbox: { minX: Math.round(bbox.minX), minY: Math.round(bbox.minY), maxX: Math.round(bbox.maxX), maxY: Math.round(bbox.maxY) },
      navWidth: [navLo, navHi],
      authoredWidth: [round1(navLo + 2 * pad), round1(navHi + 2 * pad)],
      sides: a.group.slice(0, 4).map((i) => ({ area: Math.round(exPolygonArea(pieces[i])), names: namesInside(ctx, pieces[i], a) })),
    });
  }
  result.passages.sort((p, q) => p.y - q.y || p.x - q.x);
  return result;
}

/**
 * @typedef {object} SealedGap
 * @property {number} x
 * @property {number} y
 * @property {number} area
 * @property {{ minX: number, minY: number, maxX: number, maxY: number }} bbox
 * @property {number} gap smallest distance between the two obstacles around it (authored units, 0.1 resolution)
 * @property {string[]} obstacles names/ids of the source shapes involved (best effort, <= 4)
 */

/**
 * Gaps between two distinct merged blocker polygons narrower than twice the padding (sealed in the navmesh). The blockers are what stops WALKING (the movement
 * geometry: obstacles that are not `passable`, decor that is not passable): a sealed gap is a navmesh phenomenon, so a shoot-through fence counts and a
 * walk-through bush does not.
 * Reads exactly three things of its argument, so a MapContext and a plain { movementUnion, padding, blockers } (the ops gap guard, which judges a small
 * neighbourhood) are equally welcome.
 * @param {Pick<import('./context.js').MapContext, 'movementUnion'|'padding'|'blockers'>} ctx
 * @returns {SealedGap[]}
 */
export function findSealedGaps(ctx) {
  const U = ctx.movementUnion;
  const pad = ctx.padding;
  if (U.length < 2 || !(pad > 0)) return [];
  const closed = closeRegions(U, pad);
  const frags = booleanRegions('difference', closed, U).filter((f) => exPolygonArea(f) > 4);
  if (frags.length === 0) return [];
  const domain = new Domain(U);
  const out = [];
  for (const frag of frags) {
    const owners = new Set();
    for (const ring of ringsOf([frag])) for (const v of ring) for (const o of domain.ownersNear(v, 0.15)) owners.add(o);
    if (owners.size < 2) continue;
    // smallest distance between vertices of the fragment lying on different owners
    let gap = Infinity;
    const verts = ringsOf([frag]).flat().map((v) => ({ v, owners: domain.ownersNear(v, 0.15) })).filter((e) => e.owners.length > 0);
    for (let i = 0; i < verts.length; i++) {
      for (let j = i + 1; j < verts.length; j++) {
        if (verts[i].owners.every((o) => verts[j].owners.includes(o))) continue;
        if (!verts[i].owners.some((o) => !verts[j].owners.includes(o))) continue;
        gap = Math.min(gap, Math.hypot(verts[i].v.x - verts[j].v.x, verts[i].v.y - verts[j].v.y));
      }
    }
    const anchor = interiorPoint([frag]);
    const bbox = polygonBounds(frag.points);
    out.push({
      x: Math.round(anchor.x),
      y: Math.round(anchor.y),
      area: Math.round(exPolygonArea(frag)),
      bbox: { minX: Math.round(bbox.minX), minY: Math.round(bbox.minY), maxX: Math.round(bbox.maxX), maxY: Math.round(bbox.maxY) },
      gap: Number.isFinite(gap) ? round1(gap) : 0,
      obstacles: sourceNames(ctx, [...owners].map((o) => U[o]), { x: anchor.x, y: anchor.y, bbox }),
    });
  }
  out.sort((p, q) => p.y - q.y || p.x - q.x);
  return out;
}

/** Distance from `p` to the outline of a polygon. */
function distanceToOutline(p, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) best = Math.min(best, closestPointOnSegment(p, ring[i], ring[(i + 1) % ring.length]).distance);
  return best;
}

/**
 * Names (else ids) of the raw obstacle shapes that form the walls of ONE gap: the shapes whose outline touches the merged polygons around it AND lies close to the gap
 * (the merged polygons can be chains of obstacles stretching over the whole map; naming the first four of the chain, as this once did, named shapes thousands of units away).
 * One shape per side first (the nearest to the gap of each merged polygon), then the next nearest, at most four. A name that more than one obstacle of
 * that kind carries (two rects called "Woodpile") also gets the index, the id and the centre, or the message could not say which one.
 * @param {{ x: number, y: number, bbox: { minX: number, minY: number, maxX: number, maxY: number } }} gap the anchor and the box of the gap fragment
 */
function sourceNames(ctx, merged, gap) {
  const names = new Set();
  const dom = new Domain(merged);
  const owners = new Map(); // kind + name -> ids of the shapes that carry it
  for (const ob of ctx.blockers) {
    if (ob.name === '') continue;
    const key = `${ob.kind}#${ob.name}`;
    if (!owners.has(key)) owners.set(key, new Set());
    owners.get(key).add(ob.id);
  }
  const local = Math.max(gap.bbox.maxX - gap.bbox.minX, gap.bbox.maxY - gap.bbox.minY) / 2 + ctx.padding + 5;
  const hits = [];
  for (const ob of ctx.blockers) {
    const b = polygonBounds(ob.polygon);
    if (b.maxX < gap.bbox.minX - 2 || b.minX > gap.bbox.maxX + 2 || b.maxY < gap.bbox.minY - 2 || b.minY > gap.bbox.maxY + 2) continue;
    const touched = new Set();
    for (const p of ob.polygon) for (const o of dom.ownersNear(p, 0.5)) touched.add(o);
    if (touched.size === 0) continue;
    const d = distanceToOutline(gap, ob.polygon);
    if (d <= local) hits.push({ ob, touched, d });
  }
  hits.sort((p, q) => p.d - q.d);
  const picked = [];
  for (let o = 0; o < merged.length; o++) {
    const nearest = hits.find((h) => h.touched.has(o) && !picked.includes(h));
    if (nearest) picked.push(nearest);
  }
  for (const h of hits) if (picked.length < 4 && !picked.includes(h)) picked.push(h);
  for (const { ob } of picked.slice(0, 4)) {
    if (ob.name === '') names.add(`${ob.kind} ${ob.id}`);
    else if (owners.get(`${ob.kind}#${ob.name}`).size > 1) {
      const b = polygonBounds(ob.polygon);
      names.add(`${ob.kind} "${ob.name}" (#${ob.orderIndex}, id ${String(ob.id).slice(0, 8)}, at ${Math.round((b.minX + b.maxX) / 2)},${Math.round((b.minY + b.maxY) / 2)})`);
    } else names.add(`${ob.kind} "${ob.name}"`);
  }
  return [...names].sort();
}
