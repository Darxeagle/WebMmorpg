// reach.*: can things be stood on, and reached from Spawn. Verdicts come from Clipper erosion (reach.js), never from
// a raster and never from "same ExPolygon". All points must be on walkable, Spawn-reachable ground except the
// decorative kinds (default: Tower).

import { makeFinding, q, round, num } from '../report.js';
import { classifyUnwalkable } from '../reach.js';
import { findNarrowPassages, findThinPockets } from '../passages.js';
import { zoneInfo, zoneFloor } from '../stats.js';
import { subjectOf, isDecorative } from './util.js';
import { interiorPoint, pointInEx } from '../../geom/region.js';
import { polygonBounds } from '../../bridge/editorBridge.js';

const ISOLATED_ERROR = 0.5;
const ISOLATED_WARN = 0.9;
const PARTLY_SEALED = 0.95;
const MIN_ISLAND = 400;

const CAUSE_TEXT = {
  outside_territory: 'it is outside the territory',
  in_obstacle: 'it stands inside an obstacle',
  in_padding: 'it stands in the padding that the navmesh keeps around obstacles',
  territory_margin: 'it stands in the padding along the territory edge',
};

/** Names of zones/points inside an eroded component (for "what is in this pocket"). */
function contents(ctx, k, limit = 5) {
  return ctx.memo(`reach:contents:${k}`, () => contentsOf(ctx, k, limit));
}

function contentsOf(ctx, k, limit) {
  const comp = ctx.reach.comps[k];
  const exs = [comp.ex];
  const names = [];
  for (const z of ctx.model.zones) {
    if (z.name && z.points.length >= 3) {
      const cx = z.points.reduce((s, p) => s + p.x, 0) / z.points.length, cy = z.points.reduce((s, p) => s + p.y, 0) / z.points.length;
      if (pointInEx(exs, { x: cx, y: cy }, 1) >= 0) names.push(`zone "${z.name}"`);
    }
  }
  for (const p of ctx.model.points) if (p.name && pointInEx(exs, p, 1) >= 0) names.push(`point "${p.name}"`);
  names.sort();
  return { total: names.length, names: names.slice(0, limit) };
}

export const checks = [
  {
    id: 'reach.spawn_unwalkable',
    run(ctx) {
      const s = ctx.spawn;
      if (!s || !ctx.built.ok || ctx.walkable.length === 0) return [];
      if (ctx.reach.walkableAt(s)) return [];
      const c = classifyUnwalkable(ctx, s);
      return [
        makeFinding('reach.spawn_unwalkable', `the Spawn point at ${s.x},${s.y} is not on walkable ground: ${CAUSE_TEXT[c.cause]}${c.nearestWalkable ? ` (nearest walkable ground ${c.nearestWalkable.distance} units away at ${c.nearestWalkable.x},${c.nearestWalkable.y})` : ''}`, {
          subject: subjectOf('point', s, ctx.model.points.indexOf(s)),
          location: { x: s.x, y: s.y },
          data: { cause: c.cause, distanceToWalkable: c.nearestWalkable?.distance ?? null },
          suggest: { text: 'move Spawn onto open ground', ...(c.nearestWalkable ? { nearestWalkable: c.nearestWalkable } : {}) },
        }),
      ];
    },
  },
  {
    id: 'reach.spawn_isolated',
    run(ctx) {
      const s = ctx.spawn;
      if (!s || !ctx.built.ok || ctx.walkable.length === 0 || !ctx.reach.walkableAt(s)) return [];
      const r = ctx.reach;
      const k = r.spawnComp;
      const index = ctx.model.points.indexOf(s);
      if (k < 0) {
        return [makeFinding('reach.spawn_isolated', `Spawn at ${s.x},${s.y} stands in a sliver of walkable ground narrower than 1 unit: nothing can leave it`, { subject: subjectOf('point', s, index), location: { x: s.x, y: s.y }, data: { fraction: 0 } })];
      }
      const fraction = r.areaFraction(k);
      if (fraction >= ISOLATED_WARN) return [];
      const severity = fraction < ISOLATED_ERROR ? 'error' : 'warn';
      return [
        makeFinding('reach.spawn_isolated', `Spawn's region is only ${round(fraction * 100, 1)}% of the walkable area (${num(r.comps[k].area)} of ${num(r.totalArea)} u^2): most of the map is cut off from where players arrive`, {
          severity,
          subject: subjectOf('point', s, index),
          location: { x: s.x, y: s.y },
          data: { fraction: round(fraction, 4), spawnArea: Math.round(r.comps[k].area), walkableArea: Math.round(r.totalArea) },
          suggest: { text: 'open a corridor from Spawn to the main area, or move Spawn into the largest region' },
        }),
      ];
    },
  },
  {
    id: 'reach.point_unwalkable',
    run(ctx, opts) {
      const out = [];
      if (!ctx.built.ok || ctx.walkable.length === 0) return out;
      ctx.model.points.forEach((p, index) => {
        if (p === ctx.spawn || isDecorative(p, opts.decorativeKinds) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
        if (ctx.reach.walkableAt(p)) return;
        const c = classifyUnwalkable(ctx, p);
        if (c.cause === 'outside_territory') return; // terr.point_outside reports it
        out.push(
          makeFinding('reach.point_unwalkable', `point ${q(p.name)} (${p.kind || 'no kind'}) at ${p.x},${p.y} is not on walkable ground: ${CAUSE_TEXT[c.cause]}${c.nearestWalkable ? `; nearest walkable ground ${c.nearestWalkable.distance} units away at ${c.nearestWalkable.x},${c.nearestWalkable.y}` : ''}`, {
            subject: subjectOf('point', p, index),
            location: { x: p.x, y: p.y },
            data: { cause: c.cause, distanceToWalkable: c.nearestWalkable?.distance ?? null },
            suggest: { text: 'an NPC placed here stands inside the wall margin: move it onto open ground', ...(c.nearestWalkable ? { nearestWalkable: c.nearestWalkable } : {}) },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.point_unreachable',
    run(ctx, opts) {
      const out = [];
      const r = ctx.reach;
      if (!ctx.built.ok || r.spawnComp < 0) return out;
      ctx.model.points.forEach((p, index) => {
        if (p === ctx.spawn || isDecorative(p, opts.decorativeKinds) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return;
        if (!r.walkableAt(p)) return; // reach.point_unwalkable / terr.point_outside
        const k = r.compOf(p);
        if (k === r.spawnComp) return;
        const pocket = k >= 0 ? { area: Math.round(r.comps[k].area), ...contents(ctx, k) } : null;
        out.push(
          makeFinding('reach.point_unreachable', k >= 0 ? `point ${q(p.name)} (${p.kind || 'no kind'}) at ${p.x},${p.y} is walkable but cut off from Spawn (a pocket of ${num(pocket.area)} u^2 holding ${pocket.total} named object(s))` : `point ${q(p.name)} (${p.kind || 'no kind'}) at ${p.x},${p.y} stands in a sliver of ground narrower than 1 unit: nothing can reach it`, {
            subject: subjectOf('point', p, index),
            location: { x: p.x, y: p.y },
            data: { pocketArea: pocket?.area ?? 0, pocketContents: pocket?.names ?? [] },
            suggest: { text: `open a corridor at least ${opts.minCorridor} units wide between this pocket and the main area` },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.zone_no_walkable',
    run(ctx) {
      const out = [];
      if (!ctx.built.ok || ctx.walkable.length === 0) return out;
      ctx.model.zones.forEach((z, index) => {
        const info = zoneInfo(ctx, index);
        if (!info.valid || info.area <= 0) return;
        if (info.walkableArea >= zoneFloor(info.area)) return;
        out.push(
          makeFinding('reach.zone_no_walkable', `zone ${q(z.name)} has ${Math.round(info.walkableArea)} u^2 of walkable ground: everything spawned in it stands inside walls or outside the map`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { walkableArea: Math.round(info.walkableArea), area: Math.round(info.area) },
            suggest: { text: 'move the zone onto open ground or remove the obstacles that cover it' },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.zone_unreachable',
    run(ctx, opts) {
      const out = [];
      if (!ctx.built.ok || ctx.reach.spawnComp < 0) return out;
      ctx.model.zones.forEach((z, index) => {
        const info = zoneInfo(ctx, index);
        if (!info.valid || info.walkableArea < zoneFloor(info.area)) return;
        if (info.reachableArea >= zoneFloor(info.walkableArea)) return;
        out.push(
          makeFinding('reach.zone_unreachable', `zone ${q(z.name)} has ${num(info.walkableArea)} u^2 of walkable ground but none of it is reachable from Spawn (a sealed camp)`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { walkableArea: Math.round(info.walkableArea), reachableArea: Math.round(info.reachableArea) },
            suggest: { text: `open a corridor at least ${opts.minCorridor} units wide into the zone` },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.zone_partly_sealed',
    run(ctx) {
      const out = [];
      if (!ctx.built.ok || ctx.reach.spawnComp < 0) return out;
      ctx.model.zones.forEach((z, index) => {
        const info = zoneInfo(ctx, index);
        if (!info.valid || info.walkableArea < zoneFloor(info.area) || info.reachableArea < zoneFloor(info.walkableArea)) return;
        const fraction = info.reachableArea / info.walkableArea;
        if (fraction >= PARTLY_SEALED) return;
        out.push(
          makeFinding('reach.zone_partly_sealed', `zone ${q(z.name)}: only ${round(fraction * 100, 1)}% of its walkable ground is reachable from Spawn`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { reachableFraction: round(fraction, 4) },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.island',
    run(ctx) {
      const out = [];
      const r = ctx.reach;
      if (!ctx.built.ok || r.spawnComp < 0) return out;
      r.comps.forEach((c, k) => {
        if (k === r.spawnComp || c.area < MIN_ISLAND) return;
        const at = interiorPoint([c.ex]);
        const inside = contents(ctx, k);
        const b = polygonBounds(c.ex.points);
        out.push(
          makeFinding('reach.island', `a walkable island of ${num(c.area)} u^2 at ${Math.round(at.x)},${Math.round(at.y)} cannot be reached from Spawn${inside.total > 0 ? ` (holds ${inside.names.join(', ')})` : ' (empty)'}`, {
            subject: { kind: 'territory', index: k },
            location: { ...at, bbox: { minX: Math.round(b.minX), minY: Math.round(b.minY), maxX: Math.round(b.maxX), maxY: Math.round(b.maxY) } },
            data: { area: Math.round(c.area), contents: inside.names, empty: inside.total === 0 },
          }),
        );
      });
      return out;
    },
  },
  {
    id: 'reach.thin_pocket',
    run(ctx, opts) {
      if (!ctx.built.ok || ctx.walkable.length === 0) return [];
      return findThinPockets(ctx, { minCorridor: opts.minCorridor }).pockets.map((p) =>
        makeFinding('reach.thin_pocket', `a thin dead end near ${p.x},${p.y}: a strip of walkable ground ${p.length} units long and about ${round(p.meanNavWidth + 2 * ctx.padding)} units wide on average (authored; minimum corridor ${opts.minCorridor}) that ends at ${p.tip.x},${p.tip.y} and leads nowhere`, {
          location: { x: p.x, y: p.y, bbox: p.bbox },
          weight: p.length,
          data: { length: p.length, area: p.area, meanNavWidth: p.meanNavWidth, tip: p.tip, mouthArea: p.mouthArea, minCorridor: opts.minCorridor },
          suggest: { text: 'close it off with an obstacle (or move the wall that leaves it), or open it up to a proper corridor' },
        }),
      );
    },
  },
  {
    id: 'reach.narrow_passage',
    run(ctx, opts) {
      if (!ctx.built.ok || ctx.walkable.length === 0) return [];
      const { minNav, passages } = findNarrowPassages(ctx, { minCorridor: opts.minCorridor });
      return passages.map((p) => {
        const [lo, hi] = p.authoredWidth;
        const sides = p.sides.map((s) => (s.names.length > 0 ? `[${s.names.slice(0, 2).join(', ')}${s.names.length > 2 ? ', ...' : ''}]` : `[an area of ${num(s.area)} u^2]`));
        return makeFinding('reach.narrow_passage', `a passage near ${p.x},${p.y} is only about ${lo}-${hi} units wide (authored; minimum ${opts.minCorridor}) between ${sides.slice(0, 2).join(' and ')}`, {
          location: { x: p.x, y: p.y, bbox: p.bbox },
          weight: opts.minCorridor - lo, // the narrower, the worse
          data: { authoredWidth: p.authoredWidth, navmeshWidth: p.navWidth, minCorridor: opts.minCorridor, requiredNavmeshWidth: minNav, sides: p.sides },
          suggest: { text: `widen the gap to at least ${opts.minCorridor} units between the obstacles (the navmesh keeps ${ctx.padding} units clear on each side)` },
        });
      });
    },
  },
];
