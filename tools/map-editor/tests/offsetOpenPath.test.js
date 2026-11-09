import { describe, it, expect } from 'vitest';
import { offsetOpenPath } from '../src/navmesh/offsetOpenPath.js';

describe('offsetOpenPath', () => {
  it('turns a straight 2-point path into a closed strip roughly `width` wide', () => {
    const strip = offsetOpenPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], 20);
    expect(strip.length).toBeGreaterThanOrEqual(4);

    const ys = strip.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(20, 0);

    // Rounded caps (etOpenRound) extend a little past the segment's own endpoints.
    const xs = strip.map((p) => p.x);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(100);
    expect(Math.min(...xs)).toBeLessThanOrEqual(0);
  });

  it('a multi-vertex path still produces one closed ring', () => {
    const strip = offsetOpenPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], 10);
    expect(strip.length).toBeGreaterThan(0);
    // Sanity: every point should be within a plausible bounding box around the path + half-width slop.
    for (const p of strip) {
      expect(p.x).toBeGreaterThanOrEqual(-10);
      expect(p.x).toBeLessThanOrEqual(110);
      expect(p.y).toBeGreaterThanOrEqual(-10);
      expect(p.y).toBeLessThanOrEqual(110);
    }
  });

  it('returns an empty array for a degenerate (fewer than 2 points) path', () => {
    expect(offsetOpenPath([], 20)).toEqual([]);
    expect(offsetOpenPath([{ x: 0, y: 0 }], 20)).toEqual([]);
  });

  it('returns an empty array for a non-positive width', () => {
    expect(offsetOpenPath([{ x: 0, y: 0 }, { x: 10, y: 0 }], 0)).toEqual([]);
    expect(offsetOpenPath([{ x: 0, y: 0 }, { x: 10, y: 0 }], -5)).toEqual([]);
  });

  it('a wider road produces a taller strip than a narrower one over the same path', () => {
    const narrow = offsetOpenPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], 10);
    const wide = offsetOpenPath([{ x: 0, y: 0 }, { x: 100, y: 0 }], 50);
    const heightOf = (strip) => Math.max(...strip.map((p) => p.y)) - Math.min(...strip.map((p) => p.y));
    expect(heightOf(wide)).toBeGreaterThan(heightOf(narrow));
  });
});
