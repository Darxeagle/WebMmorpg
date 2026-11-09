import ClipperLib from './vendor/clipper-esm.js';
import { collectMovementPolygons } from './obstacleUnion.js';

// Clipper works in integer coordinates; this scales world units so 1/SCALE world units of
// precision survives the round-trip (world coords here run into the low thousands, so this stays
// comfortably inside Clipper's safe integer range).
const SCALE = 100;

const toIntPath = (points) => points.map((p) => new ClipperLib.IntPoint(Math.round(p.x * SCALE), Math.round(p.y * SCALE)));
const fromIntPath = (path) => path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));

/**
 * Bakes free-space navmesh polygons from the map's obstacle geometry, inset by `padding` world
 * units — pure vector geometry (Clipper: polygon offsetting + boolean difference), no rasterization
 * and no map tiling. Obstacles are extruded (offset outward by `padding`) individually — Clipper's
 * offsetter unions overlapping results itself — then subtracted from the WALKABLE BASE shape: the
 * union of `cellPolygons` (the active location's own assigned Voronoi cells — see
 * LocationsController.assignedCellPolygons), inset by `padding` on its own outer boundary, so it gets
 * the same clearance as any obstacle. There is no more map-wide rectangle to start from at all — a
 * map's own "bounds" are now just whatever its assigned cells cover (see MapModel's own header). The
 * subtraction is requested as a PolyTree so obstacles fully surrounded by free space become holes in
 * the enclosing polygon (see NavMeshPolygon.Holes) instead of being silently ignored.
 *
 * Cost scales with obstacle/output polygon complexity, not map area, so unlike the earlier
 * grid-rasterization approach this doesn't need tiling to stay fast on a large world — one call
 * bakes the whole map, and there's no tile-seam artifact to work around.
 *
 * What counts as an obstacle here is the MOVEMENT set (obstacleUnion.js's collectMovementPolygons): every obstacle that is not `passable`,
 * plus the footprints of the decor that is not passable. `options.decorTypes` (DecorRegistry.decorTypes) is required for a map with decor.
 */
export function bakeNavMesh(mapModel, padding, cellPolygons = [], options = {}) {
  const obstaclePolys = collectMovementPolygons(mapModel, options);

  const inflated = new ClipperLib.Paths();
  if (obstaclePolys.length > 0) {
    const offsetter = new ClipperLib.ClipperOffset();
    // Miter join, not round: obstacles here are walls/buildings (predominantly convex, sharp-cornered
    // authored shapes) — round joins would tessellate every corner into dozens of tiny arc segments
    // for no visual benefit, ballooning the output polygon/JSON size. Clipper's default miter limit
    // (2, set in the ClipperOffset constructor) still bevels any concave vertex sharp enough to spike.
    offsetter.AddPaths(obstaclePolys.map(toIntPath), ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    offsetter.Execute(inflated, padding * SCALE);
  }

  // The walkable base: every assigned cell polygon, unioned (adjacent cells share a border, so this
  // merges into one contiguous shape rather than N separate touching ones), then inset by `padding` on
  // its own outer boundary — same clearance treatment the old map-rect boundary used to get.
  const baseUnion = new ClipperLib.Paths();
  if (cellPolygons.length > 0) {
    const cellClipper = new ClipperLib.Clipper();
    cellClipper.AddPaths(cellPolygons.map(toIntPath), ClipperLib.PolyType.ptSubject, true);
    cellClipper.Execute(ClipperLib.ClipType.ctUnion, baseUnion, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  }
  const insetBase = new ClipperLib.Paths();
  if (baseUnion.length > 0) {
    const baseOffsetter = new ClipperLib.ClipperOffset();
    baseOffsetter.AddPaths(baseUnion, ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
    baseOffsetter.Execute(insetBase, -padding * SCALE);
  }

  const clipper = new ClipperLib.Clipper();
  if (insetBase.length > 0) clipper.AddPaths(insetBase, ClipperLib.PolyType.ptSubject, true);
  if (inflated.length > 0) clipper.AddPaths(inflated, ClipperLib.PolyType.ptClip, true);

  const tree = new ClipperLib.PolyTree();
  clipper.Execute(ClipperLib.ClipType.ctDifference, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);

  // ExPolygon{outer, holes} per top-level (non-hole) contour — exactly the outer/hole split
  // NavMeshPolygon needs; a hole's own children (a free "island" inside an obstacle) come back as
  // further top-level entries in this same flat list, handled automatically by Clipper's own walk.
  const exPolygons = ClipperLib.JS.PolyTreeToExPolygons(tree);
  const polygons = [];
  for (const ex of exPolygons) {
    const points = fromIntPath(ex.outer);
    if (points.length < 3) continue;
    const holes = ex.holes.map(fromIntPath).filter((h) => h.length >= 3);
    polygons.push({ points, holes });
  }

  return { polygons };
}
