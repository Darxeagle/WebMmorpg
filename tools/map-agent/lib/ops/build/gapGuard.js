// The gap guard: after every op that makes or moves obstacles it looks, LOCALLY, at the gaps the new obstacles leave to the ones around them.
//
// Why: a gap between two obstacles narrower than twice the navmesh padding looks open in a drawing and is a wall for the navmesh
// (validate calls it obst.sealed_gap, but that check only runs on an explicit validate, never in the cheap tail after apply), and a gap under the
// minimum corridor (75) is a squeeze (reach.narrow_passage). The pilot map found six sealed gaps only by validating by hand. The guard is the
// same detector (validation's findSealedGaps) on a small neighbourhood, fed with the union of the nearby existing obstacles and the new ones:
// 1 to 10 ms against 600 obstacles. Only gaps that the op CREATED are reported (the same detector on the neighbourhood without the new obstacles
// tells what was there before), so a clumsy old map never blames the op that happens to be near it.
//
//   OPS-131 warn  a gap of at most twice the padding (sealed in the navmesh), with the position and the neighbours
//   OPS-132 info  a gap under 75 (passable, narrow)
//
// A gap is judged TWICE: when the op runs (cheap, local) and again on the FINAL model of the batch (ctx.warnLater): a finding is only reported when it is still
// there after the last op. Without the second look a template that the batch deletes two ops later (README example 3: rect.add, shape.array, shape.delete) made
// the guard warn about a gap between a copy and the template that never exists in the result. Only findings pay for the second look.
//
// Solid decor (a prop that stops walking: its effective `passable` is false) counts like any obstacle, with the same footprint polygon the compile makes a hole of
// (iterBlockers, the one list of what stops walking): a wall built next to a haystack, or a haystack put into a narrow gap, is judged like two walls. A walk-through
// prop (a bush) leaves no gap. Decor needs the registry; when it cannot be read the guard judges the obstacles alone, as before.
//
// The guard never fails an op: it is advice, and the agent decides. It stays quiet for a bulk op (more than MAX_ADDED shapes at once: validate does the
// full check) and costs a bounding-box scan of the obstacle arrays otherwise, so it can run after every single op.

import { registerOpGuard } from '../opGuards.js';
import { booleanRegions } from '../../geom/clip.js';
import { boundsOfAll, toRegion, closestPointOnSegment, DEG } from '../../geom/poly.js';
import { findSealedGaps } from '../../validation/passages.js';
import { polygonBounds } from '../../bridge/editorBridge.js';
import { segmentGapSq } from '../../geom/segment.js';
import { iterObstacles, iterBlockers } from '../../doc/shapes.js';
import { MIN_CORRIDOR } from '../../kernel/limits.js';
import { touchedEntries } from '../util.js';
import { STRUCTURE_CODES as C } from '../codes.structures.js';

/** More new obstacle SHAPES than this in one op and the guard stays quiet (a bulk op; validate does the full check). */
const MAX_ADDED = 150;
/** A gap needs to be reported by both passes at about the same place to count as "already there". */
const SAME_SPOT = 25;

const OBSTACLE_KINDS = new Set(['rect', 'polygon', 'grid', 'decor']);

const meets = (a, b) => !(a.maxX < b.minX || a.minX > b.maxX || a.maxY < b.minY || a.minY > b.maxY);

/**
 * The blocking obstacle polygons of one shape of the model (none for a passable one), as validation's blocker entries (iterObstacles: what findSealedGaps names the
 * neighbours with), with the position of the shape in its array as orderIndex (the message uses it to tell apart equally named obstacles). A decor object gives its
 * footprint when it stops walking (its own flag, else its type's: iterBlockers), and nothing when `decorTypes` is not known.
 */
function polygonsOf(kind, shape, orderIndex, decorTypes) {
  if (kind === 'decor') return [...iterBlockers({ decor: [shape] }, decorTypes)].map((ob) => ({ ...ob, orderIndex }));
  if (shape.passable === true) return []; // a walk-through obstacle seals nothing (a sealed gap is a navmesh matter: the movement geometry)
  const one = { obstacleRects: kind === 'rect' ? [shape] : [], obstaclePolygons: kind === 'polygon' ? [shape] : [], grids: kind === 'grid' ? [shape] : [] };
  return [...iterObstacles(one)].map((ob) => ({ ...ob, orderIndex }));
}

/** Cheap bounds of a shape (the footprint of a grid, not its wall cells) for the prefilter. */
function boundsOfShape(kind, shape) {
  if (kind === 'polygon') return polygonBounds(shape.points);
  // a rect, or the footprint of a grid (they share centre / size / rotation): the exact box from the half extents, without building the polygon
  const rad = (shape.rotationDeg ?? 0) * DEG;
  const c = Math.abs(Math.cos(rad));
  const sn = Math.abs(Math.sin(rad));
  const hx = (shape.width / 2) * c + (shape.height / 2) * sn;
  const hy = (shape.width / 2) * sn + (shape.height / 2) * c;
  return { minX: shape.centerX - hx, minY: shape.centerY - hy, maxX: shape.centerX + hx, maxY: shape.centerY + hy };
}

/**
 * The real width of a gap the detector found: the smallest distance between the outlines of two DIFFERENT merged obstacles near it. (The detector's own figure
 * is the distance between vertices of the closed fragment, which for a long strip is its rounded end, not its width.)
 */
function exactGap(union, g) {
  const reach = 2 * ((MIN_CORRIDOR - 1) / 2) + 20;
  const edges = [];
  union.forEach((ex, owner) => {
    for (const ring of [ex.points, ...(ex.holes ?? [])]) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (closestPointOnSegment(g, a, b).distance < reach) edges.push({ owner, a, b });
      }
    }
  });
  let best = Infinity;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      if (edges[i].owner === edges[j].owner) continue;
      best = Math.min(best, segmentGapSq(edges[i].a, edges[i].b, edges[j].a, edges[j].b));
    }
  }
  return Number.isFinite(best) ? Math.round(Math.sqrt(best) * 10) / 10 : g.gap;
}

/**
 * The gaps that appeared with the shapes `ids`: [{ x, y, gap, obstacles }].
 * @param {{ visibleModel: () => import('../../bridge/editorBridge.js').MapModel, decorTypesIfKnown?: () => Map<string, object>|undefined }} ctx an OpContext, or the final model of the
 *   batch wrapped as `{ visibleModel: () => model, decorTypesIfKnown: () => types }`
 * @param {Set<string>} ids ids of the new or moved obstacle shapes (decor included)
 * @returns {{ x: number, y: number, gap: number, obstacles: string[] }[]}
 */
export function newGaps(ctx, ids) {
  const model = ctx.visibleModel();
  const decorTypes = ctx.decorTypesIfKnown?.();
  const sources = [['rect', model.obstacleRects ?? []], ['polygon', model.obstaclePolygons ?? []], ['grid', model.grids ?? []], ...(decorTypes ? [['decor', model.decor ?? []]] : [])];
  const added = [];
  for (const [kind, list] of sources) list.forEach((s, i) => ids.has(s.id) && added.push(...polygonsOf(kind, s, i, decorTypes)));
  if (added.length === 0) return [];
  const pad = (MIN_CORRIDOR - 1) / 2; // gaps under 74 show up
  const box0 = boundsOfAll(added.map((o) => o.polygon));
  const m = 2 * pad + 10; // a gap of at most 2 * pad lies within that distance of the new obstacle; farther neighbours cannot change it
  const box = { minX: box0.minX - m, minY: box0.minY - m, maxX: box0.maxX + m, maxY: box0.maxY + m };
  const nearby = [];
  for (const [kind, list] of sources) {
    list.forEach((s, i) => {
      if (ids.has(s.id)) return;
      if (kind === 'decor') {
        // (a footprint is a dozen corners: cheaper to build than to bound without it)
        nearby.push(...polygonsOf(kind, s, i, decorTypes).filter((ob) => meets(polygonBounds(ob.polygon), box)));
        return;
      }
      if (!meets(boundsOfShape(kind, s), box)) return;
      nearby.push(...polygonsOf(kind, s, i));
    });
  }
  if (nearby.length === 0) return [];
  const run = (list) => {
    const union = booleanRegions('union', list.map((o) => toRegion(o.polygon)));
    // the detector reads exactly three things of a MapContext (see its JSDoc): the neighbourhood supplies them
    return findSealedGaps({ movementUnion: union, padding: pad, blockers: list }).map((g) => ({ ...g, gap: exactGap(union, g) }));
  };
  const withNew = run([...nearby, ...added]);
  if (withNew.length === 0) return [];
  const before = run(nearby);
  const range = { minX: box0.minX - pad, minY: box0.minY - pad, maxX: box0.maxX + pad, maxY: box0.maxY + pad };
  return withNew.filter((g) => {
    if (g.x < range.minX || g.x > range.maxX || g.y < range.minY || g.y > range.maxY) return false;
    return !before.some((h) => Math.hypot(h.x - g.x, h.y - g.y) < SAME_SPOT && Math.abs(h.gap - g.gap) < 4);
  });
}

/**
 * The guard function (registered below; exported for tests). An op def may declare `gapSafe` (true, or a function `(params, ctx) => boolean`): the op
 * keeps its own obstacles clear of every other obstacle by construction (scatter does, with its default gap), so there is nothing for the guard to find
 * and the 1.8 ms per new shape are not spent.
 * @param {import('../context.js').OpContext} ctx
 * @param {{ diff: import('../../doc/diff.js').ModelDiff, def?: { gapSafe?: boolean|((params: any, ctx: any) => boolean) }, op?: { params?: any } }} info
 */
export function guardGaps(ctx, { diff, def, op }) {
  const safe = def?.gapSafe;
  if (typeof safe === 'function' ? safe(op?.params ?? {}, ctx) : safe === true) return;
  const ids = new Set(touchedEntries(diff).filter((e) => OBSTACLE_KINDS.has(e.kind)).map((e) => e.id));
  if (ids.size === 0 || ids.size > MAX_ADDED) return;
  const gaps = newGaps(ctx, ids);
  if (gaps.length === 0) return;
  // the second look: the same detector on the final model, for the same shapes (computed once per op, only when there is a finding)
  const decorTypes = ctx.decorTypesIfKnown?.();
  let final = null;
  const stillThere = (g) => (model) => {
    final ??= newGaps({ visibleModel: () => model, decorTypesIfKnown: () => decorTypes }, ids);
    return final.some((h) => Math.hypot(h.x - g.x, h.y - g.y) < SAME_SPOT && Math.abs(h.gap - g.gap) < 4);
  };
  for (const g of gaps) {
    const who = g.obstacles.length > 0 ? ` between ${g.obstacles.join(' and ')}` : '';
    if (g.gap <= 2 * ctx.padding) {
      ctx.warnLater(C.W_SEALED_GAP, `a gap of about ${g.gap} units near ${g.x},${g.y}${who} looks open but is sealed in the navmesh (each obstacle keeps ${ctx.padding} units clear, so under ${2 * ctx.padding} is a wall)`, {
        where: { x: g.x, y: g.y },
        rank: 1000 - g.gap,
      }, stillThere(g));
    } else {
      ctx.warnLater(C.I_NARROW_GAP, `a gap of about ${g.gap} units near ${g.x},${g.y}${who} is narrower than the minimum corridor ${MIN_CORRIDOR}`, { level: 'info', where: { x: g.x, y: g.y }, rank: 1000 - g.gap }, stillThere(g));
    }
  }
}

registerOpGuard('structures-gaps', guardGaps);
