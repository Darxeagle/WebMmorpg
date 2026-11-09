import { describe, it, expect } from 'vitest';
import { gridDimensions, gridCellPolygon, gridWallPolygons, worldToGridCell, polygonBounds, pointInPolygon, pointInPolygonWithHoles, signedArea, ensureClockwise, segmentsIntersect, polygonsOverlap } from '../src/navmesh/geometry.js';

describe('grid geometry helpers', () => {
  it('gridDimensions derives cols/rows from width/height/cellSize', () => {
    expect(gridDimensions({ width: 200, height: 100, cellSize: 50 })).toEqual({ cols: 4, rows: 2 });
  });

  it('gridDimensions floors at 1x1 even for a cellSize bigger than the grid', () => {
    expect(gridDimensions({ width: 10, height: 10, cellSize: 50 })).toEqual({ cols: 1, rows: 1 });
  });

  it('gridCellPolygon places an unrotated cell at the expected world bounds', () => {
    // 100x100 grid centered at (500,500), cellSize 50 -> 2x2 cells. Cell (0,0) is the top-left quadrant.
    const grid = { centerX: 500, centerY: 500, width: 100, height: 100, rotationDeg: 0, cellSize: 50 };
    const bounds = polygonBounds(gridCellPolygon(grid, 0, 0));
    expect(bounds).toEqual({ minX: 450, minY: 450, maxX: 500, maxY: 500 });

    const bottomRight = polygonBounds(gridCellPolygon(grid, 1, 1));
    expect(bottomRight).toEqual({ minX: 500, minY: 500, maxX: 550, maxY: 550 });
  });

  it('worldToGridCell finds the right cell for an unrotated grid, and null outside its footprint', () => {
    const grid = { centerX: 500, centerY: 500, width: 100, height: 100, rotationDeg: 0, cellSize: 50 };
    expect(worldToGridCell(grid, { x: 460, y: 460 })).toEqual({ row: 0, col: 0 });
    expect(worldToGridCell(grid, { x: 540, y: 540 })).toEqual({ row: 1, col: 1 });
    expect(worldToGridCell(grid, { x: 0, y: 0 })).toBeNull();
  });

  it('worldToGridCell round-trips a cell centroid back to itself through a 90° rotation', () => {
    const grid = { centerX: 0, centerY: 0, width: 100, height: 200, rotationDeg: 90, cellSize: 50 };
    const { cols, rows } = gridDimensions(grid);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const poly = gridCellPolygon(grid, row, col);
        const centroid = {
          x: poly.reduce((s, p) => s + p.x, 0) / poly.length,
          y: poly.reduce((s, p) => s + p.y, 0) / poly.length,
        };
        expect(worldToGridCell(grid, centroid)).toEqual({ row, col });
      }
    }
  });

  it('gridWallPolygons returns exactly one quad per marked wall cell', () => {
    const grid = { centerX: 0, centerY: 0, width: 100, height: 50, rotationDeg: 0, cellSize: 50, walls: [true, false] };
    const polys = gridWallPolygons(grid);
    expect(polys).toHaveLength(1);
    expect(polys[0]).toHaveLength(4);
  });
});

describe('pointInPolygon', () => {
  it('matches a plain square regardless of winding direction', () => {
    const cw = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
    const ccw = [...cw].reverse();
    expect(pointInPolygon({ x: 50, y: 50 }, cw)).toBe(true);
    expect(pointInPolygon({ x: 50, y: 50 }, ccw)).toBe(true);
    expect(pointInPolygon({ x: 150, y: 50 }, cw)).toBe(false);
  });

  // A classic bowtie quad — its two diagonals cross at the center, so the 4-point path traces two
  // triangular lobes pinched at (50,50). The kind of self-crossing a hand-drawn winding path (a road
  // strip doubling back at a sharp turn) can produce. Both lobes must read as filled, matching how
  // ctx.fill()'s default nonzero winding rule renders this shape (see CanvasView — none of its fill()
  // calls pass 'evenodd') — an even-odd ray-casting test agrees here too (this particular self-
  // intersection doesn't double-wind any region), but nonzero is the rule this function now commits to
  // matching the canvas by construction rather than by coincidence for whichever polygon shows up.
  it('a self-intersecting bowtie fills both triangular lobes, matching canvas nonzero-rule rendering', () => {
    const bowtie = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 100, y: 0 }, { x: 0, y: 100 }];
    expect(pointInPolygon({ x: 25, y: 50 }, bowtie)).toBe(true); // left lobe
    expect(pointInPolygon({ x: 75, y: 50 }, bowtie)).toBe(true); // right lobe
    expect(pointInPolygon({ x: 50, y: 10 }, bowtie)).toBe(false); // outside both lobes, above the pinch
    expect(pointInPolygon({ x: 50, y: 90 }, bowtie)).toBe(false); // outside both lobes, below the pinch
  });
});

describe('pointInPolygonWithHoles', () => {
  const outer = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }];
  const hole = [{ x: 30, y: 30 }, { x: 70, y: 30 }, { x: 70, y: 70 }, { x: 30, y: 70 }];

  it('is inside the outer ring but outside every hole', () => {
    expect(pointInPolygonWithHoles({ x: 10, y: 10 }, outer, [hole])).toBe(true);
    expect(pointInPolygonWithHoles({ x: 50, y: 50 }, outer, [hole])).toBe(false);
  });

  it('is outside the outer ring entirely regardless of holes', () => {
    expect(pointInPolygonWithHoles({ x: 200, y: 200 }, outer, [hole])).toBe(false);
  });

  it('defaults to plain pointInPolygon when no holes are given', () => {
    expect(pointInPolygonWithHoles({ x: 50, y: 50 }, outer)).toBe(true);
  });
});

describe('signedArea / ensureClockwise', () => {
  // rectToPolygon's own corner order (TL, TR, BR, BL) is this codebase's clockwise convention.
  const clockwiseSquare = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }];
  const counterClockwiseSquare = [...clockwiseSquare].reverse();

  it('signedArea is positive for a clockwise polygon, negative for the same polygon reversed', () => {
    expect(signedArea(clockwiseSquare)).toBeGreaterThan(0);
    expect(signedArea(counterClockwiseSquare)).toBeLessThan(0);
  });

  it('ensureClockwise leaves an already-clockwise polygon untouched', () => {
    expect(ensureClockwise(clockwiseSquare)).toEqual(clockwiseSquare);
  });

  it('ensureClockwise reverses a counter-clockwise polygon to clockwise', () => {
    const result = ensureClockwise(counterClockwiseSquare);
    expect(signedArea(result)).toBeGreaterThan(0);
    expect(result).toEqual(clockwiseSquare);
  });
});

describe('segmentsIntersect', () => {
  it('detects two crossing segments', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(true);
  });

  it('reports false for two segments that don\'t cross', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 10 }, { x: 1, y: 10 })).toBe(false);
  });

  it('reports false for two parallel, non-overlapping segments', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 5 }, { x: 10, y: 5 })).toBe(false);
  });

  it('detects a touching (collinear, overlapping) pair of segments', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 15, y: 0 })).toBe(true);
  });

  it('detects an endpoint-touching pair (a T junction)', () => {
    expect(segmentsIntersect({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 10 })).toBe(true);
  });
});

describe('polygonsOverlap', () => {
  const square = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

  it('true when one polygon is fully inside another', () => {
    expect(polygonsOverlap(square(2, 2, 4, 4), square(0, 0, 10, 10))).toBe(true);
  });

  it('true when polygons partially overlap (neither vertex is inside the other, a plus-sign case)', () => {
    const horizontal = [{ x: 0, y: 4 }, { x: 10, y: 4 }, { x: 10, y: 6 }, { x: 0, y: 6 }];
    const vertical = [{ x: 4, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 10 }, { x: 4, y: 10 }];
    expect(polygonsOverlap(horizontal, vertical)).toBe(true);
  });

  it('false for two disjoint polygons', () => {
    expect(polygonsOverlap(square(0, 0, 10, 10), square(100, 100, 110, 110))).toBe(false);
  });

  it('true for two polygons that only touch along a shared edge', () => {
    expect(polygonsOverlap(square(0, 0, 10, 10), square(10, 0, 20, 10))).toBe(true);
  });

  it('is symmetric — order of arguments doesn\'t change the result', () => {
    const a = square(0, 0, 10, 10);
    const b = square(5, 5, 15, 15);
    expect(polygonsOverlap(a, b)).toBe(polygonsOverlap(b, a));
    const c = square(100, 100, 110, 110);
    expect(polygonsOverlap(a, c)).toBe(polygonsOverlap(c, a));
  });
});
