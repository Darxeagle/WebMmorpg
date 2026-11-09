import { describe, it, expect } from 'vitest';
import { MapModel } from '../src/model/MapModel.js';
import {
  computeWallCorners,
  wallEdgeSegments,
  buildPerimeterWallPattern,
  openHouseDoorway,
  gatePointsAt,
  generateCity,
  houseTransformAt,
} from '../src/locations/cityGenerator.js';

// A simple square Voronoi cell for wall-corner math: site at (100,100), vertices at the corners of a
// 200x200 square centered on it (each exactly 100*sqrt(2)≈141.42 from the site). Wall corner
// Wi = site + di*unit(Vi - site), `di` a per-vertex PIXEL distance — see computeWallCorners.
function squareCell() {
  return {
    site: { x: 100, y: 100 },
    points: [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 200 },
      { x: 0, y: 200 },
    ],
  };
}

describe('computeWallCorners (wall-corner-on-site-vertex-ray math, per-vertex pixel distances)', () => {
  it('with no distances given, every corner falls back to DEFAULT_WALL_INSET (0.5) of its own vertex length', () => {
    const corners = computeWallCorners(squareCell(), []);
    expect(corners).toEqual([
      { x: 50, y: 50 },
      { x: 150, y: 50 },
      { x: 150, y: 150 },
      { x: 50, y: 150 },
    ]);
  });

  it('a distance of 0 collapses that corner onto the site', () => {
    const corners = computeWallCorners(squareCell(), [0, 0, 0, 0]);
    for (const c of corners) expect(c).toEqual({ x: 100, y: 100 });
  });

  it('a negative distance clamps to 0 (the site itself)', () => {
    const corners = computeWallCorners(squareCell(), [-50, -50, -50, -50]);
    for (const c of corners) expect(c).toEqual({ x: 100, y: 100 });
  });

  it('a distance larger than the vertex\'s own length clamps to that vertex exactly', () => {
    const cell = squareCell();
    const corners = computeWallCorners(cell, [99999, 99999, 99999, 99999]);
    expect(corners).toEqual(cell.points);
  });

  it('an explicit per-vertex distance places that corner exactly that many pixels from the site toward its own vertex', () => {
    const corners = computeWallCorners(squareCell(), [100, 100, 100, 100]);
    expect(corners).toEqual([
      { x: 29, y: 29 },
      { x: 171, y: 29 },
      { x: 171, y: 171 },
      { x: 29, y: 171 },
    ]);
  });

  it('a missing distance for one vertex falls back to the default inset independently — other vertices are unaffected', () => {
    const corners = computeWallCorners(squareCell(), [100]); // only vertex 0 given
    expect(corners).toEqual([
      { x: 29, y: 29 }, // explicit distance 100
      { x: 150, y: 50 }, // default inset
      { x: 150, y: 150 },
      { x: 50, y: 150 },
    ]);
  });
});

describe('wallEdgeSegments (gates leave a real gap, not an omitted edge)', () => {
  it('emits one segment per edge, wrapping, when no gates are given', () => {
    const corners = computeWallCorners(squareCell(), []);
    const segments = wallEdgeSegments(corners, []);
    expect(segments).toHaveLength(4);
    expect(segments[0]).toEqual([corners[0], corners[1]]);
    expect(segments[3]).toEqual([corners[3], corners[0]]); // wraps back to corner 0
  });

  it('a gated edge (default gateWidth=80, edge length 100) becomes TWO segments flanking a real gap, not zero segments', () => {
    const corners = computeWallCorners(squareCell(), []);
    const segments = wallEdgeSegments(corners, [1]);
    // 3 untouched edges (1 segment each) + 1 gated edge (2 segments) = 5.
    expect(segments).toHaveLength(5);
    // Edge 1 (corners[1] -> corners[2]) no longer appears whole — only its two gap-flanking pieces do.
    expect(segments).not.toContainEqual([corners[1], corners[2]]);
    expect(segments).toContainEqual([corners[1], { x: 150, y: 60 }]);
    expect(segments).toContainEqual([{ x: 150, y: 140 }, corners[2]]);
  });

  it('gates multiple edges independently', () => {
    const corners = computeWallCorners(squareCell(), []);
    const segments = wallEdgeSegments(corners, [0, 2]);
    expect(segments).toHaveLength(6); // 2 untouched + 2 gated (2 segments each)
  });

  it('a gateWidth of 0 (or >= the edge length) degrades to the old "whole edge omitted" behavior — no meaningful wall either side of a gap that size', () => {
    const corners = computeWallCorners(squareCell(), []);
    expect(wallEdgeSegments(corners, [1], 0)).toHaveLength(3);
    expect(wallEdgeSegments(corners, [1], 99999)).toHaveLength(3);
  });
});

describe('gatePointsAt (auto-generated gate + flanking guard points)', () => {
  it('places the interior point at the gate\'s own center, and both guards outward + flanking, past the gate\'s own half-width', () => {
    const site = { x: 100, y: 100 };
    const corners = computeWallCorners(squareCell(), []);
    const points = gatePointsAt(corners[0], corners[1], site, 80);
    expect(points).toEqual({
      interior: { x: 100, y: 50 },
      guardLeft: { x: 20, y: -10 },
      guardRight: { x: 180, y: -10 },
    });
  });

  it('both guards sit the same distance outward from the wall line, on opposite sides', () => {
    const site = { x: 100, y: 100 };
    const corners = computeWallCorners(squareCell(), []);
    const { interior, guardLeft, guardRight } = gatePointsAt(corners[0], corners[1], site, 80);
    expect(guardLeft.y).toBe(guardRight.y); // same outward distance (this edge is horizontal)
    expect(interior.x - guardLeft.x).toBeCloseTo(guardRight.x - interior.x, 0); // symmetric either side of center
  });
});

describe('buildPerimeterWallPattern', () => {
  it('marks only the border cells of a cols x rows grid as walls', () => {
    const walls = buildPerimeterWallPattern(3, 3);
    // 3x3 row-major: every cell except the dead center (index 4) is a border cell.
    expect(walls).toEqual([true, true, true, true, false, true, true, true, true]);
  });

  it('a 1x1 grid is entirely wall (its only cell is a border cell)', () => {
    expect(buildPerimeterWallPattern(1, 1)).toEqual([true]);
  });
});

describe('openHouseDoorway (real walkable gap in the front row, matching the Entrance POI)', () => {
  it('clears the 2 center-most cells of row 0, leaving every other cell untouched', () => {
    const walls = buildPerimeterWallPattern(6, 6);
    openHouseDoorway(walls, 6);
    // 6 cols: center pair is indices 2,3.
    expect(walls.slice(0, 6)).toEqual([true, true, false, false, true, true]);
    // Every other row is untouched — still the plain perimeter pattern.
    expect(walls.slice(6)).toEqual(buildPerimeterWallPattern(6, 6).slice(6));
  });

  it('centers a single door cell for an odd column count', () => {
    const walls = buildPerimeterWallPattern(5, 5);
    openHouseDoorway(walls, 5);
    // 5 cols, 2-cell door: Math.floor((5-2)/2) = 1 -> cells 1,2 open.
    expect(walls.slice(0, 5)).toEqual([true, false, false, true, true]);
  });

  it('a house too narrow for 2 cells still opens whatever front-row cells it has', () => {
    const walls1 = buildPerimeterWallPattern(1, 1);
    openHouseDoorway(walls1, 1);
    expect(walls1).toEqual([false]);

    const walls2 = buildPerimeterWallPattern(2, 2);
    openHouseDoorway(walls2, 2);
    expect(walls2.slice(0, 2)).toEqual([false, false]);
  });
});

describe('houseTransformAt (the one shared house-spot position/rotation formula — see cityGenerator.js\'s header)', () => {
  it('places ring index 0 of N at houseDistance along angle 0 (site + (distance, 0)), rotated to face the site', () => {
    const site = { x: 100, y: 100 };
    const { x, y, rotationDeg } = houseTransformAt(site, 0, 4, 200, 0, 0, 0);
    expect(x).toBe(300);
    expect(y).toBe(100);
    expect(rotationDeg).toBe(270); // atan2(100-100, 100-300)=180deg, +90 = 270
  });

  it('distanceOffset adds onto houseDistance for that spot only', () => {
    const site = { x: 0, y: 0 };
    const { x, y } = houseTransformAt(site, 0, 4, 100, 50, 0, 0);
    expect(x).toBe(150);
    expect(y).toBe(0);
  });

  it('angleOffsetDeg rotates the base ring angle for that spot', () => {
    const site = { x: 0, y: 0 };
    const { x, y } = houseTransformAt(site, 0, 4, 100, 0, 90, 0);
    expect(x).toBe(0);
    expect(y).toBe(100);
  });

  it('rotation is computed from the ALREADY-OFFSET position, so a nonzero angleOffsetDeg naturally keeps the spot facing the site', () => {
    const site = { x: 0, y: 0 };
    const { x, y, rotationDeg } = houseTransformAt(site, 0, 4, 100, 0, 90, 0);
    // Position moved to (0,100) by the angle offset — rotation must face back toward the site from THAT
    // position (atan2(0-100, 0-0)=-90deg, +90 = 0), not from the un-offset base position.
    expect(rotationDeg).toBe(Math.round((Math.atan2(site.y - y, site.x - x) * 180) / Math.PI + 90));
  });

  it('rotationOffsetDeg adds on top of the computed base rotation without moving the position', () => {
    const site = { x: 100, y: 100 };
    const base = houseTransformAt(site, 0, 4, 200, 0, 0, 0);
    const withOffset = houseTransformAt(site, 0, 4, 200, 0, 0, 15);
    expect(withOffset.rotationDeg).toBe(base.rotationDeg + 15);
    expect(withOffset.x).toBe(base.x);
    expect(withOffset.y).toBe(base.y);
  });

  it('evenly spaces houseCount spots around the full circle — opposite indices land on opposite sides', () => {
    const site = { x: 0, y: 0 };
    const a = houseTransformAt(site, 0, 4, 100);
    const b = houseTransformAt(site, 2, 4, 100);
    expect(a.x).toBe(100);
    expect(a.y).toBe(0);
    expect(b.x).toBe(-100);
    expect(b.y).toBe(0); // not -a.y — both round to (positive) 0 here, comparing via toBe's Object.is would risk a +0/-0 mismatch
  });
});

describe('generateCity', () => {
  function fieldWithOneCell() {
    return { cells: [squareCell()] };
  }

  it('returns null for a cell index with no polygon (defensive — caller is expected to only offer real city cells)', () => {
    const map = new MapModel();
    expect(generateCity(map, { cells: [] }, 0, {})).toBeNull();
  });

  it('generates wall segments (gates as real gaps), houseCount house spots (each its own grid + 2 POI points) in a ring around the plaza, one Outskirts bubble per edge, and a plaza, all tagged into one group', () => {
    const map = new MapModel();
    const field = fieldWithOneCell();

    const group = generateCity(map, field, 0, {
      name: 'Dion',
      gateEdges: [1],
      houseCount: 4,
      houseSize: 60,
      houseDistance: 100,
      plazaSize: 40,
    });

    expect(group).not.toBeNull();
    expect(group.cityCellIndex).toBe(0);
    expect(map.groups).toContain(group);

    // 3 untouched edges (1 segment each) + 1 gated edge (2 segments, a real gap) = 5 wall rects.
    const wallRects = map.obstacleRects.filter((r) => r.name === 'Wall');
    expect(wallRects).toHaveLength(5);

    // houseCount house spots, each identified purely by a stamped houseIndex, not a name/kind tag — see
    // cityGenerator.js's own header (grids have no .kind field at all).
    const houses = map.grids.filter((g) => g.houseIndex !== undefined);
    expect(houses).toHaveLength(4);

    // Each house spot also gets 2 POI points (Interior/Entrance), stamped with the same houseIndex.
    const housePois = map.points.filter((p) => p.houseIndex !== undefined);
    expect(housePois).toHaveLength(8);

    // The one gated edge (1) also gets 3 POI points: the gate itself + 2 flanking guards.
    const gatePois = map.points.filter((p) => p.kind === 'Gate' || p.kind === 'GateGuard');
    expect(gatePois).toHaveLength(3);

    // One plaza zone, plus its own pavement colorZone (Round 3 — always generated alongside it).
    const plazas = map.zones.filter((z) => z.kind === 'Plaza');
    expect(plazas).toHaveLength(1);
    const pavements = map.colorZones.filter((z) => z.name === 'Plaza Pavement');
    expect(pavements).toHaveLength(1);

    // One Outskirts bubble per wall segment (4 edges), regardless of that edge's gate status.
    const outskirts = map.zones.filter((z) => z.kind === 'Outskirts');
    expect(outskirts).toHaveLength(4);

    // Every generated piece is a group member.
    const expectedMemberIds = [
      ...wallRects.map((r) => r.id),
      ...houses.map((h) => h.id),
      ...housePois.map((p) => p.id),
      ...gatePois.map((p) => p.id),
      ...outskirts.map((z) => z.id),
      plazas[0].id,
      pavements[0].id,
    ];
    expect(group.memberIds.sort()).toEqual(expectedMemberIds.sort());
  });

  it('an ungated city (no gateEdges) generates no Gate/GateGuard points at all', () => {
    const map = new MapModel();
    generateCity(map, fieldWithOneCell(), 0, {});
    expect(map.points.filter((p) => p.kind === 'Gate' || p.kind === 'GateGuard')).toHaveLength(0);
  });

  it('multiple gated edges each get their own Gate + 2 GateGuard points, uniquely named by edge index', () => {
    const map = new MapModel();
    generateCity(map, fieldWithOneCell(), 0, { gateEdges: [0, 2] });
    const gates = map.points.filter((p) => p.kind === 'Gate');
    expect(gates.map((g) => g.name).sort()).toEqual(['Gate 0-0', 'Gate 0-2']);
    const guards = map.points.filter((p) => p.kind === 'GateGuard');
    expect(guards).toHaveLength(4); // 2 per gated edge
    expect(new Set(guards.map((g) => g.name)).size).toBe(4); // all 4 uniquely named
  });

  it('houseCount of 0 places no houses', () => {
    const map = new MapModel();
    const field = fieldWithOneCell();
    generateCity(map, field, 0, { houseCount: 0 });
    expect(map.grids.filter((g) => g.houseIndex !== undefined)).toHaveLength(0);
  });

  it('each house sits outside the plaza footprint, in a ring around the site', () => {
    const map = new MapModel();
    const field = fieldWithOneCell();
    generateCity(map, field, 0, { houseCount: 6, plazaSize: 40, houseSize: 60, houseDistance: 100 });
    const houses = map.grids.filter((g) => g.houseIndex !== undefined);
    expect(houses).toHaveLength(6);
    const site = squareCell().site;
    for (const house of houses) {
      const dist = Math.hypot(house.centerX - site.x, house.centerY - site.y);
      expect(dist).toBeGreaterThan(20); // clears the plaza's own half-size (plazaSize 40 / 2)
    }
  });

  it('regeneration on the same cell reuses the same group id and replaces every generated shape\'s id', () => {
    const map = new MapModel();
    const field = fieldWithOneCell();

    const first = generateCity(map, field, 0, { gateEdges: [], houseCount: 3, houseSize: 60, houseDistance: 100 });
    const firstWallIds = map.obstacleRects.filter((r) => r.name === 'Wall').map((r) => r.id);
    const firstHouseIds = map.grids.filter((g) => g.houseIndex !== undefined).map((g) => g.id);
    const firstPlazaId = map.zones.find((z) => z.kind === 'Plaza').id;
    expect(firstWallIds).toHaveLength(4); // no gates this run
    expect(firstHouseIds).toHaveLength(3);

    const second = generateCity(map, field, 0, { gateEdges: [0, 2], houseCount: 3, houseSize: 60, houseDistance: 100 });

    // Same group, reused — not a second group for the same cell.
    expect(second.id).toBe(first.id);
    expect(map.groups).toHaveLength(1);

    // Every previously-generated wall/house/plaza id is gone; a fresh set replaced them.
    const secondWallIds = map.obstacleRects.filter((r) => r.name === 'Wall').map((r) => r.id);
    expect(secondWallIds).toHaveLength(6); // 2 untouched (1 each) + 2 gated (2 each, real gap) this run
    for (const id of firstWallIds) expect(secondWallIds).not.toContain(id);

    const secondHouseIds = map.grids.filter((g) => g.houseIndex !== undefined).map((g) => g.id);
    expect(secondHouseIds).toHaveLength(3); // not duplicated
    for (const id of firstHouseIds) expect(secondHouseIds).not.toContain(id);

    const secondPlazaId = map.zones.find((z) => z.kind === 'Plaza').id;
    expect(map.zones.filter((z) => z.kind === 'Plaza')).toHaveLength(1);
    expect(secondPlazaId).not.toBe(firstPlazaId);

    const secondPavementId = map.colorZones.find((z) => z.name === 'Plaza Pavement').id;
    expect(map.colorZones.filter((z) => z.name === 'Plaza Pavement')).toHaveLength(1); // not duplicated

    // The group's memberIds now reflect exactly the new generation, nothing stale left over.
    const secondOutskirtsIds = map.zones.filter((z) => z.kind === 'Outskirts').map((z) => z.id);
    const secondHousePoiIds = map.points.filter((p) => p.houseIndex !== undefined).map((p) => p.id);
    const secondGatePoiIds = map.points.filter((p) => p.kind === 'Gate' || p.kind === 'GateGuard').map((p) => p.id);
    expect(secondGatePoiIds).toHaveLength(6); // 3 per gated edge, 2 gated edges this run
    const expectedMemberIds = [...secondWallIds, ...secondHouseIds, ...secondHousePoiIds, ...secondGatePoiIds, secondPlazaId, secondPavementId, ...secondOutskirtsIds].sort();
    expect([...second.memberIds].sort()).toEqual(expectedMemberIds);
  });

  it('the plaza carries the requested color', () => {
    const map = new MapModel();
    const field = fieldWithOneCell();
    generateCity(map, field, 0, { plazaColor: '#d8c398' });
    expect(map.zones.find((z) => z.kind === 'Plaza').color).toBe('#d8c398');
  });

  describe('generated zone/group names embed the cell index, so two different cities never collide', () => {
    function fieldWithFourCells() {
      return { cells: [squareCell(), squareCell(), squareCell(), squareCell()] };
    }

    it("the city group defaults to 'City <cellIndex>' when no name is given", () => {
      const map = new MapModel();
      const group = generateCity(map, fieldWithFourCells(), 3, { t: 0.5 });
      expect(group.name).toBe('City 3');
    });

    it('an explicit name still wins over the default', () => {
      const map = new MapModel();
      const group = generateCity(map, fieldWithFourCells(), 3, { t: 0.5, name: 'Dion' });
      expect(group.name).toBe('Dion');
    });

    it("every Outskirts zone is named 'Outskirts Zone <cellIndex>-<edgeIndex>', unique even within the same city", () => {
      const map = new MapModel();
      generateCity(map, fieldWithFourCells(), 3, { t: 0.5 });
      const outskirts = map.zones.filter((z) => z.kind === 'Outskirts');
      expect(outskirts.length).toBeGreaterThan(0);
      const names = outskirts.map((z) => z.name);
      expect(new Set(names).size).toBe(names.length); // no two outskirts zones in this one city collide
      for (const name of names) expect(name).toMatch(/^Outskirts Zone 3-\d+$/);
    });

    it("the Plaza zone is named 'Plaza <cellIndex>'", () => {
      const map = new MapModel();
      generateCity(map, fieldWithFourCells(), 3, { t: 0.5 });
      expect(map.zones.find((z) => z.kind === 'Plaza').name).toBe('Plaza 3');
    });
  });

  describe('Round 3: extended city schema (wallColor/towers/plazaPavementColor)', () => {
    it('wallColor rides along onto each wall rect when provided, and is omitted when not', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();

      generateCity(map, field, 0, { t: 0.5, wallColor: '#334455' });
      const walls = map.obstacleRects.filter((r) => r.name === 'Wall');
      expect(walls.length).toBeGreaterThan(0);
      for (const wall of walls) expect(wall.color).toBe('#334455');

      generateCity(map, field, 0, { t: 0.5 }); // regenerate with no wallColor this time
      for (const wall of map.obstacleRects.filter((r) => r.name === 'Wall')) expect(wall).not.toHaveProperty('color');
    });

    it('towers: false (the default) generates no tower markers at all', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { t: 0.5 });
      expect(map.points.filter((p) => p.kind === 'Tower')).toHaveLength(0);
    });

    it('towers: true generates one decorative point marker at every wall corner, gated or not', () => {
      const map = new MapModel();
      const field = fieldWithOneCell(); // a 4-vertex square cell -> 4 wall corners
      const group = generateCity(map, field, 0, { t: 0.5, gateEdges: [1], towers: true });

      const towers = map.points.filter((p) => p.kind === 'Tower');
      expect(towers).toHaveLength(4); // every corner, regardless of the one gated edge
      for (const tower of towers) expect(group.memberIds).toContain(tower.id);

      const corners = computeWallCorners(squareCell(), 0.5);
      const towerPositions = towers.map((t) => ({ x: t.x, y: t.y })).sort((a, b) => a.x - b.x || a.y - b.y);
      const expectedPositions = corners.slice().sort((a, b) => a.x - b.x || a.y - b.y);
      expect(towerPositions).toEqual(expectedPositions);
    });

    it('regeneration with towers toggled off removes previously-generated tower markers', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { t: 0.5, towers: true });
      expect(map.points.filter((p) => p.kind === 'Tower')).toHaveLength(4);

      generateCity(map, field, 0, { t: 0.5, towers: false });
      expect(map.points.filter((p) => p.kind === 'Tower')).toHaveLength(0);
    });

    it('plazaPavementColor defaults sensibly and rides along onto a second, smaller inset colorZone sharing the plaza group', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      const group = generateCity(map, field, 0, { t: 0.5, plazaSize: 100 });

      const plaza = map.zones.find((z) => z.kind === 'Plaza');
      const pavement = map.colorZones.find((z) => z.name === 'Plaza Pavement');
      expect(pavement).toBeTruthy();
      expect(group.memberIds).toContain(pavement.id);
      // Smaller than the plaza's own footprint, sharing its center — reads as "inset", not identical.
      const plazaWidth = Math.max(...plaza.points.map((p) => p.x)) - Math.min(...plaza.points.map((p) => p.x));
      const pavementWidth = Math.max(...pavement.points.map((p) => p.x)) - Math.min(...pavement.points.map((p) => p.x));
      expect(pavementWidth).toBeLessThan(plazaWidth);
      expect(pavementWidth).toBeGreaterThan(0);
    });

    it('plazaPavementColor honors an explicit color', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { t: 0.5, plazaPavementColor: '#ff00ff' });
      expect(map.colorZones.find((z) => z.name === 'Plaza Pavement').color).toBe('#ff00ff');
    });
  });

  // Each house spot is a real, separately-selectable, hand-tunable shape (see cityGenerator.js's own
  // header) — a regeneration deletes and rebuilds every shape's id, but a spot's own
  // size/distanceOffset/angleOffsetDeg/rotationOffsetDeg must survive that, keyed by houseIndex.
  describe('house spots: reconciliation across a regeneration, keyed by houseIndex', () => {
    it('preserves size/distanceOffset/angleOffsetDeg/rotationOffsetDeg by houseIndex across a regen with unchanged houseCount, INCLUDING index 0 (falsy, not undefined — the pitfall a truthy check would fall into)', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 3, houseSize: 60, houseDistance: 100 });

      const spot0 = map.grids.find((g) => g.houseIndex === 0);
      spot0.size = 120;
      spot0.distanceOffset = 25;
      spot0.angleOffsetDeg = 10;
      spot0.rotationOffsetDeg = -5;
      const spot1 = map.grids.find((g) => g.houseIndex === 1);
      spot1.size = 80;
      spot1.distanceOffset = -10;
      const spot0Id = spot0.id;

      generateCity(map, field, 0, { houseCount: 3, houseSize: 60, houseDistance: 100 });

      const newSpot0 = map.grids.find((g) => g.houseIndex === 0);
      expect(newSpot0.id).not.toBe(spot0Id); // still a fresh shape id — only the SETTINGS carried over
      expect(newSpot0.size).toBe(120);
      expect(newSpot0.distanceOffset).toBe(25);
      expect(newSpot0.angleOffsetDeg).toBe(10);
      expect(newSpot0.rotationOffsetDeg).toBe(-5);

      const newSpot1 = map.grids.find((g) => g.houseIndex === 1);
      expect(newSpot1.size).toBe(80);
      expect(newSpot1.distanceOffset).toBe(-10);
      expect(newSpot1.angleOffsetDeg).toBe(0);
      expect(newSpot1.rotationOffsetDeg).toBe(0);

      // Untouched spot 2 just gets this run's houseSize default, all offsets at 0.
      const newSpot2 = map.grids.find((g) => g.houseIndex === 2);
      expect(newSpot2.size).toBe(60);
      expect(newSpot2.distanceOffset).toBe(0);
    });

    it('growing houseCount gives the newly added indices fresh defaults, not a crash or inherited values', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 2, houseSize: 60, houseDistance: 100 });
      map.grids.find((g) => g.houseIndex === 0).size = 150;

      generateCity(map, field, 0, { houseCount: 4, houseSize: 60, houseDistance: 100 });

      expect(map.grids.filter((g) => g.houseIndex !== undefined)).toHaveLength(4);
      expect(map.grids.find((g) => g.houseIndex === 0).size).toBe(150); // preserved
      for (const idx of [1, 2, 3]) {
        const spot = map.grids.find((g) => g.houseIndex === idx);
        expect(spot.size).toBe(60);
        expect(spot.distanceOffset).toBe(0);
        expect(spot.angleOffsetDeg).toBe(0);
        expect(spot.rotationOffsetDeg).toBe(0);
      }
    });

    it('shrinking houseCount silently drops the extra preserved settings — no crash', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 4, houseSize: 60, houseDistance: 100 });
      map.grids.find((g) => g.houseIndex === 3).size = 999;

      expect(() => generateCity(map, field, 0, { houseCount: 2, houseSize: 60, houseDistance: 100 })).not.toThrow();

      expect(map.grids.filter((g) => g.houseIndex !== undefined)).toHaveLength(2);
      expect(map.grids.find((g) => g.houseIndex === 3)).toBeUndefined();
    });
  });

  describe('house spot POI points (HouseInterior/HouseEntrance)', () => {
    it('each house spot gets an Interior point at its own center and an Entrance point outside its footprint, both stamped with the matching houseIndex and named after their spot', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 2, houseSize: 50, houseDistance: 100 });

      for (let i = 0; i < 2; i++) {
        const spot = map.grids.find((g) => g.houseIndex === i);
        const interior = map.points.find((p) => p.kind === 'HouseInterior' && p.houseIndex === i);
        const entrance = map.points.find((p) => p.kind === 'HouseEntrance' && p.houseIndex === i);
        expect(interior).toBeTruthy();
        expect(entrance).toBeTruthy();
        expect(interior.name).toBe(`House 0-${i} Interior`);
        expect(entrance.name).toBe(`House 0-${i} Entrance`);
        expect(interior.x).toBe(spot.centerX);
        expect(interior.y).toBe(spot.centerY);
        // Entrance sits outside the footprint, not on top of the spot.
        const dist = Math.hypot(entrance.x - spot.centerX, entrance.y - spot.centerY);
        expect(dist).toBeGreaterThan(spot.width / 2);
      }
    });

    it("the Entrance point's placement tracks the spot's FINAL rotation — including a preserved rotationOffsetDeg baked in at generation time", () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 1, houseSize: 50, houseDistance: 100 });
      map.grids.find((g) => g.houseIndex === 0).rotationOffsetDeg = 90;

      generateCity(map, field, 0, { houseCount: 1, houseSize: 50, houseDistance: 100 });

      const newSpot = map.grids.find((g) => g.houseIndex === 0);
      const entrance = map.points.find((p) => p.kind === 'HouseEntrance' && p.houseIndex === 0);
      const frontRad = (newSpot.rotationDeg * Math.PI) / 180;
      const frontDistance = newSpot.width / 2 + 10; // matches cityGenerator.js's own HOUSE_ENTRANCE_MARGIN
      const expectedX = Math.round(newSpot.centerX + Math.sin(frontRad) * frontDistance);
      const expectedY = Math.round(newSpot.centerY - Math.cos(frontRad) * frontDistance);
      expect(entrance.x).toBe(expectedX);
      expect(entrance.y).toBe(expectedY);
    });
  });

  // This pass — see cityGenerator.js's own header — adds an optional `buildings` field ({slotName:
  // count}) that, when non-empty, fully replaces houseCount as the ring's count AND composition.
  describe('buildings (named building-slot vocabulary, this pass)', () => {
    it('absent buildings: behaves exactly as before — a flat anonymous ring of houseCount houses, no buildingSlot tag on any of them', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 3, houseSize: 60, houseDistance: 100 });

      const houses = map.grids.filter((g) => g.houseIndex !== undefined);
      expect(houses).toHaveLength(3);
      for (const house of houses) expect(house).not.toHaveProperty('buildingSlot');
    });

    it('an empty buildings map (or one whose every count is 0) also falls back to the ordinary houseCount ring untagged', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseCount: 2, houseSize: 60, houseDistance: 100, buildings: { builder_house: 0 } });

      const houses = map.grids.filter((g) => g.houseIndex !== undefined);
      expect(houses).toHaveLength(2); // houseCount, not 0 — an all-zero buildings map isn't "non-empty"
      for (const house of houses) expect(house).not.toHaveProperty('buildingSlot');
    });

    it('a non-empty buildings map is fully authoritative for both count AND composition, ignoring houseCount entirely', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, {
        houseCount: 99, // ignored — buildings below wins
        houseSize: 60,
        houseDistance: 100,
        buildings: { builder_house: 2, hunter_house: 1 },
      });

      const houses = map.grids.filter((g) => g.houseIndex !== undefined).sort((a, b) => a.houseIndex - b.houseIndex);
      expect(houses).toHaveLength(3); // sum of the buildings map's counts, not houseCount
      // Object.entries insertion order: builder_house's 2 slots first (indices 0,1), then hunter_house's 1 (index 2).
      expect(houses.map((h) => h.buildingSlot)).toEqual(['builder_house', 'builder_house', 'hunter_house']);
    });

    it('the same buildings config expands deterministically — ring index i always names the same slot across regenerations', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      const buildings = { builder_house: 2, hunter_house: 1 };

      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings });
      const firstSlots = map.grids.filter((g) => g.houseIndex !== undefined).sort((a, b) => a.houseIndex - b.houseIndex).map((h) => h.buildingSlot);

      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings });
      const secondSlots = map.grids.filter((g) => g.houseIndex !== undefined).sort((a, b) => a.houseIndex - b.houseIndex).map((h) => h.buildingSlot);

      expect(secondSlots).toEqual(firstSlots);
    });

    it('the HouseInterior/HouseEntrance POI points also carry the matching buildingSlot tag', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings: { builder_house: 1 } });

      const interior = map.points.find((p) => p.kind === 'HouseInterior' && p.houseIndex === 0);
      const entrance = map.points.find((p) => p.kind === 'HouseEntrance' && p.houseIndex === 0);
      expect(interior.buildingSlot).toBe('builder_house');
      expect(entrance.buildingSlot).toBe('builder_house');
    });

    it('houseIndex-keyed offset preservation survives a buildings COMPOSITION change across a regeneration — preservation stays keyed by raw index, not by slot name', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings: { builder_house: 3 } });

      const spot2 = map.grids.find((g) => g.houseIndex === 2);
      spot2.size = 250;
      spot2.distanceOffset = 15;
      spot2.angleOffsetDeg = 5;
      spot2.rotationOffsetDeg = -8;
      expect(spot2.buildingSlot).toBe('builder_house');

      // Regenerate with a DIFFERENT composition — index 2 now belongs to a different named slot.
      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings: { hunter_house: 2, builder_house: 1 } });

      const newSpot2 = map.grids.find((g) => g.houseIndex === 2);
      expect(newSpot2.buildingSlot).toBe('builder_house'); // hunter_house(2) then builder_house(1) -> index 2 is builder_house
      // The hand-tuned offsets survive regardless — preservation never looked at buildingSlot at all.
      expect(newSpot2.size).toBe(250);
      expect(newSpot2.distanceOffset).toBe(15);
      expect(newSpot2.angleOffsetDeg).toBe(5);
      expect(newSpot2.rotationOffsetDeg).toBe(-8);
    });

    it('switching FROM a buildings-driven ring back to plain houseCount drops every buildingSlot tag', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { houseSize: 60, houseDistance: 100, buildings: { builder_house: 2 } });
      expect(map.grids.filter((g) => g.houseIndex !== undefined).every((g) => g.buildingSlot)).toBe(true);

      generateCity(map, field, 0, { houseCount: 2, houseSize: 60, houseDistance: 100 });

      const houses = map.grids.filter((g) => g.houseIndex !== undefined);
      expect(houses).toHaveLength(2);
      for (const house of houses) expect(house).not.toHaveProperty('buildingSlot');
    });
  });

  describe('group.cityParams persistence (Round 2 reads this to pre-fill its form)', () => {
    it('stamps the exact params object a first-time generation was called with onto the group', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      const params = { name: 'Dion', t: 0.5, wallThickness: 25, gateEdges: [1], house: { cellSize: 20, cols: 3, rows: 3 }, plazaColor: '#d8c398' };

      const group = generateCity(map, field, 0, params);

      expect(group.cityParams).toEqual(params);
    });

    it('a regeneration with different params overwrites the stamped cityParams, not merges with the old ones', () => {
      const map = new MapModel();
      const field = fieldWithOneCell();
      generateCity(map, field, 0, { name: 'Dion', t: 0.5, wallThickness: 20 });

      const secondParams = { name: 'Dion', t: 0.7, wallThickness: 40, gateEdges: [0, 2] };
      const group = generateCity(map, field, 0, secondParams);

      expect(group.cityParams).toEqual(secondParams);
    });
  });
});
