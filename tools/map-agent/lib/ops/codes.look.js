// Diagnostic codes of the parchment look vocabulary (heightCm, depthCm, drawnOnly, hole.add, look.set): OPS-190..199.
// Register with registerOpsCodes; imported by defs/index.js. OPS-196..199 are reserved for the look pieces that follow (building.add look mode ...).
//
//   OPS-190  a height or depth out of range, or given to a shape that cannot take it (a Hole has no height, only a Hole has a depth)
//   OPS-191  `drawnOnly` contradicts an explicit flag (passable / shootThrough false, or invisible)
//   OPS-192  hole.add over no mass: nothing below the hole is cut away (info)
//   OPS-193  look.set with a look the toolkit does not know
//   OPS-194  a drawn mass or hole over the vertex budget
//   OPS-195  road.area: a layer of the road stack vanishes inside a thin outline (info)

import { registerOpsCodes } from './codes.js';
import { LOOK_IDS, MAX_HEIGHT_CM, DEPTH_RANGE, LOOK_VERTEX_LIMIT } from '../kernel/look.js';

export const LOOK_CODES = Object.freeze({
  E_RANGE: 'OPS-190',
  E_DRAWN_FLAGS: 'OPS-191',
  I_HOLE_NO_MASS: 'OPS-192',
  E_UNKNOWN_LOOK: 'OPS-193',
  E_VERTEX_BUDGET: 'OPS-194',
  I_ROAD_AREA_THIN: 'OPS-195',
});

registerOpsCodes({
  [LOOK_CODES.E_RANGE]: {
    level: 'error',
    summary: 'A heightCm or depthCm is out of range, or sits on a shape that cannot take it: heightCm is a whole number 1..' + MAX_HEIGHT_CM + ' on a mass (never on a Hole); depthCm is a whole number ' + DEPTH_RANGE.min + '..' + DEPTH_RANGE.max + ' on a Hole only.',
    hint: `heightCm: whole centimetres from 1 to ${MAX_HEIGHT_CM} (a 6 m house is 600), not on a Hole; depthCm: whole centimetres from ${DEPTH_RANGE.min} to ${DEPTH_RANGE.max}, only on kind "Hole" (hole.add); leave heightCm out to get the default height of the kind`,
  },
  [LOOK_CODES.E_DRAWN_FLAGS]: {
    level: 'error',
    summary: 'drawnOnly stores passable: true and shootThrough: true, so it cannot be combined with passable: false, shootThrough: false or invisible: true.',
    hint: 'drawnOnly: true alone makes a picture that blocks nothing; for a mass that blocks and is drawn leave drawnOnly out, for a barrier nobody sees use invisible: true instead',
  },
  [LOOK_CODES.I_HOLE_NO_MASS]: {
    level: 'info',
    summary: 'A Hole made by hole.add lies over no drawn mass: nothing below it is cut away, so it only paints its own floor.',
    hint: 'draw the mass first (polygon.add with heightCm, above the hole in the batch) or move the hole onto it; a courtyard or a pond on bare ground is fine',
  },
  [LOOK_CODES.E_UNKNOWN_LOOK]: {
    level: 'error',
    summary: 'look.set names a look the toolkit does not know.',
    hint: `use one of: ${LOOK_IDS.map((id) => `"${id}"`).join(', ')}, or "" to remove the look from the map (a map without a look is parchment)`,
  },
  [LOOK_CODES.E_VERTEX_BUDGET]: {
    level: 'error',
    summary: `A drawn mass or hole has more than ${LOOK_VERTEX_LIMIT} vertices: the client builds every one of them into the picture and the map file limit is ${LOOK_VERTEX_LIMIT} per shape.`,
    hint: 'use fewer points: a larger step on a circle or contour, a smaller n on a blob, or split the outline into two shapes',
  },
  [LOOK_CODES.I_ROAD_AREA_THIN]: {
    level: 'info',
    summary: 'A road.area outline is thinner than the layer insets: the body and / or the core of the stack vanish inside it and are skipped (the shoulder is always painted).',
    hint: 'use a bigger polygon, or a smaller "width" (the insets are 12 % and 24 % of it) for an area that is narrower than a road',
  },
});
