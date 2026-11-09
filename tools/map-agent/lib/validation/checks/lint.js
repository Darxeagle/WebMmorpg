// lint.*: composition metrics. ALL heuristic, info level, OFF by default (opt in with --lint). They describe the
// layout statistically (how empty, how regular, how symmetric) so an agent has numbers next to its own reading of the
// preview image; none of them is a rule.

import { centroid, totalArea } from '../../geom/poly.js';
import { normalizeColor } from '../../kernel/color.js';
import { makeFinding, round, num } from '../report.js';
import { polygonInfo } from '../stats.js';
import { largestEmptyCircle } from '../../query/free.js';
import { isDrawnOnly, isVisualCut } from '../../doc/shapes.js';

/** Obstacle shapes (rect / polygon / grid) with their centre and footprint area. */
function obstacleList(ctx) {
  // (the drawn-only pictures and Holes are no obstacles: they are layered over the collision and would count a house twice)
  return ctx.memo('lint:obstacles', () =>
    ctx.shapes
      .filter((s) => s.layer === 'obstacle' && s.polygon && s.polygon.length >= 3 && !(isDrawnOnly(s.raw) || isVisualCut(s.raw)))
      .map((s) => {
        const c = s.kind === 'rect' || s.kind === 'grid' ? { x: s.raw.centerX, y: s.raw.centerY } : centroid(s.polygon);
        const area = s.kind === 'rect' || s.kind === 'grid' ? Math.abs(s.raw.width * s.raw.height) : polygonInfo(ctx, `lint:${s.kind}:${s.orderIndex}`, s.polygon).area;
        return { kind: s.kind, raw: s.raw, c, area };
      })
      .filter((o) => Number.isFinite(o.c.x) && Number.isFinite(o.c.y) && o.area > 0),
  );
}

export const checks = [
  {
    id: 'lint.cover_ratio',
    run(ctx) {
      if (!ctx.built.ok || !ctx.territory || ctx.territory.area <= 0) return [];
      const ratio = totalArea(ctx.movementUnion) / ctx.territory.area;
      if (ratio >= 0.02 && ratio <= 0.4) return [];
      return [makeFinding('lint.cover_ratio', `obstacles cover ${round(ratio * 100, 2)}% of the territory: ${ratio < 0.02 ? 'a very empty map' : 'a cramped map'}`, { subject: { kind: 'map' }, data: { coverFraction: round(ratio, 4) } })];
    },
  },
  {
    id: 'lint.empty_blob',
    run(ctx, opts) {
      if (!ctx.built.ok || ctx.walkable.length === 0) return [];
      const c = largestEmptyCircle(ctx, { mustBeReachable: false });
      if (!c || c.radius <= opts.lintEmptyBlobRadius) return [];
      return [
        makeFinding('lint.empty_blob', `an empty circle of walkable ground with radius ${Math.round(c.radius)} at ${c.center.x},${c.center.y} (nothing to see or hide behind for ${num(c.radius * 2)} units)`, {
          location: { x: c.center.x, y: c.center.y },
          data: { radius: c.radius, accuracy: c.accuracy, limitedBy: c.limitedBy },
          suggest: { text: 'add relief, a settlement or a landmark there (or accept it as open country)' },
        }),
      ];
    },
  },
  {
    id: 'lint.size_variety',
    run(ctx) {
      const list = obstacleList(ctx);
      if (list.length < 10) return [];
      const bins = new Set(list.map((o) => Math.round(Math.log2(Math.sqrt(o.area)))));
      if (bins.size >= 3) return [];
      return [makeFinding('lint.size_variety', `${list.length} obstacles fall into only ${bins.size} size class(es) (factor-2 steps): a monotonous skyline`, { subject: { kind: 'map' }, data: { sizeClasses: bins.size, obstacles: list.length } })];
    },
  },
  {
    id: 'lint.rotation_variety',
    run(ctx) {
      const rects = ctx.model.obstacleRects;
      if (rects.length < 8) return [];
      const aligned = rects.filter((r) => Number.isFinite(r.rotationDeg) && Math.abs(r.rotationDeg) % 90 === 0).length;
      if (aligned < rects.length) return [];
      return [makeFinding('lint.rotation_variety', `all ${rects.length} rectangles are axis-aligned: the layout will read as a grid`, { subject: { kind: 'map' }, data: { rects: rects.length } })];
    },
  },
  {
    id: 'lint.regularity',
    run(ctx) {
      const list = obstacleList(ctx);
      if (list.length < 12 || !ctx.territory || ctx.territory.area <= 0) return [];
      let sum = 0;
      for (let i = 0; i < list.length; i++) {
        let best = Infinity;
        for (let j = 0; j < list.length; j++) if (i !== j) best = Math.min(best, Math.hypot(list[i].c.x - list[j].c.x, list[i].c.y - list[j].c.y));
        sum += best;
      }
      const observed = sum / list.length;
      const expected = 0.5 / Math.sqrt(list.length / ctx.territory.area);
      const r = observed / expected;
      if (r <= 1.3) return [];
      return [makeFinding('lint.regularity', `obstacle centres are evenly spaced (Clark-Evans R = ${round(r, 2)}; 1 = random, > 1.3 = mechanical)`, { subject: { kind: 'map' }, data: { clarkEvans: round(r, 3), obstacles: list.length } })];
    },
  },
  {
    id: 'lint.symmetry',
    run(ctx) {
      const list = obstacleList(ctx);
      if (list.length < 8 || !ctx.territory) return [];
      const b = ctx.territory.bounds;
      const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
      const transforms = {
        'mirror left-right': (p) => ({ x: 2 * cx - p.x, y: p.y }),
        'mirror top-bottom': (p) => ({ x: p.x, y: 2 * cy - p.y }),
        'point (180 degrees)': (p) => ({ x: 2 * cx - p.x, y: 2 * cy - p.y }),
      };
      let worst = null;
      for (const [name, f] of Object.entries(transforms)) {
        let hit = 0;
        for (const o of list) {
          const t = f(o.c);
          if (list.some((q2) => Math.hypot(q2.c.x - t.x, q2.c.y - t.y) <= 20)) hit++;
        }
        const fraction = hit / list.length;
        if (!worst || fraction > worst.fraction) worst = { name, fraction };
      }
      if (worst.fraction <= 0.8) return [];
      return [makeFinding('lint.symmetry', `${Math.round(worst.fraction * 100)}% of the obstacles have a ${worst.name} twin about the territory centre: the layout is (nearly) symmetric`, { subject: { kind: 'map' }, data: { symmetry: worst.name, fraction: round(worst.fraction, 3) } })];
    },
  },
  {
    id: 'lint.zone_shape_variety',
    run(ctx) {
      const comps = ctx.model.zones
        .map((z, i) => polygonInfo(ctx, `zone:${i}`, z.points))
        .filter((info) => info.valid && info.area > 0 && info.perimeter > 0)
        .map((info) => (4 * Math.PI * info.area) / (info.perimeter * info.perimeter));
      if (comps.length < 4) return [];
      const spread = Math.max(...comps) - Math.min(...comps);
      if (spread >= 0.1) return [];
      return [makeFinding('lint.zone_shape_variety', `all ${comps.length} zones have nearly the same compactness (spread ${round(spread, 3)}): they will look alike`, { subject: { kind: 'map' }, data: { zones: comps.length, compactnessSpread: round(spread, 3) } })];
    },
  },
  {
    id: 'lint.palette',
    run(ctx) {
      const colours = new Set(ctx.model.colorZones.filter((z) => typeof z.color === 'string' && z.color !== '').map((z) => normalizeColor(z.color)));
      if (colours.size === 0 || (colours.size >= 3 && colours.size <= 12)) return [];
      return [makeFinding('lint.palette', `the ground uses ${colours.size} distinct colour(s): ${colours.size < 3 ? 'a flat look' : 'a busy, hard-to-read palette'}`, { subject: { kind: 'map' }, data: { colours: colours.size } })];
    },
  },
];
