// Our own replacement for the core `bakeObstacles` in the compile step.
//
// Core bakeObstacles unions ALL obstacles into one set and paints every merged polygon with the default brown,
// so wall/water/cliff colours authored on rects/polygons/grids never reach the client. This wrapper gathers every
// raw obstacle polygon WITH its colour (rect.color / polygon.color / grid.color, default #5a463a), runs the core
// `unionPolygons` once per colour group and emits `bakedObstacles` entries shaped exactly like core
// bakeObstacles output: { id, name: '', points, holes, color }.
//
// Determinism: polygon collection reuses the core normalisation through shapes.js (iterObstacles); groups are
// emitted default colour first, then the other colours sorted by string (so the order does not depend on array
// order; later groups draw on top of earlier ones on the client); ids are content-addressed (sha256 of colour +
// outer ring), so the same geometry always gets the same id. For a map whose obstacles all have the default
// colour the output equals core bakeObstacles apart from the ids (tests/bakeByColor.test.js pins this).
//
// Invisible obstacles (`invisible: true`, doc/shapes.js) are NOT baked: the baked set is what the clients draw, and an invisible barrier blocks without
// being drawn. The server outputs (compileMap) still see them through the raw obstacles. Because the stale-bake check compares the saved bake with THIS
// function, saved and fresh always mean the same thing.
//
// Vegetation (obstacle polygons labelled kind "Forest" or "Bushes", isVegetation in the editor core) is NOT baked either: the baked set is the solid walls a client
// draws, and vegetation is drawn by its own layers (the client file's `forests` and `bushes`, compiled by the core compileClientMap). It still blocks unless it
// carries the flags that say otherwise: the server outputs read the raw obstacles.
// Relabelling an obstacle to Forest or Bushes therefore removes it from the baked set (and makes a saved bake that still holds it stale, which the stale check reports).
//
// A Hole (kind "Hole", isVisualCut in doc/shapes.js) is NOT baked either: it is a drawn-only cut-out of the parchment look, which the client file carries in `obstacles`.
// Like the other two skips it makes a saved bake that still holds it stale.
//
// Known limit (inherited from the core): holes in obstacles are not supported downstream; a ring of walls
// becomes one polygon WITH a hole, which only bakedObstacles carry.

import { unionPolygons, isVegetation } from '../bridge/editorBridge.js';
import { iterObstacles, isInvisible, isVisualCut, DEFAULT_OBSTACLE_COLOR } from '../doc/shapes.js';
import { uuidFromString } from '../doc/ids.js';

/**
 * @typedef {object} BakedObstacle
 * @property {string} id
 * @property {string} name always ''
 * @property {import('../geom/poly.js').Point[]} points outer ring
 * @property {import('../geom/poly.js').Point[][]} holes
 * @property {string} color
 */

/**
 * @param {import('../bridge/editorBridge.js').MapModel} model
 * @returns {BakedObstacle[]}
 */
export function bakeByColor(model) {
  /** @type {Map<string, import('../geom/poly.js').Point[][]>} */
  const groups = new Map();
  for (const obstacle of iterObstacles(model)) {
    if (isInvisible(obstacle.raw)) continue; // blocks, but is never drawn
    if (isVisualCut(obstacle.raw)) continue; // a Hole is a drawn-only cut-out (kind "Hole"): the client file carries it in `obstacles`, never as a baked wall
    if (isVegetation(obstacle.raw)) continue; // blocks (unless flagged), drawn as vegetation (client `forests` / `bushes`), not as a wall
    let list = groups.get(obstacle.color);
    if (!list) groups.set(obstacle.color, (list = []));
    list.push(obstacle.polygon);
  }
  const colors = [...groups.keys()].sort((a, b) => {
    if (a === b) return 0;
    if (a === DEFAULT_OBSTACLE_COLOR) return -1;
    if (b === DEFAULT_OBSTACLE_COLOR) return 1;
    return a < b ? -1 : 1;
  });
  const out = [];
  const seen = new Set();
  for (const color of colors) {
    for (const ex of unionPolygons(groups.get(color))) {
      let id = uuidFromString(`baked:${color}:${JSON.stringify(ex.points)}`);
      for (let n = 1; seen.has(id); n++) id = uuidFromString(`baked:${color}:${n}:${JSON.stringify(ex.points)}`);
      seen.add(id);
      out.push({ id, name: '', points: ex.points, holes: ex.holes, color });
    }
  }
  return out;
}
