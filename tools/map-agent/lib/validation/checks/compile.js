// compile.*: what the (pure) compile bake produced. The bake is shared with every other check through ctx.built, so
// these checks cost nothing extra: they only look at the result.

import { makeFinding, round } from '../report.js';
import { AgentError } from '../../kernel/errors.js';
import { NonFiniteGeometryError } from '../context.js';
import { ringsOf, totalArea } from '../../geom/poly.js';
import { interiorPoint } from '../../geom/region.js';

const FRACTION_WARN = 0.25;

function ringOk(ring) {
  return Array.isArray(ring) && ring.length >= 4 && ring.every((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])) && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
}

export const checks = [
  {
    id: 'compile.throws',
    run(ctx) {
      const b = ctx.built;
      // an empty/missing territory and non-finite coordinates have their own findings (terr.no_territory, schema.number_invalid)
      if (b.ok || b.error instanceof NonFiniteGeometryError || (b.error instanceof AgentError && (b.error.code === 'CMP-001' || b.error.code === 'TERR-005'))) return [];
      return [
        makeFinding('compile.throws', `the compile bake threw: ${b.error?.message ?? String(b.error)}`, {
          subject: { kind: 'map' },
          data: { error: String(b.error?.message ?? b.error).slice(0, 300) },
          suggest: { text: 'usually a shape with non-finite coordinates: see the schema.number_invalid findings' },
        }),
      ];
    },
  },
  {
    id: 'compile.empty_walkable',
    run(ctx) {
      if (!ctx.built.ok || ctx.walkable.length > 0) return [];
      return [
        makeFinding('compile.empty_walkable', `the walkable area is empty: the territory inset by navMeshPadding ${ctx.padding} minus the obstacles leaves nothing`, {
          subject: { kind: 'territory' },
          suggest: { text: 'enlarge the territory or remove obstacles that cover it' },
        }),
      ];
    },
  },
  {
    id: 'compile.geojson_shape',
    run(ctx) {
      if (!ctx.built.ok) return [];
      const out = [];
      const server = ctx.built.value.server;
      const problem = (message, data = {}) => out.push(makeFinding('compile.geojson_shape', message, { subject: { kind: 'map' }, data }));
      const layers = server.features.map((f) => f.properties?.layer);
      for (const layer of ['walkable', 'obstacles', 'meta']) {
        const n = layers.filter((l) => l === layer).length;
        if (n !== 1) problem(`the server file has ${n} "${layer}" feature(s), exactly 1 is required`, { layer, count: n });
      }
      const zones = layers.filter((l) => l === 'zone').length, points = layers.filter((l) => l === 'point').length;
      if (zones !== ctx.model.zones.length) problem(`the server file has ${zones} zone feature(s) for ${ctx.model.zones.length} zone(s)`, { zones, expected: ctx.model.zones.length });
      if (points !== ctx.model.points.length) problem(`the server file has ${points} point feature(s) for ${ctx.model.points.length} point(s)`, { points, expected: ctx.model.points.length });
      for (const f of server.features.filter((x) => x.properties?.layer === 'walkable' || x.properties?.layer === 'obstacles')) {
        const bad = f.geometry.coordinates.flatMap((poly) => poly).filter((ring) => !ringOk(ring)).length;
        if (bad > 0) problem(`${bad} ring(s) of the "${f.properties.layer}" feature are not closed rings of >= 4 finite positions`, { layer: f.properties.layer, rings: bad });
      }
      return out;
    },
  },
  {
    id: 'compile.walkable_pinch',
    run(ctx) {
      const out = [];
      ctx.walkable.forEach((ex, index) => {
        const seen = new Map();
        let pinch = null;
        for (const ring of ringsOf([ex])) {
          const inRing = new Set();
          for (const p of ring) {
            const key = `${p.x},${p.y}`;
            if (inRing.has(key) || (seen.has(key) && seen.get(key) !== ring)) {
              pinch = p;
              break;
            }
            inRing.add(key);
            if (!seen.has(key)) seen.set(key, ring);
          }
          if (pinch) break;
        }
        if (pinch) {
          out.push(
            makeFinding('compile.walkable_pinch', `walkable polygon #${index} touches itself at a single point (${round(pinch.x, 1)},${round(pinch.y, 1)}): two areas are joined only by a zero-width bridge`, {
              subject: { kind: 'territory', index },
              location: pinch,
              suggest: { text: 'widen the gap between the two obstacles (or close it completely)' },
            }),
          );
        }
      });
      return out;
    },
  },
  {
    id: 'compile.walkable_fraction',
    run(ctx) {
      if (!ctx.built.ok || ctx.walkable.length === 0 || !ctx.territory || ctx.territory.area <= 0) return [];
      const fraction = totalArea(ctx.walkable) / ctx.territory.area;
      if (fraction >= FRACTION_WARN) return [];
      return [
        makeFinding('compile.walkable_fraction', `only ${round(fraction * 100, 1)}% of the territory is walkable (the rest is obstacles, padding or the edge inset)`, {
          subject: { kind: 'territory' },
          location: interiorPoint(ctx.walkable),
          data: { walkableFraction: round(fraction, 4) },
        }),
      ];
    },
  },
];
