// Diagnostic codes of structures, buildings and settlements: OPS-120..139.
// OWNER: S. Register with registerOpsCodes (a row may carry a default `hint`); nobody else edits this file. Imported by defs/index.js.
//
//   walls, fences, rooms, corridors   OPS-120 .. 123, 128, 130, 133
//   buildings                         OPS-124, 125, 127, 129
//   settlements                       OPS-126, 134 (OPS-135 is free)
//   the gap guard (after every op)    OPS-131, 132

import { registerOpsCodes } from './codes.js';

export const STRUCTURE_CODES = Object.freeze({
  E_GAP_PLACE: 'OPS-120',
  E_PATH: 'OPS-121',
  W_GAP_NARROW: 'OPS-122',
  W_GAPS_MERGED: 'OPS-123',
  E_BUILDING_FIT: 'OPS-124',
  I_BUILDING_SNAPPED: 'OPS-125',
  E_NO_FIT: 'OPS-126',
  W_HUT: 'OPS-127',
  E_SIDE: 'OPS-128',
  I_RUIN: 'OPS-129',
  I_GUARDS: 'OPS-130',
  W_SEALED_GAP: 'OPS-131',
  I_NARROW_GAP: 'OPS-132',
  I_GAP_MOVED: 'OPS-133',
  W_SLOT_SKIPPED: 'OPS-134',
});

registerOpsCodes({
  [STRUCTURE_CODES.E_GAP_PLACE]: {
    level: 'error',
    summary: 'A gap (gate, door) of a wall, fence or room cannot be placed: the position does not resolve on the path, or two position keys were given.',
    hint: 'give each gap exactly ONE position key: dist, t (0..1), near (a point), dir (N NE E SE S SW W NW) or angle (degrees) from the outline centre, or edge (+ along); dir and angle need a closed outline (outline), not a path',
  },
  [STRUCTURE_CODES.E_PATH]: {
    level: 'error',
    summary: 'The path or outline of a structure is unusable: shorter than the thickness, not one connected ring, or it left nothing to build.',
    hint: 'give a path of at least 2 distinct points longer than the thickness, or an outline that is one connected area; check the numbers with a polygon.add of the same shape',
  },
  [STRUCTURE_CODES.W_GAP_NARROW]: {
    level: 'warn',
    summary: 'A gate, door or gap is narrower than the minimum corridor (75): it was built as asked, validation will flag it too.',
    hint: 'use width 75 or more (90 is the default) unless the narrow opening is the point; people cannot pass a gap under about 55 after the navmesh padding',
  },
  [STRUCTURE_CODES.W_GAPS_MERGED]: {
    level: 'warn',
    summary: 'Two gaps of the same wall overlap and were merged into one opening.',
    hint: 'move one of them (dist / t / near) or drop it; the merged opening is as wide as both together',
  },
  [STRUCTURE_CODES.E_BUILDING_FIT]: {
    level: 'error',
    summary: 'A building is too small for its door: the front needs at least two wall cells besides the doorway.',
    hint: 'make the building larger (the message names the smallest size that fits) or the door narrower; a house of 175 x 175 with a 75 door always fits',
  },
  [STRUCTURE_CODES.I_BUILDING_SNAPPED]: {
    level: 'info',
    summary: 'A building size or door width was snapped to whole cells of the grid (so the doorway sits exactly in the middle of the front).',
  },
  [STRUCTURE_CODES.E_NO_FIT]: {
    level: 'error',
    summary: 'The named buildings do not fit inside the settlement wall with the required clear streets; the message says which radius would.',
    hint: 'raise the radius to the figure in the message, make the buildings smaller, drop one, or pass onFail: "skip" to build the ones that fit',
  },
  [STRUCTURE_CODES.W_HUT]: {
    level: 'warn',
    summary: 'A building smaller than a full house (175 x 175) is an open hut: the 75 door leaves only corner stubs of wall.',
    hint: 'use size 175 or more for a house that reads as closed; keep the small size for a hut, a shrine or a ruin',
  },
  [STRUCTURE_CODES.E_SIDE]: {
    level: 'error',
    summary: 'A door of a room is outside its side (offset or width too large) or the room has no usable side.',
    hint: 'keep offset + width/2 inside the side length minus the wall thickness; sides are N E S W of the room before rotation (N = local top)',
  },
  [STRUCTURE_CODES.I_RUIN]: {
    level: 'info',
    summary: 'A ruin breach was widened to the minimum run (3 cells = 75 units) or fewer breaches fit than requested.',
  },
  [STRUCTURE_CODES.I_GUARDS]: {
    level: 'info',
    summary: 'GateGuard points were created: the server spawns one guard NPC per GateGuard point for every Guard-type NPC template of the map.',
  },
  [STRUCTURE_CODES.W_SEALED_GAP]: {
    level: 'warn',
    summary: 'A new obstacle leaves a gap to another obstacle that looks open but is sealed in the navmesh (narrower than twice the padding).',
    hint: 'close the gap (overlap the obstacles) or open it to 75 or more; validate would report it as obst.sealed_gap',
  },
  [STRUCTURE_CODES.I_NARROW_GAP]: {
    level: 'info',
    summary: 'A new obstacle leaves a gap to another obstacle that is passable but narrower than the minimum corridor (75).',
    hint: 'open it to 75 or more or close it; validate would report it as reach.narrow_passage',
  },
  [STRUCTURE_CODES.I_GAP_MOVED]: {
    level: 'info',
    summary: 'A gap near a sharp corner of the wall was moved along the wall (or widened) so that its clear width stays what was asked.',
  },
  [STRUCTURE_CODES.W_SLOT_SKIPPED]: {
    level: 'warn',
    summary: 'A building slot of a settlement did not fit and was skipped (onFail: "skip").',
    hint: 'raise the radius (details.capacity has an estimate) or drop the slot from the list',
  },
});
