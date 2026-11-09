// Ear-clipping triangulation of a polygon-with-holes, for the "Show NavMesh" preview's face-line
// overlay only (CanvasView._drawNavMesh) — the server's real pathfinding mesh is a completely separate
// triangulation (NetTopologySuite's ConstrainedDelaunayTriangulator, run at server startup — see
// server/src/Geodata/NavMesh.cs) that this editor never computes or previews. This triangulator doesn't
// need to pick the same diagonals CDT would; it only needs *a* valid triangulation so the preview shows
// roughly how dense/subdivided a region is, and holes correctly cut out (never covered by a stray face).

function polygonArea2(ring) {
  let sum = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const a = ring[i], b = ring[(i + 1) % n];
    sum += (a.x * b.y - b.x * a.y);
  }
  return sum;
}

function isClockwise(ring) {
  return polygonArea2(ring) < 0;
}

// Point-in-triangle via barycentric sign test (inclusive of the edges — ear-clipping needs "no other
// vertex strictly inside", so callers should treat an edge-touching point as blocking too).
function pointInTriangle(p, a, b, c) {
  const d1 = (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);
  const d2 = (p.x - c.x) * (b.y - c.y) - (b.x - c.x) * (p.y - c.y);
  const d3 = (p.x - a.x) * (c.y - a.y) - (c.x - a.x) * (p.y - a.y);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

function segmentsIntersect(p1, p2, p3, p4) {
  const d = (a, b, c) => (c.x - a.x) * (b.y - a.y) - (b.x - a.x) * (c.y - a.y);
  const d1 = d(p3, p4, p1), d2 = d(p3, p4, p2), d3 = d(p1, p2, p3), d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Splices `hole` into `ring` via a bridge from the hole's rightmost vertex to the nearest ring vertex
 * whose bridge segment crosses none of `ring`'s own edges — turns a polygon-with-one-hole into a single
 * simple (self-touching) polygon ear-clipping can consume directly. Doesn't check the bridge against
 * *other*, not-yet-merged holes — a known simplification acceptable for a debug preview (see file header);
 * a pathological overlapping-holes layout could pick a crossing bridge, but ordinary navmesh shapes
 * (a big outer region, small separate obstacle holes) never hit this.
 */
function mergeHoleIntoRing(ring, hole) {
  let rightmostIdx = 0;
  for (let i = 1; i < hole.length; i++) if (hole[i].x > hole[rightmostIdx].x) rightmostIdx = i;
  const m = hole[rightmostIdx];

  let bestIdx = -1, bestDist = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const candidate = ring[i];
    let blocked = false;
    for (let j = 0; j < ring.length; j++) {
      const a = ring[j], b = ring[(j + 1) % ring.length];
      if (a === candidate || b === candidate) continue; // edges touching the candidate itself don't "cross" it
      if (segmentsIntersect(m, candidate, a, b)) { blocked = true; break; }
    }
    if (blocked) continue;
    const dist = Math.hypot(candidate.x - m.x, candidate.y - m.y);
    if (dist < bestDist) { bestDist = dist; bestIdx = i; }
  }
  // No clean bridge found (fully boxed in by the ring's own edges) — skip this hole rather than splice
  // a crossing bridge that would corrupt the whole ring's triangulation.
  if (bestIdx < 0) return ring;

  const holeFromM = [...hole.slice(rightmostIdx), ...hole.slice(0, rightmostIdx)];
  const bridgePoint = ring[bestIdx];
  const merged = [
    ...ring.slice(0, bestIdx + 1),
    ...holeFromM,
    m, // close the hole loop back at its own start point
    bridgePoint, // return to the ring, duplicated, closing the bridge channel
    ...ring.slice(bestIdx + 1),
  ];
  return merged;
}

// Some obstacle geometry authored elsewhere in this repo stores its ring's closing point twice (the
// first vertex repeated as the last) — harmless for a fill/area calculation, but a genuine zero-area
// degenerate ear if it survives into ear-clipping (two of a "triangle"'s three points coinciding). Drop
// any point equal to its immediate predecessor (wrapping around the ring too) before triangulating.
function dedupeConsecutive(ring) {
  const out = [];
  for (const p of ring) {
    const prev = out[out.length - 1];
    if (!prev || prev.x !== p.x || prev.y !== p.y) out.push(p);
  }
  if (out.length > 1 && out[0].x === out[out.length - 1].x && out[0].y === out[out.length - 1].y) out.pop();
  return out;
}

/** Triangulates one {points, holes} navmesh polygon into an array of [a,b,c] point-triples. Empty in, empty out. */
export function triangulatePolygon({ points, holes = [] }) {
  const outer = dedupeConsecutive(points ?? []);
  if (outer.length < 3) return [];

  let ring = isClockwise(outer) ? outer.slice().reverse() : outer.slice(); // ear-clipping below assumes CCW
  for (const rawHole of holes) {
    const hole = dedupeConsecutive(rawHole);
    if (hole.length < 3) continue;
    const holeCW = isClockwise(hole) ? hole.slice() : hole.slice().reverse(); // holes must wind opposite the outer ring
    ring = mergeHoleIntoRing(ring, holeCW);
  }

  return delaunayFlip(earClip(ring));
}

function earClip(ring) {
  const poly = ring.slice();
  const triangles = [];
  let guard = 0;
  const guardMax = poly.length * poly.length + 10; // generous — a real failure loops far sooner than this

  while (poly.length > 3 && guard++ < guardMax) {
    let clipped = false;
    for (let i = 0; i < poly.length; i++) {
      const prev = poly[(i - 1 + poly.length) % poly.length];
      const curr = poly[i];
      const next = poly[(i + 1) % poly.length];

      // Convex test (CCW winding: a left turn at `curr` means cross(prev->curr, curr->next) >= 0).
      const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
      if (cross < 0) continue; // reflex vertex — can't be an ear

      let containsAnother = false;
      for (let j = 0; j < poly.length; j++) {
        if (j === i || poly[j] === prev || poly[j] === curr || poly[j] === next) continue;
        if (pointInTriangle(poly[j], prev, curr, next)) { containsAnother = true; break; }
      }
      if (containsAnother) continue;

      triangles.push([prev, curr, next]);
      poly.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break; // degenerate input (self-intersecting merge, etc.) — return what's clipped so far rather than looping forever
  }
  if (poly.length === 3) triangles.push([poly[0], poly[1], poly[2]]);

  return triangles;
}

function signedArea2(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
}

// True if D lies strictly inside the circumcircle of CCW-wound triangle A,B,C — the standard Delaunay
// in-circle predicate (a 3x3 determinant over each point shifted so D sits at the origin).
function inCircumcircle(a, b, c, d) {
  const ax = a.x - d.x, ay = a.y - d.y;
  const bx = b.x - d.x, by = b.y - d.y;
  const cx = c.x - d.x, cy = c.y - d.y;
  const det =
    (ax * ax + ay * ay) * (bx * cy - cx * by) -
    (bx * bx + by * by) * (ax * cy - cx * ay) +
    (cx * cx + cy * cy) * (ax * by - bx * ay);
  return det > 0;
}

// True if the quad, walked in this exact point order, turns the same way at all 4 corners — the shape
// a flip needs (otherwise swapping the diagonal would invert or self-cross a triangle instead of
// producing two valid ones).
function isConvexQuad(p, r, q, s) {
  const c1 = signedArea2(p, r, q), c2 = signedArea2(r, q, s), c3 = signedArea2(q, s, p), c4 = signedArea2(s, p, r);
  return (c1 > 0 && c2 > 0 && c3 > 0 && c4 > 0) || (c1 < 0 && c2 < 0 && c3 < 0 && c4 < 0);
}

function buildEdgeMap(triangles) {
  const map = new Map(); // "id1_id2" (id1<id2) -> triangle indices sharing that edge
  const ids = new Map(); // point object identity -> stable small integer, so bridge-duplicated points collapse to one id
  let nextId = 0;
  const idOf = (p) => {
    if (!ids.has(p)) ids.set(p, nextId++);
    return ids.get(p);
  };
  const keyOf = (a, b) => {
    const ia = idOf(a), ib = idOf(b);
    return ia < ib ? `${ia}_${ib}` : `${ib}_${ia}`;
  };
  triangles.forEach(([a, b, c], ti) => {
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = keyOf(p, q);
      const list = map.get(key);
      if (list) list.push(ti); else map.set(key, [ti]);
    }
  });
  return map;
}

/**
 * Lawson's flip algorithm: repeatedly finds a shared edge whose two triangles fail the Delaunay
 * in-circle test and flips it to the quad's other diagonal, converging toward the same "maximize the
 * minimum angle" triangle shapes a real Delaunay triangulation has — this is what actually fixes the
 * long sliver triangles plain ear-clipping produces (most visibly right at a hole's bridge seam, see
 * mergeHoleIntoRing), without needing a full from-scratch Delaunay triangulator. An edge belonging to
 * only one triangle (the polygon/hole boundary itself, including a bridge seam's own two boundary
 * edges) is never a flip candidate — only a genuine interior diagonal shared by two triangles is.
 * Rebuilds the edge map fresh each pass rather than patching it incrementally after every flip — an
 * O(n) rebuild per pass is cheap next to how few passes real navmesh shapes need (see triangulate.test.js),
 * and it sidesteps a whole class of "did I update every affected edge" bookkeeping bugs.
 */
function delaunayFlip(triangles, maxPasses = 20) {
  let tris = triangles.map((t) => t.slice());

  for (let pass = 0; pass < maxPasses; pass++) {
    const edgeMap = buildEdgeMap(tris);
    let flippedAny = false;

    for (const triIndices of edgeMap.values()) {
      if (triIndices.length !== 2) continue;
      const [t1i, t2i] = triIndices;
      const t1 = tris[t1i], t2 = tris[t2i];

      const shared = t1.filter((v) => t2.includes(v));
      if (shared.length !== 2) continue; // a duplicated bridge point can make two triangles "share" 3 vertices without genuinely sharing an edge — not flippable
      const [p, q] = shared;
      const r = t1.find((v) => v !== p && v !== q);
      const s = t2.find((v) => v !== p && v !== q);
      if (!r || !s || r === s) continue;

      if (!isConvexQuad(p, r, q, s)) continue; // flipping a non-convex quad would invert a triangle — leave it

      const [A, B, C] = signedArea2(p, q, r) > 0 ? [p, q, r] : [q, p, r]; // CCW-orient for the in-circle test
      if (!inCircumcircle(A, B, C, s)) continue; // already locally Delaunay

      const t1New = signedArea2(r, p, s) > 0 ? [r, p, s] : [r, s, p];
      const t2New = signedArea2(r, s, q) > 0 ? [r, s, q] : [r, q, s];
      tris[t1i] = t1New;
      tris[t2i] = t2New;
      flippedAny = true;
    }

    if (!flippedAny) break;
  }

  return tris;
}
