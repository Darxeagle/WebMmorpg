// terr.*: shapes against the territory (the explicit playable polygon of the map; every edge is a hard edge). WHICH shapes lie
// outside is measured once, by territory/coverage.js (MapContext.coverage: the same entries the territory command, the ops
// territory policy and the preview read); the checks below only apply their own thresholds to them.

import { polygonBounds } from '../../bridge/editorBridge.js';
import { makeFinding, q, num, round } from '../report.js';
import { subjectOf, centreOfPoints, isDecorative } from './util.js';
import { centroid } from '../../geom/poly.js';
import { booleanRegions } from '../../geom/clip.js';
import { interiorPoint } from '../../geom/region.js';

const OUTSIDE_WARN = 0.02; // fraction of a zone outside the territory that is worth a warning
const OUTSIDE_ERROR = 0.5; // ... and that makes the zone unusable
const COLOR_OUTSIDE = 0.1;
const TERRITORY_VERTICES = 1000;
const OBSTACLE_OUTSIDE_WARN = 0.5; // edge dressing may straddle the territory edge: only mostly-outside obstacles are worth a warning

/** Fraction of an entry's area outside the territory (from the unrounded areas). */
const outsideFractionOf = (e) => Math.max(0, 1 - e.insideArea / e.area);

export const checks = [
  {
    id: 'terr.no_territory',
    run(ctx, opts) {
      if (ctx.territory) return [];
      return [
        makeFinding('terr.no_territory', `the map has no usable territory${opts.territoryError ? ` (${opts.territoryError})` : ' (territory.json is missing or corrupt)'}, so nothing that depends on the playable area can be checked`, {
          subject: { kind: 'territory' },
          suggest: { text: 'set one with: territory <map> set <spec>' },
        }),
      ];
    },
  },
  {
    id: 'terr.point_outside',
    run(ctx, opts) {
      const out = [];
      for (const e of ctx.coverage) {
        if (e.kind !== 'point' || e.inside !== 0) continue;
        const p = e.shape.raw;
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        const decorative = isDecorative(p, opts.decorativeKinds);
        const edge = ctx.territory.distanceToBoundary(p);
        out.push(
          makeFinding('terr.point_outside', `point ${q(p.name)} (${p.kind || 'no kind'}) at ${p.x},${p.y} lies outside the territory (${round(edge, 1)} units from its edge)`, {
            severity: decorative ? 'info' : 'error',
            subject: subjectOf('point', p, e.shape.orderIndex),
            location: { x: p.x, y: p.y },
            data: { distanceToTerritory: round(edge, 1), decorative },
            suggest: { text: 'move it inside the territory (or grow the territory)' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'terr.decor_outside',
    run(ctx) {
      const out = [];
      for (const e of ctx.coverage) {
        if (e.kind !== 'decor' || e.inside !== 0) continue;
        const d = e.shape.raw;
        if (!Number.isFinite(d.x) || !Number.isFinite(d.y)) continue;
        const edge = ctx.territory.distanceToBoundary(d);
        out.push(
          makeFinding('terr.decor_outside', `decor ${d.name ? q(d.name) : `#${e.shape.orderIndex}`} (${d.type}) at ${d.x},${d.y} lies outside the territory (${round(edge, 1)} units from its edge): nobody can reach or see it`, {
            subject: subjectOf('decor', d, e.shape.orderIndex),
            location: { x: d.x, y: d.y },
            weight: edge,
            data: { type: d.type, distanceToTerritory: round(edge, 1) },
            suggest: { text: 'move it inside the territory or delete it' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'terr.obstacle_outside',
    run(ctx) {
      const out = [];
      for (const e of ctx.coverage) {
        if (e.kind !== 'rect' && e.kind !== 'polygon' && e.kind !== 'grid') continue;
        if (e.kind === 'grid' && !e.shape.wallPolygons?.length) continue; // a grid without wall cells blocks nothing (obst.grid_noop)
        const outsideArea = e.area - e.insideArea;
        if (e.area <= 0 || outsideArea <= 1) continue;
        const ob = e.shape;
        const outsideParts = e.insideArea === 0 ? e.region : booleanRegions('difference', e.region, ctx.territory.region);
        const b = polygonBounds(ob.polygon);
        const at = interiorPoint(outsideParts) ?? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        const fraction = outsideArea / e.area;
        out.push(
          makeFinding('terr.obstacle_outside', `${ob.kind}${ob.name ? ` ${q(ob.name)}` : ` ${ob.id}`}: ${Math.round(fraction * 100)}% of it (${num(outsideArea)} u^2) lies outside the territory`, {
            severity: fraction > OBSTACLE_OUTSIDE_WARN ? 'warn' : 'info',
            subject: { kind: ob.kind, id: ob.id, ...(ob.name ? { name: ob.name } : {}), index: ob.orderIndex },
            location: at,
            weight: outsideArea,
            data: { outsideArea: Math.round(outsideArea), outsideFraction: round(outsideArea / e.area, 3) },
            suggest: { text: fraction > OBSTACLE_OUTSIDE_WARN ? 'it blocks nothing there: move it inside or delete it' : 'fine as edge dressing; move it inside if it was meant to be fully on the map' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'terr.zone_outside',
    run(ctx) {
      const out = [];
      for (const e of ctx.coverage) {
        if (e.kind !== 'zone' || e.area <= 0) continue;
        const outsideFraction = outsideFractionOf(e);
        if (outsideFraction <= OUTSIDE_WARN) continue;
        const z = e.shape.raw;
        const severity = outsideFraction > OUTSIDE_ERROR ? 'error' : 'warn';
        out.push(
          makeFinding('terr.zone_outside', `zone ${q(z.name)}: ${Math.round(outsideFraction * 100)}% of its area lies outside the territory`, {
            severity,
            subject: subjectOf('zone', z, e.shape.orderIndex),
            location: centroid(z.points),
            data: { outsideFraction: round(outsideFraction, 3), area: Math.round(e.area), insideArea: Math.round(e.insideArea) },
            suggest: { text: severity === 'error' ? 'spawns placed in this zone would stand outside the map: move or shrink it' : 'trim the zone to the territory' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'terr.sanity',
    run(ctx, opts) {
      const out = [];
      const t = ctx.territory;
      const b = t.bounds;
      const w = b.maxX - b.minX, h = b.maxY - b.minY;
      const smallest = 4 * opts.minCorridor;
      const at = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
      if (Math.min(w, h) < smallest) {
        out.push(makeFinding('terr.sanity', `the territory is only ${w}x${h} units: less than four minimum corridors (${smallest}) across, there is hardly any room to design in`, { subject: { kind: 'territory' }, location: at, data: { width: w, height: h } }));
      }
      const vertices = t.polygons.reduce((n, p) => n + p.length, 0);
      if (vertices > TERRITORY_VERTICES) {
        out.push(makeFinding('terr.sanity', `the territory outline has ${vertices} vertices (more than ${TERRITORY_VERTICES}): every bake and every query pays for it`, { subject: { kind: 'territory' }, location: at, data: { vertices } }));
      }
      if (ctx.territoryEx.length > 1) {
        out.push(
          makeFinding('terr.sanity', `the territory is made of ${ctx.territoryEx.length} separate pieces: players can only be in one of them (the others are walkable islands Spawn cannot reach)`, {
            subject: { kind: 'territory' },
            location: at,
            data: { pieces: ctx.territoryEx.length },
            suggest: { text: 'join the pieces with a corridor, or make the territory one polygon' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'terr.colorzone_outside',
    run(ctx) {
      const out = [];
      for (const e of ctx.coverage) {
        if ((e.kind !== 'colorZone' && e.kind !== 'road') || e.area <= 0) continue;
        const outsideFraction = outsideFractionOf(e);
        if (outsideFraction <= COLOR_OUTSIDE) continue;
        const z = e.shape.raw;
        const index = e.shape.orderIndex;
        out.push(
          makeFinding('terr.colorzone_outside', `${z.road ? 'road' : 'colour zone'}${z.name ? ` ${q(z.name)}` : ` #${index}`}: ${Math.round(outsideFraction * 100)}% is painted outside the territory (wasted)`, {
            subject: subjectOf(z.road ? 'road' : 'colorZone', z, index),
            location: centreOfPoints(z.points),
            weight: e.area * outsideFraction,
            data: { outsideFraction: round(outsideFraction, 3) },
          }),
        );
      }
      return out;
    },
  },
];
