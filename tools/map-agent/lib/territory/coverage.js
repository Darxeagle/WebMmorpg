// How much of the map's content lies inside a territory: THE one place that decides "this shape is (partly) outside".
// The `territory` command (TERR-101), the ops territory policy (OPS-101/102/016), the preview (PRV-106) and the
// validation checks terr.point_outside / terr.obstacle_outside / terr.zone_outside / terr.colorzone_outside (through
// MapContext.coverage) all read these entries and only apply their own thresholds to them.

import { iterShapes } from '../doc/shapes.js';
import { totalArea, toRegions, unionBounds } from '../geom/poly.js';
import { booleanRegions } from '../geom/clip.js';
import { polygonBounds } from '../bridge/editorBridge.js';

/**
 * @typedef {object} CoverageEntry   one checked shape against the territory (baked obstacles are derived data and skipped)
 * @property {import('../doc/shapes.js').Shape} shape the shape view it describes
 * @property {import('../doc/shapes.js').ShapeKind} kind
 * @property {string} id
 * @property {string} name
 * @property {number} inside fraction of the shape that lies inside the territory, 0..1, rounded to 3 decimals (points: 0 or 1)
 * @property {number} exact the same fraction unrounded (what the thresholds below are applied to)
 * @property {number} area area of the shape (union of its outline: a self-overlapping polygon counts once; a grid counts by its
 *   wall cells, everything else by its polygon); 0 for points and unusable outlines
 * @property {number} insideArea the part of `area` inside the territory
 * @property {import('../geom/poly.js').ExPolygon[]} region the shape's area as a region ([] for points / unusable outlines)
 *
 * @typedef {object} OutsideEntry
 * @property {import('../doc/shapes.js').ShapeKind} kind
 * @property {string} id
 * @property {string} name
 * @property {number} inside
 *
 * @typedef {object} Coverage
 * @property {number} checked number of shapes examined
 * @property {OutsideEntry[]} outside shapes completely outside (inside === 0)
 * @property {OutsideEntry[]} partial shapes partly outside (0 < inside < 1)
 */

const EPS = 1e-6;
const PARTIAL_BELOW = 1 - 1e-3;

const usableRing = (ring) => Array.isArray(ring) && ring.length >= 3 && ring.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y));

/** Clipper refuses coordinates beyond its integer range (a shape at 1e17): such a shape is simply not measurable. */
function safely(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * Measures `shapes` against `territory`: exact Clipper intersection for polygons (a grid by its wall cells, falling back to
 * its footprint when it has none; a rect by its corners, roads and colour zones by their polygon), point-in-polygon for points.
 * @param {import('./Territory.js').Territory} territory
 * @param {Iterable<import('../doc/shapes.js').Shape>} shapes
 * @returns {CoverageEntry[]}
 */
export function coverageOf(territory, shapes) {
  const tb = territory.bounds;
  const tRegion = territory.region;
  /** @type {CoverageEntry[]} */
  const entries = [];
  for (const shape of shapes) {
    if (shape.kind === 'bakedObstacle') continue;
    let exact;
    let area = 0;
    let insideArea = 0;
    let region = [];
    if (shape.point) {
      exact = territory.contains(shape.point) ? 1 : 0;
    } else {
      const rings = (shape.kind === 'grid' && shape.wallPolygons?.length ? shape.wallPolygons : [shape.polygon]).filter(usableRing);
      if (rings.length === 0) {
        // nothing usable to measure: judged by its first vertex, like a shape without area
        const first = shape.polygon?.[0];
        exact = first && Number.isFinite(first.x) && Number.isFinite(first.y) && territory.contains(first) ? 1 : 0;
      } else {
        region = safely(() => booleanRegions('union', toRegions(rings)), []);
        area = totalArea(region);
        const b = rings.map(polygonBounds).reduce(unionBounds);
        const disjoint = b.maxX < tb.minX || b.minX > tb.maxX || b.maxY < tb.minY || b.minY > tb.maxY;
        insideArea = disjoint || area <= 0 ? 0 : Math.min(area, safely(() => totalArea(booleanRegions('intersect', region, tRegion)), 0));
        exact = area > 0 ? Math.min(1, insideArea / area) : territory.contains(rings[0][0]) ? 1 : 0;
      }
    }
    entries.push({ shape, kind: shape.kind, id: shape.id, name: shape.name, inside: Math.round(exact * 1000) / 1000, exact, area, insideArea, region });
  }
  return entries;
}

/**
 * Splits measured entries into the shapes completely outside and the ones partly outside.
 * @param {CoverageEntry[]} entries
 * @returns {Coverage}
 */
export function classifyCoverage(entries) {
  /** @type {Coverage} */
  const result = { checked: entries.length, outside: [], partial: [] };
  for (const e of entries) {
    const entry = { kind: e.kind, id: e.id, name: e.name, inside: e.inside };
    if (e.exact <= EPS) result.outside.push(entry);
    else if (e.exact < PARTIAL_BELOW) result.partial.push(entry);
  }
  return result;
}

/**
 * Classifies every shape of `model` against `territory`.
 * @param {import('./Territory.js').Territory} territory
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {Coverage}
 */
export function shapesOutside(territory, model) {
  return classifyCoverage(coverageOf(territory, iterShapes(model)));
}
