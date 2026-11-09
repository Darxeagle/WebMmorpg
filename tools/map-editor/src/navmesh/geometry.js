// Geometry primitives shared by tool hit-testing (ToolController) and navmesh baking (bakeNavMesh.js,
// which delegates the actual offset/boolean-op work to the vendored Clipper library — these are just
// the small helpers everything else needs). Deliberately duplicated from the server's C# GeometryMath
// rather than shared across the language boundary — small (~dozen lines each), not worth a build step.

// Every hand-authored coordinate in the editor — a shape's position, a polygon/zone/colorZone vertex —
// is kept as a whole number (see MapModel's add* methods and ToolController's move/vertex-drag
// handling, both of which round through these). Purely an authoring convenience (clean, readable
// saved JSON, no sub-pixel drift from repeated drags) — world-space math elsewhere is untouched.
export function roundPoint(p) {
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

export function roundPoints(points) {
  return points.map(roundPoint);
}

// Nonzero-winding-number test — matches ctx.fill()'s default fill rule (see CanvasView's various
// _drawX methods, none of which pass 'evenodd'). This matters beyond style: a self-intersecting
// polygon (e.g. a hand-drawn road strip whose edges cross at a sharp turn) renders differently under
// the two rules, so an even-odd hit test would silently disagree with what the canvas actually shows
// as filled — exactly the "this road won't select, even though it's clearly drawn there" bug this
// replaced. For any simple (non-self-intersecting) polygon — every rect/obstacle/ordinary zone in
// practice — nonzero and even-odd agree, so this is a no-op for everything except self-intersecting
// shapes, which it now hit-tests consistently with how they're drawn.
export function pointInPolygon(p, points) {
  let wn = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[j], b = points[i];
    if (a.y <= p.y) {
      if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) wn++;
    } else if (b.y <= p.y) {
      if ((b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) wn--;
    }
  }
  return wn !== 0;
}

/** `pointInPolygon` against an outer ring with holes cut out (an ExPolygon — see obstacleUnion.js's
 * `unionPolygons`) — inside the outer boundary and not inside any hole. Each ring is tested on its
 * own via the same nonzero rule above, so a self-intersecting outer/hole ring is handled the same
 * way `pointInPolygon` alone handles one. */
export function pointInPolygonWithHoles(p, outer, holes = []) {
  if (!pointInPolygon(p, outer)) return false;
  return !holes.some((hole) => pointInPolygon(p, hole));
}

export function distancePointToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  let t = lenSq === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * dx, cy = a.y + t * dy;
  return Math.hypot(p.x - cx, p.y - cy);
}

export function rectToPolygon(rect) {
  const rad = (rect.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const hw = rect.width / 2, hh = rect.height / 2;
  const corners = [
    [-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh],
  ];
  return corners.map(([x, y]) => ({
    x: rect.centerX + x * cos - y * sin,
    y: rect.centerY + x * sin + y * cos,
  }));
}

// A grid object shares centerX/centerY/width/height/rotationDeg with a plain rect (see MapModel.addGrid),
// so rectToPolygon(grid) already gives its whole-footprint outline — these helpers are just for the
// per-cell subdivision rectToPolygon has no notion of. Cell (0,0) is the local top-left corner
// (-width/2, -height/2) before rotation, growing right/down in row-major order.

export function gridDimensions(grid) {
  return {
    cols: Math.max(1, Math.round(grid.width / grid.cellSize)),
    rows: Math.max(1, Math.round(grid.height / grid.cellSize)),
  };
}

/** Rotates+translates a point local to `grid`'s own center (pre-rotation) into world space. */
export function gridLocalToWorld(grid, localX, localY) {
  const rad = (grid.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  return {
    x: grid.centerX + localX * cos - localY * sin,
    y: grid.centerY + localX * sin + localY * cos,
  };
}

/** World-space quad for cell (row, col) — same corner order (TL, TR, BR, BL) as rectToPolygon. */
export function gridCellPolygon(grid, row, col) {
  const x0 = -grid.width / 2 + col * grid.cellSize;
  const y0 = -grid.height / 2 + row * grid.cellSize;
  const x1 = x0 + grid.cellSize, y1 = y0 + grid.cellSize;
  return [
    gridLocalToWorld(grid, x0, y0),
    gridLocalToWorld(grid, x1, y0),
    gridLocalToWorld(grid, x1, y1),
    gridLocalToWorld(grid, x0, y1),
  ];
}

/** Every wall cell's polygon (see MapModel.addGrid's `walls` field) — these feed the same obstacle-union pipeline obstacleRects/obstaclePolygons already go through (see compileMap.js/bakeNavMesh.js), so adjacent wall cells merge into one polygon (still square-cornered) instead of staying as separate overlapping shapes. */
export function gridWallPolygons(grid) {
  const { cols, rows } = gridDimensions(grid);
  const polys = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (grid.walls[row * cols + col]) polys.push(gridCellPolygon(grid, row, col));
    }
  }
  return polys;
}

/** Inverse of gridLocalToWorld's rotation, then bucketed into a cell index — null if `pt` falls outside the grid's footprint entirely. Used for wall-painting hit-testing (ToolController). */
export function worldToGridCell(grid, pt) {
  const rad = (grid.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const dx = pt.x - grid.centerX, dy = pt.y - grid.centerY;
  const localX = dx * cos + dy * sin;
  const localY = -dx * sin + dy * cos;
  const { cols, rows } = gridDimensions(grid);
  const col = Math.floor((localX + grid.width / 2) / grid.cellSize);
  const row = Math.floor((localY + grid.height / 2) / grid.cellSize);
  if (col < 0 || col >= cols || row < 0 || row >= rows) return null;
  return { row, col };
}

// Shoelace formula — sign indicates winding direction. In this project's screen/Y-down coordinate
// system, rectToPolygon's own corner order (TL, TR, BR, BL) — clockwise when viewed on screen —
// comes out positive under this exact formula, so "positive = clockwise" is this codebase's
// convention (see ensureClockwise below).
export function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

// Clipper's ctUnion (see obstacleUnion.js) combines polygons under the nonzero fill rule, which ADDS
// windings where shapes overlap — but only when every input polygon winds the same direction. A
// hand-drawn freeform polygon (the editor's Polygon tool commits points in whatever order they were
// clicked, with no enforced winding) can easily end up wound opposite to a rect/grid-cell polygon
// (always clockwise, see rectToPolygon/gridCellPolygon). Where two oppositely-wound polygons then
// overlap, clockwise (+1) and counter-clockwise (-1) windings cancel to zero under nonzero fill,
// punching a gap or hole right through the middle of what should have merged solid. Normalizing every
// polygon to the same winding before it ever reaches Clipper (see obstacleUnion.js's
// collectObstaclePolygons) prevents this whole category of bug rather than patching one repro.
export function ensureClockwise(points) {
  return signedArea(points) < 0 ? [...points].reverse() : points;
}

// Orientation-based segment-segment intersection (standard computational-geometry primitive) — a
// different tool than voronoi.js's segmentIntersection (which finds where a segment crosses one
// specific infinite line, for half-plane clipping); this is a plain "do these two finite segments
// cross at all" test, used by polygonsOverlap below.
function orientation(a, b, c) {
  const v = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (Math.abs(v) < 1e-9) return 0;
  return v > 0 ? 1 : -1;
}
function onSegment(a, b, p) {
  return Math.min(a.x, b.x) <= p.x && p.x <= Math.max(a.x, b.x) && Math.min(a.y, b.y) <= p.y && p.y <= Math.max(a.y, b.y);
}
export function segmentsIntersect(a1, a2, b1, b2) {
  const o1 = orientation(a1, a2, b1);
  const o2 = orientation(a1, a2, b2);
  const o3 = orientation(b1, b2, a1);
  const o4 = orientation(b1, b2, a2);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(a1, a2, b1)) return true;
  if (o2 === 0 && onSegment(a1, a2, b2)) return true;
  if (o3 === 0 && onSegment(b1, b2, a1)) return true;
  if (o4 === 0 && onSegment(b1, b2, a2)) return true;
  return false;
}

/** Whether two simple polygons share any area or even just touch — vertex-in-other-polygon catches
 * full containment in either direction, edge-crossing catches a partial/star overlap where neither
 * polygon has a vertex inside the other. Works for any simple polygon (convex or not), not just the
 * convex Voronoi cells/axis-aligned map rect this is currently used for (see LocationsController's
 * empty-overlap check). */
export function polygonsOverlap(a, b) {
  if (a.some((p) => pointInPolygon(p, b))) return true;
  if (b.some((p) => pointInPolygon(p, a))) return true;
  for (let i = 0; i < a.length; i++) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (segmentsIntersect(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

export function polygonBounds(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}
