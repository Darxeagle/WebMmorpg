// "Fidelity" checks: the things that decide how a preview picture must be READ, computed from the model alone.
//
//   - skipped ground polygons: the Godot client builds the ground from colorZones with a triangulator and silently
//     leaves out any polygon it cannot fill (fewer than 3 vertices, area < 0.01, self-intersecting). The preview
//     draws those hatched and flags them "will not appear in game" (PRV-102).
//
// (The other fidelity question, stale baked obstacles, PRV-101, is lib/compile/stale.js checkBakedStale: validation asks
// the same function.) Pure and cheap: O(n^2) over the vertices of one polygon.

import { polygonProblems, dedupeRing, area } from '../geom/poly.js';
import { iterShapes } from '../doc/shapes.js';
import { safeShapeBounds } from './window.js';
import { groundPaintOrder } from '../bridge/editorBridge.js';

/** Godot's GroundMeshBuilder rejects polygons smaller than this (square world units). */
export const MIN_FILLABLE_AREA = 0.01;

/**
 * Why the Godot client cannot fill this ground polygon, or null when it can. Ground counts a TOUCHING outline (a vertex on
 * another edge) as not fillable: the toolkit's one self-intersection predicate with `touching: true` (poly.firstCrossing).
 * @param {{x:number,y:number}[]} points
 * @returns {'too-few-vertices'|'non-finite'|'self-intersection'|'zero-area'|null}
 */
export function groundProblem(points) {
  const ring = dedupeRing(points);
  const problems = polygonProblems(ring, { touching: true }).filter((p) => p !== 'duplicate-vertex');
  if (problems.length > 0) return /** @type {any} */ (problems[0]);
  if (area(ring) < MIN_FILLABLE_AREA) return 'zero-area';
  return null;
}

/**
 * @typedef {object} GroundEntry
 * @property {import('../doc/shapes.js').Shape} shape a colorZone or road, in painter order
 * @property {import('./window.js').BBox|null} bounds
 * @property {string|null} problem why the Godot client would skip it (null = drawn in game)
 */

/**
 * Every ground shape (colorZones and roads) with its bounds and fillability, in PAINT order: height ascending, then order ascending, then the array position
 * (the client's rule, MapModel.groundPaintOrder; a map without relief is simply in array order).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {GroundEntry[]}
 */
export function analyzeGround(model) {
  const entries = [];
  for (const shape of iterShapes(model)) {
    if (shape.layer !== 'ground') continue;
    entries.push({ shape, bounds: safeShapeBounds(shape), problem: groundProblem(shape.polygon) });
  }
  return groundPaintOrder(entries, (e) => e.shape.raw);
}
