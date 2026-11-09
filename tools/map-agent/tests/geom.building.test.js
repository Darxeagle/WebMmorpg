// lib/geom/building.js: the wall pattern of a grid house, door parity, facing, entrance and interior points, ruin breaches.

import { describe, it, expect } from 'vitest';
import { CELL, frontDir, rotationFacing, doorCells, minColumns, snapCells, buildingWalls, buildingPoints, footprint } from '../lib/geom/building.js';
import { createRng } from '../lib/kernel/rng.js';
import { MapModel, gridWallPolygons, rectToPolygon, pointInPolygon } from '../lib/bridge/editorBridge.js';

/** The difference of two angles in degrees, 0..180. */
const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

describe('facing', () => {
  it('the front of a grid at rotation r points to world direction r - 90, so rotationFacing(d) = d + 90 in [0, 360)', () => {
    expect(frontDir(0)).toBe(-90); // north
    expect(frontDir(180)).toBe(90); // south
    expect(rotationFacing(90)).toBe(180); // facing south
    expect(rotationFacing(-90)).toBe(0); // facing north
    expect(rotationFacing(0)).toBe(90); // east
    expect(rotationFacing(270)).toBe(0);
    expect(rotationFacing(20)).toBe(110);
    expect(rotationFacing(359.6)).toBe(90);
    for (let d = -720; d <= 720; d += 17) expect(rotationFacing(d)).toBeGreaterThanOrEqual(0);
    for (let d = -720; d <= 720; d += 17) expect(rotationFacing(d)).toBeLessThan(360);
  });

  it('the door direction after the whole-degree rounding is within half a degree of the asked one', () => {
    for (let d = 0; d < 360; d += 7.3) {
      const back = frontDir(rotationFacing(d));
      expect(angDiff(back, d)).toBeLessThanOrEqual(0.5 + 1e-9);
    }
  });
});

describe('door cells and parity', () => {
  it('a door is whole cells, rounded up: 75 = 3 cells of 25, 80 = 4, 50 = 2, 20 = 1', () => {
    expect([75, 80, 50, 20, 100, 76].map((w) => doorCells(w))).toEqual([3, 4, 2, 1, 4, 4]);
    expect(doorCells(75, 20)).toBe(4);
    expect(doorCells(75, 15)).toBe(5);
  });

  it('a house needs one wall cell beside the door and never fewer than 3 columns', () => {
    expect([1, 2, 3, 4].map(minColumns)).toEqual([3, 4, 5, 6]);
  });

  it('snapCells gives the door the parity that centres it (cols - door even); a tie goes up', () => {
    const n = (size, door = 3, cell = 25) => snapCells(size, cell, door).n;
    expect([175, 200, 150, 125, 225, 250].map((s) => n(s))).toEqual([7, 9, 7, 5, 9, 11]);
    expect([100, 125, 150, 175, 200].map((s) => n(s, 2))).toEqual([4, 6, 6, 8, 8]);
    expect(n(100)).toBe(5); // below the minimum: raised to it
    for (let size = 75; size < 500; size += 13) for (const door of [1, 2, 3, 4, 5]) expect((snapCells(size, 25, door).n - door) % 2).toBe(0);
  });
});

describe('buildingWalls', () => {
  it('a 7 x 7 house with a 3-cell door: the perimeter ring (24 cells) minus the door, door in the middle of row 0', () => {
    const w = buildingWalls({ cols: 7, rows: 7, door: 3 });
    expect(w.walls).toHaveLength(21);
    expect(w.doorCols).toEqual([2, 4]);
    expect(w.walls.some(([r, c]) => r === 0 && c >= 2 && c <= 4)).toBe(false);
    expect(w.walls.filter(([r]) => r === 0).map(([, c]) => c)).toEqual([0, 1, 5, 6]);
    expect(w.walls.every(([r, c]) => r === 0 || r === 6 || c === 0 || c === 6)).toBe(true); // nothing inside
    expect(w.breaches).toEqual([]);
  });

  it('every door size and parity: the door is centred', () => {
    for (const [cols, door] of [[5, 3], [6, 2], [9, 3], [7, 1], [10, 4]]) {
      const w = buildingWalls({ cols, rows: 5, door });
      expect(w.doorCols[0]).toBe(cols - 1 - w.doorCols[1]);
      expect(w.doorCols[1] - w.doorCols[0] + 1).toBe(door);
    }
  });

  it('a ruin breaks the sides without the door in runs of at least 3 cells that never touch a corner, deterministically', () => {
    const make = (seed) => buildingWalls({ cols: 9, rows: 7, door: 3, ruin: { breaches: 2, runCells: 3 }, rng: createRng(`ruin:${seed}`) });
    const a = make(1);
    expect(a.walls).toEqual(make(1).walls);
    expect(a.breaches).toHaveLength(2);
    expect(a.asked).toBe(2);
    const full = buildingWalls({ cols: 9, rows: 7, door: 3 }).walls.length;
    expect(full - a.walls.length).toBe(6); // two runs of three
    for (const [r, c] of [[0, 0], [0, 8], [6, 0], [6, 8]]) expect(a.walls.some(([rr, cc]) => rr === r && cc === c)).toBe(true); // corners stay
    const sets = new Set(a.walls.map(([r, c]) => `${r},${c}`));
    for (let c = 0; c < 9; c++) expect(sets.has(`0,${c}`)).toBe(c < 3 || c > 5); // the front row only has the door removed
    const seen = new Set();
    for (let seed = 1; seed <= 40; seed++) seen.add(JSON.stringify(make(seed).walls));
    expect(seen.size).toBeGreaterThan(3); // the seed matters
  });

  it('asks for more breaches than sides: only as many as fit, and says so through `asked`', () => {
    const w = buildingWalls({ cols: 7, rows: 7, door: 3, ruin: { breaches: 3, runCells: 3 }, rng: createRng('ruin:3') });
    expect(w.breaches.length).toBeLessThanOrEqual(3);
    expect(w.asked).toBe(3);
    const tight = buildingWalls({ cols: 5, rows: 5, door: 3, ruin: { breaches: 3, runCells: 4 }, rng: createRng('ruin:3') });
    expect(tight.breaches).toEqual([]); // 3 free cells per side, a run of 4 does not fit anywhere
  });

  it('runCells under 3 is raised to 3 (a 25 or 50 breach would be a sealed gap)', () => {
    const w = buildingWalls({ cols: 9, rows: 9, door: 3, ruin: { breaches: 1, runCells: 1 }, rng: createRng('ruin:2') });
    expect(w.breaches[0].run).toBe(3);
  });
});

describe('entrance and interior points against the real grid', () => {
  /** A MapModel grid with the pattern, the way emit.grid builds it. */
  function gridOf({ cx, cy, cols, rows, door, rot }) {
    const m = new MapModel();
    const g = m.addGrid({ centerX: cx, centerY: cy, width: cols * CELL, height: rows * CELL }, CELL);
    g.rotationDeg = rot;
    const w = buildingWalls({ cols, rows, door });
    for (const [r, c] of w.walls) g.walls[r * cols + c] = true;
    return { g, doorCols: w.doorCols };
  }

  it('the entrance stands just outside the door, in line with it: the straight way from the entrance to the interior crosses no wall, for every rotation', () => {
    for (const [cols, rows, door] of [[7, 7, 3], [9, 7, 3], [6, 6, 2]]) {
      for (let rot = 0; rot < 360; rot += 11) {
        const { g, doorCols } = gridOf({ cx: 140, cy: -80, cols, rows, door, rot });
        const pts = buildingPoints({ cx: g.centerX, cy: g.centerY, cols, rows, rot, doorCols, margin: 30 });
        const walls = gridWallPolygons(g);
        const blocked = (p) => walls.some((poly) => pointInPolygon(p, poly));
        for (let k = 0; k <= 20; k++) {
          const t = k / 20;
          const p = { x: pts.entrance.x + (pts.interior.x - pts.entrance.x) * t, y: pts.entrance.y + (pts.interior.y - pts.entrance.y) * t };
          expect(blocked(p), `cols ${cols} rot ${rot} t ${t}`).toBe(false);
        }
        // the front direction is the direction from the interior to the entrance
        const dx = pts.entrance.x - pts.interior.x;
        const dy = pts.entrance.y - pts.interior.y;
        const len = Math.hypot(dx, dy);
        expect(dx / len).toBeCloseTo(pts.front.x, 1);
        expect(dy / len).toBeCloseTo(pts.front.y, 1);
        // 30 outside the footprint: outside the outline of the grid
        expect(pointInPolygon(pts.entrance, rectToPolygon(g))).toBe(false);
      }
    }
  });

  it('the front of rotationFacing(d) looks to d: the entrance lies in direction d from the centre', () => {
    for (const d of [0, 45, 90, 135, 180, 225, 270, 315, 20, 200]) {
      const rot = rotationFacing(d);
      const pts = buildingPoints({ cx: 0, cy: 0, cols: 7, rows: 7, rot, doorCols: [2, 4], margin: 30 });
      const ang = (Math.atan2(pts.entrance.y, pts.entrance.x) * 180) / Math.PI;
      expect(angDiff(ang, d)).toBeLessThan(1);
    }
  });

  it('footprint is the outer rectangle, clockwise, centred on the grid', () => {
    const f = footprint({ cx: 10, cy: 20, w: 175, h: 125, rot: 0 });
    expect(f).toEqual([{ x: -77.5, y: -42.5 }, { x: 97.5, y: -42.5 }, { x: 97.5, y: 82.5 }, { x: -77.5, y: 82.5 }]);
  });
});
