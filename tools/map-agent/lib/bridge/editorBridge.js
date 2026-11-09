// THE ONLY file in tools/map-agent that imports from tools/map-editor/src/**.
//
// Everything the toolkit needs from the editor's data/compile CORE is re-exported here and nowhere else:
// MapModel (schema + add* helpers), the navmesh pipeline (compileMap, compileClientMap, obstacle
// collection/union), the geometry helpers, the vendored Clipper and the PNG encoder. A symbol is bridged
// only while a production module imports it (the contract test pins each one). Deliberately NOT bridged
// (out of scope, see DECISIONS.md round A): the browser UI (view/controller), src/locations/** (Voronoi,
// LocationsController, WorldLayoutModel, generators), world-layout.json, triangulate.js, and the editor's
// drawBuffer rasteriser (superseded by lib/render/raster.js: no anti-aliasing, holes, alpha or text there).
//
// If the editor renames or moves any of these, tests/bridge.contract.test.js fails with ONE precise
// message per symbol instead of dozens of scattered failures.

// ---- model -----------------------------------------------------------------------------------
// (model/vegetation.js is the table of the vegetation kinds. `isForest` / `isBushes` are the per-kind views of it: the tests and the one-off scripts that migrate a map use them, the toolkit itself reads the table.)
export { MapModel, KIND_TO_ARRAY, GROUND_FEATHER_MIN, GROUND_FEATHER_MAX, GROUND_EDGE_MIN, GROUND_EDGE_MAX, isGroundFeather, isGroundEdge, GROUND_HEIGHT_MIN, GROUND_HEIGHT_MAX, GROUND_ORDER_MIN, GROUND_ORDER_MAX, isGroundHeight, isGroundOrder, groundPaintOrder } from '../../../map-editor/src/model/MapModel.js';
export { DecorRegistry, DecorRegistryError, parseDecorRegistry, DECOR_REGISTRY_FILE, DECOR_SCALE_MIN, DECOR_SCALE_MAX } from '../../../map-editor/src/model/decorRegistry.js';
export { FOREST_KIND, BUSHES_KIND, VEGETATION_KINDS, isForest, isBushes, isVegetation, vegetationKind, polygonsOfKind, carriesKindFlags } from '../../../map-editor/src/model/vegetation.js';
export { parseGroupedRegistry, RegistryFileError, ID_PATTERN, MAX_PROBLEMS } from '../../../map-editor/src/model/registryParse.js';

// ---- compile pipeline --------------------------------------------------------------------------
export { compileMap } from '../../../map-editor/src/navmesh/compileMap.js';
export { compileClientMap } from '../../../map-editor/src/navmesh/compileClientMap.js';
export { compileVegetationKind } from '../../../map-editor/src/navmesh/compileVegetation.js';
export { DEFAULT_BAKED_OBSTACLE_COLOR } from '../../../map-editor/src/navmesh/bakeObstacles.js';
export { collectObstaclePolygons, unionPolygons } from '../../../map-editor/src/navmesh/obstacleUnion.js';
export { decorFootprintPolygon, effectiveDecorFlags } from '../../../map-editor/src/navmesh/decorFootprint.js';
export { treeBlockPolygons } from '../../../map-editor/src/navmesh/treeBlocks.js';

// ---- geometry (navmesh/geometry.js) ---------------------------------------------------------------
export {
  roundPoints,
  pointInPolygon,
  pointInPolygonWithHoles,
  distancePointToSegment,
  rectToPolygon,
  gridDimensions,
  gridWallPolygons,
  signedArea,
  ensureClockwise,
  segmentsIntersect,
  polygonBounds,
} from '../../../map-editor/src/navmesh/geometry.js';

// ---- vendored Clipper (UMD bridged to ESM by the editor) ------------------------------------------
export { default as ClipperLib } from '../../../map-editor/src/navmesh/vendor/clipper-esm.js';

// ---- PNG encoder (used by the preview track) -------------------------------------------------------
export { encodePng } from '../../../map-editor/src/render/pngEncoder.js';
