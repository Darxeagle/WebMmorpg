import { describe, it, expect } from 'vitest';
import { computeCellAdjacency, computeRoads } from '../src/locations/worldGraph.js';

describe('computeCellAdjacency', () => {
  // A symmetric 2x2 grid of sites, bounds chosen so every shared border's midpoint lands exactly on
  // the raw midpoint between its two sites (see the per-edge assertions below) — makes the expected
  // values easy to hand-verify: each cell is a plain quadrant, adjacent to its two edge-neighbors but
  // NOT its diagonal (which only touches at the single center point (50,50), zero-length, not an edge).
  const bounds = { minX: -50, minY: -50, maxX: 150, maxY: 150 };
  const sites = [
    { x: 0, y: 0 }, // 0: bottom-left
    { x: 100, y: 0 }, // 1: bottom-right
    { x: 0, y: 100 }, // 2: top-left
    { x: 100, y: 100 }, // 3: top-right
  ];
  const field = { bounds, sites };

  it('finds exactly the 4 edge-sharing pairs of a 2x2 grid, not the 2 diagonal pairs', () => {
    const edges = computeCellAdjacency(field);
    const pairs = edges.map((e) => `${e.cellA}-${e.cellB}`).sort();
    expect(pairs).toEqual(['0-1', '0-2', '1-3', '2-3']);
  });

  it('every adjacency edge has cellA < cellB', () => {
    const edges = computeCellAdjacency(field);
    for (const e of edges) expect(e.cellA).toBeLessThan(e.cellB);
  });

  it('each shared border midpoint lands on the raw midpoint between its two sites', () => {
    const edges = computeCellAdjacency(field);
    const midOf = (a, b) => edges.find((e) => e.cellA === a && e.cellB === b).midpoint;
    expect(midOf(0, 1)).toEqual({ x: 50, y: 0 });
    expect(midOf(0, 2)).toEqual({ x: 0, y: 50 });
    expect(midOf(1, 3)).toEqual({ x: 100, y: 50 });
    expect(midOf(2, 3)).toEqual({ x: 50, y: 100 });
  });

  it('a positive-length edge segment lies exactly on the perpendicular bisector of its two sites', () => {
    const edges = computeCellAdjacency(field);
    const e01 = edges.find((e) => e.cellA === 0 && e.cellB === 1);
    // Bisector of (0,0)/(100,0) is the vertical line x=50.
    for (const p of e01.edge) expect(p.x).toBeCloseTo(50);
    expect(Math.hypot(e01.edge[1].x - e01.edge[0].x, e01.edge[1].y - e01.edge[0].y)).toBeGreaterThan(0);
  });

  it('three mutually-adjacent sites (nothing to clip any pair away) are all pairwise adjacent', () => {
    const triSites = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 30, y: 200 },
    ];
    const triField = { bounds: { minX: -500, minY: -500, maxX: 500, maxY: 500 }, sites: triSites };
    const edges = computeCellAdjacency(triField);
    const pairs = edges.map((e) => `${e.cellA}-${e.cellB}`).sort();
    expect(pairs).toEqual(['0-1', '0-2', '1-2']);
  });
});

describe('computeRoads', () => {
  it('returns no roads with fewer than two city cells', () => {
    const field = { bounds: { minX: -50, minY: -50, maxX: 150, maxY: 150 }, sites: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };
    expect(computeRoads(field, {})).toEqual([]);
    expect(computeRoads(field, { 0: { type: 'city', city: { name: 'A', tier: 1, population: 1 } } })).toEqual([]);
  });

  it('routes a road between two non-adjacent cities through the intermediate hop, via MST shortest path', () => {
    // A---M---B collinear, spaced so A and B are NOT directly Voronoi-adjacent (M's own half-plane
    // constraint clips their direct bisector away entirely) — the road must detour through M.
    const bounds = { minX: -500, minY: -500, maxX: 750, maxY: 500 };
    const sites = [
      { x: 0, y: 0 }, // 0: city A
      { x: 100, y: 0 }, // 1: plain hop M
      { x: 250, y: 0 }, // 2: city B
    ];
    const field = { bounds, sites };

    const adjacency = computeCellAdjacency(field);
    const edge01 = adjacency.find((e) => e.cellA === 0 && e.cellB === 1);
    const edge12 = adjacency.find((e) => e.cellA === 1 && e.cellB === 2);
    expect(edge01).toBeTruthy();
    expect(edge12).toBeTruthy();
    expect(adjacency.some((e) => (e.cellA === 0 && e.cellB === 2))).toBe(false); // confirms the detour is actually necessary

    const zones = {
      0: { type: 'city', city: { name: 'A', tier: 1, population: 10 } },
      2: { type: 'city', city: { name: 'B', tier: 1, population: 10 } },
    };
    const roads = computeRoads(field, zones);
    expect(roads.length).toBe(1);
    const [road] = roads;
    expect(road.cityA).toBe(0);
    expect(road.cityB).toBe(2);
    expect(road.waypoints).toEqual([sites[0], edge01.midpoint, edge12.midpoint, sites[2]]);
  });

  it('connects 3 cities via a Minimum Spanning Tree, excluding the most expensive edge of a mutually-adjacent triangle', () => {
    // With only 3 sites, every pair is Voronoi-adjacent (see the adjacency describe block above), so
    // each of the 3 possible roads is a single direct hop — the MST should keep the two cheapest
    // (A-B=100, A-C≈202.2) and drop the priciest (B-C≈211.9).
    const sites = [
      { x: 0, y: 0 }, // 0: city A
      { x: 100, y: 0 }, // 1: city B
      { x: 30, y: 200 }, // 2: city C
    ];
    const field = { bounds: { minX: -500, minY: -500, maxX: 500, maxY: 500 }, sites };
    const zones = {
      0: { type: 'city', city: { name: 'A', tier: 1, population: 1 } },
      1: { type: 'city', city: { name: 'B', tier: 1, population: 1 } },
      2: { type: 'city', city: { name: 'C', tier: 1, population: 1 } },
    };

    const roads = computeRoads(field, zones);
    expect(roads.length).toBe(2);
    const pairs = roads.map((r) => [r.cityA, r.cityB].sort((x, y) => x - y).join('-')).sort();
    expect(pairs).toEqual(['0-1', '0-2']); // excludes 1-2 (B-C), the most expensive edge
    for (const road of roads) expect(road.waypoints.length).toBe(3); // direct single-hop: [siteA, mid, siteB]
  });

  it('ignores non-city zone kinds when picking which cells to connect', () => {
    const bounds = { minX: -50, minY: -50, maxX: 150, maxY: 150 };
    const sites = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
    ];
    const field = { bounds, sites };
    const zones = {
      0: { type: 'city', city: { name: 'A', tier: 1, population: 1 } },
      1: { type: 'farmland', ownerCellIndex: 0 },
      2: { type: 'city', city: { name: 'C', tier: 1, population: 1 } },
    };
    const roads = computeRoads(field, zones);
    expect(roads.length).toBe(1);
    expect([roads[0].cityA, roads[0].cityB].sort((a, b) => a - b)).toEqual([0, 2]);
  });
});
