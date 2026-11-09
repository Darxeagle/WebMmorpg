// zone.*: gameplay zones (camps, resource areas, work zones). The server places things in a zone by 50 rejection
// samples in its BOUNDING BOX against the polygon (then falls back to the zone centroid), never intersects with the
// walkable area, and spaces nothing: so zone quality is about how much of the box the polygon fills, whether the
// centroid is a sane anchor, how much of the zone is walkable, and (heuristically) whether N things fit.

import { pointInPolygon } from '../../bridge/editorBridge.js';
import { makeFinding, q, round, num } from '../report.js';
import { zoneInfo, zoneFloor } from '../stats.js';
import { subjectOf } from './util.js';
import { findFreePositions } from '../../query/free.js';
import { totalArea } from '../../geom/poly.js';
import { MIN_ZONE_AREA } from '../../kernel/limits.js';
import { offsetRegions, booleanRegions } from '../../geom/clip.js';

const SAMPLES = 50; // PoiSpawner / RandomPointInZone rejection samples
const WALKABLE_WARN = 0.7;
const WALKABLE_ERROR = 0.05;
const THIN_RADIUS = 15;
const OVERLAP_FRACTION = 0.05;

const zonesWithArea = (ctx) => ctx.model.zones.map((z, index) => ({ z, index, info: zoneInfo(ctx, index) })).filter((e) => e.info.valid && e.info.area > 0);

export const checks = [
  {
    id: 'zone.sample_efficiency',
    run(ctx, opts) {
      const out = [];
      for (const { z, index, info } of zonesWithArea(ctx)) {
        const fallback = Math.pow(1 - Math.min(1, info.fillRatio), SAMPLES);
        if (fallback <= opts.fallbackProbability) continue;
        out.push(
          makeFinding('zone.sample_efficiency', `zone ${q(z.name)} fills only ${round(info.fillRatio * 100, 1)}% of its bounding box: ${round(fallback * 100, 1)}% of random placements fall back to its centroid`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { fill: round(info.fillRatio, 4), fallbackProbability: round(fallback, 4), area: Math.round(info.area) },
            suggest: { text: 'make the zone rounder / less elongated (or split it): monsters and nodes are placed by sampling the bounding box' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'zone.centroid',
    run(ctx) {
      const out = [];
      for (const { z, index, info } of zonesWithArea(ctx)) {
        const c = info.centroid;
        if (!c) continue;
        if (!pointInPolygon(c, z.points)) {
          out.push(
            makeFinding('zone.centroid', `zone ${q(z.name)}: its centroid (${Math.round(c.x)},${Math.round(c.y)}) is outside the zone: a boss or work anchor placed on the centroid stands outside it`, {
              subject: subjectOf('zone', z, index),
              location: c,
              data: { centroid: { x: Math.round(c.x), y: Math.round(c.y) } },
              suggest: { text: 'use a more convex outline' },
            }),
          );
        } else if (ctx.built.ok && ctx.walkable.length > 0 && !ctx.reach.walkableAt(c)) {
          out.push(
            makeFinding('zone.centroid', `zone ${q(z.name)}: its centroid (${Math.round(c.x)},${Math.round(c.y)}) is not on walkable ground (a boss or work anchor placed there stands in an obstacle)`, {
              severity: 'info',
              subject: subjectOf('zone', z, index),
              location: c,
              data: { centroid: { x: Math.round(c.x), y: Math.round(c.y) } },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'zone.walkable_fraction',
    run(ctx) {
      const out = [];
      if (!ctx.built.ok || ctx.walkable.length === 0) return out;
      for (const { z, index, info } of zonesWithArea(ctx)) {
        if (info.walkableArea < zoneFloor(info.area)) continue; // reach.zone_no_walkable
        const fraction = info.walkableArea / info.area;
        if (fraction >= WALKABLE_WARN) continue;
        out.push(
          makeFinding('zone.walkable_fraction', `zone ${q(z.name)}: only ${round(fraction * 100, 1)}% of its area is walkable (the rest is obstacles, padding or outside the map)`, {
            severity: fraction < WALKABLE_ERROR ? 'error' : 'warn',
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { walkableFraction: round(fraction, 4), walkableArea: Math.round(info.walkableArea), area: Math.round(info.area) },
            suggest: { text: 'things are placed in the zone regardless of walkability: keep the zone on open ground' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'zone.min_area',
    run(ctx) {
      const out = [];
      if (!ctx.built.ok || ctx.walkable.length === 0) return out;
      for (const { z, index, info } of zonesWithArea(ctx)) {
        if (info.walkableArea < zoneFloor(info.area) || info.walkableArea >= MIN_ZONE_AREA) continue;
        out.push(
          makeFinding('zone.min_area', `zone ${q(z.name)} has only ${num(info.walkableArea)} u^2 of walkable ground (camps are usually 300-450 units across, about 40,000 u^2 or more)`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { walkableArea: Math.round(info.walkableArea), minimum: MIN_ZONE_AREA },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'zone.thin',
    run(ctx) {
      const out = [];
      for (const { z, index, info } of zonesWithArea(ctx)) {
        if (offsetRegions(info.fill, -THIN_RADIUS).length > 0) continue;
        out.push(
          makeFinding('zone.thin', `zone ${q(z.name)} is thinner than ${2 * THIN_RADIUS} units everywhere: no actor-sized circle fits in it`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { area: Math.round(info.area) },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'zone.overlap',
    run(ctx) {
      const out = [];
      const list = zonesWithArea(ctx);
      for (let a = 0; a < list.length; a++) {
        for (let b = a + 1; b < list.length; b++) {
          const A = list[a], B = list[b];
          const ba = A.info.bbox, bb = B.info.bbox;
          if (ba.maxX < bb.minX || bb.maxX < ba.minX || ba.maxY < bb.minY || bb.maxY < ba.minY) continue;
          const overlap = totalArea(booleanRegions('intersect', A.info.fill, B.info.fill));
          const smaller = Math.min(A.info.area, B.info.area);
          if (overlap <= 0 || overlap / smaller <= OVERLAP_FRACTION) continue;
          const sameKind = A.z.kind === B.z.kind;
          out.push(
            makeFinding('zone.overlap', `zones ${q(A.z.name)} and ${q(B.z.name)} overlap by ${Math.round((overlap / smaller) * 100)}% of the smaller one (${num(overlap)} u^2)`, {
              severity: sameKind ? 'warn' : 'info',
              subject: subjectOf('zone', A.z, A.index),
              location: A.info.centroid,
              data: { other: B.z.name, overlapArea: Math.round(overlap), fraction: round(overlap / smaller, 3), sameKind },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'zone.free_room',
    run(ctx, opts) {
      const out = [];
      if (!ctx.built.ok || ctx.walkable.length === 0) return out;
      for (const { z, index, info } of zonesWithArea(ctx)) {
        if (info.walkableArea < zoneFloor(info.area)) continue;
        const slots = opts.configRefs?.zoneSlots?.get(z.name) ?? opts.defaultSlots;
        const span = Math.max(info.bbox.maxX - info.bbox.minX, info.bbox.maxY - info.bbox.minY);
        const res = findFreePositions(ctx, { within: { zone: { id: z.id } }, radius: opts.campSpacing / 2, count: slots, spacing: opts.campSpacing, mustBeReachable: false, cell: Math.max(10, Math.ceil(span / 120)) });
        if (res.found >= slots) continue;
        out.push(
          makeFinding('zone.free_room', `zone ${q(z.name)} has room for only ${res.found} of ${slots} monsters/nodes spaced ${opts.campSpacing} units apart`, {
            subject: subjectOf('zone', z, index),
            location: info.centroid,
            data: { found: res.found, needed: slots, spacing: opts.campSpacing, fromConfig: opts.configRefs?.zoneSlots?.has(z.name) ?? false },
            suggest: { text: 'enlarge the zone or clear obstacles inside it' },
          }),
        );
      }
      return out;
    },
  },
];
