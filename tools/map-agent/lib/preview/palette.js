// Every colour, alpha and ramp the preview uses, in ONE place.
//
// The base picture is "what the player sees" (ground colours in painter order, obstacles, the client's clear
// colour where nothing is painted) and the design overlays (zones, points, territory, navmesh, heat ...) sit on
// top in colours that never occur as ground. The reference client is the Godot one (clientGodot): its default
// clear colour is project.godot `default_clear_color` (0.047, 0.051, 0.063).

import { parseColor, mixColors, toHex } from '../kernel/color.js';
import { DEFAULT_OBSTACLE_COLOR } from '../doc/shapes.js';
import { isSpawnish, isHomePoint } from '../kernel/contract.js';
import { seedFromString } from '../kernel/rng.js';

/** Colour shown where no ground is painted (Godot default_clear_color). */
export const CLIENT_CLEAR = Object.freeze([12, 13, 16]);
/** Gutter / canvas background around the map window. */
export const GUTTER_BG = Object.freeze([24, 24, 30]);
export const GUTTER_TEXT = Object.freeze([226, 226, 232]);
export const DEFAULT_OBSTACLE = Object.freeze(parseColor(DEFAULT_OBSTACLE_COLOR));
/** Colour used for a colour string we cannot parse. */
export const BAD_COLOUR = Object.freeze([128, 128, 128]);

export const WALKABLE = Object.freeze([80, 255, 140]);
export const UNPAINTED = Object.freeze([255, 0, 255]);
export const UNREACHABLE = Object.freeze([255, 0, 255]);
export const SKIPPED = Object.freeze([255, 70, 70]);
export const HIGHLIGHT = Object.freeze([255, 235, 59]);
export const TERRITORY_LINE = Object.freeze([255, 255, 255]);
export const LABEL_TEXT = Object.freeze([255, 240, 150]);
export const ROAD_LINE = Object.freeze([255, 255, 255]);
export const OUTLINE_RAW = Object.freeze([255, 123, 123]);
/** Invisible barriers (blocks, never drawn in game) and shoot-through obstacles: a cyan that never occurs as ground. */
export const BARRIER = Object.freeze([70, 210, 255]);
/** The decor layer's footprint outlines, by what the prop does: stops walking and shots / stops walking, shots pass / walk through. */
export const DECOR_SOLID = Object.freeze([255, 150, 50]);
export const DECOR_SHOT = Object.freeze([255, 225, 90]);
export const DECOR_SOFT = Object.freeze([150, 255, 215]);
/** The outline of a forest massif in the forest layer (a light green that stays readable on the dark forest floor). */
export const FOREST_LINE = Object.freeze([140, 205, 110]);
/** Share of the forest colour that the forest floor keeps (the rest is black): the floor under the crowns reads dark. */
export const FOREST_FLOOR_KEEP = 0.5;
/** The outline of a bushes thicket (a pale yellow-green, lighter than the forest outline: it stays readable on the light, translucent thicket tint and on the ground). */
export const BUSHES_LINE = Object.freeze([205, 235, 140]);
/** A thicket is walkable ground: its tint is the bush colour lightened by this share (towards white) and drawn with this alpha, so the ground still shows through. */
export const BUSHES_FLOOR_LIGHTEN = 0.15;
export const BUSHES_FLOOR_ALPHA = 0.55;

/**
 * The schematic parchment look (layers `look`, `lookdiff`). The masses use the authored colour; an obstacle without one gets the tone the CLIENT gives its kind class
 * (KIND_STYLES `roof` of footprint_mesh_builder.gd). A hole floor with no colour takes the client's HOLE_DEFAULT_COLORS (a pit is darker earth, a raised floor a floor tone);
 * a hole at ground level with no colour is an opening to the ground and is not filled.
 */
export const LOOK_TONES = Object.freeze({
  building: parseColor('#816b46'),
  wall: parseColor('#5c4125'),
  rock: parseColor('#786d4e'),
  cliff: parseColor('#756b4d'),
  room: parseColor('#877049'),
  courtyard: parseColor('#8b7d52'),
});
export const HOLE_FLOOR_PIT = Object.freeze(parseColor('#745f3c'));
export const HOLE_FLOOR_RAISED = Object.freeze(parseColor('#9a8558'));
/** The ink of the hand-drawn outlines in the parchment look (the client's `line` colour). */
export const LOOK_INK = Object.freeze(parseColor('#2a1a0a'));
/** The drop shadow of a mass: the polygon shifted south-east (+x, +y) by this share of its height in centimetres (world units), black at this alpha. */
export const SHADOW_SHIFT_PER_CM = 0.05;
export const SHADOW_ALPHA = 0.25;
/** The text of a height / depth label. */
export const LOOK_LABEL_TEXT = Object.freeze([255, 244, 200]);
/** The hatch of the drawn-versus-collision mismatch (lookdiff): a pink that never occurs as ground or as an overlay. */
export const MISMATCH = Object.freeze([255, 70, 190]);

export const DIFF_ADDED =Object.freeze([60, 230, 90]);
export const DIFF_REMOVED = Object.freeze([255, 70, 70]);
export const DIFF_CHANGED = Object.freeze([255, 200, 40]);

export const ISSUE_COLOURS = Object.freeze({ error: [255, 60, 60], warn: [255, 160, 40], info: [90, 170, 255] });

/** How much the area outside the territory is darkened (1 = unchanged). */
export const OUTSIDE_DIM = 0.45;

/** Alphas of the overlay layers. */
export const ALPHA = Object.freeze({ zoneFill: 0.16, zoneLine: 0.95, navFill: 0.22, navLine: 0.9, heat: 0.66, grid: 0.14, gridMajor: 0.28, unpainted: 0.6 });

const KIND_PALETTE = Object.freeze([
  '#ff6347', '#48d1cc', '#ba55d3', '#ffd700', '#32cd32', '#1e90ff', '#ff8c00', '#c71585', '#00ced1', '#9acd32', '#f08080', '#8a2be2',
].map((h) => parseColor(h)));

/** A stable overlay colour for a zone/point kind: the same kind always gets the same colour, whatever else changes. */
export function kindColor(kind) {
  return KIND_PALETTE[seedFromString(kind ?? '') % KIND_PALETTE.length];
}

/**
 * Colour and dot radius (px) of a point marker: Spawn is white and big, NPC homes cyan, everything else by kind.
 * @param {{ name?: string, kind?: string }} point
 */
export function pointStyle(point) {
  if (isSpawnish(point)) return { color: [255, 255, 255], radius: 4.5, role: 'spawn' };
  if (isHomePoint(point)) return { color: [0, 230, 255], radius: 3, role: 'home' };
  return { color: kindColor(point?.kind ?? ''), radius: 3, role: 'point' };
}

const HEAT_STOPS = Object.freeze([[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]]);

/** Viridis-like ramp: t 0 (near the origin) .. 1 (farthest). */
export function heatColor(t) {
  const f = Math.max(0, Math.min(0.999999, t)) * (HEAT_STOPS.length - 1);
  const i = Math.floor(f);
  return mixColors(HEAT_STOPS[i], HEAT_STOPS[i + 1], f - i);
}

/** Darker edge colour for a filled obstacle. */
export function edgeOf(color) {
  return mixColors(color, [0, 0, 0], 0.45);
}

export { toHex };
