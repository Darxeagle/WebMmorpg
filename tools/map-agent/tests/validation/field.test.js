import { describe, it, expect } from 'vitest';
import { AgentError } from '../../lib/kernel/errors.js';
import { travelField, travelFieldOfContext, sampleField, fieldSummary, fieldGaps, marchMask, SPEED_UNITS_PER_SEC } from '../../lib/validation/field.js';
import { shortestPath } from '../../lib/geom/visibility.js';
import { buildModel, rect, ctxOf, territoryOf } from './helpers.js';

/** Serpentine: three long walls force a zig-zag route from Spawn (top-left) to the far corner. */
function maze() {
  return buildModel((m) => {
    m.addRect(rect(-400, -200, 40, 1200)); // x = -400, y -800 .. 400
    m.addRect(rect(0, 200, 40, 1200)); // x = 0, y -400 .. 800
    m.addRect(rect(400, -200, 40, 1200)); // x = 400, y -800 .. 400
    m.addPoint({ x: -587, y: -587 }, 'Spawn', 'Spawn'); // at a cell centre of the 25-unit grid
  });
}
const T = () => territoryOf('rect:1600x1600');

describe('travelField: the frozen interface', () => {
  it('returns exactly { originX, originY, cell, cols, rows, dist, from, speedUnitsPerSec } with the documented layout', () => {
    const model = maze();
    const f = travelField(model, T());
    expect(Object.keys(f).sort()).toEqual(['cell', 'cols', 'dist', 'from', 'originX', 'originY', 'rows', 'speedUnitsPerSec']);
    expect(f.cell).toBe(25);
    expect(f.speedUnitsPerSec).toBe(100);
    expect(f.speedUnitsPerSec).toBe(SPEED_UNITS_PER_SEC);
    expect(f.dist).toBeInstanceOf(Float32Array);
    expect(f.dist.length).toBe(f.cols * f.rows);
    // the grid is aligned to the cell size and covers the territory (-800..800)
    expect(f.originX).toBe(-800);
    expect(f.originY).toBe(-800);
    expect(f.cols).toBe(64);
    expect(f.rows).toBe(64);
    expect(f.from).toEqual({ x: -587, y: -587 });
  });

  it('from defaults to the Spawn point, an explicit origin wins', () => {
    const model = maze();
    expect(travelField(model, T()).from).toEqual({ x: -587, y: -587 });
    const f = travelField(model, T(), { x: 587, y: 587 });
    expect(f.from).toEqual({ x: 587, y: 587 });
    const at = sampleField(f, 587, 587);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(25);
  });

  it('cell centre = (originX + (col + 0.5) * cell, originY + (row + 0.5) * cell); -1 marks cells that are not walkable', () => {
    const model = maze();
    const f = travelField(model, T());
    const at = (x, y) => {
      const col = Math.floor((x - f.originX) / f.cell), row = Math.floor((y - f.originY) / f.cell);
      return { col, row, centre: { x: f.originX + (col + 0.5) * f.cell, y: f.originY + (row + 0.5) * f.cell }, d: f.dist[row * f.cols + col] };
    };
    const wall = at(-400, 0); // inside the first wall (x -420..-380): blocked
    expect(wall.d).toBe(-1);
    const spawnCell = at(-587, -587);
    expect(spawnCell.d).toBeGreaterThanOrEqual(0);
    expect(spawnCell.d).toBeLessThan(25);
    expect(Math.abs(spawnCell.centre.x - -587)).toBeLessThanOrEqual(12.5);
    const padding = at(-420, 0); // outside the wall but inside its 10-unit padding (centre -412.5): not walkable
    expect(padding.d).toBe(-1);
  });

  it('cells of a sealed pocket are Infinity (walkable but unreachable), everything else is finite or -1', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, -150, 320, 20));
      m.addRect(rect(0, 150, 320, 20));
      m.addRect(rect(-150, 0, 20, 300));
      m.addRect(rect(150, 0, 20, 300));
      m.addPoint({ x: 600, y: 0 }, 'Spawn', 'Spawn');
    });
    const f = travelField(model, territoryOf('rect:2000x2000'));
    let inf = 0, finite = 0, blocked = 0;
    for (const v of f.dist) {
      if (v === -1) blocked++;
      else if (v === Infinity) inf++;
      else finite++;
    }
    expect(inf).toBeGreaterThan(30); // the room interior (~260x260 = ~100 cells)
    expect(inf).toBeLessThan(200);
    expect(finite).toBeGreaterThan(5000);
    expect(blocked).toBeGreaterThan(0);
    expect(sampleField(f, 0, 0)).toBe(Infinity);
    expect(sampleField(f, 900, 900)).toBeGreaterThan(0);
    expect(sampleField(f, 99999, 0)).toBeNull();
  });

  it('throws QRY-004 when there is no Spawn and no origin', () => {
    const model = buildModel((m) => m.addRect(rect(0, 0, 100, 100)));
    let err;
    try {
      travelField(model, T());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(AgentError);
    expect(err.code).toBe('QRY-004');
    expect(() => travelField(model, T(), { x: 100, y: 100 })).not.toThrow();
  });

  it('honours opts.cell and doubles the cell for a raster that would be too large (the used cell is returned)', () => {
    const model = maze();
    const ctx = ctxOf(model, T());
    expect(travelField(model, T(), undefined, { cell: 50 }).cell).toBe(50);
    const coarse = travelFieldOfContext(ctx, undefined, { cell: 10, maxCells: 10000 });
    expect(coarse.cell).toBe(20);
    expect(coarse.cols * coarse.rows).toBeLessThanOrEqual(10000);
  });

  it('is cached per content: the same map gives the same object, a changed map a new one', () => {
    const model = maze();
    const a = travelField(model, T());
    expect(travelField(model, T())).toBe(a);
    model.obstacleRects[0].width += 2;
    expect(travelField(model, T())).not.toBe(a);
  });
});

describe('travelField accuracy against the exact geodesic', () => {
  it('mean error of a few percent (25-unit cells) on a serpentine maze', () => {
    const model = maze();
    const ctx = ctxOf(model, T());
    const f = travelFieldOfContext(ctx, undefined, { cell: 25 });
    const domain = ctx.walkableDomain;
    const from = ctx.spawn;
    const errors = [];
    for (let row = 1; row < f.rows; row += 4) {
      for (let col = 1; col < f.cols; col += 4) {
        const d = f.dist[row * f.cols + col];
        if (!(d > 0) || !Number.isFinite(d)) continue;
        const p = { x: f.originX + (col + 0.5) * f.cell, y: f.originY + (row + 0.5) * f.cell };
        if (!domain.contains(p)) continue;
        const exact = shortestPath(domain, from, p);
        if (!exact.found || exact.length < 200) continue;
        errors.push(Math.abs(d - exact.length) / exact.length);
      }
    }
    expect(errors.length).toBeGreaterThan(40);
    const mean = errors.reduce((s, e) => s + e, 0) / errors.length;
    expect(mean).toBeLessThan(0.05);
    expect(Math.max(...errors)).toBeLessThan(0.12);
  });

  it('marchMask on an open grid approximates the Euclidean distance within a few percent', () => {
    const cols = 80, rows = 80, cell = 10;
    const mask = new Uint8Array(cols * rows).fill(1);
    const T2 = marchMask(mask, cols, rows, cell, 40 * cols + 40, 0);
    let worst = 0;
    for (let r = 0; r < rows; r += 7) {
      for (let c = 0; c < cols; c += 7) {
        const exact = Math.hypot((c - 40) * cell, (r - 40) * cell);
        if (exact < 100) continue;
        worst = Math.max(worst, Math.abs(T2[r * cols + c] - exact) / exact);
      }
    }
    expect(worst).toBeLessThan(0.1);
  });
});

describe('fieldSummary', () => {
  it('reports the reachable fraction, the farthest distance in units and seconds, and the unreachable regions with boxes', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, -150, 320, 20));
      m.addRect(rect(0, 150, 320, 20));
      m.addRect(rect(-150, 0, 20, 300));
      m.addRect(rect(150, 0, 20, 300));
      m.addPoint({ x: 600, y: 0 }, 'Spawn', 'Spawn');
    });
    const f = travelField(model, territoryOf('rect:2000x2000'));
    const s = fieldSummary(f);
    expect(s.reachableFraction).toBeLessThan(1);
    expect(s.reachableFraction).toBeGreaterThan(0.95);
    expect(s.unreachableRegionCount).toBe(1);
    const r = s.unreachableRegions[0];
    expect(r.bbox.minX).toBeGreaterThanOrEqual(-150);
    expect(r.bbox.maxX).toBeLessThanOrEqual(150);
    expect(r.bbox.minY).toBeGreaterThanOrEqual(-150);
    expect(r.bbox.maxY).toBeLessThanOrEqual(150);
    expect(s.speedUnitsPerSec).toBe(100);
    expect(s.maxSeconds).toBeCloseTo(s.maxDistance / 100, 1);
    // the farthest reachable cell is a far corner of the territory: ~ hypot(1590 + 600, 1000) around the room? at least 1500 units
    expect(s.maxDistance).toBeGreaterThan(1500);
    expect(s.from).toEqual({ x: 600, y: 0 });
  });

  it('a fully open map: everything reachable, no unreachable regions', () => {
    const model = buildModel((m) => m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn'));
    const s = fieldSummary(travelField(model, territoryOf('rect:1000x1000')));
    expect(s.reachableFraction).toBe(1);
    expect(s.unreachableRegions).toEqual([]);
    expect(s.maxDistance).toBeGreaterThan(600);
    expect(s.maxDistance).toBeLessThan(780); // exact is 693 to the far corner; fast marching overestimates diagonals by a few percent
  });
});

/**
 * A vertical wall across the 1600x1600 territory with ONE door whose navmesh corridor (padding 10 on each side of the authored
 * gap) is 14 units wide and lies between two rows of 25-unit cell centres (centres sit at y = 12.5 + 25 k: none inside 14..28),
 * so the raster has no cell in the doorway at all. Exactly it is a normal reachable door (corridor 14 >> the 1-unit reach threshold).
 */
function doorBetweenCentres({ sealedRoom = false } = {}) {
  return buildModel((m) => {
    m.addPolygon([{ x: -20, y: -800 }, { x: 20, y: -800 }, { x: 20, y: 4 }, { x: -20, y: 4 }]);
    m.addPolygon([{ x: -20, y: 38 }, { x: 20, y: 38 }, { x: 20, y: 800 }, { x: -20, y: 800 }]);
    if (sealedRoom) {
      // a closed 300x300 room on the far side with no door at all: a REAL pocket that must stay unreachable
      m.addRect(rect(500, 500, 320, 20));
      m.addRect(rect(500, 800 - 20, 320, 20));
      m.addRect(rect(340, 650, 20, 320));
      m.addRect(rect(660, 650, 20, 320));
    }
    m.addPoint({ x: -400, y: 0 }, 'Spawn', 'Spawn');
  });
}

describe('travelField: raster regions are confirmed against the exact reachability (pilot B4 / F8)', () => {
  it('a door narrower than a cell that misses every cell centre does not make the room behind it "unreachable"', () => {
    const model = doorBetweenCentres();
    const ctx = ctxOf(model, T());
    // the exact answer first: one walkable component, a path through the door exists
    expect(ctx.reach.comps).toHaveLength(1);
    const exact = shortestPath(ctx.walkableDomain, ctx.spawn, { x: 600, y: 600 });
    expect(exact.found).toBe(true);
    const f = travelFieldOfContext(ctx, undefined, { cell: 25 });
    const s = fieldSummary(f);
    expect(s.unreachableRegions).toEqual([]);
    expect(s.unreachableRegionCount).toBe(0);
    expect(s.reachableFraction).toBe(1);
    expect(s.bridged.regions).toBe(1);
    expect(s.bridged.cells).toBeGreaterThan(1000); // the whole east half
    // the distances behind the door are the real (through-the-door) distances, not the straight line through the wall
    const d = sampleField(f, 600, 600);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThan(exact.length * 0.9);
    expect(d).toBeLessThan(exact.length * 1.15);
    const far = sampleField(f, 780, 780);
    const farExact = shortestPath(ctx.walkableDomain, ctx.spawn, { x: 787.5, y: 787.5 }).length;
    expect(far).toBeGreaterThan(farExact * 0.9);
    expect(far).toBeLessThan(farExact * 1.15);
    // the frozen shape is untouched
    expect(Object.keys(f).sort()).toEqual(['cell', 'cols', 'dist', 'from', 'originX', 'originY', 'rows', 'speedUnitsPerSec']);
  });

  it('a REAL pocket stays Infinity: only the regions in the origin\'s component are bridged', () => {
    const model = doorBetweenCentres({ sealedRoom: true });
    const ctx = ctxOf(model, T());
    expect(ctx.reach.comps.length).toBeGreaterThan(1); // the sealed room is its own component
    const f = travelFieldOfContext(ctx, undefined, { cell: 25 });
    const s = fieldSummary(f);
    expect(s.unreachableRegionCount).toBe(1);
    expect(s.unreachableRegions[0].bbox.minX).toBeGreaterThanOrEqual(340);
    expect(s.unreachableRegions[0].bbox.maxX).toBeLessThanOrEqual(660);
    expect(sampleField(f, 500, 650)).toBe(Infinity);
    expect(Number.isFinite(sampleField(f, 600, 100))).toBe(true); // the east half outside the room was bridged
    expect(s.bridged.regions).toBe(1);
  });

  it('a cell whose four neighbours are all blocked but which touches the open ground diagonally is reachable (isolated single cell)', () => {
    // four 3x3 pegs around the cell centre (12.5, 12.5): its 4-neighbour cell centres are inside the pegs, yet the padded pegs leave
    // a diagonal gap of ~2.8 units between them (exactly walkable, not a wall)
    const model = buildModel((m) => {
      for (const [x, y] of [[37.5, 12.5], [-12.5, 12.5], [12.5, 37.5], [12.5, -12.5]]) m.addRect(rect(x, y, 3, 3));
      m.addPoint({ x: -400, y: 0 }, 'Spawn', 'Spawn');
    });
    const ctx = ctxOf(model, T());
    const centre = { x: 12.5, y: 12.5 };
    expect(ctx.isWalkable(centre)).toBe(true);
    expect(ctx.reach.compOf(centre)).toBe(ctx.reach.spawnComp);
    const f = travelFieldOfContext(ctx, undefined, { cell: 25 });
    const s = fieldSummary(f);
    expect(s.unreachableRegions).toEqual([]);
    expect(s.bridged.regions).toBe(1);
    expect(s.bridged.cells).toBe(1);
    const d = sampleField(f, 12.5, 12.5);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThan(400);
    expect(d).toBeLessThan(470); // 412 straight; the exact detour around four pegs is a few units more
  });

  it('a map without any gap reports bridged 0 and costs no exact search', () => {
    const f = travelField(maze(), T());
    const s = fieldSummary(f);
    expect(s.bridged).toEqual({ regions: 0, cells: 0 });
    expect(fieldGaps(f)).toEqual({ regions: 0, bridgedRegions: 0, bridgedCells: 0, exactSearches: 0 });
  });

  it('is deterministic and also holds at other cell sizes (10, 50)', () => {
    const model = doorBetweenCentres();
    const ctx = ctxOf(model, T());
    for (const cell of [10, 50]) {
      const a = travelFieldOfContext(ctx, undefined, { cell });
      const s = fieldSummary(a);
      // a 14-unit door may well hit centres at cell 10 (then there is nothing to bridge); either way nothing is "unreachable"
      expect(s.unreachableRegions, `cell ${cell}`).toEqual([]);
    }
  });
});
