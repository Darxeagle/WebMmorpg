// river.add: a river as GROUND PAINT only (banks, water, a darker core, fords and bridge decks). No obstacle: lay a barrier over `@<as>.water` with
// barrier.add and pass `crossings: "@<as>"` so the fords and bridges stay open. See lib/ops/README.water.md.
//
//   centre line   control points -> smooth curve -> optional meander -> run-off (an end that is near the territory edge is extended past it, so no
//                 rounded end shows inside the map) -> trimmed to the territory plus a margin. t and dist of a crossing count along the part inside the territory.
//   paint         bank strip (water width + 2 x bank), water strip, darker core strip; all clipped to the territory, hole-free, at most PIECE_VERTICES (240) vertices a piece
//   crossings     a ford (lighter paint) or a bridge (deck paint) is a rectangle ACROSS the river at a position on the centre line (t / dist / near / road):
//                 `width` long in the flow direction, wide enough to cover water + banks. The paint is also the opening a barrier keeps free.
//
// The feature is a tree: <as>~banks, <as>~water, <as>~crossings~<label> (a crossing's marker point and its paint together).

import { smoothPath, dedupePath } from '../../geom/poly.js';
import { strokePath, simplifyRegions, booleanRegions } from '../../geom/clip.js';
import { cumulative, pointAt, nearestOnPath, resample } from '../../geom/path.js';
import { meander, bendAt, tightestBend, trimPathToRegion, trimPathRuns, intersectPaths } from '../../geom/curve.js';
import { rayHits } from '../../geom/segment.js';
import { readSmooth } from '../points.js';
import { OPS_CODES } from '../codes.js';
import { WATER_CODES } from '../codes.water.js';
import { optional, checkOptional, exactlyOne } from '../params.js';
import {
  paint, crossingRegion, deeper, planCrossingNames, warnNarrowCrossing, emitCrossing, warnCloseCrossings, DERIVED_TOLERANCE,
  DEFAULT_BANK_COLOR, DEFAULT_RIVER_COLOR,
} from './waterShared.js';

export const BANK_DEFAULTS = Object.freeze({ width: 45, color: DEFAULT_BANK_COLOR });
export const DEEP_DEFAULTS = Object.freeze({ share: 0.5, darken: 0.2 });
/** An end of the river within this distance of the territory edge is run off the map. */
const SNAP = 400;
/** ... and extended this far beyond the edge (so the round end of the stroke is outside the territory). */
const OVERSHOOT = 120;
/** How far beyond the territory the centre line is kept (it must cover the round ends and the half width of the widest strip). */
const TRIM_EXTRA = 60;
/** A crossing on a stretch that turns by more than this many degrees (over its own length) is reported. */
const BEND_LIMIT = 40;

/** Static cross-field checks of river.add: the optional objects and exactly one position per crossing. */
export function checkRiver(p, path, errors) {
  checkOptional(p.bank, `${path}.bank`, errors, { width: { min: 4, max: 400 }, color: { color: true } });
  checkOptional(p.water?.deep, `${path}.water.deep`, errors, { share: { min: 0.15, max: 0.9 }, darken: { min: 0, max: 0.6 }, color: { color: true } });
  (p.crossings ?? []).forEach((c, i) => {
    exactlyOne(c, ['t', 'dist', 'near', 'road'], `${path}.crossings[${i}]`, errors, { what: 'position' });
    if (c.nth !== undefined && c.road === undefined) errors.push({ path: `${path}.crossings[${i}].nth`, message: 'nth belongs to the road position' });
  });
}

/** Distance from `o` along the unit direction (dx, dy) to the first territory edge, or null. */
function distanceToEdge(polygons, o, dx, dy) {
  let best = null;
  for (const ring of polygons) for (const h of rayHits(ring, true, o, dx, dy, 1e-6)) if (best === null || h.t < best) best = h.t;
  return best;
}

/**
 * Extends both ends of the line past the territory edge when the edge is near. Returns what happened at each end.
 * @returns {{ start: 'run-off'|'inside'|'outside', end: 'run-off'|'inside'|'outside', insideAt: { x: number, y: number, edge: number }[] }}
 */
function runOff(ctx, line) {
  const result = { start: 'outside', end: 'outside', insideAt: [] };
  for (const which of ['start', 'end']) {
    const tip = which === 'start' ? line[0] : line[line.length - 1];
    if (!ctx.territory.contains(tip)) continue;
    const info = cumulative(line, false);
    const back = pointAt(line, false, which === 'start' ? Math.min(60, info.total) : Math.max(0, info.total - 60), info);
    let dx = tip.x - back.x;
    let dy = tip.y - back.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    dx /= len;
    dy /= len;
    const t = distanceToEdge(ctx.territory.polygons, tip, dx, dy);
    if (t !== null && t <= SNAP) {
      const ext = { x: tip.x + dx * (t + OVERSHOOT), y: tip.y + dy * (t + OVERSHOOT) };
      if (which === 'start') line.unshift(ext);
      else line.push(ext);
      result[which] = 'run-off';
    } else {
      result[which] = 'inside';
      result.insideAt.push({ x: Math.round(tip.x), y: Math.round(tip.y), edge: Math.round(ctx.territory.distanceToBoundary(tip)) });
    }
  }
  return result;
}

/** The arc length along the whole line of the point `inside` units into the part of the river that lies inside the territory (stretch after stretch). */
function insideToLine(stretches, inside) {
  let walked = 0;
  for (const run of stretches) {
    if (inside <= walked + run.length) return run.s0 + Math.max(0, inside - walked);
    walked += run.length;
  }
  const last = stretches[stretches.length - 1];
  return last.s0 + last.length;
}

/**
 * The arc length along `line` where a crossing sits. t and dist count along the part of the river INSIDE the territory (from where it enters it): a
 * river whose path starts far outside the map still has its t = 0.5 in the middle of what the player sees.
 */
function positionOf(ctx, c, rel, line, info, stretches, insideTotal) {
  if (c.t !== undefined) return insideToLine(stretches, c.t * insideTotal);
  if (c.dist !== undefined) return insideToLine(stretches, Math.min(c.dist, insideTotal));
  if (c.near !== undefined) return nearestOnPath(line, false, ctx.point(c.near, `${rel}.near`), info).s;
  const roads = ctx.select(c.road, `${rel}.road`, { allowEmpty: false }).filter((s) => s.raw.road && Array.isArray(s.raw.road.path));
  if (roads.length === 0) ctx.fail(WATER_CODES.E_CROSSING, `${rel}.road: the reference names no road (a road shape stores its centre line)`);
  const hits = roads.flatMap((r) => intersectPaths(r.raw.road.path, line)).sort((a, b) => a.sb - b.sb);
  const nth = c.nth ?? 1;
  if (hits.length < nth) ctx.fail(WATER_CODES.E_CROSSING, `${rel}.road: the road crosses the river ${hits.length} time(s), crossing number ${nth} does not exist`);
  return hits[nth - 1].sb;
}

/**
 * @param {import('../context.js').OpContext} ctx
 * @param {object} p the validated params of river.add
 * @returns {{ summary: string, details: object }}
 */
export function buildRiver(ctx, p) {
  const name = p.name ?? 'River';
  const width = p.width;
  const bank = optional(p.bank, BANK_DEFAULTS);
  const deep = optional(p.water?.deep, DEEP_DEFAULTS);
  const waterColor = p.water?.color ?? DEFAULT_RIVER_COLOR;
  const extra = p.extra;

  // ---- the centre line ---------------------------------------------------------------------------------------------
  let line = dedupePath(ctx.path(p.path, 'path'));
  if (line.length < 2) ctx.fail(OPS_CODES.E_PARAM, 'path: the river needs at least 2 distinct points');
  const smooth = readSmooth(p.smooth ?? true);
  if (smooth) line = smoothPath(line, smooth);
  if (p.meander) {
    const total = cumulative(line, false).total;
    const rng = ctx.pinnedRng('meander', p.meanderSeed, 'meander');
    line = meander(line, { amplitude: p.meander.amplitude ?? 40, wavelength: p.meander.wavelength ?? 600, rng, step: 25, fade: Math.min(200, total / 4) });
  }
  const ends = ctx.territory && p.edge !== 'none' ? runOff(ctx, line) : null;
  const tight = tightestBend(resample(line, false, 25));
  if (tight.radius < width / 2) {
    ctx.warn(WATER_CODES.W_RIVER_BEND, `the river bends with a radius of ${Math.round(tight.radius)} near ${Math.round(tight.x)},${Math.round(tight.y)}, tighter than half its width (${width / 2})`, { rank: width / 2 - tight.radius });
  }
  if (ends && ends.insideAt.length > 0) {
    const where = ends.insideAt.map((e) => `${e.x},${e.y} (${e.edge} from the edge)`).join(' and ');
    ctx.warn(WATER_CODES.I_RIVER_END, `the river ends inside the territory at ${where}: a rounded end`, { level: 'info' });
  }
  const info = cumulative(line, false);
  const bankWidth = bank ? bank.width : 0;
  const runs = ctx.territory ? trimPathToRegion(line, ctx.territory.region, width / 2 + bankWidth + TRIM_EXTRA) : [line];
  const stretches = ctx.territory ? trimPathRuns(line, ctx.territory.region, 0) : [{ points: line, s0: 0, length: info.total }];
  const insideTotal = stretches.reduce((n, r) => n + r.length, 0);
  if (runs.length > 1) ctx.warn(WATER_CODES.I_RIVER_RUNS, `the river leaves the territory ${runs.length - 1} time(s) and comes back: ${runs.length} stretches are drawn`, { level: 'info' });

  const strip = (w) => simplifyRegions(runs.flatMap((run) => strokePath(run, w, { cap: 'round', join: 'round', arcTolerance: 0.5 })), DERIVED_TOLERANCE);
  const unite = (regions) => (runs.length > 1 ? booleanRegions('union', regions) : regions);

  if (runs.length > 0) {
    if (bank) {
      ctx.part('banks', () => {
        paint(ctx, unite(strip(width + 2 * bank.width)), { name: `${name} Bank`, color: bank.color, role: 'bank', extra, rel: 'bank' });
      });
    }
    ctx.part('water', () => {
      paint(ctx, unite(strip(width)), { name: `${name} Water`, color: waterColor, role: 'water', extra, rel: 'width' });
      if (deep) {
        paint(ctx, unite(strip(width * deep.share)), { name: `${name} Deep`, color: deep.color ?? deeper(waterColor, deep.darken), role: 'deep', extra, rel: 'water.deep' });
      }
    });
  }

  // ---- crossings ------------------------------------------------------------------------------------------------------
  const crossings = runs.length > 0 && stretches.length > 0 ? (p.crossings ?? []) : [];
  const placed = [];
  if (crossings.length > 0) {
    const plan = planCrossingNames(crossings, name);
    ctx.part('crossings', () => {
      crossings.forEach((c, i) => {
        ctx.part(plan[i].label, () => {
          const rel = `crossings[${i}]`;
          const s = positionOf(ctx, c, rel, line, info, stretches, insideTotal);
          const at = pointAt(line, false, s, info);
          const length = c.width ?? 90;
          warnNarrowCrossing(ctx, rel, length);
          const across = width + 2 * bankWidth + 30;
          const turn = bendAt(line, false, s, across / 2, info);
          if (turn > BEND_LIMIT) {
            ctx.warn(WATER_CODES.W_CROSSING_BEND, `${rel}: the river turns ${Math.round(turn)} degrees around ${Math.round(at.x)},${Math.round(at.y)}; the straight opening will not follow the water`, { rank: turn });
          }
          const region = crossingRegion(at.x, at.y, at.tx, at.ty, length + 1, across); // +1: rounding to whole numbers can never leave the opening under the request
          const mid = { x: Math.round(at.x), y: Math.round(at.y) };
          if (!emitCrossing(ctx, c, { rel, paintRel: `${rel}.width`, name: plan[i].name, region, mid, waterColor, extra, at })) return;
          placed.push({ name: plan[i].name, kind: c.kind, x: mid.x, y: mid.y, s: Math.round(s), width: length, turn: Math.round(turn), marker: c.marker !== false, region });
        });
      });
    });
    warnCloseCrossings(ctx, placed);
  }

  const sampled = resample(line, false, Math.max(150, info.total / 60));
  const parts = [`${Math.round(info.total)} long`, `${width} wide`, bank ? 'banks' : null, deep ? 'deep core' : null, placed.length > 0 ? `${placed.length} crossing(s)` : null].filter(Boolean);
  return {
    summary: `river: ${parts.join(', ')}; ground paint only (barrier.add makes it block)`,
    details: {
      length: Math.round(info.total),
      insideLength: Math.round(insideTotal),
      stretches: runs.length,
      ends: ends ? { start: ends.start, end: ends.end } : null,
      centreLine: sampled.map((q) => [Math.round(q.x), Math.round(q.y)]),
      crossings: placed.map(({ region, ...rest }) => rest),
    },
  };
}
