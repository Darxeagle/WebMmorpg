import { rectToPolygon, gridWallPolygons, ensureClockwise } from './geometry.js';
import { decorFootprintsWhere } from './decorFootprint.js';
import { treeBlockPolygons } from './treeBlocks.js';
import { isVegetation, vegetationKind } from '../model/vegetation.js';
import ClipperLib from './vendor/clipper-esm.js';

// Clipper works in integer coordinates; this scales world units so 1/SCALE world units of precision
// survives the round-trip (world coords here run into the low thousands, so this stays comfortably
// inside Clipper's safe integer range). Same scale bakeNavMesh.js uses for its own offset/difference op.
const SCALE = 100;

const toIntPath = (points) => points.map((p) => new ClipperLib.IntPoint(Math.round(p.x * SCALE), Math.round(p.y * SCALE)));
const fromIntPath = (path) => path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));

/**
 * Every obstacle in the map — rects, freeform polygons, and grid wall cells (see MapModel.addGrid) —
 * as plain point-array polygons, filtered down to only the ones with enough vertices to be a real
 * shape. This is the shared input every Clipper-based obstacle operation starts from: bakeNavMesh.js's
 * own offset+difference, compileMap.js's server-side line-of-sight union, and bakeObstacles.js's
 * editor-side "Bake Obstacles" union all collect the exact same set of raw shapes before diverging
 * into their own Clipper op.
 *
 * Every polygon is normalized to the same winding direction (see geometry.js's ensureClockwise) —
 * rects/grid cells are already consistently wound by construction, but a hand-drawn freeform Polygon
 * has no enforced winding, and a union of oppositely-wound overlapping polygons cancels to a gap/hole
 * under Clipper's nonzero fill rule instead of merging solid. Normalizing here, once, at the shared
 * source every consumer collects from, closes that off for bakeNavMesh/compileMap/bakeObstacles alike.
 */
export function collectObstaclePolygons(mapModel) {
  return obstacleSources(mapModel).map((s) => s.polygon);
}

// Every obstacle polygon (see collectObstaclePolygons) with the source shape it came from, in the same order — the flags
// `passable` / `shootThrough` live on the source (a grid's flags count for all its wall cells).
function obstacleSources(mapModel) {
  return [
    ...mapModel.obstacleRects.map((r) => ({ polygon: rectToPolygon(r), source: r })),
    ...mapModel.obstaclePolygons.map((p) => ({ polygon: p.points, source: p })),
    ...(mapModel.grids ?? []).flatMap((g) => gridWallPolygons(g).map((polygon) => ({ polygon, source: g }))),
  ].filter((s) => s.polygon.length >= 3).map((s) => ({ polygon: ensureClockwise(s.polygon), source: s.source }));
}

/**
 * The obstacles a client draws as SOLID WALLS (the input of "Bake Obstacles", bakeObstacles.js): collectObstaclePolygons without the vegetation (forests and bushes,
 * model/vegetation.js). Vegetation is drawn by its own client layers (navmesh/compileVegetation.js), but it stays in every collector that decides what blocks:
 * collectObstaclePolygons, collectMovementPolygons and collectSightPolygons below do not know the difference (a Bushes polygon that carries `passable` and
 * `shootThrough` drops out of the last two by the ordinary flag rule, like any obstacle).
 * @param {object} mapModel
 * @returns {{ x: number, y: number }[][]}
 */
export function collectWallPolygons(mapModel) {
  return obstacleSources(mapModel).filter((s) => !isVegetation(s.source)).map((s) => s.polygon);
}

/**
 * The polygons of ONE vegetation kind (model/vegetation.js VEGETATION_KINDS: the exact label, e.g. "Forest") with the source shape each came from, normalised exactly
 * like every other obstacle (clockwise, >= 3 vertices), in the order of MapModel.obstaclePolygons. The source carries the colour and the `invisible` flag
 * (navmesh/compileVegetation.js reads them).
 * @param {object} mapModel
 * @param {string} kind a VEGETATION_KINDS label
 * @returns {{ polygon: { x: number, y: number }[], source: object }[]}
 */
export function collectVegetationSources(mapModel, kind) {
  return obstacleSources(mapModel).filter((s) => vegetationKind(s.source)?.kind === kind);
}

/**
 * What stops MOVEMENT (the navmesh bake, bakeNavMesh.js): every obstacle that is not `passable`, plus the footprint of every decor instance
 * whose effective `passable` is false (its own flag, else its type's default — see decorFootprint.js). Drawn geometry is NOT this set: the
 * solids a client draws come from collectWallPolygons (every obstacle but the vegetation, whatever the flags). Vegetation is in this set like any obstacle.
 * A map with decor needs `decorTypes` (DecorRegistry.decorTypes); a missing table or an unknown type throws a DecorRegistryError.
 * @param {object} mapModel
 * @param {{ decorTypes?: Map<string, import('../model/decorRegistry.js').DecorType> }} [options]
 */
export function collectMovementPolygons(mapModel, { decorTypes } = {}) {
  return [
    ...obstacleSources(mapModel).filter((s) => s.source.passable !== true).map((s) => s.polygon),
    ...treeBlockPolygons(mapModel),       // the trees stop walking: an octagon per bubble of a blocking tree layer (treeBlocks.js)
    ...decorFootprintsWhere(mapModel, decorTypes, 'passable', false),
  ];
}

/**
 * What stops SHOTS and SIGHT (the merged "obstacles" layer of the server geojson, compileMap.js): every obstacle that is not `shootThrough`, plus
 * the footprint of every decor instance whose effective `shootThrough` is false. Same rules as collectMovementPolygons.
 * @param {object} mapModel
 * @param {{ decorTypes?: Map<string, import('../model/decorRegistry.js').DecorType> }} [options]
 */
export function collectSightPolygons(mapModel, { decorTypes } = {}) {
  return [
    ...obstacleSources(mapModel).filter((s) => s.source.shootThrough !== true).map((s) => s.polygon),
    ...treeBlockPolygons(mapModel),       // and shots
    ...decorFootprintsWhere(mapModel, decorTypes, 'shootThrough', false),
  ];
}

/**
 * Unions a set of already-collected polygons via Clipper's ctUnion — a plain boolean union, no
 * offsetting. Overlapping/touching polygons merge into one output polygon; anything with no overlap
 * passes through as its own separate output polygon in the same pass, so no extra connectivity-grouping
 * logic is needed on top. Returns ExPolygon-shaped `{ points, holes }` entries (`holes` for any
 * courtyard fully enclosed by the union, e.g. a ring of wall obstacles) — callers that don't care about
 * holes (see bakeObstacles.js) can simply ignore that field.
 */
export function unionPolygons(polys) {
  if (polys.length === 0) return [];

  const clipper = new ClipperLib.Clipper();
  clipper.AddPaths(polys.map(toIntPath), ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  clipper.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

  const exPolygons = ClipperLib.JS.PolyTreeToExPolygons(tree);
  return exPolygons
    .map((ex) => ({ points: fromIntPath(ex.outer), holes: ex.holes.map(fromIntPath) }))
    .filter((ex) => ex.points.length >= 3);
}
