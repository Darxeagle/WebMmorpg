import ClipperLib from './vendor/clipper-esm.js';

// Same integer-scaling convention as bakeNavMesh.js (see there for why 100 is a safe scale at this
// editor's coordinate range) — kept as its own constant here rather than imported from bakeNavMesh.js
// since this module has no other dependency on that file, and duplicating one small constant is
// simpler than introducing a coupling for it.
const SCALE = 100;

const toIntPath = (points) => points.map((p) => new ClipperLib.IntPoint(Math.round(p.x * SCALE), Math.round(p.y * SCALE)));
const fromIntPath = (path) => path.map((p) => ({ x: p.X / SCALE, y: p.Y / SCALE }));

/**
 * Turns an open polyline (a hand-drawn road centerline) into a closed strip polygon of the given
 * width — Clipper's line-offsetting (AddPaths + EndType.etOpenRound), a different mode than
 * bakeNavMesh.js's closed-polygon obstacle offsetting (etClosedPolygon/jtMiter). Round joins/caps
 * (jtRound/etOpenRound) so corners along the path and its two open ends come out smoothly rounded,
 * appropriate for a road rather than the sharp-cornered walls bakeNavMesh.js offsets.
 *
 * `path` is the centerline (2+ points); `width` is the full strip width (offset by width/2 on each
 * side). Returns `[]` for a degenerate input (fewer than 2 points, or a non-positive width) rather
 * than throwing — callers (MapModel.addRoad/updateRoadWidth) can treat that as "nothing to draw yet".
 */
export function offsetOpenPath(path, width) {
  if (!path || path.length < 2 || !(width > 0)) return [];
  const offsetter = new ClipperLib.ClipperOffset();
  offsetter.AddPaths([toIntPath(path)], ClipperLib.JoinType.jtRound, ClipperLib.EndType.etOpenRound);
  const solution = new ClipperLib.Paths();
  offsetter.Execute(solution, (width / 2) * SCALE);
  if (solution.length === 0) return [];
  // A single open path offsets to a single closed ring in the ordinary case; take the largest ring in
  // the solution just in case Clipper ever splits it, rather than assuming index 0.
  const largest = solution.reduce((a, b) => (b.length > a.length ? b : a));
  return fromIntPath(largest);
}
