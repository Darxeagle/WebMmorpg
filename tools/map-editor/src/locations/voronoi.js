// World tab: the Voronoi tessellation that IS the game world — every playable map's own bounds are
// just whichever of these cells get assigned to it (see LocationsController.assignedCellPolygons), not
// some separately-authored rectangle. Sized off WorldLayoutModel's own `cellSize` setting, centered on
// the world origin — see buildVoronoiField's own header below for the full contract.

// Deterministic PRNG (mulberry32) driving the per-site jitter below — a given seed always reproduces
// the same jitter, so "Reroll" (LocationsController.reroll bumps `worldLayout.seed`) still reshuffles
// the world's look, same as before this file moved off pure blue noise.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Site positions sit on a regular (pointy-top) hex lattice, generated ring-by-ring outward from the
// origin rather than scattered randomly — this gives every site a stable, predictable index instead of
// the arbitrary discovery order a randomized scatter would produce:
//   - index 0 is always the center site (the origin) — never jittered, so it's always the exact center.
//   - ring 1 (the 6 sites immediately around it), then ring 2 (12 sites), then ring 3 (18), etc. —
//     ring N has 6*N sites, each exactly N hex-steps from the center.
//   - within a ring, sites are ordered clockwise starting from the site due EAST of center.
// Every non-center site is then nudged by up to JITTER_FACTOR * spacing on each axis (seeded — see
// mulberry32 above) so the world doesn't read as a perfectly mechanical grid. The index contract above
// (site N is always ring N's own site, ring-internal order always clockwise-from-east) describes the
// underlying LATTICE, not the jittered output — jitter is large enough at this factor that, in a
// worst-case draw, two ring-1 neighbors could in principle land in a visually swapped order (ring 1 is
// the tightest ring: its 6 sites sit exactly `spacing` from center, and JITTER_FACTOR=0.4's max
// Euclidean offset — spacing*0.4*sqrt(2) ≈ 0.57*spacing — exceeds half the 60° neighbor spacing at that
// radius). See voronoi.test.js's own worked bound for the exact math and how large a JITTER_FACTOR still
// keeps that provably impossible, if this ever needs tightening back up.
// Axial (q, r) hex coordinates (see redblobgames.com/grids/hexagons for the standard reference) — `q`
// increases east-ish, `r` increases south-ish. Two axial cells are adjacent iff they differ by exactly
// one of HEX_DIRECTIONS below.
const HEX_DIRECTIONS = [
  [1, 0], // due east (0°) — ring index 0 in every ring starts here
  [0, 1], // 60°  (south-east-ish, screen space)
  [-1, 1], // 120°
  [-1, 0], // 180° (due west)
  [0, -1], // 240°
  [1, -1], // 300°
];

// Every axial cell exactly `radius` hex-steps from the origin, in clockwise order starting due east —
// see this file's own header for why this specific order matters (it's the whole point of moving off
// blue noise). `radius` must be >= 1; ring 0 is just the origin, handled separately by the caller.
function hexRing(radius) {
  const cells = [];
  let [q, r] = HEX_DIRECTIONS[0].map((d) => d * radius); // the ring's own "due east" corner
  for (let side = 0; side < 6; side++) {
    // A hex ring's 6 corners sit at `radius * HEX_DIRECTIONS[k]` for k=0..5, but walking corner k to
    // corner k+1 steps along HEX_DIRECTIONS[k+2] (two ahead), not HEX_DIRECTIONS[k+1] — a ring's edges
    // run "sideways" relative to its own corners, not along them.
    const [dq, dr] = HEX_DIRECTIONS[(side + 2) % 6];
    for (let step = 0; step < radius; step++) {
      cells.push([q, r]);
      q += dq;
      r += dr;
    }
  }
  return cells;
}

// Axial -> pixel, calibrated so two ADJACENT sites are exactly `spacing` world units apart (matching
// what `cellSize` meant for the old blue-noise field: the distance between neighboring sites).
function axialToPixel(q, r, spacing) {
  return {
    x: spacing * (q + r / 2),
    y: spacing * (r * (Math.sqrt(3) / 2)),
  };
}

const JITTER_FACTOR = 0.4; // ± this fraction of `spacing`, per axis — see this file's own header

// Sites in the exact center-then-ring-by-ring-clockwise-from-east order described above, out to
// `ringCount` rings, with `seed`-driven jitter on every site but the center.
function generateHexSites(spacing, ringCount, seed) {
  const rng = mulberry32(seed);
  const jitter = () => (rng() * 2 - 1) * spacing * JITTER_FACTOR;
  const sites = [{ x: 0, y: 0 }]; // ring 0: the exact center, always index 0, never jittered
  for (let radius = 1; radius <= ringCount; radius++) {
    for (const [q, r] of hexRing(radius)) {
      const { x, y } = axialToPixel(q, r, spacing);
      sites.push({ x: Math.round(x + jitter()), y: Math.round(y + jitter()) });
    }
  }
  return sites;
}

// Sutherland-Hodgman clip of `polygon` against the half-plane a*x + b*y <= c (points on the boundary
// count as inside — matters here since two sites' perpendicular bisector is exact-equality territory).
// Exported so worldGraph.js's cell-adjacency detection can reuse this exact primitive rather than
// reimplementing half-plane clipping a second time.
export function clipToHalfPlane(polygon, a, b, c) {
  const result = [];
  const n = polygon.length;
  for (let i = 0; i < n; i++) {
    const curr = polygon[i];
    const prev = polygon[(i - 1 + n) % n];
    const currIn = a * curr.x + b * curr.y <= c;
    const prevIn = a * prev.x + b * prev.y <= c;
    if (currIn !== prevIn) result.push(segmentIntersection(prev, curr, a, b, c));
    if (currIn) result.push(curr);
  }
  return result;
}

export function segmentIntersection(p1, p2, a, b, c) {
  const d1 = a * p1.x + b * p1.y - c;
  const d2 = a * p2.x + b * p2.y - c;
  const t = d1 / (d1 - d2);
  return { x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) };
}

// The perpendicular bisector between `site` and `other`, expressed as the half-plane a*x + b*y <= c
// meaning "closer to `site` than to `other`" — the exact math computeVoronoiCells clips each cell's
// polygon against for every other site. Exported so worldGraph.js's cell-adjacency detection can derive
// the same a/b/c coefficients for one specific pair without duplicating this formula.
export function perpendicularBisector(site, other) {
  const a = 2 * (other.x - site.x);
  const b = 2 * (other.y - site.y);
  const c = other.x * other.x + other.y * other.y - (site.x * site.x + site.y * site.y);
  return { a, b, c };
}

// Exact Voronoi cell for each site: start from the field's bounding rect and clip away everything
// closer to any other site. O(n^2) in site count, which is fine at the ~100 sites this tab uses.
function computeVoronoiCells(sites, bounds) {
  const rect = [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
    { x: bounds.minX, y: bounds.maxY },
  ];
  return sites.map((site, i) => {
    let poly = rect;
    for (let j = 0; j < sites.length && poly.length > 0; j++) {
      if (j === i) continue;
      const { a, b, c } = perpendicularBisector(site, sites[j]);
      poly = clipToHalfPlane(poly, a, b, c);
    }
    return { site, points: poly };
  });
}

const FIELD_RING_COUNT = 5; // 1 + 6+12+18+24+30 = 91 sites, matching the old field's ~100-site scale

// Field is FIELD_RING_COUNT rings of hex-lattice sites (91 at the default), centered on the world
// origin — `cellSize` is the world layer's own setting (WorldLayoutModel.cellSize), not derived from
// any specific map's own dimensions (which no longer exist as a MapModel concept at all — a map's own
// "bounds" are now just wherever its assigned Voronoi cells happen to be, see
// LocationsController.assignedCellPolygons). The field's center is always the origin (0,0), not any
// particular map's center, since the field represents the whole world, independent of which map (if
// any) happens to be loaded in the editor right now. `seed` drives the per-site jitter (see
// generateHexSites's own header) — same deterministic-per-seed, reshuffle-on-Reroll contract this field
// always had, just jittering a fixed lattice now instead of scattering from scratch.
export function buildVoronoiField(cellSize, seed) {
  const spacing = Math.max(cellSize, 1);
  const bounds = {
    minX: -spacing * (FIELD_RING_COUNT + 1),
    minY: -spacing * (FIELD_RING_COUNT + 1),
    maxX: spacing * (FIELD_RING_COUNT + 1),
    maxY: spacing * (FIELD_RING_COUNT + 1),
  };
  const sites = generateHexSites(spacing, FIELD_RING_COUNT, seed);
  const cells = computeVoronoiCells(sites, bounds);
  return { bounds, sites, cells };
}
