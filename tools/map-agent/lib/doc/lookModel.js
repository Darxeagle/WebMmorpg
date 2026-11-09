// The model behind the schematic parchment look (layers `look` and `lookdiff`), the sidecar block `look` and the validator check look.mass_mismatch: ONE place that sorts the
// obstacles of a map into drawn masses, floors, holes and collision, so the layers, the numbers in the sidecar, the findings and the tests all read the same facts.
//
// Vocabulary (lib/ops/README.look.md, lib/kernel/look.js):
//   mass    a drawn obstacle (isDrawnMass: not `invisible`, not vegetation) of kind class building | wall | rock | cliff. Its height is `effectiveHeightCm` (its own `heightCm`, else the
//           client default of its kind). Grids contribute one mass per wall cell.
//   floor   a drawn Room / Courtyard: flat, no height, never cut.
//   hole    an obstacle of kind `Hole`: a drawn-only cut-out with a floor level `depthCm` (measured UP from the ground, default 0; negative = a pit). Like the client, it cuts every
//           mass TALLER than its floor level (height > depth); a floor, another hole or a lower mass is not cut. A hole with no colour at ground level is an OPENING (the ground
//           shows through), any other hole draws a floor.
//   collision  every obstacle of class building | wall (a Fence is a wall) that stops walking (isCollisionWall), drawn or not (`invisible`). The drawn masses of the same two classes,
//           minus their OPENINGS, are compared with it (lib/geom/mismatch.js, tolerance LOOK_MASS_TOLERANCE): the part covered by exactly one of the two sets is the MISMATCH
//           (`mismatchDrawn`: a drawn wall nothing blocks, `mismatchCollision`: a blocking wall nobody sees). A floor hole is not an opening: the floor is drawn there.
//
// The geometry is computed once per model (Clipper through lib/geom/clip.js); nothing here draws.

import { booleanRegions } from '../geom/clip.js';
import { totalArea, toRegion, isFiniteRing, boundsOverlap } from '../geom/poly.js';
import { drawnVsCollision } from '../geom/mismatch.js';
import { isInvisible, isVisualCut, isOpeningHole, isDrawnOnly, isDrawnMass, isCollisionWall, effectiveHeightCm } from './shapes.js';
import { isVegetation, polygonBounds } from '../bridge/editorBridge.js';
import { kindClass, isWallClass } from '../kernel/look.js';

const FLOOR_CLASSES = new Set(['room', 'courtyard']);

/**
 * @typedef {object} LookEntry
 * @property {'mass'|'floor'|'hole'} type
 * @property {string} id id of the source shape
 * @property {string} name
 * @property {string} kind the obstacle kind label as authored ('' for none)
 * @property {string} cls kind class: building | wall | rock | cliff | room | courtyard | hole
 * @property {object} raw the source shape
 * @property {{x:number,y:number}[]} ring the outline
 * @property {{minX:number,minY:number,maxX:number,maxY:number}} bounds
 * @property {number} order position in the painter order (rects, polygons, grids)
 * @property {number} level mass: height in cm; hole: depth in cm (its floor level); floor: 0
 * @property {string|null} color the authored colour, null when none
 * @property {boolean} drawnOnly
 * @property {import('../geom/poly.js').ExPolygon[]} [cut] mass only: the outline after the holes cut it (may be [])
 * @property {import('../geom/poly.js').ExPolygon[]} [cover] wall / building mass only: the outline after the OPENINGS cut it (what the comparison with the collision sees)
 */

const cutOut = (ring, cutters) => (cutters.length === 0 ? [toRegion(ring)] : booleanRegions('difference', [toRegion(ring)], cutters.map((h) => toRegion(h.ring))));

/**
 * @param {Iterable<import('./shapes.js').Shape>} shapes the shapes of the map (iterShapes)
 */
export function buildLookModel(shapes) {
  /** @type {LookEntry[]} */
  const masses = [];
  /** @type {LookEntry[]} */
  const floors = [];
  /** @type {LookEntry[]} */
  const holes = [];
  const collision = [];
  let collisionOnly = 0;
  let skipped = 0;
  let order = 0;
  for (const s of shapes) {
    if (s.kind !== 'rect' && s.kind !== 'polygon' && s.kind !== 'grid') continue;
    const raw = s.raw;
    const at = order++;
    if (isVegetation(raw)) continue;
    const cls = kindClass(raw.kind);
    const invisible = isInvisible(raw);
    const rings = s.kind === 'grid' ? s.wallPolygons : [s.polygon];
    for (const ring of rings) {
      if (!isFiniteRing(ring)) {
        skipped++;
        continue;
      }
      const bounds = polygonBounds(ring);
      if (isCollisionWall(raw)) collision.push(toRegion(ring));
      if (invisible) {
        if (cls !== 'hole') collisionOnly++;
        continue;
      }
      const base = { id: s.id, name: s.name, kind: typeof raw.kind === 'string' ? raw.kind : '', cls, raw, ring, bounds, order: at, color: typeof raw.color === 'string' && raw.color !== '' ? raw.color : null };
      if (isVisualCut(raw)) holes.push({ ...base, type: 'hole', level: Number.isFinite(raw.depthCm) ? raw.depthCm : 0, drawnOnly: true, opening: isOpeningHole(raw) });
      else if (isDrawnMass(raw)) masses.push({ ...base, type: 'mass', level: effectiveHeightCm(raw), drawnOnly: isDrawnOnly(raw) });
      else if (FLOOR_CLASSES.has(cls)) floors.push({ ...base, type: 'floor', level: 0, drawnOnly: isDrawnOnly(raw) });
    }
  }

  // the holes cut the masses taller than their floor level (the client's rule)
  for (const m of masses) {
    const cutters = holes.filter((h) => h.level < m.level && boundsOverlap(h.bounds, m.bounds));
    m.cut = cutOut(m.ring, cutters);
    if (isWallClass(m.cls)) m.cover = cutters.every((h) => h.opening) ? m.cut : cutOut(m.ring, cutters.filter((h) => h.opening));
  }

  // drawn versus collision (lib/geom/mismatch.js, the one comparison the validator uses too)
  const drawnRegions = masses.filter((m) => isWallClass(m.cls)).flatMap((m) => m.cover);
  const { drawnOnly: mismatchDrawn, collisionOnly: mismatchCollision, all: mismatch } = drawnVsCollision({ drawn: drawnRegions, collision, plugs: holes.filter((h) => h.opening).map((h) => toRegion(h.ring)) });
  const levels = masses.map((m) => m.level);
  const facts = {
    masses: masses.length,
    floors: floors.length,
    holes: holes.length,
    heights: levels.length > 0 ? { min: Math.min(...levels), max: Math.max(...levels) } : { min: null, max: null },
    drawnOnly: masses.filter((m) => m.drawnOnly).length,
    collisionOnly,
    mismatchArea: Math.round(totalArea(mismatch)),
    mismatchPieces: mismatch.length,
    ...(skipped > 0 ? { skipped } : {}),
  };
  return { masses, floors, holes, mismatch, mismatchDrawn, mismatchCollision, facts };
}

/**
 * The order the entries are drawn in: low level first, taller on top; at one level the floors, then the masses, then hole floors (a hole's floor sits after the masses of its
 * level and before the taller ones, which it has already cut); the painter order breaks the rest.
 * @param {ReturnType<typeof buildLookModel>} model
 * @returns {LookEntry[]}
 */
export function drawOrder(model) {
  const rank = { floor: 0, mass: 1, hole: 2 };
  return [...model.floors, ...model.masses, ...model.holes].sort((a, b) => (a.type === 'floor' ? 0 : a.level) - (b.type === 'floor' ? 0 : b.level) || rank[a.type] - rank[b.type] || a.order - b.order);
}
