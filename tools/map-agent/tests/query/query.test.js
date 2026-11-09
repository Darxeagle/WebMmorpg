import { describe, it, expect, beforeEach } from 'vitest';
import { createMapQuery, queryMap, at, nearest, measure, list, names, summary, lineOfSight, path as findPath, findFreePositions, largestEmptyCircle, isFree, queryField } from '../../lib/query/index.js';
import { clearContextCache } from '../../lib/validation/context.js';
import { AgentError } from '../../lib/kernel/errors.js';
import { bakeByColor } from '../../lib/compile/bakeByColor.js';
import { buildModel, rect, square, ctxOf, territoryOf } from '../validation/helpers.js';

beforeEach(() => clearContextCache());

/** Barn (rect), Rock (triangle), Hut (grid with two diagonal wall cells), two zones, two points, base ground + a road on top. */
function fixture(extra) {
  return buildModel((m) => {
    m.addColorZone(square(0, 0, 2000), '#3a4a30');
    const road = m.addColorZone(square(0, 0, 300), '#8a7a5a');
    road.name = 'Old Road';
    road.road = { path: [{ x: -300, y: 0 }, { x: 300, y: 0 }], width: 40 };
    m.addRect(rect(-600, 0, 200, 200)).name = 'Barn';
    m.addPolygon([{ x: 550, y: -50 }, { x: 650, y: -50 }, { x: 600, y: 60 }]).name = 'Rock';
    const hut = m.addGrid(rect(0, -800, 100, 100), 50);
    hut.name = 'Hut';
    hut.walls = [true, false, false, true];
    m.addZone(square(0, 800, 200), 'Camp', 'Camp');
    m.addZone(square(1200, 800, 100), 'Pit', 'Camp');
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 300, y: 0 }, 'Elder Home', 'Home');
    extra?.(m);
  });
}
const ctx = (extra) => ctxOf(fixture(extra));
const throwsCode = (fn, code) => {
  let err;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err, `expected ${code}`).toBeInstanceOf(AgentError);
  expect(err.code).toBe(code);
  return err;
};

describe('at', () => {
  it('inside an obstacle: which shape, distances, the nearest walkable point', () => {
    const r = at(ctx(), { x: -600, y: 0 });
    expect(r).toMatchObject({ inTerritory: true, walkable: false, inObstacle: true, inPadding: false, reachableFromSpawn: false, component: null });
    expect(r.obstacles).toEqual([expect.objectContaining({ kind: 'rect', name: 'Barn' })]);
    expect(r.distToNearestObstacle).toBe(100);
    expect(r.nearestWalkable.distance).toBeCloseTo(110, 1);
  });

  it('on open ground: walkable, reachable, in which zones, the top colour zone and the nearby points', () => {
    const r = at(ctx(), { x: 0, y: 0, radius: 400 });
    expect(r).toMatchObject({ walkable: true, reachableFromSpawn: true, inObstacle: false, inPadding: false, nearestWalkable: null });
    expect(r.component).toBe(0);
    expect(r.colorZoneTop).toMatchObject({ index: 1, kind: 'road', name: 'Old Road', color: '#8a7a5a', stackDepth: 2 });
    expect(r.points.map((p) => [p.name, p.distance])).toEqual([['Spawn', 0], ['Elder Home', 300]]);
    expect(r.zones).toEqual([]);
    expect(at(ctx(), { x: 0, y: 800 }).zones).toEqual([expect.objectContaining({ name: 'Camp', kind: 'Camp' })]);
    expect(at(ctx(), { x: 1000, y: 1000 }).colorZoneTop).toMatchObject({ index: 0, kind: 'colorZone', stackDepth: 1 });
  });

  it('the top colour zone follows the paint order (height, order, array position); a non-zero height / order is reported, zero is not', () => {
    const raised = ctx((m) => Object.assign(m.colorZones[0], { height: 400, order: 2 })); // the base ground now lies over the road
    expect(at(raised, { x: 0, y: 0 }).colorZoneTop).toMatchObject({ index: 0, kind: 'colorZone', height: 400, order: 2, stackDepth: 2 });
    const plain = at(ctx(), { x: 0, y: 0 }).colorZoneTop;
    expect('height' in plain || 'order' in plain).toBe(false);
    const zero = at(ctx((m) => Object.assign(m.colorZones[1], { height: 0, order: 0 })), { x: 0, y: 0 }).colorZoneTop;
    expect(zero).toMatchObject({ index: 1 });
    expect('height' in zero || 'order' in zero).toBe(false);
  });

  it('in the padding (outside the wall, inside the 10 unit margin) and outside the territory', () => {
    const pad = at(ctx(), { x: -705, y: 0 });
    expect(pad).toMatchObject({ walkable: false, inObstacle: false, inPadding: true });
    expect(pad.distToNearestObstacle).toBe(5);
    const out = at(ctx(), { x: 5000, y: 0 });
    expect(out).toMatchObject({ inTerritory: false, walkable: false, inPadding: false });
  });

  it('a grid wall cell reports its row/col, a floor cell of the same grid does not count', () => {
    expect(at(ctx(), { x: -25, y: -825 }).obstacles).toEqual([expect.objectContaining({ kind: 'grid', name: 'Hut', cell: [0, 0] })]);
    expect(at(ctx(), { x: 25, y: -825 }).obstacles).toEqual([]);
  });

  it('needs finite x and y (QRY-001)', () => {
    throwsCode(() => at(ctx(), { x: NaN, y: 0 }), 'QRY-001');
  });

  it('degrades without a territory: shape facts stay, walkable facts are null', () => {
    const r = at(ctxOf(fixture(), null), { x: -600, y: 0 });
    expect(r.inTerritory).toBeNull();
    expect(r.walkable).toBeNull();
    expect(r.obstacles).toHaveLength(1);
  });
});

describe('nearest', () => {
  it('orders obstacles by distance, with the nearest boundary point', () => {
    const r = nearest(ctx(), { x: 0, y: 0, what: 'obstacle', limit: 5 });
    expect(r.results.map((x) => [x.name, x.distance])).toEqual([['Barn', 500], ['Rock', 552.3], ['Hut', 750]]);
    expect(r.results[0].nearestPoint).toEqual({ x: -500, y: 0 });
    expect(r.results.every((x) => x.inside === false)).toBe(true);
  });

  it('kind filter, limit, name filter and maximum distance', () => {
    expect(nearest(ctx(), { x: 0, y: 0, what: 'zone' }).results.map((x) => x.name)).toEqual(['Camp', 'Pit']);
    expect(nearest(ctx(), { x: 0, y: 0, what: 'obstacle', limit: 1 }).results).toHaveLength(1);
    expect(nearest(ctx(), { x: 0, y: 0, what: 'point', nameLike: 'ELDER' }).results.map((x) => x.name)).toEqual(['Elder Home']);
    const r = nearest(ctx(), { x: 0, y: 0, what: 'obstacle', maxDistance: 600, limit: 10 });
    expect(r.total).toBe(2);
    expect(nearest(ctx(), { x: 0, y: 0, what: 'colorzone' }).results[0]).toMatchObject({ inside: true, distance: 0 });
  });

  it('inside a shape the distance is 0 and the nearest point is the position itself; a grid counts by its wall cells', () => {
    expect(nearest(ctx(), { x: -600, y: 0, what: 'rect' }).results[0]).toMatchObject({ name: 'Barn', inside: true, distance: 0, nearestPoint: { x: -600, y: 0 } });
    const hut = nearest(ctx(), { x: 25, y: -825, what: 'grid' }).results[0];
    expect(hut.inside).toBe(false); // the floor cell
    expect(hut.distance).toBe(25);
  });

  it('rejects an unknown kind and a missing position', () => {
    throwsCode(() => nearest(ctx(), { x: 0, y: 0, what: 'tree' }), 'QRY-001');
    throwsCode(() => nearest(ctx(), { x: 0 }), 'QRY-001');
  });
});

describe('measure', () => {
  it('a rect: box, area, perimeter, winding, centre and size', () => {
    const [b] = measure(ctx(), { name: 'Barn' }).objects;
    expect(b).toMatchObject({ kind: 'rect', name: 'Barn', area: 40000, perimeter: 800, winding: 'cw', simple: true, vertexCount: 4, center: { x: -600, y: 0 }, size: { width: 200, height: 200 }, rotationDeg: 0, compactness: 0.785 });
    expect(b.bbox).toMatchObject({ minX: -700, maxX: -500, width: 200, height: 200 });
  });

  it('a zone: area, fill ratio, walkable / reachable / outside fractions, width bracket', () => {
    const [z] = measure(ctx(), { name: 'Camp' }).objects;
    expect(z).toMatchObject({ kind: 'zone', zoneKind: 'Camp', area: 160000, fillRatio: 1, fallbackProbability: 0, walkableFraction: 1, reachableFraction: 1, outsideTerritoryFraction: 0, obstacleCoverFraction: 0 });
    expect(z.minWidthBracket[0]).toBeLessThan(400);
    expect(z.minWidthBracket[1]).toBeGreaterThanOrEqual(400);
    expect(z.centroid).toEqual({ x: 0, y: 800 });
  });

  it('a zone that overlaps an obstacle reports its cover; a sliver reports a low fill ratio', () => {
    const c = ctx((m) => {
      m.addZone(square(-600, 0, 150), 'Over Barn', 'Camp');
      m.addZone([{ x: -1500, y: -1500 }, { x: 1500, y: 1500 }, { x: 1485, y: 1515 }, { x: -1515, y: -1485 }], 'Diag', 'Camp');
    });
    const [over] = measure(c, { name: 'Over Barn' }).objects;
    expect(over.obstacleCoverFraction).toBeGreaterThan(0.4);
    expect(over.walkableFraction).toBeLessThan(0.6);
    const [diag] = measure(c, { name: 'Diag' }).objects;
    expect(diag.fillRatio).toBeLessThan(0.02);
    expect(diag.fallbackProbability).toBeGreaterThan(0.3);
  });

  it('a point, a polygon obstacle, a grid', () => {
    const [p] = measure(ctx(), { name: 'Spawn' }).objects;
    expect(p).toMatchObject({ kind: 'point', x: 0, y: 0, walkable: true, reachableFromSpawn: true, pointKind: 'Spawn', inTerritory: true });
    const [rock] = measure(ctx(), { name: 'Rock' }).objects;
    expect(rock).toMatchObject({ kind: 'polygon', vertexCount: 3, area: 5500 });
    const [hut] = measure(ctx(), { name: 'Hut' }).objects;
    expect(hut.grid).toEqual({ cols: 2, rows: 2, cellSize: 50, wallCells: 2 });
  });

  it('a baked obstacle with a courtyard measures its area without the hole; list sees it as "baked"', () => {
    const model = fixture((m) => {
      m.addRect(rect(1000, -1200, 300, 20));
      m.addRect(rect(1000, -1000, 300, 20));
      m.addRect(rect(850, -1100, 20, 220));
      m.addRect(rect(1150, -1100, 20, 220));
    });
    model.bakedObstacles = bakeByColor(model);
    const c = ctxOf(model);
    const ring = model.bakedObstacles.find((b) => b.holes.length === 1);
    expect(ring).toBeDefined();
    const [m] = measure(c, { id: ring.id }).objects;
    expect(m.kind).toBe('bakedObstacle');
    expect(m.area).toBe(320 * 220 - 280 * 180); // outer 320x220 minus the 280x180 courtyard
    expect(list(c, { kind: 'baked' }).total).toBe(model.bakedObstacles.length);
  });

  it('by id, by a name that matches several objects, and errors', () => {
    const c = ctx((m) => { m.addPoint({ x: 1, y: 1 }, 'Dup', 'Marker'); m.addPoint({ x: 2, y: 2 }, 'Dup', 'Marker'); });
    const [barn] = measure(c, { name: 'Barn' }).objects;
    expect(measure(c, { id: barn.id }).objects[0].name).toBe('Barn');
    expect(measure(c, { name: 'Dup' })).toMatchObject({ matches: 2 });
    throwsCode(() => measure(c, { name: 'Nope' }), 'QRY-002');
    throwsCode(() => measure(c, { id: 'no-such-id' }), 'QRY-002');
    throwsCode(() => measure(c, {}), 'QRY-001');
  });
});

describe('list, names, summary', () => {
  it('list: kind aliases, name filter, bbox, paging, facets and counts', () => {
    const c = ctx();
    expect(list(c, { kind: 'zone' }).items.map((i) => i.name)).toEqual(['Camp', 'Pit']);
    expect(list(c, { kind: 'obstacle' }).total).toBe(3);
    expect(list(c, { kind: 'colorzone' }).total).toBe(2);
    expect(list(c, { nameLike: 'CAM' }).items.map((i) => i.name)).toEqual(['Camp']);
    expect(list(c, { bbox: '-800,-100,-400,100' }).items.map((i) => i.name)).toContain('Barn');
    expect(list(c, { bbox: '-800,-100,-400,100' }).items.map((i) => i.name)).not.toContain('Rock');
    const page = list(c, { kind: 'all', limit: 3, offset: 2 });
    expect(page.items).toHaveLength(3);
    expect(page.total).toBeGreaterThan(5);
    expect(page.counts).toMatchObject({ rects: 1, polygons: 1, grids: 1, zones: 2, points: 2, colorZones: 1, roads: 1 });
    expect(page.facets.zoneKinds).toEqual({ Camp: 2 });
    expect(page.facets.pointKinds).toEqual({ Home: 1, Spawn: 1 });
    expect(page.items[0]).toHaveProperty('id');
    throwsCode(() => list(c, { bbox: '5,5,1,1' }), 'QRY-001');
    throwsCode(() => list(c, { kind: 'tree' }), 'QRY-001');
  });

  it('list flags duplicate names', () => {
    const c = ctx((m) => { m.addZone(square(0, 1500, 50), 'Camp', 'Camp'); });
    expect(list(c, { kind: 'zone' }).facets.duplicateNames.zones).toEqual(['Camp']);
  });

  it('names: every zone and point exactly as written, with kind and position, sorted', () => {
    const n = names(ctx());
    expect(n.counts).toEqual({ zones: 2, points: 2 });
    expect(n.zones.map((z) => [z.name, z.kind, z.x, z.y])).toEqual([['Camp', 'Camp', 0, 800], ['Pit', 'Camp', 1200, 800]]);
    expect(n.points.map((p) => [p.name, p.kind, p.x, p.y])).toEqual([['Elder Home', 'Home', 300, 0], ['Spawn', 'Spawn', 0, 0]]);
    expect(n.duplicates).toEqual({ zones: [], points: [] });
    const dup = names(ctx((m) => m.addPoint({ x: 9, y: 9 }, 'Spawn', 'Spawn')));
    expect(dup.duplicates.points).toEqual(['Spawn']);
  });

  it('summary: counts, kinds, extents, obstacle cover, walkable figures, Spawn', () => {
    const s = summary(ctx());
    expect(s).toMatchObject({ mapId: 'demo', name: 'Demo', padding: 10, spawn: { x: 0, y: 0, walkable: true } });
    expect(s.counts).toMatchObject({ rects: 1, polygons: 1, grids: 1, gridWallCells: 2, zones: 2, points: 2, colorZones: 1, roads: 1 });
    expect(s.kinds.zones).toEqual({ Camp: 2 });
    expect(s.territory).toMatchObject({ kind: 'rect', area: 16000000 });
    expect(s.walkable.components).toBe(1);
    expect(s.walkable.spawnComponentAreaPct).toBe(100);
    expect(s.obstacles.unionPolygons).toBeGreaterThanOrEqual(3);
    expect(s.extent.walkableBbox).toEqual({ minX: -1990, minY: -1990, maxX: 1990, maxY: 1990 });
    expect(s.extent.authoredContentBbox.minX).toBe(-2000);
  });

  it('summary without a territory still describes the content and says why there is no walkable data', () => {
    const s = summary(ctxOf(fixture(), null));
    expect(s.territory).toBeNull();
    expect(s.compile.ok).toBe(false);
    expect(s.counts.zones).toBe(2);
  });
});

describe('free positions and the largest empty circle', () => {
  const inZone = (p, cx, cy, half) => Math.abs(p.x - cx) <= half && Math.abs(p.y - cy) <= half;

  it('returns N non-overlapping positions inside the zone, each verified exactly, middle of the zone first', () => {
    const c = ctx();
    const r = findFreePositions(c, { within: { zone: 'Camp' }, radius: 30, count: 5, spacing: 70 });
    expect(r).toMatchObject({ requested: 5, found: 5, exhausted: false, algorithm: 'edt-greedy', radius: 30, spacing: 70 });
    expect(Math.abs(r.positions[0].x)).toBeLessThanOrEqual(10);
    expect(Math.abs(r.positions[0].y - 800)).toBeLessThanOrEqual(10);
    for (const p of r.positions) {
      expect(inZone(p, 0, 800, 200)).toBe(true);
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
      const exact = c.walkableDomain.nearestBoundary(p).distance;
      expect(exact).toBeGreaterThanOrEqual(30);
      expect(p.clearance).toBeGreaterThanOrEqual(30);
    }
    for (let i = 0; i < r.positions.length; i++) for (let j = i + 1; j < r.positions.length; j++) expect(Math.hypot(r.positions[i].x - r.positions[j].x, r.positions[i].y - r.positions[j].y)).toBeGreaterThanOrEqual(70);
  });

  it('is deterministic', () => {
    const a = findFreePositions(ctx(), { within: { zone: 'Camp' }, radius: 30, count: 6 });
    clearContextCache();
    const b = findFreePositions(ctx(), { within: { zone: 'Camp' }, radius: 30, count: 6 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('keeps clear of the walkable boundary: obstacle padding counts, so a wide radius near a wall finds fewer spots', () => {
    const c = ctx((m) => m.addZone(square(-600, 0, 400), 'Around Barn', 'Camp'));
    const r = findFreePositions(c, { within: { zone: 'Around Barn' }, radius: 60, count: 40, spacing: 30 });
    expect(r.positions.length).toBeGreaterThan(5);
    for (const p of r.positions) {
      expect(Math.abs(p.x + 600) > 100 + 10 + 60 - 1 || Math.abs(p.y) > 100 + 10 + 60 - 1).toBe(true); // outside the barn grown by padding + radius (box norm)
    }
  });

  it('says so when the request cannot be met (exhausted) and never returns more than fit', () => {
    const r = findFreePositions(ctx(), { within: { zone: 'Pit' }, radius: 60, count: 50, spacing: 130 });
    expect(r.exhausted).toBe(true);
    expect(r.found).toBeLessThan(50);
    expect(r.found).toBeGreaterThan(0);
  });

  it('avoid circles, and bbox / polygon / circle regions', () => {
    const c = ctx();
    const avoid = [{ x: 0, y: 800, r: 120 }];
    const r = findFreePositions(c, { within: { zone: 'Camp' }, radius: 20, count: 8, avoid });
    for (const p of r.positions) expect(Math.hypot(p.x, p.y - 800)).toBeGreaterThanOrEqual(120);
    const bb = findFreePositions(c, { within: { bbox: [900, 700, 1100, 900] }, radius: 20, count: 3 });
    expect(bb.positions.length).toBe(3);
    for (const p of bb.positions) expect(p.x >= 900 && p.x <= 1100 && p.y >= 700 && p.y <= 900).toBe(true);
    const poly = findFreePositions(c, { within: { polygon: [{ x: 900, y: 700 }, { x: 1100, y: 700 }, { x: 1000, y: 900 }] }, radius: 15, count: 2 });
    expect(poly.found).toBe(2);
    const circ = findFreePositions(c, { within: { circle: { x: 1000, y: 800, r: 100 } }, radius: 20, count: 2 });
    for (const p of circ.positions) expect(Math.hypot(p.x - 1000, p.y - 800)).toBeLessThanOrEqual(100);
    expect(findFreePositions(c, { radius: 20, count: 2 }).found).toBe(2); // whole walkable area
  });

  it('ground Spawn cannot reach is excluded unless asked for', () => {
    const c = ctx((m) => {
      m.addRect(rect(1200, 1050, 320, 20));
      m.addRect(rect(1200, 1350, 320, 20));
      m.addRect(rect(1050, 1200, 20, 300));
      m.addRect(rect(1350, 1200, 20, 300));
      m.addZone(square(1200, 1200, 80), 'Sealed', 'Camp');
    });
    expect(findFreePositions(c, { within: { zone: 'Sealed' }, radius: 20, count: 2 }).found).toBe(0);
    expect(findFreePositions(c, { within: { zone: 'Sealed' }, radius: 20, count: 2, mustBeReachable: false }).found).toBe(2);
  });

  it('input errors: unknown zone (QRY-002), bad count / radius / region (QRY-001)', () => {
    const c = ctx();
    throwsCode(() => findFreePositions(c, { within: { zone: 'Nowhere' } }), 'QRY-002');
    throwsCode(() => findFreePositions(c, { count: 0 }), 'QRY-001');
    throwsCode(() => findFreePositions(c, { radius: -1 }), 'QRY-001');
    throwsCode(() => findFreePositions(c, { within: { bbox: [5, 5, 1, 1] } }), 'QRY-001');
    throwsCode(() => findFreePositions(c, { within: { what: 1 } }), 'QRY-001');
    throwsCode(() => findFreePositions(ctxOf(fixture(), null), {}), 'QRY-003');
  });

  it('largestEmptyCircle: the middle of an empty map, within a zone, and null for a region with no walkable ground', () => {
    const empty = ctxOf(buildModel((m) => m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn')), territoryOf('rect:1000x1000'));
    const e = largestEmptyCircle(empty);
    expect(e.radius).toBeGreaterThan(480);
    expect(e.radius).toBeLessThan(500);
    expect(Math.abs(e.center.x)).toBeLessThanOrEqual(15);
    expect(Math.abs(e.center.y)).toBeLessThanOrEqual(15);
    expect(e.limitedBy).toBe('territory-edge');
    const inCamp = largestEmptyCircle(ctx(), { within: { zone: 'Camp' } });
    expect(inCamp.center.y).toBeGreaterThan(600);
    expect(inCamp.radius).toBeGreaterThan(100);
    expect(largestEmptyCircle(ctx(), { within: { bbox: [-700, -100, -500, 100] } })).toBeNull(); // inside the barn
  });

  it('isFree: walkable and far enough from the boundary', () => {
    const c = ctx();
    expect(isFree(c, { x: 0, y: 0 }, 20)).toMatchObject({ free: true, walkable: true });
    expect(isFree(c, { x: -600, y: 0 }, 0)).toMatchObject({ free: false, walkable: false });
    expect(isFree(c, { x: -720, y: 0 }, 5)).toMatchObject({ free: true });
    expect(isFree(c, { x: -720, y: 0 }, 15)).toMatchObject({ free: false, walkable: true });
  });
});

describe('line of sight and paths', () => {
  it('movement is blocked by the padded wall, sight only by the wall itself', () => {
    const c = ctx();
    const clear = lineOfSight(c, { x: -1000, y: 500 }, { x: -100, y: 500 });
    expect(clear).toMatchObject({ movementClear: true, sightClear: true, firstMovementBlock: null, firstSightBlock: null, distance: 900 });
    const grazing = lineOfSight(c, { x: -1000, y: -105 }, { x: -200, y: -105 }); // 5 units above the barn's top edge (y -100)
    expect(grazing.sightClear).toBe(true);
    expect(grazing.movementClear).toBe(false);
    expect(grazing.firstMovementBlock.x).toBeCloseTo(-710, 0);
    const blocked = lineOfSight(c, { x: -1000, y: 0 }, { x: -100, y: 0 });
    expect(blocked.sightClear).toBe(false);
    expect(blocked.firstSightBlock.x).toBeCloseTo(-700, 0);
    expect(blocked.firstSightBlock.t).toBeCloseTo(300 / 900, 3);
  });

  it('path goes around an obstacle with exact bends and length', () => {
    const r = findPath(ctx(), { x: -1000, y: 0 }, { x: -200, y: 0 });
    expect(r).toMatchObject({ reachable: true, exact: true, straightLength: 800 });
    expect(r.length).toBeCloseTo(2 * Math.hypot(290, 110) + 220, 0);
    expect(r.waypoints).toHaveLength(4);
    expect(r.detourRatio).toBeCloseTo(r.length / 800, 3);
    expect(r.clamped).toEqual({ from: { moved: false, distance: 0 }, to: { moved: false, distance: 0 } });
    const straight = findPath(ctx(), { x: -1000, y: 500 }, { x: -100, y: 500 });
    expect(straight.waypoints).toHaveLength(2);
    expect(straight.detourRatio).toBe(1);
  });

  it('moves an endpoint that stands inside a wall onto the nearest walkable point and says so', () => {
    const r = findPath(ctx(), { x: -600, y: 0 }, { x: -200, y: 0 });
    expect(r.reachable).toBe(true);
    expect(r.clamped.from.moved).toBe(true);
    expect(r.clamped.from.distance).toBeCloseTo(110, 0);
    expect(r.clamped.to.moved).toBe(false);
    const off = findPath(ctx(), { x: -600, y: 0 }, { x: -200, y: 0 }, { clamp: false });
    expect(off.reachable).toBe(false);
    expect(off.reason).toContain('not on walkable ground');
  });

  it('two regions separated by a sealed wall are not reachable (no search needed)', () => {
    const c = ctx((m) => {
      m.addRect(rect(1200, 1050, 320, 20));
      m.addRect(rect(1200, 1350, 320, 20));
      m.addRect(rect(1050, 1200, 20, 300));
      m.addRect(rect(1350, 1200, 20, 300));
    });
    const r = findPath(c, { x: 0, y: 0 }, { x: 1200, y: 1200 });
    expect(r.reachable).toBe(false);
    expect(r.reason).toContain('different walkable regions');
    expect(r.waypoints).toEqual([]);
  });

  it('falls back to the raster field (and says it is approximate) when the exact search hits its cap', () => {
    const exact = findPath(ctx(), { x: -1000, y: 0 }, { x: -200, y: 0 });
    const r = findPath(ctx(), { x: -1000, y: 0 }, { x: -200, y: 0 }, { caps: { maxPops: 1 } });
    expect(r.reachable).toBe(true);
    expect(r.exact).toBe(false);
    expect(r.waypoints).toEqual([]);
    expect(Math.abs(r.length - exact.length) / exact.length).toBeLessThan(0.1);
    expect(r.approximate).toContain('raster');
  });

  it('needs finite endpoints and a walkable area', () => {
    throwsCode(() => findPath(ctx(), { x: NaN, y: 0 }, { x: 0, y: 0 }), 'QRY-001');
    throwsCode(() => lineOfSight(ctxOf(fixture(), null), { x: 0, y: 0 }, { x: 1, y: 1 }), 'QRY-003');
  });
});

describe('field summary and the bound query object', () => {
  it('queryField: reachable fraction, farthest distance in units and seconds', () => {
    const s = queryField(ctx());
    expect(s.reachableFraction).toBeGreaterThan(0.98);
    expect(s.maxSeconds).toBeCloseTo(s.maxDistance / 100, 1);
    expect(s.from).toEqual({ x: 0, y: 0 });
    expect(queryField(ctx(), { x: 1000, y: 1000, cell: 50 })).toMatchObject({ cell: 50, from: { x: 1000, y: 1000 } });
  });

  it('createMapQuery / queryMap bind the context', () => {
    const model = fixture();
    const q = queryMap(model, territoryOf(), { mapId: 'demo' });
    expect(q.at({ x: 0, y: 0 }).walkable).toBe(true);
    expect(q.names().counts.zones).toBe(2);
    expect(q.path({ x: -1000, y: 0 }, { x: -200, y: 0 }).reachable).toBe(true);
    expect(q.lineOfSight({ x: 0, y: 0 }, { x: 100, y: 0 }).movementClear).toBe(true);
    expect(q.travelField().from).toEqual({ x: 0, y: 0 });
    expect(q.findFreePositions({ within: { zone: 'Camp' }, count: 1 }).found).toBe(1);
    expect(q.isFree({ x: 0, y: 0 }, 5).free).toBe(true);
    expect(q.ctx).toBe(createMapQuery(q.ctx).ctx);
    expect(q.summary().mapId).toBe('demo');
    expect(q.measure({ name: 'Barn' }).matches).toBe(1);
    expect(q.nearest({ x: 0, y: 0, what: 'zone' }).results).toHaveLength(2);
    expect(q.list({ kind: 'zone' }).total).toBe(2);
    expect(q.field().cell).toBe(25);
    expect(q.largestEmptyCircle().radius).toBeGreaterThan(0);
  });
});
