import { describe, it, expect } from 'vitest';
import { bakeObstacles, DEFAULT_BAKED_OBSTACLE_COLOR } from '../src/navmesh/bakeObstacles.js';
import { polygonBounds, pointInPolygonWithHoles } from '../src/navmesh/geometry.js';

function baseMapModel(overrides = {}) {
  return {
    obstacleRects: [],
    obstaclePolygons: [],
    grids: [],
    ...overrides,
  };
}

describe('bakeObstacles', () => {
  it('returns an empty array for a map with no obstacles at all', () => {
    expect(bakeObstacles(baseMapModel())).toEqual([]);
  });

  it('two overlapping rects merge into a single output polygon', () => {
    const map = baseMapModel({
      obstacleRects: [
        { centerX: 50, centerY: 50, width: 40, height: 40, rotationDeg: 0 },
        { centerX: 70, centerY: 50, width: 40, height: 40, rotationDeg: 0 },
      ],
    });

    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(1);
    // Merged bounds should span both rects' combined footprint (30..90 x 30..70), not just one of them.
    expect(polygonBounds(baked[0].points)).toEqual({ minX: 30, minY: 30, maxX: 90, maxY: 70 });
  });

  it('two separate (non-touching) rects stay as two separate output polygons', () => {
    const map = baseMapModel({
      obstacleRects: [
        { centerX: 50, centerY: 50, width: 20, height: 20, rotationDeg: 0 },
        { centerX: 500, centerY: 500, width: 20, height: 20, rotationDeg: 0 },
      ],
    });

    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(2);
  });

  it('every baked polygon gets its own id and the default color', () => {
    const map = baseMapModel({
      obstacleRects: [{ centerX: 50, centerY: 50, width: 20, height: 20, rotationDeg: 0 }],
    });

    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(1);
    expect(baked[0].color).toBe(DEFAULT_BAKED_OBSTACLE_COLOR);
    expect(typeof baked[0].id).toBe('string');
    expect(baked[0].id.length).toBeGreaterThan(0);
  });

  it('re-baking assigns fresh ids rather than reusing the previous bake\'s', () => {
    const map = baseMapModel({
      obstacleRects: [{ centerX: 50, centerY: 50, width: 20, height: 20, rotationDeg: 0 }],
    });

    const first = bakeObstacles(map);
    const second = bakeObstacles(map);
    expect(second[0].id).not.toBe(first[0].id);
  });

  it('a freeform polygon and a grid wall cell both feed into the same union as rects do', () => {
    const map = baseMapModel({
      obstaclePolygons: [{ points: [{ x: 300, y: 300 }, { x: 320, y: 300 }, { x: 320, y: 320 }, { x: 300, y: 320 }] }],
      grids: [
        {
          centerX: 100, centerY: 100, width: 100, height: 50, rotationDeg: 0, cellSize: 50,
          walls: [true, false],
        },
      ],
    });

    const baked = bakeObstacles(map);
    // Grid's one walled cell + the separate freeform polygon, nowhere near each other -> two outputs.
    expect(baked).toHaveLength(2);
  });

  it('is a no-op (empty array) for a map with only floor cells and no rects/polygons', () => {
    const map = baseMapModel({
      grids: [{ centerX: 100, centerY: 100, width: 100, height: 100, rotationDeg: 0, cellSize: 50, walls: new Array(4).fill(false) }],
    });

    expect(bakeObstacles(map)).toEqual([]);
  });

  // A closed ring of 4 wall rects (e.g. a building's outer walls) unions into one polygon whose own
  // enclosed courtyard is a genuine gap, not obstacle — Clipper reports that as a `hole` on the
  // ExPolygon (see obstacleUnion.js's unionPolygons). Losing that hole was the actual bug behind
  // "clicking clearly-open ground selects a building" / "a road running through a courtyard becomes
  // unselectable": the merged polygon's outer boundary alone, with no hole subtracted, claims the
  // whole enclosed interior as solid.
  it('a closed ring of obstacles bakes to one polygon with its enclosed courtyard as a hole', () => {
    const map = baseMapModel({
      obstacleRects: [
        { centerX: 50, centerY: 10, width: 120, height: 20, rotationDeg: 0 }, // top wall
        { centerX: 50, centerY: 90, width: 120, height: 20, rotationDeg: 0 }, // bottom wall
        { centerX: 10, centerY: 50, width: 20, height: 120, rotationDeg: 0 }, // left wall
        { centerX: 90, centerY: 50, width: 20, height: 120, rotationDeg: 0 }, // right wall
      ],
    });

    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(1);
    expect(baked[0].holes).toHaveLength(1);

    // The courtyard center (deep inside the ring, away from the walls themselves) must NOT count as
    // part of the obstacle once the hole is honored — even though it's still inside the outer ring.
    const courtyard = { x: 50, y: 50 };
    const onAWall = { x: 50, y: 10 };
    expect(pointInPolygonWithHoles(courtyard, baked[0].points, baked[0].holes)).toBe(false);
    expect(pointInPolygonWithHoles(onAWall, baked[0].points, baked[0].holes)).toBe(true);
  });

  // A hand-drawn freeform Polygon (the editor's Polygon tool) commits points in whatever order they
  // were clicked — nothing enforces a winding direction, unlike rects/grid cells which are always
  // clockwise by construction (see rectToPolygon/gridCellPolygon). Before collectObstaclePolygons
  // normalized every input to the same winding (see geometry.js's ensureClockwise), a freeform polygon
  // that happened to be wound counter-clockwise would cancel out where it overlapped a clockwise rect
  // under Clipper's nonzero fill rule — splitting what should have been one solid union into two
  // separate notched shapes with a gap punched right through the overlap, instead of merging cleanly.
  it('a clockwise obstacle and a counter-clockwise freeform polygon still merge into one solid shape', () => {
    const clockwiseRect = { centerX: 50, centerY: 50, width: 100, height: 100, rotationDeg: 0 }; // 0,0..100,100
    // Deliberately wound counter-clockwise (reverse of rectToPolygon's own TL,TR,BR,BL convention).
    const counterClockwisePolygon = {
      points: [{ x: 50, y: 50 }, { x: 50, y: 150 }, { x: 150, y: 150 }, { x: 150, y: 50 }],
    };
    const map = baseMapModel({ obstacleRects: [clockwiseRect], obstaclePolygons: [counterClockwisePolygon] });

    const baked = bakeObstacles(map);
    expect(baked).toHaveLength(1);
    expect(baked[0].holes).toHaveLength(0);
    // The overlap region itself (deep inside both original shapes) must be part of the solid union,
    // not an accidental gap.
    expect(pointInPolygonWithHoles({ x: 75, y: 75 }, baked[0].points, baked[0].holes)).toBe(true);
  });
});
