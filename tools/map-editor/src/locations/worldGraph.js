// Cell-adjacency + road-network derivation over the Locations tab's Voronoi field (see voronoi.js).
// Both are pure functions of (field[, zones]) — nothing here is persisted; every consumer (CanvasView's
// road/ownership-line overlay, LocationsController's farmland/pasture owner auto-fill) recomputes on
// demand from whatever field/zones are currently live, same "derived, not stored" discipline the field
// itself already follows (see LocationsController.getField/getAdjacency/getRoads).
import { clipToHalfPlane, segmentIntersection, perpendicularBisector } from './voronoi.js';

// clipToHalfPlane (Sutherland-Hodgman) operates on a closed polygon ring; a Voronoi cell BORDER is an
// open segment, so clipping it against one half-plane is simpler: keep it whole if both endpoints are
// inside, drop it if both are outside, otherwise swap the outside endpoint for the boundary crossing —
// reusing the exact same segmentIntersection primitive clipToHalfPlane itself uses.
function clipSegmentToHalfPlane(segment, a, b, c) {
  const [p1, p2] = segment;
  const in1 = a * p1.x + b * p1.y <= c;
  const in2 = a * p2.x + b * p2.y <= c;
  if (in1 && in2) return segment;
  if (!in1 && !in2) return null;
  const ix = segmentIntersection(p1, p2, a, b, c);
  return in1 ? [p1, ix] : [ix, p2];
}

// The field's bounding rect expressed as four inward half-planes (same "a*x + b*y <= c means inside"
// convention as everywhere else here) — clipping a segment against all four is exactly clipping it to
// the rectangle.
function boundsHalfPlanes(bounds) {
  return [
    { a: 1, b: 0, c: bounds.maxX },
    { a: -1, b: 0, c: -bounds.minX },
    { a: 0, b: 1, c: bounds.maxY },
    { a: 0, b: -1, c: -bounds.minY },
  ];
}

// The exact shared border between sites[i] and sites[j], if any: their perpendicular bisector LINE,
// clipped first to the field bounds, then shrunk by every other site's own half-plane constraint —
// precisely the same clipping loop computeVoronoiCells runs to build a full cell polygon (see
// voronoi.js), just applied to a 2-point segment instead of a polygon ring. Two sites are adjacent iff
// this survives with positive length.
function borderSegment(sites, bounds, i, j) {
  const site = sites[i];
  const other = sites[j];
  const { a, b, c } = perpendicularBisector(site, other);

  // A point on the line (its two sites' own midpoint — see perpendicularBisector's header comment for
  // why that always lies exactly on the bisector), and a direction vector along the line (perpendicular
  // to the bisector's own normal (a,b)). Seeded long enough that clipping to bounds below always
  // determines the real extent rather than this seed length itself.
  const mid = { x: (site.x + other.x) / 2, y: (site.y + other.y) / 2 };
  const dirLen = Math.hypot(a, b) || 1;
  const dx = -b / dirLen;
  const dy = a / dirLen;
  const half = 2 * Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  let segment = [
    { x: mid.x - dx * half, y: mid.y - dy * half },
    { x: mid.x + dx * half, y: mid.y + dy * half },
  ];

  for (const hp of boundsHalfPlanes(bounds)) {
    segment = clipSegmentToHalfPlane(segment, hp.a, hp.b, hp.c);
    if (!segment) return null;
  }

  for (let k = 0; k < sites.length; k++) {
    if (k === i || k === j) continue;
    // A point equidistant from site i and site j (as every point on their bisector is, by definition)
    // is closer to site i than to site k iff it's closer to site j than to site k too — so clipping
    // against site i's own half-plane constraint relative to k is exactly the shared "closer to i AND
    // j than to k" constraint both cells need; no need to clip against both i's and j's version of it.
    const { a: ka, b: kb, c: kc } = perpendicularBisector(site, sites[k]);
    segment = clipSegmentToHalfPlane(segment, ka, kb, kc);
    if (!segment) return null;
  }

  const [p0, p1] = segment;
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1e-6) return null; // touches at a single point only — not a shared edge
  return segment;
}

/** Every adjacent pair of cells in `field` — `{cellA, cellB, edge:[p0,p1], midpoint}`, one entry per
 * shared Voronoi border, cellA < cellB. O(n^3) at this field's ~100-site density (~1e6 ops total) — the
 * same "cheap at this scale" budget buildVoronoiField already spends on its own O(n^2) cell clipping. */
export function computeCellAdjacency(field) {
  const { sites, bounds } = field;
  const edges = [];
  for (let i = 0; i < sites.length; i++) {
    for (let j = i + 1; j < sites.length; j++) {
      const segment = borderSegment(sites, bounds, i, j);
      if (!segment) continue;
      const midpoint = { x: (segment[0].x + segment[1].x) / 2, y: (segment[0].y + segment[1].y) / 2 };
      edges.push({ cellA: i, cellB: j, edge: segment, midpoint });
    }
  }
  return edges;
}

// ---- roads: a Minimum Spanning Tree over shortest-path distances between city cells, computed across
// the FULL cell-adjacency graph (every cell is a node, not just city cells) ----

function buildAdjacencyList(edges, sites, cellCount) {
  const graph = Array.from({ length: cellCount }, () => []);
  for (const e of edges) {
    const dist = Math.hypot(sites[e.cellA].x - sites[e.cellB].x, sites[e.cellA].y - sites[e.cellB].y);
    graph[e.cellA].push({ to: e.cellB, dist, midpoint: e.midpoint });
    graph[e.cellB].push({ to: e.cellA, dist, midpoint: e.midpoint });
  }
  return graph;
}

// Plain O(n^2) Dijkstra (no heap) — fine at this field's ~100-node scale, run once per city cell.
function dijkstra(graph, source) {
  const n = graph.length;
  const dist = new Array(n).fill(Infinity);
  const prev = new Array(n).fill(-1);
  const visited = new Array(n).fill(false);
  dist[source] = 0;
  for (let iter = 0; iter < n; iter++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1) break;
    visited[u] = true;
    for (const { to, dist: w } of graph[u]) {
      if (dist[u] + w < dist[to]) {
        dist[to] = dist[u] + w;
        prev[to] = u;
      }
    }
  }
  return { dist, prev };
}

function reconstructPath(prev, source, target) {
  const path = [target];
  let cur = target;
  while (cur !== source) {
    cur = prev[cur];
    if (cur === -1) return null; // unreachable
    path.push(cur);
  }
  path.reverse();
  return path;
}

// Prim's MST over `nodes`, weighted by weightFn(a,b) — O(V^2), trivial at the handful of city cells a
// field realistically carries.
function primMST(nodes, weightFn) {
  if (nodes.length < 2) return [];
  const inTree = [nodes[0]];
  const remaining = new Set(nodes.slice(1));
  const mstEdges = [];
  while (remaining.size > 0) {
    let best = null;
    for (const a of inTree) {
      for (const b of remaining) {
        const w = weightFn(a, b);
        if (best === null || w < best.w) best = { a, b, w };
      }
    }
    if (!best) break; // remaining cities unreachable from the tree — leave them roadless rather than throw
    inTree.push(best.b);
    remaining.delete(best.b);
    mstEdges.push({ a: best.a, b: best.b });
  }
  return mstEdges;
}

/** Road network: one polyline per Minimum-Spanning-Tree edge over shortest-path distances between every
 * pair of `kind: 'city'` cells in `zones`, computed across the FULL cell-adjacency graph (not just
 * direct neighbors — see this module's header). Each polyline threads through the midpoint of every
 * Voronoi border its shortest path crosses: `[site_A, mid(hop1), mid(hop2), ..., site_B]`, generalizing
 * "a road connects through the midpoint of the border between two adjacent cities" to multi-hop routes.
 * Pure/derived — never persisted, recompute on demand (see LocationsController.getRoads's cache).
 * Returns `[]` with fewer than two city cells. */
export function computeRoads(field, zones) {
  const { sites } = field;
  const cityIndices = Object.keys(zones ?? {})
    .map(Number)
    .filter((i) => zones[i]?.type === 'city');
  if (cityIndices.length < 2) return [];

  const edges = computeCellAdjacency(field);
  const graph = buildAdjacencyList(edges, sites, sites.length);

  const shortest = {};
  for (const c of cityIndices) shortest[c] = dijkstra(graph, c);

  const mstEdges = primMST(cityIndices, (a, b) => shortest[a].dist[b]);

  const roads = [];
  for (const { a, b } of mstEdges) {
    const path = reconstructPath(shortest[a].prev, a, b);
    if (!path) continue;
    const waypoints = [sites[path[0]]];
    for (let k = 0; k < path.length - 1; k++) {
      const hop = graph[path[k]].find((n) => n.to === path[k + 1]);
      waypoints.push(hop.midpoint);
    }
    waypoints.push(sites[path[path.length - 1]]);
    roads.push({ cityA: a, cityB: b, waypoints });
  }
  return roads;
}
