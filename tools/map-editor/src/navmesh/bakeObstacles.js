import { collectWallPolygons, unionPolygons } from './obstacleUnion.js';

// Default fill for freshly-baked polygons — the same flat color the game client already renders for
// any plain (non-House) unbaked obstacle (see client/src/view/CanvasView.js's _drawPlainObstacle), so a
// map looks unchanged the instant "Bake Obstacles" runs, before an author repaints any merged shape a
// different color via the Location tab (see ToolController's hit-testing + InspectorView's color swatch,
// both covering bakedObstacles alongside colorZones).
export const DEFAULT_BAKED_OBSTACLE_COLOR = '#5a463a';

/**
 * Bakes the map's obstacles (rects + polygons + grid wall cells) into colored, merged polygons for
 * `map.bakedObstacles` — a distinct action from "Bake NavMesh" (bakeNavMesh.js), which insets/subtracts
 * obstacles from the map bounds to build the walkable mesh. This just unions the raw obstacle outlines
 * via the same Clipper ctUnion op compileMap.js's own server-side line-of-sight union already runs (see
 * obstacleUnion.js) — touching/overlapping obstacles merge into one output polygon, everything else
 * stays separate in the same pass, so no extra connectivity-grouping logic is needed here.
 *
 * The vegetation (polygons labelled kind "Forest" or "Bushes", model/vegetation.js) is NOT baked: the baked set is the solid walls a client draws, and
 * vegetation is drawn by its own layers (the client file's `forests` and `bushes`, compileVegetation.js). It still blocks unless it carries the flags that
 * say otherwise: the navmesh and the sight union read the raw obstacles.
 *
 * Each output polygon gets its own id (for selection in the editor, same as any other authored shape —
 * see MapModel.findById/kindOf) and starts at DEFAULT_BAKED_OBSTACLE_COLOR, ready for an author to
 * repaint individually afterward. Re-running this action fully replaces `map.bakedObstacles` — any
 * per-polygon color customization from a previous bake is lost, same as re-running "Bake NavMesh"
 * discards the previous navmesh.
 */
export function bakeObstacles(mapModel) {
  const polys = collectWallPolygons(mapModel);
  return unionPolygons(polys).map((ex) => ({
    id: crypto.randomUUID(),
    name: '',
    points: ex.points,
    // A ring of obstacles (e.g. a building's walls around its own courtyard) unions into one polygon
    // with a hole rather than a solid blob — carried through here (see CanvasView's evenodd-fill
    // rendering and ToolController's pointInPolygonWithHoles hit test) so that enclosed, non-obstacle
    // space stays open/selectable instead of being wrongly swallowed into the baked shape.
    holes: ex.holes,
    color: DEFAULT_BAKED_OBSTACLE_COLOR,
  }));
}
