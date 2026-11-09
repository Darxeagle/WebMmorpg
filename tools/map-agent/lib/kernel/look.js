// The vocabulary of the parchment map look: ONE place for the kinds, the default heights and the limits that the ops, the validators and the preview share.
//
// The CLIENT is the truth for what a kind looks like and how tall it is: the tables below mirror `CLASS_OF_KIND` and the `DEFAULTS` heights of
// clientGodot/src/world/object_zones.gd, and tests/look.drift.test.js reads that file and fails when they differ. The ops never write these defaults
// into a map: an obstacle gets a `heightCm` only when the author gives one, and the client applies its own default by kind. The table is knowledge for the
// preview and the validators ("what height will this mass have").
//
// Source fields (see doc/shapes.js): `heightCm` (integer 1..MAX_HEIGHT_CM, any obstacle except a Hole) and `depthCm` (integer in DEPTH_RANGE, a Hole only).
// The compile maps them to the client keys `height` / `depth`. A drawn-only obstacle (no walking, no sight, only a picture) is `passable: true` +
// `shootThrough: true`; a Hole is always one. The client has ONE look (parchment), so the map-level key `look` is optional: absent, `""` and a stale `default` all
// mean parchment (effectiveLook); the key is set by the optional op `look.set`; `init` writes no look.

import { VERTEX_LIMIT } from './limits.js';

/** The looks the toolkit knows, with what the toolchain does for each: `baked` = the client bakes a tile pyramid for it (lib/bake). */
const LOOKS = Object.freeze({ parchment: Object.freeze({ baked: true }) });

/** The ids of the looks the toolkit knows (the map-level `look`). `''` = none stated, which is the same as `parchment` (see effectiveLook). */
export const LOOK_IDS = Object.freeze(Object.keys(LOOKS));

/** The looks the client bakes (a graded top-down look). A map whose compiled `look` is not listed here has no bake. */
export const BAKED_LOOKS = Object.freeze(LOOK_IDS.filter((id) => LOOKS[id].baked));

/** The look that new maps are designed with, and the one a map without a `look` has. */
export const DEFAULT_LOOK = 'parchment';

/** A stale explicit `look` value of the time when the client had a second look: it is read as parchment (validation stays tolerant, no map fails over it). */
const LEGACY_DEFAULT_LOOK = 'default';

/**
 * The look a map really has: the client draws only the parchment look, so a map without a `look` (absent, not a string or `""`) and one with the stale value `default` are
 * parchment. Any other string is returned as written (an unknown look is not baked: BAK-004).
 * @param {unknown} look the map-level `look` (source model or compiled client file)
 * @returns {string}
 */
export function effectiveLook(look) {
  if (typeof look !== 'string' || look === '' || look === LEGACY_DEFAULT_LOOK) return DEFAULT_LOOK;
  return look;
}

/** The kind of a cut-out: a drawn-only obstacle polygon that cuts a hole into the masses below it (a door, a courtyard, a pond). */
export const HOLE_KIND = 'Hole';

/** The obstacle kind labels the look gives a meaning to (the label is free text; these draw as masses of their class, a `Hole` as a cut). */
export const LOOK_KINDS = Object.freeze(['Building', 'Wall', 'Fence', 'Rock', 'Cliff', HOLE_KIND]);

/** What a Hole is for (the `role` that `hole.add` stamps). */
export const HOLE_ROLES = Object.freeze(['door', 'room', 'recess', 'window', 'yard']);

/** The tallest mass in centimetres (50 m): `heightCm` is an integer 1..MAX_HEIGHT_CM. */
export const MAX_HEIGHT_CM = 5000;

/** The level of a Hole's floor in centimetres, measured UP from the ground (0 = ground level, +200 = a floor 2 m above it, -150 = a pit 1.5 m below): `depthCm` is an integer in this range. */
export const DEPTH_RANGE = Object.freeze({ min: -2000, max: 2000 });

/** A drawn mass or hole with more vertices than this is refused (the map-wide vertex limit). */
export const LOOK_VERTEX_LIMIT = VERTEX_LIMIT;

/** The default height (centimetres) of an obstacle by its LOWER-CASE kind word; mirrors HEIGHT_BY_KIND of the client. */
export const HEIGHT_BY_KIND = Object.freeze({ building: 500, house: 500, temple: 500, wall: 350, fence: 120, rock: 400, cliff: 600 });

/** The default height by kind CLASS (the class an unlisted kind falls into); mirrors HEIGHT_BY_CLASS of the client. */
export const HEIGHT_BY_CLASS = Object.freeze({ building: 500, wall: 350, rock: 400, cliff: 600 });

/** The kind classes that are drawn as masses (a floor and a hole are not). */
const MASS_CLASSES = new Set(['building', 'wall', 'rock', 'cliff']);
/** The kind classes that stop walking as a house or a wall do (the ones look.mass_mismatch and the lookdiff layer compare: rocks and cliffs are not). */
const WALL_CLASSES = new Set(['building', 'wall']);
/** The words (lower case) of the kinds of an INVISIBLE blocker that are no wall of a building: water edges and plain barriers (the picture never has a counterpart). */
export const NON_MASS_BARRIER_WORDS = Object.freeze(['water', 'barrier']);

/** True for a kind class that is drawn as a mass: building | wall | rock | cliff. @param {string} cls */
export const isMassClass = (cls) => MASS_CLASSES.has(cls);

/** True for a kind class that is a building or a wall (an unknown kind is a building, like in the client). @param {string} cls */
export const isWallClass = (cls) => WALL_CLASSES.has(cls);

/** True for the kind label of a cut-out (`Hole`, case-insensitive): the ONE test of "is this a Hole". @param {unknown} kind */
export const isHoleKind = (kind) => typeof kind === 'string' && kind.toLowerCase() === 'hole';

/** The two obstacle flags that make an obstacle DRAWN-ONLY (a picture that blocks nothing; a Hole is always one). A fresh object each call. */
export const drawnOnlyFlags = () => ({ passable: true, shootThrough: true });

/** The default heights of the five kinds as one sentence for param texts: 'Building 500, Wall 350, Fence 120, Rock 400, Cliff 600' (built from HEIGHT_BY_KIND, so it cannot drift). */
export const DEFAULT_HEIGHTS_TEXT = ['Building', 'Wall', 'Fence', 'Rock', 'Cliff'].map((k) => k + ' ' + HEIGHT_BY_KIND[k.toLowerCase()]).join(', ');

/** The class of a LOWER-CASE kind word; every other word is a `building`. Mirrors KIND_CLASSES of the client. */
export const KIND_CLASSES = Object.freeze({ wall: 'wall', fence: 'wall', rock: 'rock', cliff: 'cliff', room: 'room', interior: 'room', floor: 'room', courtyard: 'courtyard', hole: 'hole' });

/** The class of a kind label (case-insensitive): building | wall | rock | cliff | room | courtyard | hole. @param {unknown} kind */
export function kindClass(kind) {
  const word = typeof kind === 'string' ? kind.toLowerCase() : '';
  return KIND_CLASSES[word] ?? 'building';
}

/**
 * The height in centimetres the client gives an obstacle of `kind` that carries no `heightCm`: its own word first (a fence is lower than a wall), else its class
 * (an unknown kind is a building). A floor (room, courtyard) and a Hole have none: 0.
 * @param {unknown} kind
 * @returns {number}
 */
export function defaultHeightCm(kind) {
  const cls = kindClass(kind);
  if (cls === 'room' || cls === 'courtyard' || cls === 'hole') return 0;
  const word = typeof kind === 'string' ? kind.toLowerCase() : '';
  return HEIGHT_BY_KIND[word] ?? HEIGHT_BY_CLASS[cls] ?? 500;
}

/** True for a valid look id (`parchment`). The empty string (no look stated) and the stale `default` are tolerated by effectiveLook but are not look ids. @param {unknown} id */
export const isKnownLook = (id) => typeof id === 'string' && LOOK_IDS.includes(id);

/** True for a valid `heightCm`: an integer 1..MAX_HEIGHT_CM. @param {unknown} v */
export const isHeightCm = (v) => Number.isInteger(v) && v >= 1 && v <= MAX_HEIGHT_CM;

/** True for a valid `depthCm`: an integer within DEPTH_RANGE. @param {unknown} v */
export const isDepthCm = (v) => Number.isInteger(v) && v >= DEPTH_RANGE.min && v <= DEPTH_RANGE.max;
