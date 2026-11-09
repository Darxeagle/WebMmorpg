// geom.*: single outlines. Applies to zones, ground colour zones / roads and raw obstacle polygons (rects and grids
// are parametric and cannot self-intersect). Self-intersection is the shared poly.firstCrossing predicate on the deduped
// ring (a duplicated vertex is not a crossing): proper crossings only for zones and obstacles, touching outlines too for
// ground (the preview's "will not appear in game" rule, PRV-102). Shoelace area is wrong for a bow tie (the lobes cancel),
// so zero-area is judged on the Clipper fill.

import { signedArea } from '../../bridge/editorBridge.js';
import { dedupeRing, firstCrossing } from '../../geom/poly.js';
import { touchCountsAsCrossing } from '../../doc/shapes.js';
import { makeFinding, q } from '../report.js';
import { polygonInfo } from '../stats.js';
import { subjectOf, centreOfPoints } from './util.js';

/** The outline-bearing shapes: zones, colour zones/roads and obstacle polygons, as { kind, raw, index, points }. */
function* outlines(model) {
  for (let i = 0; i < model.zones.length; i++) yield { kind: 'zone', raw: model.zones[i], index: i, points: model.zones[i].points, key: `zone:${i}` };
  for (let i = 0; i < model.colorZones.length; i++) {
    const raw = model.colorZones[i];
    yield { kind: raw.road ? 'road' : 'colorZone', raw, index: i, points: raw.points, key: `cz:${i}` };
  }
  for (let i = 0; i < model.obstaclePolygons.length; i++) yield { kind: 'polygon', raw: model.obstaclePolygons[i], index: i, points: model.obstaclePolygons[i].points, key: `op:${i}` };
}

const label = (o) => `${o.kind}${o.raw.name ? ` ${q(o.raw.name)}` : ` #${o.index}`}`;
const finitePoints = (points) => Array.isArray(points) && points.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));

export const checks = [
  {
    id: 'geom.too_few_points',
    run(ctx) {
      const out = [];
      for (const o of outlines(ctx.model)) {
        if (!Array.isArray(o.points) || o.points.length < 3) {
          out.push(
            makeFinding('geom.too_few_points', `${label(o)} has ${Array.isArray(o.points) ? o.points.length : 0} vertices (a polygon needs at least 3)`, {
              subject: subjectOf(o.kind, o.raw, o.index),
              location: centreOfPoints(o.points ?? []),
              data: { vertices: Array.isArray(o.points) ? o.points.length : 0 },
              suggest: { text: o.kind === 'zone' ? 'a zone with fewer than 3 points can crash the server reader: fix or delete it' : 'add vertices or delete the shape' },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'geom.duplicate_point',
    run(ctx) {
      const out = [];
      for (const o of outlines(ctx.model)) {
        if (!Array.isArray(o.points) || o.points.length < 2 || !finitePoints(o.points)) continue;
        const n = o.points.length;
        let dup = 0, first = null;
        for (let i = 0; i < n; i++) {
          const a = o.points[i], b = o.points[(i + 1) % n];
          if (a.x === b.x && a.y === b.y) {
            dup++;
            first ??= a;
          }
        }
        if (dup > 0) {
          out.push(
            makeFinding('geom.duplicate_point', `${label(o)} has ${dup} consecutive duplicate vertex/vertices (first at ${first.x},${first.y})`, {
              subject: subjectOf(o.kind, o.raw, o.index),
              location: first,
              data: { duplicates: dup },
              suggest: { text: 'remove the repeated vertex' },
            }),
          );
        }
      }
      return out;
    },
  },
  {
    id: 'geom.self_intersection',
    run(ctx) {
      const out = [];
      for (const o of outlines(ctx.model)) {
        if (!Array.isArray(o.points) || o.points.length < 3 || !finitePoints(o.points)) continue;
        const hit = firstCrossing(dedupeRing(o.points), { touching: touchCountsAsCrossing(o.kind) });
        if (!hit) continue;
        const ground = o.kind === 'colorZone' || o.kind === 'road';
        const severity = o.kind === 'zone' ? 'error' : 'warn';
        const consequence =
          o.kind === 'zone'
            ? 'zones are read by the server as polygons: a crossing outline is invalid there'
            : ground
              ? 'the game client skips ground polygons it cannot triangulate: this one will not appear in game'
              : 'obstacles are merged with a nonzero fill, so the loops of a crossing outline still block';
        out.push(
          makeFinding('geom.self_intersection', `${label(o)} crosses itself at ${Math.round(hit.x)},${Math.round(hit.y)}: ${consequence}`, {
            severity,
            subject: subjectOf(o.kind, o.raw, o.index),
            location: { x: hit.x, y: hit.y },
            data: { edgeA: hit.a, edgeB: hit.b, ...(ground ? { notDrawn: true } : {}) },
            suggest: { text: ground ? 'redraw the outline without crossing edges (a road with a sharp turn needs a wider turn radius)' : 'uncross the outline' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'geom.zero_area',
    run(ctx) {
      const out = [];
      for (const o of outlines(ctx.model)) {
        if (!Array.isArray(o.points) || o.points.length < 3 || !finitePoints(o.points)) continue;
        const ring = dedupeRing(o.points);
        if (ring.length < 3 || firstCrossing(ring, { touching: touchCountsAsCrossing(o.kind) })) continue; // too few points / crossing are reported by their own checks
        const area = Math.abs(signedArea(ring));
        if (area >= 1) continue;
        const info = polygonInfo(ctx, o.key, o.points);
        if (info.area >= 1) continue;
        out.push(
          makeFinding('geom.zero_area', `${label(o)} covers no area (all vertices on one line)`, {
            severity: o.kind === 'zone' ? 'error' : 'warn',
            subject: subjectOf(o.kind, o.raw, o.index),
            location: centreOfPoints(o.points),
            data: { area: Math.round(area * 100) / 100 },
            suggest: { text: 'move a vertex off the line or delete the shape' },
          }),
        );
      }
      return out;
    },
  },
  {
    id: 'geom.rect_degenerate',
    run(ctx) {
      const out = [];
      const test = (kind, list) => {
        list.forEach((r, index) => {
          if (Number.isFinite(r.width) && Number.isFinite(r.height) && (r.width <= 0 || r.height <= 0)) {
            out.push(makeFinding('geom.rect_degenerate', `${kind} ${r.name ? q(r.name) : `#${index}`} is ${r.width}x${r.height}: it contributes nothing`, { subject: subjectOf(kind, r, index), location: { x: r.centerX, y: r.centerY }, data: { width: r.width, height: r.height } }));
          }
        });
      };
      test('rect', ctx.model.obstacleRects);
      test('grid', ctx.model.grids);
      return out;
    },
  },
  {
    id: 'geom.vertex_count',
    run(ctx, opts) {
      const out = [];
      for (const o of outlines(ctx.model)) {
        const n = Array.isArray(o.points) ? o.points.length : 0;
        if (n > opts.vertexLimit) {
          out.push(
            makeFinding('geom.vertex_count', `${label(o)} has ${n} vertices (more than ${opts.vertexLimit}): simplify the outline`, {
              subject: subjectOf(o.kind, o.raw, o.index),
              location: centreOfPoints(o.points),
              weight: n,
              data: { vertices: n, limit: opts.vertexLimit },
              suggest: { text: 'merge vertices closer than ~1.5 units' },
            }),
          );
        }
      }
      return out;
    },
  },
];
