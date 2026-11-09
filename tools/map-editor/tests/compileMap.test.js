import { describe, it, expect } from 'vitest';
import { compileMap } from '../src/navmesh/compileMap.js';
import { bakeNavMesh } from '../src/navmesh/bakeNavMesh.js';
import { polygonBounds } from '../src/navmesh/geometry.js';

function baseMapModel(overrides = {}) {
  return {
    mapId: 'test_map',
    name: 'Test Map',
    navMeshPadding: 0,
    obstacleRects: [],
    obstaclePolygons: [],
    grids: [],
    zones: [],
    points: [],
    ...overrides,
  };
}

// The walkable base is now the union of the active location's own assigned Voronoi cells (see
// bakeNavMesh.js's own header), not a map-wide rectangle — this 200x200 square stands in for "the
// map's own bounds" every test below used to get for free from MapModel.width/height.
const CELL_POLYGON = [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 200 }, { x: 0, y: 200 }];

describe('grid walls feed the obstacle/navmesh pipeline', () => {
  it('bakeNavMesh carves a hole for a single interior wall cell, at that cell\'s exact bounds', () => {
    // 200x200 map, one 4x4-cell grid covering it entirely, only cell (1,1) walled — well clear of
    // the map edge, so it comes back as an enclosed hole rather than biting into the outer boundary.
    const map = baseMapModel({
      grids: [
        {
          centerX: 100, centerY: 100, width: 200, height: 200, rotationDeg: 0, cellSize: 50,
          walls: [
            false, false, false, false,
            false, true, false, false,
            false, false, false, false,
            false, false, false, false,
          ],
        },
      ],
    });

    const { polygons } = bakeNavMesh(map, 0, [CELL_POLYGON]);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(1);
    expect(polygonBounds(polygons[0].holes[0])).toEqual({ minX: 50, minY: 50, maxX: 100, maxY: 100 });
  });

  it('bakeNavMesh has no holes at all when every grid cell is left as floor', () => {
    const map = baseMapModel({
      grids: [{ centerX: 100, centerY: 100, width: 200, height: 200, rotationDeg: 0, cellSize: 50, walls: new Array(16).fill(false) }],
    });

    const { polygons } = bakeNavMesh(map, 0, [CELL_POLYGON]);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(0);
  });

  it('two adjacent wall cells merge into a single hole (one polygon, still square-cornered) rather than two overlapping ones', () => {
    const map = baseMapModel({
      grids: [
        {
          centerX: 100, centerY: 100, width: 200, height: 200, rotationDeg: 0, cellSize: 50,
          walls: [
            false, false, false, false,
            false, true, true, false,
            false, false, false, false,
            false, false, false, false,
          ],
        },
      ],
    });

    const { polygons } = bakeNavMesh(map, 0, [CELL_POLYGON]);
    expect(polygons[0].holes).toHaveLength(1);
    // Merged 2-cell hole spans both cells' combined width (50..150), one cell's height (50..100).
    expect(polygonBounds(polygons[0].holes[0])).toEqual({ minX: 50, minY: 50, maxX: 150, maxY: 100 });
  });

  it('compileMap\'s "obstacles" layer also carries a wall cell\'s geometry through (not just "walkable")', () => {
    const map = baseMapModel({
      grids: [
        {
          centerX: 100, centerY: 100, width: 200, height: 200, rotationDeg: 0, cellSize: 50,
          walls: [
            false, false, false, false,
            false, true, false, false,
            false, false, false, false,
            false, false, false, false,
          ],
        },
      ],
    });

    const compiled = compileMap(map, [CELL_POLYGON]);
    const obstaclesLayer = compiled.features.find((f) => f.properties.layer === 'obstacles');
    expect(obstaclesLayer.geometry.coordinates).toHaveLength(1); // one merged obstacle polygon
  });

  it('is a no-op for a map with no grids at all (old maps predating this field)', () => {
    const map = baseMapModel(); // grids: []
    const { polygons } = bakeNavMesh(map, 0, [CELL_POLYGON]);
    expect(polygons).toHaveLength(1);
    expect(polygons[0].holes).toHaveLength(0);
  });
});
