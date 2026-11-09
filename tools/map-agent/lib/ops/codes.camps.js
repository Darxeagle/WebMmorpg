// Diagnostic codes of the paint ops (paint.rings, paint.patches) and of the camp placer (camp.place): OPS-170..179.
// OWNER: G2. OPS-022 (camp.place found no position) is registered by codes.shapes.js (G1's file, SHAPE_CODES.E_NO_CAMP_POSITION); camp.place raises it from there.
// Imported by the defs files that raise these codes (defs/paint.js, defs/camp.js).

import { registerOpsCodes } from './codes.js';

export const CAMP_CODES = Object.freeze({
  W_BANDING: 'OPS-170',
  I_PAINT_CLIPPED: 'OPS-171',
  I_GRADIENT_SHORT: 'OPS-172',
  W_CONTOUR_BIG: 'OPS-173',
  I_PATCH_CELLS: 'OPS-174',
  W_CAMP_BROKEN: 'OPS-175',
  E_CAMP_REQUEST: 'OPS-176',
  W_CAMP_PAINT: 'OPS-177',
});

registerOpsCodes({
  [CAMP_CODES.W_BANDING]: {
    level: 'warn',
    summary: 'A gradient has a colour step above maxDeltaE between two neighbouring bands: the bands will be visible as stripes.',
    hint: 'raise "steps" (or use "auto"), bring the palette anchors closer in colour, or accept contour bands by raising maxDeltaE',
  },
  [CAMP_CODES.I_PAINT_CLIPPED]: {
    level: 'info',
    summary: 'A paint area reached beyond the territory and was clipped to it (ground painted outside is never seen).',
  },
  [CAMP_CODES.I_GRADIENT_SHORT]: {
    level: 'info',
    summary: 'A gradient has fewer bands than the colours asked for: the shape is too small for the depth, or the bands would be narrower than 12 units.',
    hint: 'give the gradient less depth, or a larger area, or fewer "steps"; "details" says how many bands exist',
  },
  [CAMP_CODES.W_CONTOUR_BIG]: {
    level: 'warn',
    summary: 'The ragged contour amplitude is as large as the band width, so neighbouring bands may pinch or touch.',
    hint: 'use "ragged.amp" below half the band width (depth / bands), or a larger depth',
  },
  [CAMP_CODES.I_PATCH_CELLS]: {
    level: 'info',
    summary: 'paint.patches made its cells larger than asked so the biome stays under 400 cells.',
  },
  [CAMP_CODES.W_CAMP_BROKEN]: {
    level: 'warn',
    summary: 'A camp that was kept where it is no longer satisfies a rule of the request (cover, clearance, spacing, silhouette or free room).',
    hint: 'camps never move on their own: reroll it (reroll: ["<name>"]), pin a new place with "at", or move what it clashes with',
  },
  [CAMP_CODES.E_CAMP_REQUEST]: {
    level: 'error',
    summary: 'camp.place cannot work with this request (a camp name twice, a direction that leaves no room, a pinned camp outside the territory, an unknown family).',
    hint: 'check the "camps" list: names must be unique, "dir"/"within" must leave room inside the territory, "at" must lie inside it',
  },
  [CAMP_CODES.W_CAMP_PAINT]: {
    level: 'warn',
    summary: 'The ground paint around or inside a camp could not be built (the area is too small for the gradient, or it was fully clipped away).',
    hint: 'give the halo / clearing less depth, or leave the "paint" option out',
  },
});
