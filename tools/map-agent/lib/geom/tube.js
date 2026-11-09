// "Tubes": a union of discs (beads) of varying radius along a path. OWNER: G1.
//
// The ONE kernel behind ridge, arc, crescent and edgeBand, and the building block of any variable-width ribbon (a river with a
// widening mouth, a tapered road): robust (a union of valid discs cannot self-intersect), smooth (beads are spaced closer than their radius
// so the scallops are shallow) and trivially variable in width.
//
// A tube whose width changes marches along its path with a step that follows the local radius (a bead must overlap the next one, or the tube falls apart
// into detached discs): the path is addressed by arc length with path.js cumulative + pointAt (ops/shapes/common.js tubeAlong), the points of a constant-step
// walk come from path.js densify.
//
//   beadRegion(beads, { sides, minR }) -> ExPolygon[]
//       the union of the discs [{ x, y, r }]; a disc with r < minR is skipped; [] when nothing is left. A disc is a regular `sides`-gon
//       (14 sides deviate 2.5% from the circle, invisible next to the roughness that shapes the outline anyway).
//
// Coordinates are NOT rounded here (the emit layer does that once). See ops/shapes/common.js for the finishing pipeline.

import { booleanRegions } from './clip.js';
import { regularPolygon } from './poly.js';

/**
 * Union of discs.
 * @param {{ x: number, y: number, r: number }[]} beads
 * @param {{ sides?: number, minR?: number }} [opts]
 * @returns {import('./poly.js').ExPolygon[]}
 */
export function beadRegion(beads, { sides = 14, minR = 2 } = {}) {
  const polys = [];
  for (const b of beads) {
    if (!(b.r >= minR)) continue;
    // the disc is turned by a position-based angle so the scallops of neighbouring discs do not line up into a visible saw
    polys.push({ points: regularPolygon({ cx: b.x, cy: b.y, r: b.r, sides, rotDeg: (b.x * 7 + b.y * 13) % 360 }), holes: [] });
  }
  if (polys.length === 0) return [];
  return booleanRegions('union', polys);
}
