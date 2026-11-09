// Diagnostic codes of the shapes and scatter generators of G1, plus OPS-022 (camp.place found no position: raised by G2's op, defined here by the
// plumbing's code table). G2's paint / camp codes are OPS-170..179 in codes.camps.js. OWNER: G1. Nobody else edits this file.
//
//   OPS-022  error  camp.place found no position for a camp (the op of G2 raises it; the text and hint live here)
//   OPS-160  warn   scatter placed fewer instances than requested (info when its own density field is what limits it and at least half were placed)
//   OPS-161  warn   a clearance below the minimum corridor was asked for (expect validation findings)
//   OPS-162  warn   scatter stopped at a budget (the obstacle limit of the map or the batch)
//   OPS-163  warn   an arc gate is narrower than the minimum corridor (built as asked)
//   OPS-164  error  an arc gate cannot be placed (its "cross" misses the circle, or the gates leave nothing of the arc)
//   OPS-165  error  a `circle` / `contour` outline has more vertices than the budget (240) after rounding
//   OPS-166  error  a `circle` / `contour` outline collapses to fewer than 3 vertices when rounded to whole numbers

import { registerOpsCodes } from './codes.js';
import { MIN_CORRIDOR } from '../kernel/limits.js';

export const SHAPE_CODES = Object.freeze({
  E_NO_CAMP_POSITION: 'OPS-022',
  W_SCATTER_SHORT: 'OPS-160',
  W_CLEARANCE_LOW: 'OPS-161',
  W_SCATTER_BUDGET: 'OPS-162',
  W_GATE_NARROW: 'OPS-163',
  E_GATE: 'OPS-164',
  E_RING_VERTICES: 'OPS-165',
  E_RING_COLLAPSED: 'OPS-166',
});

registerOpsCodes({
  [SHAPE_CODES.E_NO_CAMP_POSITION]: {
    level: 'error',
    summary: 'camp.place found no position for a camp that satisfies every rule (spacing, margins, outline variety, free room).',
    hint: 'the message lists how many candidates each rule rejected: relax the biggest one (a smaller spacing or margin, a wider "within" / "spread", fewer camps), or pin the camp with "at"',
  },
  [SHAPE_CODES.W_SCATTER_SHORT]: {
    level: 'warn',
    summary: 'scatter placed fewer instances than requested (the area is full, or the clearances leave no room). Info instead of a warning when the density field the op was given is what limits it and at least half of "count" was placed.',
    hint: 'the message names the rules that rejected most candidates: lower "gap" / the margins, enlarge "area", reduce "count", or use smaller templates',
  },
  [SHAPE_CODES.W_CLEARANCE_LOW]: {
    level: 'warn',
    summary: `A clearance below the minimum corridor (${MIN_CORRIDOR}) was asked for: validation will report narrow passages or sealed gaps.`,
    hint: `keep gap and the margins at ${MIN_CORRIDOR} or more (the default); a denser look comes from grouped rocks: one massif / ragged shape is one rock group`,
  },
  [SHAPE_CODES.W_SCATTER_BUDGET]: {
    level: 'warn',
    summary: 'scatter stopped early because the map (or the batch) reached its obstacle budget.',
    hint: 'use fewer, larger shapes; the server unions every obstacle at startup (budget 1500 per map, 5000 shapes per batch)',
  },
  [SHAPE_CODES.W_GATE_NARROW]: {
    level: 'warn',
    summary: `An arc gate is narrower than the minimum corridor (${MIN_CORRIDOR}); it was built as asked.`,
    hint: `a gate under ${MIN_CORRIDOR} units is a wall for most actors: widen it, or accept that validation reports it (reach.narrow_passage)`,
  },
  [SHAPE_CODES.E_GATE]: {
    level: 'error',
    summary: 'An arc gate cannot be placed (its "cross" does not meet the circle of the arc, or the gates leave nothing of it).',
    hint: 'a gate takes exactly one of deg, toward, cross; a "cross" target must cross the circle of radius r around the arc centre: move the centre, change r, or use deg',
  },
  [SHAPE_CODES.E_RING_VERTICES]: {
    level: 'error',
    summary: 'A circle or contour shape has more vertices than the budget of 240 once rounded to whole numbers (a ring over 250 is refused by the client).',
    hint: 'raise "step" (degrees per segment; the message names the smallest value that fits), or split the shape into several shapes',
  },
  [SHAPE_CODES.E_RING_COLLAPSED]: {
    level: 'error',
    summary: 'A circle or contour shape collapses to fewer than 3 distinct vertices when rounded to whole numbers.',
    hint: 'the shape is too small for whole-number world coordinates: enlarge the radii or the distances between the corners',
  },
});
