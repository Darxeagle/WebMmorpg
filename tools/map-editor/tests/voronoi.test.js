import { describe, it, expect } from 'vitest';
import { buildVoronoiField } from '../src/locations/voronoi.js';
import { pointInPolygon, polygonBounds } from '../src/navmesh/geometry.js';

const CELL_SIZE = 6000;
// Every non-center site is jittered by up to ±0.4*spacing per axis (see voronoi.js's JITTER_FACTOR) —
// a hard, bounded offset, not an unbounded distribution, so worst-case deviation is provable rather than
// just "usually small": max Euclidean jitter magnitude is spacing*0.4*sqrt(2) ≈ 0.5657*spacing.
const MAX_JITTER_FRACTION = 0.4 * Math.SQRT2;

// Clockwise angle from due east, matching this codebase's y-down canvas convention (see voronoi.js's
// own header — atan2(y,x) already increases clockwise when y increases downward).
function clockwiseAngleFromEast(p) {
  const deg = (Math.atan2(p.y, p.x) * 180) / Math.PI;
  return deg < 0 ? deg + 360 : deg;
}

// Shortest signed angular difference (degrees), wrapped to (-180, 180] — for comparing a jittered
// angle against its nominal, wraparound-safe.
function angularDiff(a, b) {
  return ((a - b + 540) % 360) - 180;
}

describe('buildVoronoiField', () => {
  it('site 0 is always the exact center of the field, at the world origin (never jittered)', () => {
    const { sites } = buildVoronoiField(CELL_SIZE, 1);
    expect(sites[0]).toEqual({ x: 0, y: 0 });
  });

  it('generates 91 sites (5 rings: 1 + 6+12+18+24+30) at the default ring count', () => {
    const { sites } = buildVoronoiField(CELL_SIZE, 1);
    expect(sites.length).toBe(91);
  });

  it("ring 1 (sites 1-6) sit roughly one cellSize from the center, within the jitter's own provable bound", () => {
    const { sites } = buildVoronoiField(CELL_SIZE, 1);
    const ring1 = sites.slice(1, 7);
    for (const site of ring1) {
      const dist = Math.hypot(site.x, site.y);
      expect(dist).toBeGreaterThan(CELL_SIZE * (1 - MAX_JITTER_FRACTION) - 1);
      expect(dist).toBeLessThan(CELL_SIZE * (1 + MAX_JITTER_FRACTION) + 1);
    }
  });

  it('within a ring, sites stay roughly clockwise-from-east ordered — at this JITTER_FACTOR, ring 1 is no longer a PROVABLE guarantee (see voronoi.js\'s own header), just the expected case', () => {
    const { sites } = buildVoronoiField(CELL_SIZE, 1);
    const ring1 = sites.slice(1, 7);
    const angles = ring1.map(clockwiseAngleFromEast);
    // Max possible angular deviation at ring 1 (the tightest ring): arcsin(MAX_JITTER_FRACTION) ≈ 34.4°
    // — this now EXCEEDS the 30° half-spacing between neighbors, so unlike the smaller JITTER_FACTOR
    // this test used to assert against, a worst-case draw could in principle swap two neighbors' visible
    // order. Tolerance below is sized to the real worst-case bound (not a safety margin under it), so
    // this only fails if a future JITTER_FACTOR change pushes deviation even further out.
    const maxDeviationDeg = (Math.asin(MAX_JITTER_FRACTION) * 180) / Math.PI;
    for (let i = 0; i < angles.length; i++) {
      expect(Math.abs(angularDiff(angles[i], i * 60))).toBeLessThan(maxDeviationDeg + 1);
    }
  });

  it('is deterministic for a given seed, and differs across seeds (jitter is seeded — see LocationsController.reroll)', () => {
    const a = buildVoronoiField(CELL_SIZE, 1);
    const b = buildVoronoiField(CELL_SIZE, 1);
    expect(a.sites).toEqual(b.sites);

    const c = buildVoronoiField(CELL_SIZE, 2);
    expect(c.sites).not.toEqual(a.sites);
  });

  it('a different cellSize rescales the whole lattice (still centered on the origin)', () => {
    const small = buildVoronoiField(3000, 1);
    const large = buildVoronoiField(6000, 1);
    expect(small.sites[0]).toEqual({ x: 0, y: 0 });
    expect(large.sites[0]).toEqual({ x: 0, y: 0 });
    expect(Math.hypot(large.sites[1].x, large.sites[1].y)).toBeCloseTo(2 * Math.hypot(small.sites[1].x, small.sites[1].y), -1);
  });

  it('every cell is a valid polygon that contains its own site', () => {
    const { cells } = buildVoronoiField(CELL_SIZE, 1);
    for (const cell of cells) {
      expect(cell.points.length).toBeGreaterThanOrEqual(3);
      expect(pointInPolygon(cell.site, cell.points)).toBe(true);
    }
  });

  it('every cell stays within the field bounds', () => {
    const { bounds, cells } = buildVoronoiField(CELL_SIZE, 1);
    for (const cell of cells) {
      const b = polygonBounds(cell.points);
      expect(b.minX).toBeGreaterThanOrEqual(bounds.minX - 1);
      expect(b.minY).toBeGreaterThanOrEqual(bounds.minY - 1);
      expect(b.maxX).toBeLessThanOrEqual(bounds.maxX + 1);
      expect(b.maxY).toBeLessThanOrEqual(bounds.maxY + 1);
    }
  });

  it('field bounds are centered on the world origin', () => {
    const { bounds } = buildVoronoiField(8000, 1);
    expect((bounds.minX + bounds.maxX) / 2).toBe(0);
    expect((bounds.minY + bounds.maxY) / 2).toBe(0);
  });

  it('a sample of points always land in the cell whose site is nearest (a real Voronoi partition)', () => {
    const { sites, cells } = buildVoronoiField(CELL_SIZE, 1);
    const samplePoints = [];
    for (let i = 0; i < 20; i++) {
      samplePoints.push(sites[(i * 7) % sites.length]); // reuse site coords as easy in-bounds samples
    }
    for (const p of samplePoints) {
      let nearestIndex = 0;
      let nearestDist = Infinity;
      sites.forEach((s, i) => {
        const d = (s.x - p.x) ** 2 + (s.y - p.y) ** 2;
        if (d < nearestDist) {
          nearestDist = d;
          nearestIndex = i;
        }
      });
      expect(pointInPolygon(p, cells[nearestIndex].points)).toBe(true);
    }
  });
});
