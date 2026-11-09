// Voronoi cells by half-plane clipping: the patchwork of `paint.patches` needs a partition of an area into irregular cells, and the editor's
// own voronoi (src/locations/**) is out of scope by decision. This is a small, exact, dependency-free replacement: every cell starts as the
// bounding box and is clipped by the bisector between its site and each other site, nearest first, until no farther site can still cut it.
//
//   clipHalfPlane(poly, a, b, c)       Sutherland-Hodgman: the part of a polygon with a*x + b*y <= c
//   voronoiCells(sites, box)           the cell of every site (convex polygons, same order, clockwise on screen); cells partition the box
//   warpedCell(cell, warp, spacing)    a cell with its edges densified in a CANONICAL direction and moved by a continuous function, so two
//                                      neighbours that share an edge still share it after the warp (organic borders without gaps or overlaps)
//
// Pure functions of their arguments; floating point output (the caller rounds when it stores shapes).

/** @typedef {{ x: number, y: number }} Point */

/**
 * Keeps the part of the polygon `poly` that satisfies a*x + b*y <= c (one Sutherland-Hodgman step; exact for a convex polygon, and the
 * orientation of the input is kept).
 * @param {Point[]} poly
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @returns {Point[]} [] when nothing remains
 */
export function clipHalfPlane(poly, a, b, c) {
  const out = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % n];
    const dp = a * p.x + b * p.y - c;
    const dq = a * q.x + b * q.y - c;
    if (dp <= 0) out.push(p);
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
      const t = dp / (dp - dq);
      out.push({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
    }
  }
  return out.length >= 3 ? out : [];
}

/**
 * The Voronoi cell of every site inside `box`: the points of the box that are closer to this site than to any other. Exact: the other sites are
 * visited nearest first and the loop stops as soon as the next site is so far away that its bisector (half the distance from this site) lies
 * beyond the farthest corner of the cell. Two sites at the same place: the first keeps the cell, the second gets [].
 * @param {Point[]} sites
 * @param {{ minX: number, minY: number, maxX: number, maxY: number }} box
 * @returns {Point[][]} one convex polygon per site ([] for a site that lost its cell)
 */
export function voronoiCells(sites, box) {
  const boxPoly = [
    { x: box.minX, y: box.minY },
    { x: box.maxX, y: box.minY },
    { x: box.maxX, y: box.maxY },
    { x: box.minX, y: box.maxY },
  ];
  return sites.map((s, i) => {
    const near = [];
    for (let j = 0; j < sites.length; j++) {
      if (j === i) continue;
      const dx = sites[j].x - s.x;
      const dy = sites[j].y - s.y;
      near.push({ j, d2: dx * dx + dy * dy });
    }
    near.sort((p, q) => p.d2 - q.d2 || p.j - q.j);
    let cell = boxPoly;
    let reach2 = Math.max(...cell.map((v) => (v.x - s.x) ** 2 + (v.y - s.y) ** 2));
    for (const { j, d2 } of near) {
      if (d2 / 4 > reach2) break; // the bisector is farther than the farthest corner of the cell: neither this site nor any later one can cut it
      if (d2 === 0) {
        if (j < i) return []; // a duplicate: the earlier site owns the cell
        continue;
      }
      const o = sites[j];
      const a = o.x - s.x;
      const b = o.y - s.y;
      cell = clipHalfPlane(cell, a, b, (a * (s.x + o.x)) / 2 + (b * (s.y + o.y)) / 2);
      if (cell.length < 3) return [];
      reach2 = Math.max(...cell.map((v) => (v.x - s.x) ** 2 + (v.y - s.y) ** 2));
    }
    return cell;
  });
}

const lexLess = (p, q) => p.x < q.x || (p.x === q.x && p.y < q.y);

/**
 * The points of one edge a -> b, starting at a and not including b, spaced about `spacing` apart. They are always computed from the
 * lexicographically smaller endpoint towards the larger one (and reversed when the edge runs the other way), so the two cells that share the
 * edge produce bit-identical points.
 */
function edgePoints(a, b, spacing) {
  const flip = lexLess(b, a);
  const [p, q] = flip ? [b, a] : [a, b];
  const k = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / spacing));
  const pts = [];
  for (let m = 0; m < k; m++) pts.push({ x: p.x + ((q.x - p.x) * m) / k, y: p.y + ((q.y - p.y) * m) / k });
  if (!flip) return pts;
  // pts = p .. just before q (p = b, q = a): walking a -> b gives a, then the interior points backwards, without b
  return [{ x: a.x, y: a.y }, ...pts.slice(1).reverse()];
}

/**
 * A polygon (a Voronoi cell) with every edge densified and every vertex moved by `warp(point) -> point`, a function that is continuous in
 * position (a domain warp). Two cells that share an edge get the same densified points on it, hence the same warped border: the partition
 * stays a partition. Not simple-guaranteed for a warp whose displacement exceeds half the cell: callers keep amp well below the cell size.
 * @param {Point[]} cell
 * @param {(p: Point) => Point} warp
 * @param {number} [spacing] distance between the points of an edge before the warp
 * @returns {Point[]}
 */
export function warpedCell(cell, warp, spacing = 25) {
  const out = [];
  for (let i = 0; i < cell.length; i++) {
    for (const p of edgePoints(cell[i], cell[(i + 1) % cell.length], spacing)) out.push(warp(p));
  }
  return out;
}
