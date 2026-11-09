// Procedural city geometry generator (Gameplay tab, driven by a City tree node's Inspector form — see
// InspectorView's city-params form / LocationsController.regenerateCity). Anchored to one Voronoi cell
// already tagged type:'city' via the world-layer (see WorldLayoutModel.zoneForCell /
// LocationsController.getField) — this module itself
// only needs the field's cell geometry ({site, points}), never WorldLayoutModel directly, so it stays a
// plain, independently-testable function of (map, field, cellIndex, params).
//
// The model (confirmed with the lead across several rounds — see the map-editor city-generation brief):
//   - The wall is NOT the cell's own polygon boundary. Its corners lie along the segments connecting
//     the cell's site (center) to each of the cell's own polygon vertices, at a PER-VERTEX pixel
//     distance from the site (`wallDistances`, one entry per vertex — not a single shared fraction
//     anymore): Wi = site + di*unit(Vi - site). Per-vertex fine-tuning also still works afterward with
//     the tool's ordinary shape-editing (move/rotate a wall segment).
//   - Walls are individual per-edge obstacle rects, not one closed polygon with a "gates" field. A gate
//     is a real gap of `gateWidth` pixels left in the middle of that edge's wall (not the whole edge
//     omitted) — see wallEdgeSegments. Every gated edge also gets 3 auto-generated POI `point`s: one
//     `Gate` marker inside the opening itself, and two `GateGuard` markers just outside it, flanking the
//     gate to either side (roughly where a pair of guard posts would stand) — see gatePointsAt.
//   - The plaza is one small `zone` (kind: 'Plaza') centered at/near the cell's own site, optionally
//     topped with a second, smaller inset `colorZone` (Round 3's `plazaPavementColor`) so the plaza
//     visibly reads as two colors, not just one field nobody can see the effect of. The plaza is City's
//     own child in the tree (see GameplayTreeAdapter, which partitions the flat MapModel.groups member
//     list by shape kind/name rather than needing a second nested-group data structure).
//   - Houses are `grid` instances (see MapModel.addGrid), `houseCount` of them, placed in a ring around
//     the plaza at `houseDistance` pixels from the site (an explicit, always-authoritative distance —
//     no more auto-computed radius) and rotated so each one's local "front" faces the plaza's site. Each
//     house spot is its own separately-selectable, hand-tunable shape — not built from one shared
//     template anymore — identified purely by the presence of a stamped `houseIndex` (0-based ring
//     position) on the grid, since grids have no `.kind` field to tag with. A spot carries its own `size`
//     (footprint in pixels, at the fixed `HOUSE_SPOT_CELL_SIZE`) plus `distanceOffset`/`angleOffsetDeg`/
//     `rotationOffsetDeg` — small per-spot nudges away from the base ring position/rotation, edited live
//     via InspectorView's own narrow per-spot form (see `houseTransformAt`, the one shared position/
//     rotation formula both this generator and that form's live offset edits go through). A regeneration
//     preserves each spot's own size/offsets by `houseIndex` (see generateCity's own reconciliation step
//     below) rather than resetting every house to a shared default — only a newly grown ring index (past
//     the old houseCount) starts fresh. Each house spot's own wall pattern (see buildPerimeterWallPattern)
//     has a real 2-cell-wide doorway punched into its front row (see openHouseDoorway) — a genuine
//     walkable gap, not just a marker — lining up with where the Entrance POI point sits just outside it.
//     Each house spot also gets two small POI `point`s alongside it — `HouseInterior` and `HouseEntrance`
//     (the latter just outside the footprint, along the spot's own "front" direction) — both stamped with
//     the same `houseIndex` so GameplayTreeAdapter can nest them under their spot. Houses (and their POI
//     points) are the CITY's own children in the tree, flat
//     siblings of the wall/tower/outskirts pieces and of the Plaza node itself (NOT nested under Plaza —
//     see GameplayTreeAdapter._cityChildren, which gives each house spot its own expandable sub-node for
//     its 2 POI points).
//   - This pass (see the map-editor world-layout-options brief) adds an OPTIONAL `buildings` field:
//     a plain `{ slotName: count }` map of named, editor-only building-slot vocabulary (e.g.
//     `{ builder_house: 2, hunter_house: 1 }`) — purely cosmetic/organizational labels for display, no
//     tie to any real game NPC/content data (no server-side system reads this). When `buildings` is
//     given and has at least one entry with a positive count, it becomes FULLY authoritative for the
//     ring: `houseCount` is ignored, and the ring's total count is the sum of every slot's count. See
//     buildingSlotList below for how a `buildings` map expands into a flat, order-stable list of slot
//     names — `Object.entries` on a plain object is insertion-order-stable in JS, so ring index i always
//     maps to the SAME slot name across regenerations given the SAME `buildings` config. Each such
//     house's grid gets an extra `buildingSlot` tag (alongside its existing `houseIndex`) naming its
//     slot — purely descriptive, read by nothing downstream but display. `buildings` absent/empty (every
//     count 0, or no entries) is the ordinary, unchanged path: a flat anonymous ring of `houseCount`
//     houses, no `buildingSlot` tag on any of them. Crucially, the houseIndex-keyed offset-preservation
//     below (preservedHouses) stays keyed PURELY by numeric ring position, with zero awareness of
//     `buildings`/`buildingSlot` — a hand-tuned spot's offsets survive a regeneration even if the
//     `buildings` composition changes what slot (if any) now sits at that same index, exactly like they
//     already survive a plain houseCount change today.
//   - Round 3 adds two more purely-cosmetic, opt-in generated pieces: `wallColor` (an extra field
//     stamped onto every wall rect, same "inert extra tag" idiom as rect.kind — no CanvasView rendering
//     hook for it any more than rect.kind/grid.color already have one, see MapModel's own header
//     comment) and `towers` (a boolean — when true, one small decorative `point` marker at EVERY wall
//     corner (the same Wi points below), regardless of whether that corner's adjoining edges are
//     gated — purely decorative, no collision/gameplay role).
//   - One "Outskirts" `zone` per wall segment, filling the leftover quad between that segment's wall
//     corners and the cell's own matching vertices (only exists when a wall corner's distance is less
//     than its vertex's full site-to-vertex length, which is the normal case) — a rounded-corner
//     "bubble" outline (see outskirtsBubblePolygon) rather than a sharp-cornered quad, reading as
//     undeveloped land just outside the wall. Every rounded corner stays strictly inside the quad's own
//     boundary (see roundedCornerPoints), so the bubble never bulges past the cell's real border into a
//     neighboring segment. Generated regardless of that segment's gate status — a gate only removes the
//     wall itself, not the space beyond it.
//   - Every generated piece (walls, towers, houses, outskirts, plaza, plaza pavement) is tagged into one
//     MapModel.groups entry for the city, so the whole thing selects/moves/deletes together — the Plaza
//     tree nesting mentioned above is purely a GameplayTreeAdapter display concern layered on top of
//     this one flat group, not a second data-level grouping.
//
// Regeneration is first-class: re-running this for a cell that already has a city group deletes and
// rebuilds every generated shape (ids always change) and keeps the same group id, just with `memberIds`
// updated to the freshly generated set. Houses are the one exception to "everything's rebuilt from
// params alone": each spot's own size/distanceOffset/angleOffsetDeg/rotationOffsetDeg is snapshotted by
// `houseIndex` before the old shapes are deleted and re-applied to the newly generated spot at that same
// index, so hand-tuning a spot in the Inspector survives a regen even though its shape id doesn't (see
// generateCity's own reconciliation step). The association between a city group and "which cell it
// belongs to" is tracked via `group.cityCellIndex` — an inert extra field the generic MapModel.groups
// primitive itself doesn't know or care about, same lightweight-extra-field idiom as rect.kind/groupId
// elsewhere in this codebase.

import { resetGeneratorGroup } from '../model/groupSnapshot.js';
import { rectToPolygon } from '../navmesh/geometry.js';

export const DEFAULT_WALL_INSET = 0.5; // only used as a fallback fraction when a vertex has no explicit pixel distance yet
export const DEFAULT_WALL_THICKNESS = 20;
export const DEFAULT_GATE_WIDTH = 80; // pixels — length of the gap left in a gated edge's wall
export const DEFAULT_HOUSE_COUNT = 6; // houses placed in a ring around the plaza
export const DEFAULT_WALL_COLOR = '#8a8a8a';
export const HOUSE_SPOT_CELL_SIZE = 25; // fixed — not a params field, not editable anywhere (see this module's header)
export const DEFAULT_HOUSE_SIZE = 300; // seeds a freshly-created spot's `size` — matches the old 3x3x100 footprint
export const DEFAULT_HOUSE_DISTANCE = 450; // seeds the ring distance — matches the old auto radius (plazaHalf 150 + footprint 300) at the other defaults
export const DEFAULT_PLAZA_SIZE = 300;
export const DEFAULT_PLAZA_COLOR = '#d8c398';
export const DEFAULT_PLAZA_PAVEMENT_COLOR = '#c9b380';
// The plaza pavement's inset relative to the plaza's own half-size — < 1 so it reads as a smaller,
// second-color square nested inside the plaza, not just an identical shape stacked on top of it.
const PLAZA_PAVEMENT_INSET_FRACTION = 0.6;

export const DEFAULT_OUTSKIRTS_COLOR = '#4a6b3d'; // muted wild-grass green — undeveloped land just outside the wall
export const DEFAULT_CITY_GROUND_COLOR = '#9c8a5e'; // packed-earth town ground, filling the whole walled interior — distinct from the wilderness green outside and from the plaza/pavement's own warmer tans
export const DEFAULT_HOUSE_FLOOR_COLOR = '#7a5230'; // warm wood-plank brown, distinct from the city ground it sits on top of
// Straight sub-segments approximating each of the 4 rounded corners — an order of magnitude higher than
// a first pass (6) so the curve reads as a smooth, continuously rounded bubble silhouette even right up
// against a sharp/acute wall-segment corner, instead of a handful of visibly straight facets.
const OUTSKIRTS_ARC_SEGMENTS = 60;

function midpoint(A, B) {
  return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
}

/** One rounded corner of the "bubble" outline: a quadratic Bezier from edge-midpoint `A` to edge-midpoint
 * `B`, using the quad's own vertex `corner` (the shared endpoint of the two edges those midpoints sit on)
 * as the curve's control point. `A` and `B` lie exactly ON the quad's own perimeter (they're plain edge
 * midpoints, never pushed outward), and a quadratic Bezier always stays within the convex hull of its
 * three control points — so this curve is provably contained inside the original quad, unlike an
 * outward-bulging arc that pushes past the real edge. Returns `segments` points covering t=[0, 1) (A
 * itself through just-before-B) — deliberately excludes t=1 (=B) since the NEXT corner's own curve
 * already supplies that shared midpoint, so concatenating every corner's points around the loop closes
 * correctly with no duplicated vertices. */
function roundedCornerPoints(A, corner, B, segments) {
  const points = [];
  for (let s = 0; s < segments; s++) {
    const t = s / segments;
    const it = 1 - t;
    points.push({
      x: Math.round(it * it * A.x + 2 * it * t * corner.x + t * t * B.x),
      y: Math.round(it * it * A.y + 2 * it * t * corner.y + t * t * B.y),
    });
  }
  return points;
}

/** The "bubble" zone filling the leftover space between one wall segment and the cell's own real
 * border — see this module's header. `Wi`/`WiNext` are that segment's two wall corners (see
 * computeWallCorners); `Vi`/`ViNext` are the cell's own matching vertices (`cell.points[i]`/`[i+1]`).
 * The quad they form (Wi -> Vi -> ViNext -> WiNext -> back to Wi) gets each of its 4 corners rounded off
 * via roundedCornerPoints — every curve starts/ends at an edge midpoint (on the quad's own perimeter) and
 * bows toward that corner's real vertex, so the result reads as a rounded blob while staying strictly
 * inside the quad's own boundary, never bulging into a neighboring segment or past the cell's true
 * border. */
function outskirtsBubblePolygon(Wi, Vi, ViNext, WiNext) {
  const mWV = midpoint(Wi, Vi);
  const mVV = midpoint(Vi, ViNext);
  const mVW = midpoint(ViNext, WiNext);
  const mWW = midpoint(WiNext, Wi);
  return [
    ...roundedCornerPoints(mWW, Wi, mWV, OUTSKIRTS_ARC_SEGMENTS),
    ...roundedCornerPoints(mWV, Vi, mVV, OUTSKIRTS_ARC_SEGMENTS),
    ...roundedCornerPoints(mVV, ViNext, mVW, OUTSKIRTS_ARC_SEGMENTS),
    ...roundedCornerPoints(mVW, WiNext, mWW, OUTSKIRTS_ARC_SEGMENTS),
  ];
}

/** Wall corner Wi = site + di*unit(Vi - site) for every vertex Vi of the cell's own Voronoi polygon —
 * see this module's header for why this (not the cell's own border) is the wall. `distances` is a
 * per-vertex list of PIXEL distances from the site (one entry per cell vertex, same order/count as
 * `cell.points`) — a missing/non-finite entry falls back to DEFAULT_WALL_INSET's fraction of that
 * vertex's own site-to-vertex length, so an un-set city still looks like the old single-`t` behavior.
 * Every distance is clamped to [0, that vertex's own site-to-vertex length] so Wi is always guaranteed
 * to lie inside the cell polygon itself (a Voronoi cell is convex and always contains its own site) —
 * anything built from these corners (wall segments, the plaza) never needs its own separate "stay
 * inside the cell" check. */
export function computeWallCorners(cell, distances = []) {
  return cell.points.map((v, i) => {
    const dx = v.x - cell.site.x, dy = v.y - cell.site.y;
    const len = Math.hypot(dx, dy) || 1;
    const requested = Number(distances[i]);
    const d = Number.isFinite(requested) ? Math.max(0, Math.min(len, requested)) : len * DEFAULT_WALL_INSET;
    return {
      x: Math.round(cell.site.x + (dx / len) * d),
      y: Math.round(cell.site.y + (dy / len) * d),
    };
  });
}

/** Every wall segment around the corner ring (wrapping), gated edges included — `gateEdges` is a list of
 * edge indices to gate (edge i connects corner i to corner (i+1) mod N); `gateWidth` is the pixel length
 * of the gap left in the middle of each gated edge, not the whole edge omitted (a real gate you can walk
 * through, not just "no wall for this entire stretch"). An edge shorter than `gateWidth` (or a falsy
 * `gateWidth`) still degrades to the old "whole edge omitted" behavior — there's no meaningful wall left
 * either side of a gap that size. */
export function wallEdgeSegments(corners, gateEdges = [], gateWidth = DEFAULT_GATE_WIDTH) {
  const gates = new Set(gateEdges);
  const segments = [];
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    if (!gates.has(i)) {
      segments.push([a, b]);
      continue;
    }
    const dx = b.x - a.x, dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!gateWidth || gateWidth >= len) continue; // gap swallows the whole edge — same as the old omit-entirely gate
    const half = (len - gateWidth) / 2;
    const ux = dx / len, uy = dy / len;
    const gapStart = { x: Math.round(a.x + ux * half), y: Math.round(a.y + uy * half) };
    const gapEnd = { x: Math.round(a.x + ux * (half + gateWidth)), y: Math.round(a.y + uy * (half + gateWidth)) };
    segments.push([a, gapStart]);
    segments.push([gapEnd, b]);
  }
  return segments;
}

const GATE_GUARD_MARGIN = 60; // px outward (away from site) beyond the wall line — clears the wall's own thickness
const GATE_GUARD_FLANK = 40; // px sideways past the gate's own half-width, clearing the gate opening itself

/** The 3 auto-generated POI points for one gated wall edge — one INSIDE the gate (at the gap's own
 * center, on the wall line), and two just outside it, flanking the opening to either side, roughly
 * where a pair of guard posts would stand. `a`/`b` are that edge's own two wall corners (see
 * computeWallCorners); `site` is the cell's own center, used only to figure out which of the two
 * perpendicular directions is "outward" (away from site) — same "flip to point away from center" trick
 * this module used for the outskirts bubble's own outward bulge before that became inward-rounding.
 * Left/Right are just consistently-generated labels tied to the edge's own a->b winding direction, not
 * a globally meaningful compass side. */
export function gatePointsAt(a, b, site, gateWidth) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len, uy = dy / len; // tangent, along the wall edge
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2; // gate center — also the edge's own midpoint
  let nx = -uy, ny = ux; // perpendicular candidate
  if (nx * (mx - site.x) + ny * (my - site.y) < 0) { nx = -nx; ny = -ny; } // flip to point outward (away from site)

  // Flank distance is relative to the GATE's own half-width (not the whole edge) — the gate is only the
  // middle `gateWidth` px of the edge (see wallEdgeSegments), so this is where the gate's own opening
  // actually ends, plus a clearance margin, not half the full wall segment.
  const flank = gateWidth / 2 + GATE_GUARD_FLANK;
  return {
    interior: { x: Math.round(mx), y: Math.round(my) },
    guardLeft: { x: Math.round(mx + nx * GATE_GUARD_MARGIN - ux * flank), y: Math.round(my + ny * GATE_GUARD_MARGIN - uy * flank) },
    guardRight: { x: Math.round(mx + nx * GATE_GUARD_MARGIN + ux * flank), y: Math.round(my + ny * GATE_GUARD_MARGIN + uy * flank) },
  };
}

// A thin obstacle rect spanning [a,b] — matches how walls already read elsewhere in this game's real
// content (a sequence
// of thin rotated rects, not one polygon). Post-generation fine-tuning uses the tool's existing
// move/rotate-handle editing on each individual wall rect, same "generator over ordinary primitives,
// then hand-editable" precedent this module's header describes for the wall as a whole.
function wallRectParams([a, b], thickness) {
  const dx = b.x - a.x, dy = b.y - a.y;
  return {
    centerX: Math.round((a.x + b.x) / 2),
    centerY: Math.round((a.y + b.y) / 2),
    width: Math.round(Math.hypot(dx, dy)),
    height: thickness,
    rotationDeg: Math.round((Math.atan2(dy, dx) * 180) / Math.PI),
  };
}

/** A simple house wall pattern: a hollow perimeter ring (walls on the border cells only) — the "simple
 * wall pattern" the house template needs, synthesized from cols/rows rather than hand-painted in the
 * generation modal (same scope-cut as the wall's own gate checkboxes: a generator default, freely
 * hand-edited afterward with the existing Walls tool). */
export function buildPerimeterWallPattern(cols, rows) {
  const walls = new Array(cols * rows).fill(false);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (row === 0 || row === rows - 1 || col === 0 || col === cols - 1) walls[row * cols + col] = true;
    }
  }
  return walls;
}

/** Clears the (up to) 2 front-row cells nearest center in `walls` (mutated in place) — a real walkable
 * doorway, not just a floating marker, at the same spot a house's Entrance POI point already sits.
 * "Front" is always row 0 in the grid's own local (pre-rotation) frame: `gridLocalToWorld` puts row 0 at
 * `localY = -height/2`, and the Entrance point's own placement (`generateCity`, below) offsets from
 * center by `(0, -frontDistance)` at rotationDeg=0 — the same "up" direction — through the identical
 * rotation transform, so the two stay aligned at any rotation, not just 0°. A house too narrow for 2
 * full cells across just opens whatever front-row cells it has (1 for a single-cell-wide house). */
export function openHouseDoorway(walls, cols) {
  const doorCells = Math.min(2, cols);
  const start = Math.max(0, Math.floor((cols - doorCells) / 2));
  for (let col = start; col < start + doorCells; col++) walls[col] = false;
}

// A small, purely decorative marker at a wall corner — no area, no collision, nothing downstream reads
// its `kind` for anything but display (see this module's header comment). A `point` (not a rect) so it
// never gets drawn/hit-tested as an obstacle alongside the real wall segments.
function towerPointsAt(corners, map, memberIds) {
  for (const corner of corners) {
    const tower = map.addPoint(corner, 'Tower', 'Tower');
    memberIds.push(tower.id);
  }
}

/** The one shared position/rotation formula for a house spot at ring position `houseIndex` (of
 * `houseCount` total, evenly spaced around the full circle) — used both by generateCity's own loop below
 * AND by InspectorView's per-spot form when a `distanceOffset`/`angleOffsetDeg`/`rotationOffsetDeg` field
 * is live-edited (which repositions the shape without a full city regen), so the two never drift apart.
 * `baseAngle` is this spot's even ring slice; `angleOffsetDeg` nudges off that before applying
 * `houseDistance + distanceOffset` pixels from `site`. Rotation faces the plaza from the ALREADY-OFFSET
 * position (hx, hy) — same atan2(dy,dx)*180/π + 90 "0°=up" convention as every other rotate-handle math
 * in this editor — so a nonzero angleOffsetDeg naturally keeps the spot facing the plaza;
 * `rotationOffsetDeg` is then added on top as a final hand-tuned nudge. */
export function houseTransformAt(site, houseIndex, houseCount, houseDistance, distanceOffset = 0, angleOffsetDeg = 0, rotationOffsetDeg = 0) {
  const baseAngle = (houseIndex / houseCount) * Math.PI * 2;
  const angle = baseAngle + (angleOffsetDeg * Math.PI) / 180;
  const distance = houseDistance + distanceOffset;
  const x = Math.round(site.x + Math.cos(angle) * distance);
  const y = Math.round(site.y + Math.sin(angle) * distance);
  const rotationDeg = Math.round((Math.atan2(site.y - y, site.x - x) * 180) / Math.PI + 90 + rotationOffsetDeg);
  return { x, y, rotationDeg };
}

/** A house spot's square footprint in pixels for a given `size` — `HOUSE_SPOT_CELL_SIZE` is fixed, so
 * `size` only ever picks the whole number of cells (`cols = rows`), same snapping `MapModel.addGrid`
 * itself would do internally. The one shared formula for this, used both by generateCity's own loop
 * (sizing a freshly created/reconciled spot's grid) and InspectorView's per-spot form (resizing a live
 * spot's grid when its Size field is edited) — see houseTransformAt's own header for why this module
 * keeps generator/live-edit math in one place rather than two copies that could drift. */
export function houseFootprintPx(size) {
  const cols = Math.max(1, Math.round(size / HOUSE_SPOT_CELL_SIZE));
  return cols * HOUSE_SPOT_CELL_SIZE;
}

/** Expands a `buildings` map ({ slotName: count }) into a flat, order-stable list of slot names — e.g.
 * `{ builder_house: 2, hunter_house: 1 }` becomes `['builder_house', 'builder_house', 'hunter_house']` —
 * so ring index `i` always names the same slot for the same `buildings` config (see this module's header
 * on why that determinism matters for the houseIndex-keyed offset-preservation below). `Object.entries`
 * on a plain object is insertion-order-stable in JS, which is what makes this deterministic across runs
 * with an unchanged `buildings` object/JSON shape. Returns `[]` for a nullish/empty map, or one with only
 * zero/negative counts — the caller (generateCity) then falls back to the ordinary flat `houseCount`
 * ring unchanged. */
export function buildingSlotList(buildings) {
  const slots = [];
  if (!buildings) return slots;
  for (const [slotName, count] of Object.entries(buildings)) {
    const n = Math.max(0, Math.round(count) || 0);
    for (let i = 0; i < n; i++) slots.push(slotName);
  }
  return slots;
}

/**
 * Generates (first run) or regenerates (subsequent runs) one city's geometry for the Voronoi cell at
 * `cellIndex` in `field` (see LocationsController.getField). Caller is responsible for only ever
 * offering cells actually tagged kind:'city' (see WorldLayoutModel.zoneForCell) — this function trusts
 * `cellIndex` and just needs `field.cells[cellIndex]`'s own site/points.
 *
 * `params`: { name, wallDistances (pixels, one per cell vertex, default ~half the site-to-vertex length
 *             per vertex), wallThickness, wallColor, gateEdges (edge indices to gate), gateWidth
 *             (pixels, default 80), towers (boolean), houseCount (default 6, placed in a ring around
 *             the plaza), houseDistance (pixels, the ring's base distance from the site for every spot —
 *             an explicit, always-authoritative value, not auto-computed), houseSize (pixels, seeds a
 *             NEW spot's own footprint only — never applied to a preserved/existing spot), plazaSize,
 *             plazaColor, plazaPavementColor, outskirtsColor, buildings (optional {slotName: count} map —
 *             when non-empty, fully replaces houseCount as the ring's count AND composition, see this
 *             module's header) }
 *
 * Returns the city's MapModel.groups entry, or null if `cellIndex` doesn't resolve to a real cell.
 */
export function generateCity(map, field, cellIndex, params = {}) {
  const cell = field.cells[cellIndex];
  if (!cell || cell.points.length < 3) return null;

  const wallThickness = Math.max(1, Math.round(params.wallThickness ?? DEFAULT_WALL_THICKNESS));
  const corners = computeWallCorners(cell, params.wallDistances ?? []);
  const gateWidth = Math.max(0, Math.round(params.gateWidth ?? DEFAULT_GATE_WIDTH));
  const segments = wallEdgeSegments(corners, params.gateEdges ?? [], gateWidth);

  // Snapshot every EXISTING house spot's own hand-tuned settings, keyed by houseIndex, before
  // resetGeneratorGroup (below) deletes them — this is how a spot's size/offsets survive a regeneration
  // instead of resetting to shared defaults every run (see this module's header). Must run before the
  // reset call, against the group as it stood at the START of this run. Only the spot's own GRID carries
  // these fields — its 2 POI points are stamped with the same houseIndex too (see below), but have no
  // size/offset fields of their own, so this must filter to `kind === 'grid'` and NOT just "has a
  // houseIndex" or it'd pick up whichever of the 3 same-houseIndex shapes it iterates last and stomp the
  // real settings with undefined.
  const preservedHouses = new Map();
  const existingGroup = map.groups.find((g) => g.cityCellIndex === cellIndex);
  if (existingGroup) {
    for (const id of existingGroup.memberIds) {
      const shape = map.findById(id);
      if (shape && map.kindOf(id) === 'grid' && shape.houseIndex !== undefined) {
        preservedHouses.set(shape.houseIndex, {
          size: shape.size,
          distanceOffset: shape.distanceOffset ?? 0,
          angleOffsetDeg: shape.angleOffsetDeg ?? 0,
          rotationOffsetDeg: shape.rotationOffsetDeg ?? 0,
        });
      }
    }
  }

  // Find this cell's existing city group (regeneration) or start a fresh one — either way, the group's
  // OLD member shapes (if any) are deleted first, since every generated shape's id is regenerated fresh
  // below. Shared with zoneListGenerator.generateZoneList's identical reset — see groupSnapshot.js's
  // resetGeneratorGroup.
  const group = resetGeneratorGroup(map, 'cityCellIndex', cellIndex, params.name || `City ${cellIndex}`);
  if (params.name) group.name = params.name;
  // Persist the exact params this run used — InspectorView's city form reads this to pre-fill its
  // fields on an already-generated city instead of resetting everything to this module's own DEFAULT_*
  // constants (see this module's header).
  group.cityParams = params;

  const memberIds = [];

  // The whole walled interior's own ground colorZone — the corners ring IS the wall polygon (see
  // computeWallCorners), so this paints the entire inside-the-walls area a distinct "town ground" tone
  // before anything else. Added first among this city's colorZones (house floors/plaza pavement below)
  // so those later, smaller colorZones correctly layer on top of it — colorZones paint in array order,
  // and all colorZones paint after every `zone` regardless of add order (see CanvasView.render), so this
  // only needs to worry about ordering against the OTHER colorZones this function adds, not the
  // plaza/outskirts zones.
  const cityGround = map.addColorZone(corners, params.cityGroundColor || DEFAULT_CITY_GROUND_COLOR);
  cityGround.name = `City Ground ${cellIndex}`;
  memberIds.push(cityGround.id);

  for (const segment of segments) {
    const wall = map.addRect({ ...wallRectParams(segment, wallThickness), name: 'Wall', ...(params.wallColor ? { color: params.wallColor } : {}) });
    memberIds.push(wall.id);
  }

  // 3 auto-generated POI points per gated edge — one inside the gate itself, two flanking it just
  // outside (see gatePointsAt's own header) — for e.g. a pair of guard posts watching the opening. Only
  // for edges actually in `gateEdges`; an out-of-range index (stale data from a since-reshaped cell with
  // fewer vertices) is skipped rather than crashing.
  for (const edgeIndex of params.gateEdges ?? []) {
    if (edgeIndex < 0 || edgeIndex >= corners.length) continue;
    const a = corners[edgeIndex];
    const b = corners[(edgeIndex + 1) % corners.length];
    const { interior, guardLeft, guardRight } = gatePointsAt(a, b, cell.site, gateWidth);
    const gate = map.addPoint(interior, `Gate ${cellIndex}-${edgeIndex}`, 'Gate');
    memberIds.push(gate.id);
    const left = map.addPoint(guardLeft, `Gate ${cellIndex}-${edgeIndex} Guard Left`, 'GateGuard');
    memberIds.push(left.id);
    const right = map.addPoint(guardRight, `Gate ${cellIndex}-${edgeIndex} Guard Right`, 'GateGuard');
    memberIds.push(right.id);
  }

  // Opt-in decorative towers at every wall corner, gated or not (see this module's header comment).
  if (params.towers) towerPointsAt(corners, map, memberIds);

  // One "Outskirts" bubble zone per wall segment (regardless of gate status — a gate only affects
  // whether that segment's wall exists, not the leftover space outside it), filling the quad between
  // that segment's two wall corners and the cell's own matching vertices — see outskirtsBubblePolygon's
  // own header. A city typically has several of these (one per wall edge), so the edge index rides
  // along in the name too, not just cellIndex — otherwise every Outskirts zone in the SAME city would
  // share one identical name, which defeats the whole point of a unique, individually referenceable
  // name (e.g. a Sheet POI/monster-camp row picking out one specific outskirts segment by name).
  for (let i = 0; i < corners.length; i++) {
    const next = (i + 1) % corners.length;
    const bubble = outskirtsBubblePolygon(corners[i], cell.points[i], cell.points[next], corners[next]);
    const outskirts = map.addZone(bubble, `Outskirts Zone ${cellIndex}-${i}`, 'Outskirts', params.outskirtsColor || DEFAULT_OUTSKIRTS_COLOR);
    memberIds.push(outskirts.id);
  }

  const half = Math.max(1, Math.round((params.plazaSize ?? DEFAULT_PLAZA_SIZE) / 2));
  const site = cell.site;
  const plazaPoints = [
    { x: site.x - half, y: site.y - half },
    { x: site.x + half, y: site.y - half },
    { x: site.x + half, y: site.y + half },
    { x: site.x - half, y: site.y + half },
  ];
  // The plaza is City's own child in the tree (see GameplayTreeAdapter — partitioned by this `kind`,
  // not a second MapModel.groups nesting level); houses (below) are flat siblings of the plaza, not its
  // children — see this module's header.
  const plaza = map.addZone(plazaPoints, `Plaza ${cellIndex}`, 'Plaza', params.plazaColor || DEFAULT_PLAZA_COLOR);
  memberIds.push(plaza.id);

  // `houseCount` house spots, each its own separately-selectable, hand-tunable grid (see this module's
  // header) — reconciled against any PREVIOUSLY generated spots at this same cell (see `preservedHouses`
  // above, captured before resetGeneratorGroup wiped them), so each spot's own size/distanceOffset/
  // angleOffsetDeg/rotationOffsetDeg survives this regeneration, keyed by `houseIndex`. An index beyond
  // the old houseCount (the ring grew) has nothing to preserve and just starts from this run's
  // houseSize/default offsets. Position/rotation for every spot (fresh or preserved) goes through the one
  // shared houseTransformAt formula, so a live offset edit in InspectorView's per-spot form reproduces
  // the exact same math as this generation loop.
  // `buildings`, when non-empty, is fully authoritative for both the ring's count AND composition (see
  // this module's header) — `houseCount` is only consulted when `buildings` is absent/empty, the
  // ordinary unchanged path. `buildingSlots[i]` (when non-empty) names index i's slot for the
  // `grid.buildingSlot` tag stamped below; `houseCount` here always matches `buildingSlots.length` in
  // the buildings-driven case, so a single `houseCount` local still works for both paths below.
  const buildingSlots = buildingSlotList(params.buildings);
  const houseCount = buildingSlots.length > 0 ? buildingSlots.length : Math.max(0, Math.round(params.houseCount ?? DEFAULT_HOUSE_COUNT));
  const houseDistance = Math.round(params.houseDistance ?? DEFAULT_HOUSE_DISTANCE);
  const defaultHouseSize = Math.max(1, Math.round(params.houseSize ?? DEFAULT_HOUSE_SIZE));
  // Margin (px) beyond a spot's own footprint edge that its Entrance POI point sits at — see this
  // module's header. Lines up with the real wall doorway openHouseDoorway punches in the front row.
  const HOUSE_ENTRANCE_MARGIN = 10;
  for (let i = 0; i < houseCount; i++) {
    const preserved = preservedHouses.get(i);
    const size = Math.max(1, Math.round(preserved?.size ?? defaultHouseSize));
    const distanceOffset = Math.round(preserved?.distanceOffset ?? 0);
    const angleOffsetDeg = preserved?.angleOffsetDeg ?? 0;
    const rotationOffsetDeg = preserved?.rotationOffsetDeg ?? 0;

    const { x: hx, y: hy, rotationDeg } = houseTransformAt(site, i, houseCount, houseDistance, distanceOffset, angleOffsetDeg, rotationOffsetDeg);
    const footprint = houseFootprintPx(size);

    const grid = map.addGrid({ centerX: hx, centerY: hy, width: footprint, height: footprint }, HOUSE_SPOT_CELL_SIZE);
    const cols = footprint / HOUSE_SPOT_CELL_SIZE;
    grid.walls = buildPerimeterWallPattern(cols, cols);
    openHouseDoorway(grid.walls, cols); // real walkable gap in the front row, under the Entrance POI below
    grid.name = `House ${cellIndex}-${i}`;
    grid.rotationDeg = rotationDeg;
    grid.houseIndex = i;
    grid.size = size;
    grid.distanceOffset = distanceOffset;
    grid.angleOffsetDeg = angleOffsetDeg;
    grid.rotationOffsetDeg = rotationOffsetDeg;
    // Purely descriptive named-slot tag (this pass) — only present when `buildings` drove this ring;
    // see this module's header. Never read by the preservation/reconciliation logic above, which stays
    // keyed by `houseIndex` alone.
    if (buildingSlots.length > 0) grid.buildingSlot = buildingSlots[i];
    memberIds.push(grid.id);

    // This house spot's own floor colorZone — grid shares centerX/centerY/width/height/rotationDeg with
    // a plain rect (see rectToPolygon's own header), so this is its exact rotated footprint outline,
    // matching the wall pattern above exactly. Added after the city-ground colorZone (above) so it
    // correctly paints on top within this house's own footprint.
    const floor = map.addColorZone(rectToPolygon(grid), params.houseFloorColor || DEFAULT_HOUSE_FLOOR_COLOR);
    floor.name = `House ${cellIndex}-${i} Floor`;
    floor.houseIndex = i;
    memberIds.push(floor.id);

    // Two small POI markers riding along with this spot (see this module's header) — only ever
    // (re)created here, at full generation time; a live per-spot offset edit in the Inspector does NOT
    // reposition them (deliberate — see the brief's own scope-cut, same accepted staleness as an
    // orphaned Tower point). Interior sits at the spot's own center; Entrance sits just outside the
    // footprint along the spot's FINAL rotation's "front" direction (same 0°=up convention as elsewhere).
    const interior = map.addPoint({ x: hx, y: hy }, `House ${cellIndex}-${i} Interior`, 'HouseInterior');
    interior.houseIndex = i;
    if (buildingSlots.length > 0) interior.buildingSlot = buildingSlots[i];
    memberIds.push(interior.id);

    const frontRad = (rotationDeg * Math.PI) / 180;
    const frontDistance = footprint / 2 + HOUSE_ENTRANCE_MARGIN;
    const entrance = map.addPoint(
      { x: hx + Math.sin(frontRad) * frontDistance, y: hy - Math.cos(frontRad) * frontDistance },
      `House ${cellIndex}-${i} Entrance`,
      'HouseEntrance'
    );
    entrance.houseIndex = i;
    if (buildingSlots.length > 0) entrance.buildingSlot = buildingSlots[i];
    memberIds.push(entrance.id);
  }

  // A second, smaller inset colorZone sharing the plaza's own footprint — its LITERAL color (unlike a
  // `zone`'s, see CanvasView._drawZones' fixed blue-tint fill) actually renders on the canvas, and
  // zones draw before colorZones in CanvasView.render's own call order, so this pavement colorZone
  // visibly layers ON TOP of the plaza zone's fill below it — giving the plaza a real, editor-visible
  // two-color look rather than a second field with no visible effect.
  const pavementHalf = Math.max(1, Math.round(half * PLAZA_PAVEMENT_INSET_FRACTION));
  const pavementPoints = [
    { x: site.x - pavementHalf, y: site.y - pavementHalf },
    { x: site.x + pavementHalf, y: site.y - pavementHalf },
    { x: site.x + pavementHalf, y: site.y + pavementHalf },
    { x: site.x - pavementHalf, y: site.y + pavementHalf },
  ];
  const pavement = map.addColorZone(pavementPoints, params.plazaPavementColor || DEFAULT_PLAZA_PAVEMENT_COLOR);
  pavement.name = 'Plaza Pavement';
  memberIds.push(pavement.id);

  map.setGroupMembers(group.id, memberIds);
  return group;
}
