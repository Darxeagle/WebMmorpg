// Diagnostic codes of water, barriers and road routing: OPS-140..159.
// OWNER: W. Register with registerOpsCodes (a row may carry a default `hint`); nobody else edits this file. Imported by defs/index.js.
//
// The level of a row is authoritative (the number says nothing about it). Water is ground paint only: nothing here is about blocking water
// except the barrier op (OPS-141, OPS-147) and the openings (crossings) a barrier needs.

import { registerOpsCodes } from './codes.js';

export const WATER_CODES = Object.freeze({
  E_CROSSING: 'OPS-140',
  I_BARRIER_SIGHT: 'OPS-141',
  W_RIVER_BEND: 'OPS-142',
  W_CROSSING_BEND: 'OPS-143',
  W_CROSSING_NARROW: 'OPS-144',
  W_CROSSING_CLOSE: 'OPS-145',
  I_RIVER_END: 'OPS-146',
  W_BARRIER_CLOSED: 'OPS-147',
  E_ROUTE_NONE: 'OPS-148',
  W_ROUTE_SQUEEZED: 'OPS-149',
  W_ROUTE_DETOUR: 'OPS-150',
  I_ROUTE_SNAPPED: 'OPS-151',
  I_RIVER_RUNS: 'OPS-152',
  W_CROSSING_DRY: 'OPS-153',
});

registerOpsCodes({
  [WATER_CODES.E_CROSSING]: {
    level: 'error',
    summary: 'A river or lake crossing cannot be placed (its position does not resolve on the water, or its two ends are the same point).',
    hint: 'give the crossing exactly one position: t (0..1 along the river), dist (arc length), near (a point or @ref: it is projected onto the river) or road (an @road that crosses the river); a lake crossing needs two different points from and to',
  },
  [WATER_CODES.I_BARRIER_SIGHT]: {
    level: 'info',
    summary: 'What a barrier does: it stops walking (a hole in the navmesh); with shootThrough (the default) shots and aimed skills pass over it, without it they are stopped too.',
    hint: 'keep the barrier thin and leave crossings open; pass shootThrough: false when skills with an aim point must not be cast across the water',
  },
  [WATER_CODES.W_RIVER_BEND]: {
    level: 'warn',
    summary: 'The river bends tighter than half its width: the painted strip folds over itself there.',
    hint: 'lower the meander amplitude, raise its wavelength, or move the control points of the path further apart',
  },
  [WATER_CODES.W_CROSSING_BEND]: {
    level: 'warn',
    summary: 'A crossing sits on a sharp bend of the river: the opening is a straight strip and will not follow the water.',
    hint: 'move the crossing to a straighter stretch of the river (change t / dist / near)',
  },
  [WATER_CODES.W_CROSSING_NARROW]: {
    level: 'warn',
    summary: 'A crossing is narrower than the minimum corridor (75): validation will report the barrier opening as a narrow passage.',
    hint: 'use a crossing width of at least 75 (the default is 90)',
  },
  [WATER_CODES.W_CROSSING_CLOSE]: {
    level: 'warn',
    summary: 'Two crossings of one river or lake are closer than their widths: their openings overlap.',
    hint: 'move one of the crossings along the river, or merge them into one wider crossing',
  },
  [WATER_CODES.I_RIVER_END]: {
    level: 'info',
    summary: 'A river end stays inside the territory (a rounded end, like a spring or a pond).',
    hint: 'if the river should leave the map, end the path beyond the territory edge or within the run-off distance of it (edge: "run-off" extends it by itself)',
  },
  [WATER_CODES.W_BARRIER_CLOSED]: {
    level: 'warn',
    summary: 'The crossings reference of a barrier matches no ford or bridge shape: the barrier has no opening from it.',
    hint: 'point crossings at the river or lake feature that has crossings (e.g. "@ashen-river"); a feature without crossings leaves the barrier closed on purpose',
  },
  [WATER_CODES.E_ROUTE_NONE]: {
    level: 'error',
    summary: 'road.route found no walkable route between two of the stops.',
    hint: 'a wall or water separates them: open a crossing (ford/bridge) or a gate first, or lower the margin; "query path" shows which regions the points are in',
  },
  [WATER_CODES.W_ROUTE_SQUEEZED]: {
    level: 'warn',
    summary: 'road.route could not keep the requested clearance everywhere: the route squeezes through a narrow place.',
    hint: 'lower margin if that is fine, or widen the gap (gate, ford, bridge) the road passes through',
  },
  [WATER_CODES.W_ROUTE_DETOUR]: {
    level: 'warn',
    summary: 'The routed road is much longer than the straight line between its stops (a long detour around obstacles).',
    hint: 'check the order of the ops (the road sees only obstacles above it), or open a nearer crossing',
  },
  [WATER_CODES.I_ROUTE_SNAPPED]: {
    level: 'info',
    summary: 'A road stop lies too close to an obstacle for the requested clearance: the road starts or ends at the nearest free ground and a short link joins it to the stop.',
    hint: 'move the stop away from the obstacle, or lower margin',
  },
  [WATER_CODES.I_RIVER_RUNS]: {
    level: 'info',
    summary: 'The river leaves the territory and comes back: every part inside is drawn.',
    hint: 'if that is not intended, move the control points so the river stays inside, or end it at the edge',
  },
  [WATER_CODES.W_CROSSING_DRY]: {
    level: 'warn',
    summary: 'A crossing lies (almost) completely outside the territory, so no paint and no opening were made for it.',
    hint: 'move the crossing onto the part of the river inside the territory',
  },
});
