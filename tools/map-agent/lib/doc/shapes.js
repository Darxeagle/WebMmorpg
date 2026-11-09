// The shape view: ONE enumeration of every drawable/queryable object in a MapModel, consumed by preview,
// query, validation and compile (bakeByColor). Do not add another hand-written "for each rect / polygon /
// grid ..." loop elsewhere: extend this file.
//
// Obstacles are enumerated by delegating to the core `collectObstaclePolygons` once per source shape, so the
// obstacle semantics (rect -> rotated quad, grid -> one quad per wall cell, < 3 vertices skipped, every
// polygon forced clockwise) stay exactly the core's, while we additionally know WHICH shape (and colour) each
// polygon came from. tests/shapes.test.js pins that the flattened result equals collectObstaclePolygons().

import { treeBlockPolygons, collectObstaclePolygons, rectToPolygon, gridDimensions, gridWallPolygons, DEFAULT_BAKED_OBSTACLE_COLOR, polygonBounds, decorFootprintPolygon, effectiveDecorFlags, isVegetation } from '../bridge/editorBridge.js';
import { normalizeColor } from '../kernel/color.js';
import { boundsOfAll } from '../geom/poly.js';
import { defaultHeightCm, isHeightCm, isHoleKind, kindClass, isMassClass, isWallClass, NON_MASS_BARRIER_WORDS } from '../kernel/look.js';

/**
 * @typedef {import('../geom/poly.js').Point} Point
 * @typedef {'rect'|'polygon'|'grid'|'zone'|'point'|'decor'|'colorZone'|'road'|'bakedObstacle'} ShapeKind
 *   Same vocabulary as MapModel.kindOf(); a colorZone with a `road` field is kind 'road'.
 * @typedef {'ground'|'obstacle'|'baked'|'zone'|'point'|'decor'} Layer
 *
 * @typedef {object} Shape
 * @property {ShapeKind} kind
 * @property {string} id
 * @property {string} name '' when the shape has no name
 * @property {Layer} layer
 * @property {number} orderIndex index inside the shape's own source array (z-order within that array)
 * @property {object} raw the live object inside the MapModel (do not mutate through the view)
 * @property {Point[]} [polygon] outline: colorZone/road/polygon/zone/bakedObstacle points, rect corners, grid footprint
 * @property {Point[][]} [holes] bakedObstacle holes
 * @property {Point[][]} [wallPolygons] grid only: one quad per wall cell
 * @property {Point} [point] kind 'point' and 'decor' (the foot of the sprite)
 * @property {Point[]} [footprint] kind 'decor' only, when the registry types were given: the footprint polygon around the foot point (scaled by the instance)
 * @property {{ passable: boolean, shootThrough: boolean }} [effective] kind 'decor' only, with the footprint: the flags that count (the instance's own, else its type's)
 * @property {string} [color] fill colour when the source has one
 */

/**
 * Whether an outline that merely TOUCHES itself (a vertex on another edge) counts as self-intersecting for this shape kind:
 * true for ground polygons (colour zones, roads: the Godot client's ground builder is assumed to skip them, PRV-102), false for
 * zones (the server's polygon reader tolerates a touch) and obstacles (merged with a nonzero fill). Feeds poly.firstCrossing.
 * @param {string} kind
 */
export const touchCountsAsCrossing = (kind) => kind === 'colorZone' || kind === 'road';

/**
 * The optional boolean flags of an obstacle (rect, polygon, grid); absent means false, and only true is ever written. All three are EFFECTIVE:
 *   invisible    left out of the client outputs (client.json obstacles and bakedObstacles), kept in the server outputs: it is never drawn
 *   passable     you can walk through it: it is left out of the navmesh (the "walkable" layer), so movement and every reachability check ignore it. Still drawn, and
 *                still blocks shots and sight unless it is also shootThrough
 *   shootThrough shots and sight pass: it is left out of the sight layer (the "obstacles" layer of the server file, used for line of sight). Still drawn, and still stops walking unless it is also passable
 * Decor objects carry the same two words (an explicit boolean there, because the type's default may be true): see decor/registry.js.
 */
export const OBSTACLE_FLAGS = Object.freeze(['invisible', 'passable', 'shootThrough']);

/** The flags of `raw` that are exactly true, as an object ({} for none). @param {object} [raw] */
export function obstacleFlagsOf(raw) {
  const out = {};
  for (const flag of OBSTACLE_FLAGS) if (raw?.[flag] === true) out[flag] = true;
  return out;
}

/**
 * The fields of a decor object that go into a listing, beyond its id and position: its type and whatever the instance sets (colour, scale, flip, an explicit
 * passable / shootThrough). Nothing else of the raw object (name and group are listed elsewhere).
 * @param {object} [raw]
 */
export function decorFieldsOf(raw) {
  const out = { type: raw?.type };
  if (typeof raw?.scale === 'number' && raw.scale !== 1) out.scale = raw.scale;
  if (raw?.flip === true) out.flip = true;
  for (const flag of ['passable', 'shootThrough']) if (typeof raw?.[flag] === 'boolean') out[flag] = raw[flag];
  return out;
}

/** True for an obstacle that no client may draw (`invisible: true`). @param {object} [raw] */
export const isInvisible = (raw) => raw?.invisible === true;

/**
 * True for a drawn-only cut-out in the parchment look: an obstacle of kind `Hole` (case-insensitive), a hole in a drawn mass (a door, a courtyard, a pond). It is a
 * drawn-only obstacle (`passable` + `shootThrough`, so no server output or blocker list regards it), and it is never baked into `bakedObstacles` (a baked Hole would
 * paint as a brown wall); the client file carries it in `obstacles` with its colour and `depth`.
 * @param {object} [raw]
 */
export const isVisualCut = (raw) => isHoleKind(raw?.kind);

/**
 * True for an obstacle the look DRAWS AS A MASS: visible, not a Hole, not a plant, and of a kind class building | wall | rock | cliff (a Room / Courtyard is a flat floor, not
 * a mass). ONE rule for the ops (hole over no mass), the validators (door without mass, mass_mismatch) and the preview model. Obstacles only (rect, polygon, grid).
 * @param {object} [raw]
 */
export const isDrawnMass = (raw) => !isInvisible(raw) && !isVisualCut(raw) && !isVegetation(raw) && isMassClass(kindClass(raw?.kind));

/**
 * True for an obstacle that is COLLISION of a building or a wall for the drawn-versus-collision comparison: it stops walking (not `passable`), is of kind class
 * building | wall (an unknown kind is a building; a Fence is a wall), is no plant, and is no invisible water edge or plain barrier (the picture never has a counterpart).
 * @param {object} [raw]
 */
export const isCollisionWall = (raw) => {
  if (raw?.passable === true || isVegetation(raw) || !isWallClass(kindClass(raw?.kind))) return false;
  return !(isInvisible(raw) && typeof raw.kind === 'string' && NON_MASS_BARRIER_WORDS.includes(raw.kind.trim().toLowerCase()));
};

/**
 * True for a Hole that is an OPENING: no floor colour and at ground level, so the client fills nothing and the ground shows through (a door notch). A Hole with a colour,
 * or at another level, draws a floor.
 * @param {object} [raw]
 */
export const isOpeningHole = (raw) => isVisualCut(raw) && (raw.color === undefined || raw.color === null || raw.color === '') && (raw.depthCm ?? 0) === 0;

/**
 * True for a DRAWN-ONLY obstacle: a picture that blocks nothing (the parchment look's roofs, hills and holes). The representation is the two flags together,
 * `passable: true` + `shootThrough: true` (no walking, no sight; DECISIONS D4), and vegetation (Forest / Bushes) is never one: a thicket carries the same two flags
 * but is a plant, not a mass. Only an obstacle (rect, polygon, grid) can be drawn-only; a decor object takes the same flags with another meaning, so the caller
 * passes obstacle raws only.
 * @param {object} [raw]
 */
export const isDrawnOnly = (raw) => raw?.passable === true && raw?.shootThrough === true && !isVegetation(raw);

/**
 * The height in centimetres an obstacle is drawn with: its own `heightCm` when it is a valid one, else the default the client gives its kind (kernel/look.js; 0 for
 * a Hole or a floor).
 * @param {object} [raw]
 * @returns {number}
 */
export const effectiveHeightCm = (raw) => (isHeightCm(raw?.heightCm) ? raw.heightCm : defaultHeightCm(raw?.kind));

/**
 * The drawn-look fields of an obstacle for a listing (query inventory): `heightCm`, `depthCm` as stored (only when present) and `drawnOnly: true` for a
 * drawn-only one. {} for an obstacle without any.
 * @param {object} [raw]
 */
export function lookFieldsOf(raw) {
  const out = {};
  if (typeof raw?.heightCm === 'number') out.heightCm = raw.heightCm;
  if (typeof raw?.depthCm === 'number') out.depthCm = raw.depthCm;
  if (isDrawnOnly(raw)) out.drawnOnly = true;
  return out;
}

/** Colour of an obstacle that has none: the editor's default baked-obstacle brown. */
export const DEFAULT_OBSTACLE_COLOR = DEFAULT_BAKED_OBSTACLE_COLOR;

/**
 * Colour of an obstacle source shape, normalised (trimmed, lower-cased); the default brown when it has none.
 * @param {{ color?: unknown }} raw
 * @returns {string}
 */
export function obstacleColor(raw) {
  const c = normalizeColor(raw?.color);
  return c === '' ? DEFAULT_OBSTACLE_COLOR : c;
}

/**
 * Every shape in the map in painter order: ground colorZones/roads (array order = paint order), raw obstacles
 * (rects, polygons, grids), baked obstacles, zones, points, decor. Within a layer the source array order is kept.
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {Map<string, { passable: boolean, shootThrough: boolean, footprint: object }>} [decorTypes] DecorRegistry.decorTypes: with it a decor shape also carries its footprint and effective flags
 * @returns {Generator<Shape>}
 */
export function* iterShapes(model, decorTypes) {
  const colorZones = model.colorZones ?? [];
  for (let i = 0; i < colorZones.length; i++) {
    const z = colorZones[i];
    yield { kind: z.road ? 'road' : 'colorZone', id: z.id, name: z.name ?? '', layer: 'ground', orderIndex: i, raw: z, polygon: z.points, ...(z.color ? { color: z.color } : {}) };
  }
  const rects = model.obstacleRects ?? [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    yield { kind: 'rect', id: r.id, name: r.name ?? '', layer: 'obstacle', orderIndex: i, raw: r, polygon: rectToPolygon(r), ...(r.color ? { color: r.color } : {}) };
  }
  const polygons = model.obstaclePolygons ?? [];
  for (let i = 0; i < polygons.length; i++) {
    const p = polygons[i];
    yield { kind: 'polygon', id: p.id, name: p.name ?? '', layer: 'obstacle', orderIndex: i, raw: p, polygon: p.points, ...(p.color ? { color: p.color } : {}) };
  }
  const grids = model.grids ?? [];
  for (let i = 0; i < grids.length; i++) {
    const g = grids[i];
    yield { kind: 'grid', id: g.id, name: g.name ?? '', layer: 'obstacle', orderIndex: i, raw: g, polygon: rectToPolygon(g), wallPolygons: gridWallPolygons(g), ...(g.color ? { color: g.color } : {}) };
  }
  const baked = model.bakedObstacles ?? [];
  for (let i = 0; i < baked.length; i++) {
    const b = baked[i];
    yield { kind: 'bakedObstacle', id: b.id, name: b.name ?? '', layer: 'baked', orderIndex: i, raw: b, polygon: b.points, holes: b.holes ?? [], ...(b.color ? { color: b.color } : {}) };
  }
  const zones = model.zones ?? [];
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    yield { kind: 'zone', id: z.id, name: z.name ?? '', layer: 'zone', orderIndex: i, raw: z, polygon: z.points, ...(z.color ? { color: z.color } : {}) };
  }
  const points = model.points ?? [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    yield { kind: 'point', id: p.id, name: p.name ?? '', layer: 'point', orderIndex: i, raw: p, point: { x: p.x, y: p.y } };
  }
  const decor = model.decor ?? [];
  for (let i = 0; i < decor.length; i++) {
    const d = decor[i];
    const type = decorTypes?.get(d.type);
    yield {
      kind: 'decor',
      id: d.id,
      name: d.name ?? '',
      layer: 'decor',
      orderIndex: i,
      raw: d,
      point: { x: d.x, y: d.y },
      ...(d.color ? { color: d.color } : {}),
      ...(type ? { footprint: decorFootprintPolygon(d, type.footprint), effective: effectiveDecorFlags(d, type) } : {}),
    };
  }
}

/**
 * @typedef {object} ObstaclePolygon
 * @property {'rect'|'polygon'|'grid'} kind source shape kind
 * @property {string} id source shape id
 * @property {string} name
 * @property {Point[]} polygon normalised outline (>= 3 vertices, clockwise): exactly what the core feeds to Clipper
 * @property {string} color normalised colour, DEFAULT_OBSTACLE_COLOR when the source has none
 * @property {number} orderIndex index of the source shape in its array
 * @property {object} raw the source shape
 * @property {{ row: number, col: number }} [cell] grid only: which wall cell this polygon is
 */

/**
 * Every raw obstacle polygon WITH its source shape and colour, in the exact order and with the exact
 * normalisation of the core `collectObstaclePolygons` (rects, then polygons, then grid wall cells).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {Generator<ObstaclePolygon>}
 */
export function* iterObstacles(model) {
  const rects = model.obstacleRects ?? [];
  for (let i = 0; i < rects.length; i++) {
    for (const polygon of collectObstaclePolygons({ obstacleRects: [rects[i]], obstaclePolygons: [], grids: [] })) {
      yield { kind: 'rect', id: rects[i].id, name: rects[i].name ?? '', polygon, color: obstacleColor(rects[i]), orderIndex: i, raw: rects[i] };
    }
  }
  const polygons = model.obstaclePolygons ?? [];
  for (let i = 0; i < polygons.length; i++) {
    for (const polygon of collectObstaclePolygons({ obstacleRects: [], obstaclePolygons: [polygons[i]], grids: [] })) {
      yield { kind: 'polygon', id: polygons[i].id, name: polygons[i].name ?? '', polygon, color: obstacleColor(polygons[i]), orderIndex: i, raw: polygons[i] };
    }
  }
  const grids = model.grids ?? [];
  for (let i = 0; i < grids.length; i++) {
    // The core flattens wall cells row-major and skips none (a quad always has 4 vertices), so the n-th polygon
    // returned for a single grid is the n-th wall cell in row-major order.
    const cells = collectObstaclePolygons({ obstacleRects: [], obstaclePolygons: [], grids: [grids[i]] });
    const { cols } = gridDimensions(grids[i]);
    let n = 0;
    for (let k = 0; k < grids[i].walls.length && n < cells.length; k++) {
      if (!grids[i].walls[k]) continue;
      yield { kind: 'grid', id: grids[i].id, name: grids[i].name ?? '', polygon: cells[n], color: obstacleColor(grids[i]), orderIndex: i, raw: grids[i], cell: { row: Math.floor(k / cols), col: k % cols } };
      n++;
    }
  }
}

/**
 * Everything that stops WALKING, with its source shape: the raw obstacles that are not `passable` (iterObstacles without the passable ones; the flag of a grid
 * counts for all its wall cells), then the footprint polygon of every decor instance whose effective `passable` is false. The polygons are exactly the
 * movement set of the core compile (collectMovementPolygons), in the same order: this is a second walk over the same rules (the core returns bare polygons,
 * this keeps the source shape), so tests/shapes.test.js ("iterBlockers") compares the two on a mixed model; change one, change the other. A decor instance
 * of a type the registry lacks is left out here (compile fails for it, validation says so).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @param {Map<string, { passable: boolean, shootThrough: boolean, footprint: object, color?: string }>} [decorTypes] DecorRegistry.decorTypes
 * @returns {Generator<ObstaclePolygon | (Omit<ObstaclePolygon, 'kind'> & { kind: 'decor' })>}
 */
export function* iterBlockers(model, decorTypes) {
  for (const ob of iterObstacles(model)) if (ob.raw.passable !== true) yield ob;
  // the trees (colour zones with `blocks`: an octagon per bubble, or the zone polygon): synthetic blockers, as the decor ones below (treeBlocks.js)
  for (const z of model.colorZones ?? []) {
    if (z.blocks !== true || z.road) continue;
    for (const polygon of treeBlockPolygons({ colorZones: [z] })) yield { kind: 'tree', id: z.id, name: z.name ?? '', polygon, color: z.color, orderIndex: 0, raw: z };
  }
  const decor = model.decor ?? [];
  for (let i = 0; i < decor.length; i++) {
    const d = decor[i];
    const type = decorTypes?.get(d.type);
    if (!type || effectiveDecorFlags(d, type).passable) continue;
    // (named by its type when it has no name of its own: a message about a blocked gap says which prop it means)
    yield { kind: 'decor', id: d.id, name: d.name || d.type, polygon: decorFootprintPolygon(d, type.footprint), color: type.color, orderIndex: i, raw: d };
  }
}

/**
 * Bounding box of a shape (outline for polygons, the point itself for points).
 * @param {Shape} shape
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number }}
 */
export function shapeBounds(shape) {
  if (shape.point) return { minX: shape.point.x, minY: shape.point.y, maxX: shape.point.x, maxY: shape.point.y };
  return polygonBounds(shape.polygon);
}

/**
 * id -> shape table of a shape list (the FIRST shape wins when ids repeat; shapes without an id are left out).
 * @param {Iterable<Shape>} shapes
 * @returns {Map<string, Shape>}
 */
export function shapesById(shapes) {
  const table = new Map();
  for (const s of shapes) if (s.id !== undefined && s.id !== null && !table.has(s.id)) table.set(s.id, s);
  return table;
}

/**
 * How many shapes of each kind a model holds (colour zones and roads are counted apart, like MapModel.kindOf does).
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {{ rects: number, polygons: number, grids: number, zones: number, points: number, decor?: number, colorZones: number, roads: number, bakedObstacles: number, groups: number }} `decor` only when the map has some
 */
export function countShapes(model) {
  const colorZones = model.colorZones ?? [];
  return {
    rects: (model.obstacleRects ?? []).length,
    polygons: (model.obstaclePolygons ?? []).length,
    grids: (model.grids ?? []).length,
    zones: (model.zones ?? []).length,
    points: (model.points ?? []).length,
    ...((model.decor ?? []).length > 0 ? { decor: model.decor.length } : {}),
    colorZones: colorZones.filter((z) => !z.road).length,
    roads: colorZones.filter((z) => z.road).length,
    bakedObstacles: (model.bakedObstacles ?? []).length,
    groups: (model.groups ?? []).length,
  };
}

/**
 * Bounding box of several shapes together (a point counts as itself); null for none.
 * @param {Shape[]} shapes
 * @returns {{ minX: number, minY: number, maxX: number, maxY: number }|null}
 */
export function boundsOfShapes(shapes) {
  return boundsOfAll(shapes.map((s) => (s.point ? [s.point] : s.polygon)));
}
