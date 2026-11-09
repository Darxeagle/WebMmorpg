// The drawn-versus-collision comparison of the parchment look: ONE function behind the `lookdiff` preview layer, the sidecar numbers and the validator look.mass_mismatch.
//
// Inputs are regions (ExPolygon[]): the DRAWN walls and buildings (after the openings of the picture are cut out of them) and the COLLISION of the same kinds. The result is
// the ground that only one of the two covers, in two lists:
//   drawnOnly      drawn, but nothing blocks within the tolerance: the player sees a wall and walks through it
//   collisionOnly  blocks, but nothing is drawn there: the player is stopped by nothing visible
// A piece narrower than the tolerance (LOOK_MASS_TOLERANCE, world units) is dropped: the picture and the collision may differ by that much (DECISIONS D11). The corners of a wide piece
// are kept (opening by reconstruction), and a speck of a few square units is rounding noise.
//
// A closed ring of collision encloses ground that nobody can reach: a solid roof over a thin invisible wall ring is the same house. The `plugs` (the openings cut in the picture,
// e.g. a door notch) close a ring that has a gap where such a hole sits, so the keep with a doorway is the same house as well; the plug itself is not collision.

import { booleanRegions, offsetRegions, openRegions } from './clip.js';
import { exPolygonArea, toRegion } from './poly.js';
import { LOOK_MASS_TOLERANCE } from '../kernel/limits.js';

/** A mismatch piece smaller than this many square units is rounding noise. */
export const MIN_MISMATCH_PIECE_AREA = 4;

/** @typedef {import('./poly.js').ExPolygon} ExPolygon */

const union = (regions) => (regions.length > 0 ? booleanRegions('union', regions) : []);
const difference = (a, b) => (a.length === 0 ? [] : b.length === 0 ? a : booleanRegions('difference', a, b));

/**
 * The ground a ring of `regions` encloses (their holes once pieces that only touch along an edge are joined), as regions.
 * @param {ExPolygon[]} regions
 * @returns {ExPolygon[]}
 */
export function enclosedGround(regions) {
  if (regions.length === 0) return [];
  // (pieces that only touch along an edge come out of a union as one ring with a bridge to the hole; growing by 0.5 turns that into an outer ring and a real hole first)
  const grown = offsetRegions(union(regions), 0.5);
  const filled = union(grown.map((ex) => toRegion(ex.points)));
  const cavities = booleanRegions('difference', filled, grown);
  return cavities.length > 0 ? offsetRegions(cavities, 0.5) : [];
}

/** What of `regions` survives the tolerance: opening by reconstruction, then the specks dropped. */
function wideParts(regions, tolerance) {
  if (regions.length === 0) return [];
  const opened = openRegions(regions, tolerance / 2);
  if (opened.length === 0) return [];
  // grown back by the disc and cut with the pieces again: keeps the corners of the wide pieces
  const kept = booleanRegions('intersect', regions, offsetRegions(opened, tolerance / 2 + 0.5));
  return kept.filter((ex) => exPolygonArea(ex) >= MIN_MISMATCH_PIECE_AREA);
}

/**
 * @param {object} input
 * @param {ExPolygon[]} input.drawn the drawn walls and buildings, openings already cut out
 * @param {ExPolygon[]} input.collision the collision of the same kinds
 * @param {ExPolygon[]} [input.plugs] the openings of the picture (they close the gap of a collision ring, see above)
 * @param {number} [tolerance] world units (default LOOK_MASS_TOLERANCE)
 * @returns {{ drawnOnly: ExPolygon[], collisionOnly: ExPolygon[], all: ExPolygon[] }}
 */
export function drawnVsCollision({ drawn, collision, plugs = [] }, tolerance = LOOK_MASS_TOLERANCE) {
  const enclosed = plugs.length > 0 && collision.length > 0 ? enclosedGround([...collision, ...plugs]) : enclosedGround(collision);
  const blocked = enclosed.length > 0 ? union([...collision, ...enclosed]) : collision;
  const drawnOnly = wideParts(difference(drawn, blocked), tolerance);
  const collisionOnly = wideParts(difference(blocked, drawn), tolerance);
  return { drawnOnly, collisionOnly, all: [...drawnOnly, ...collisionOnly] };
}
