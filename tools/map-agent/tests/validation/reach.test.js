import { describe, it, expect } from 'vitest';
import { buildModel, rect, square, ctxOf, territoryOf, validate, only } from './helpers.js';
import { findNarrowPassages, findThinPockets, findSealedGaps } from '../../lib/validation/passages.js';
import { classifyUnwalkable } from '../../lib/validation/reach.js';
import { Territory } from '../../lib/territory/Territory.js';

const T400 = () => territoryOf('rect:400x400@200,200'); // 0..400 square, walkable 10..390 with padding 10

/** A wall x 190..210 across the 400x400 territory with a door whose authored gap is `g` (integer polygons: exact). */
function doorMap(g, { extra } = {}) {
  const top = 200 - Math.ceil(g / 2);
  const bottom = top + g;
  return buildModel((m) => {
    m.addPolygon([{ x: 190, y: 0 }, { x: 210, y: 0 }, { x: 210, y: top }, { x: 190, y: top }]);
    m.addPolygon([{ x: 190, y: bottom }, { x: 210, y: bottom }, { x: 210, y: 400 }, { x: 190, y: 400 }]);
    m.addPoint({ x: 100, y: 200 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 300, y: 150 }, 'Far Home', 'Home');
    extra?.(m);
  });
}

describe('reachability is components of the walkable area eroded by 0.5, never "same ExPolygon"', () => {
  it('two lobes joined by a single pinch vertex bake into ONE ExPolygon but are not mutually reachable', () => {
    const model = buildModel((m) => {
      m.addRect(rect(50, 75, 100, 150)); // padded outline reaches (110,160)
      m.addRect(rect(210, 285, 180, 230)); // padded outline touches it at exactly that point
      m.addPoint({ x: 60, y: 300 }, 'Spawn', 'Spawn'); // bottom-left lobe
      m.addPoint({ x: 300, y: 100 }, 'Far Home', 'Home'); // top-right lobe
    });
    const ctx = ctxOf(model, T400());
    expect(ctx.walkable).toHaveLength(1); // same-ExPolygon would say "reachable"
    expect(ctx.reach.comps).toHaveLength(2); // erosion by 0.5 splits the pinch
    expect(ctx.reach.compOf({ x: 60, y: 300 })).not.toBe(ctx.reach.compOf({ x: 300, y: 100 }));
    const res = validate(model, {}, T400());
    expect(only(res, 'reach.point_unreachable')).toHaveLength(1);
    expect(only(res, 'reach.point_unreachable')[0].subject.name).toBe('Far Home');
    expect(only(res, 'compile.walkable_pinch')).toHaveLength(1);
  });

  it('a corridor of authored gap 19-20 seals the navmesh (two ExPolygons); the far point is unreachable', () => {
    for (const g of [19, 20]) {
      const ctx = ctxOf(doorMap(g), T400());
      expect(ctx.walkable.length, `g=${g}`).toBe(2);
      expect(ctx.reach.compOf({ x: 300, y: 150 }), `g=${g}`).not.toBe(ctx.reach.spawnComp);
    }
  });

  it('authored gap 21 leaves a 1-unit navmesh corridor: ONE ExPolygon, yet it is a wall (not reachable)', () => {
    const ctx = ctxOf(doorMap(21), T400());
    expect(ctx.walkable).toHaveLength(1);
    expect(ctx.reach.comps).toHaveLength(2);
    expect(ctx.reach.compOf({ x: 300, y: 150 })).not.toBe(ctx.reach.spawnComp);
    const res = validate(doorMap(21), {}, T400());
    expect(only(res, 'reach.point_unreachable').map((f) => f.subject.name)).toEqual(['Far Home']);
  });

  it('authored gap 22 is the first passable one: reachable, but far below the minimum corridor', () => {
    const ctx = ctxOf(doorMap(22), T400());
    expect(ctx.reach.comps).toHaveLength(1);
    expect(ctx.reach.compOf({ x: 300, y: 150 })).toBe(ctx.reach.spawnComp);
    const res = validate(doorMap(22), {}, T400());
    expect(only(res, 'reach.point_unreachable')).toHaveLength(0);
    const [passage] = only(res, 'reach.narrow_passage');
    expect(passage.data.authoredWidth[0]).toBeLessThan(22 + 1e-9);
    expect(passage.data.authoredWidth[1]).toBeGreaterThanOrEqual(22);
  });
});

describe('the corridor ladder and the minimum corridor width (default 75)', () => {
  const passages = (g, minCorridor) => findNarrowPassages(ctxOf(doorMap(g), T400()), { minCorridor });

  it('width 75 passes, 74 is flagged (the 0.5 unit tolerance keeps an exact-minimum door legal)', () => {
    expect(passages(75, 75).passages).toHaveLength(0);
    expect(passages(76, 75).passages).toHaveLength(0);
    const flagged = passages(74, 75).passages;
    expect(flagged).toHaveLength(1);
    expect(flagged[0].authoredWidth[1]).toBeGreaterThanOrEqual(74);
  });

  it('brackets the authored width with the erosion ladder', () => {
    for (const g of [30, 40, 60]) {
      const [p] = passages(g, 75).passages;
      expect(p, `g=${g}`).toBeDefined();
      expect(p.authoredWidth[0], `g=${g}`).toBeLessThan(g);
      expect(p.authoredWidth[1], `g=${g}`).toBeGreaterThanOrEqual(g);
      expect(p.navWidth[1] - p.navWidth[0]).toBeLessThanOrEqual(20);
    }
  });

  it('the threshold is configurable: a 60 wide door is fine for minCorridor 50 and flagged for 75', () => {
    expect(passages(60, 50).passages).toHaveLength(0);
    expect(passages(60, 75).passages).toHaveLength(1);
    expect(passages(60, 75).minNav).toBe(55);
  });

  it('locates the neck at the door and names what lies on both sides', () => {
    const model = doorMap(40, { extra: (m) => m.addZone(square(300, 250, 50), 'Far Camp', 'Camp') });
    const [p] = findNarrowPassages(ctxOf(model, T400()), { minCorridor: 75 }).passages;
    expect(Math.abs(p.x - 200)).toBeLessThan(30);
    expect(Math.abs(p.y - 200)).toBeLessThan(30);
    const names = p.sides.flatMap((s) => s.names);
    expect(names).toContain('point "Spawn"');
    expect(names).toContain('zone "Far Camp"');
  });

  it('a LONG narrow corridor between two rooms is one passage, located inside it (not only short doors)', () => {
    const model = buildModel((m) => {
      m.addPolygon([{ x: 300, y: 0 }, { x: 900, y: 0 }, { x: 900, y: 280 }, { x: 300, y: 280 }]); // 600 long corridor walls, 40 apart
      m.addPolygon([{ x: 300, y: 320 }, { x: 900, y: 320 }, { x: 900, y: 600 }, { x: 300, y: 600 }]);
      m.addPoint({ x: 100, y: 300 }, 'Spawn', 'Spawn');
      m.addPoint({ x: 1100, y: 300 }, 'Far Home', 'Home');
    });
    const ctx = ctxOf(model, territoryOf('rect:1200x600@600,300'));
    expect(ctx.reach.comps).toHaveLength(1); // connected: the corridor is 20 wide on the navmesh
    const { passages } = findNarrowPassages(ctx, { minCorridor: 75 });
    expect(passages).toHaveLength(1);
    expect(passages[0].x).toBeGreaterThan(300);
    expect(passages[0].x).toBeLessThan(900);
    expect(passages[0].authoredWidth[0]).toBeLessThan(40);
    expect(passages[0].authoredWidth[1]).toBeGreaterThanOrEqual(40);
    expect(findNarrowPassages(ctx, { minCorridor: 40 }).passages).toEqual([]);
  });

  it('a waist in the territory outline is a passage too (no obstacle involved)', () => {
    const dumbbell = Territory.fromPolygon([
      { x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 170 }, { x: 800, y: 170 }, { x: 800, y: 0 }, { x: 1200, y: 0 },
      { x: 1200, y: 400 }, { x: 800, y: 400 }, { x: 800, y: 230 }, { x: 400, y: 230 }, { x: 400, y: 400 }, { x: 0, y: 400 },
    ]); // a 60 wide, 400 long waist between two 400x400 rooms
    const model = buildModel((m) => {
      m.addPoint({ x: 200, y: 200 }, 'Spawn', 'Spawn');
      m.addPoint({ x: 1000, y: 200 }, 'Far Home', 'Home');
    });
    const ctx = ctxOf(model, dumbbell);
    const { passages } = findNarrowPassages(ctx, { minCorridor: 75 });
    expect(passages).toHaveLength(1);
    expect(passages[0].authoredWidth[0]).toBeLessThan(60);
    expect(passages[0].authoredWidth[1]).toBeGreaterThanOrEqual(60);
    expect(findNarrowPassages(ctx, { minCorridor: 60 }).passages).toEqual([]);
  });

  it('a corridor is reported once, not once per corner wedge', () => {
    expect(passages(40, 75).passages).toHaveLength(1);
  });

  it('a minimum below what erosion can see disables the check instead of erroring', () => {
    expect(findNarrowPassages(ctxOf(doorMap(40), T400()), { minCorridor: 21 }).passages).toEqual([]);
  });
});

describe('sealed rooms, pockets and islands', () => {
  /** A 300x300 room walled by four rects with no door, in the middle of a 4000x4000 field. */
  const sealedRoom = (extra) =>
    buildModel((m) => {
      m.addRect(rect(0, -150, 320, 20));
      m.addRect(rect(0, 150, 320, 20));
      m.addRect(rect(-150, 0, 20, 300));
      m.addRect(rect(150, 0, 20, 300));
      m.addPoint({ x: 800, y: 0 }, 'Spawn', 'Spawn');
      extra?.(m);
    });

  it('a point inside a sealed room is walkable but unreachable, and the report says what the pocket holds', () => {
    const model = sealedRoom((m) => {
      m.addPoint({ x: 0, y: 0 }, 'Hermit Home', 'Home');
      m.addZone(square(0, 0, 60), 'Inner Camp', 'Camp');
    });
    const res = validate(model);
    const [pt] = only(res, 'reach.point_unreachable');
    expect(pt.subject.name).toBe('Hermit Home');
    expect(pt.data.pocketContents).toEqual(expect.arrayContaining(['point "Hermit Home"', 'zone "Inner Camp"']));
    expect(only(res, 'reach.zone_unreachable').map((f) => f.subject.name)).toEqual(['Inner Camp']);
    expect(only(res, 'reach.island')).toHaveLength(1);
    expect(only(res, 'terr.point_outside', 'reach.point_unwalkable')).toHaveLength(0);
  });

  it('with a door cut into the wall everything is reachable again', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, -150, 320, 20));
      m.addRect(rect(0, 150, 320, 20));
      m.addRect(rect(-150, 0, 20, 300));
      m.addRect(rect(150, -90, 20, 120)); // east wall with a 120 wide door (y -30 .. 90)
      m.addRect(rect(150, 120, 20, 60));
      m.addPoint({ x: 800, y: 0 }, 'Spawn', 'Spawn');
      m.addPoint({ x: 0, y: 0 }, 'Hermit Home', 'Home');
      m.addZone(square(0, 0, 60), 'Inner Camp', 'Camp');
    });
    const res = validate(model);
    expect(only(res, 'reach.point_unreachable', 'reach.zone_unreachable', 'reach.island', 'reach.narrow_passage')).toHaveLength(0);
  });

  it('Spawn inside a small sealed room is an ERROR (reach.spawn_isolated)', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, -150, 320, 20));
      m.addRect(rect(0, 150, 320, 20));
      m.addRect(rect(-150, 0, 20, 300));
      m.addRect(rect(150, 0, 20, 300));
      m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    });
    const res = validate(model);
    const [f] = only(res, 'reach.spawn_isolated');
    expect(f.severity).toBe('error');
    expect(f.data.fraction).toBeLessThan(0.01);
    expect(res.report.ok).toBe(false);
  });

  it('a point sitting a rounding error outside the nav edge still counts as standing on it; 3 units off does not', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, 0, 200, 200));
      m.addPoint({ x: 800, y: 0 }, 'Spawn', 'Spawn');
    });
    const ctx = ctxOf(model);
    // the padded obstacle edge is at x = -110 (walkable ground lies to its left)
    expect(ctx.reach.walkableAt({ x: -109.4, y: 0 })).toBe(true);
    expect(ctx.reach.compOf({ x: -109.4, y: 0 })).toBe(ctx.reach.spawnComp);
    expect(ctx.reach.walkableAt({ x: -107, y: 0 })).toBe(false);
    expect(ctx.reach.compOf({ x: -107, y: 0 })).toBe(-1);
  });
});

describe('points that are not on walkable ground', () => {
  const base = (extra) =>
    buildModel((m) => {
      m.addRect(rect(0, 0, 200, 200));
      m.addPoint({ x: 800, y: 0 }, 'Spawn', 'Spawn');
      extra(m);
    });

  it('inside an obstacle, inside its padding, outside the territory: three different causes', () => {
    const model = base((m) => {
      m.addPoint({ x: 0, y: 0 }, 'Smith Home', 'Home'); // inside the rect
      m.addPoint({ x: -105, y: 0 }, 'Baker Home', 'Home'); // 5 units off the wall: inside the padding
      m.addPoint({ x: 5000, y: 0 }, 'Lost Home', 'Home');
    });
    const ctx = ctxOf(model);
    expect(classifyUnwalkable(ctx, { x: 0, y: 0 }).cause).toBe('in_obstacle');
    expect(classifyUnwalkable(ctx, { x: -105, y: 0 }).cause).toBe('in_padding');
    expect(classifyUnwalkable(ctx, { x: 5000, y: 0 }).cause).toBe('outside_territory');
    const res = validate(model);
    const byName = Object.fromEntries(only(res, 'reach.point_unwalkable').map((f) => [f.subject.name, f]));
    expect(byName['Smith Home'].data.cause).toBe('in_obstacle');
    expect(byName['Baker Home'].data.cause).toBe('in_padding');
    expect(byName['Baker Home'].suggest.nearestWalkable.distance).toBeCloseTo(5, 0);
    expect(byName['Lost Home']).toBeUndefined(); // reported by terr.point_outside instead
    expect(only(res, 'terr.point_outside').map((f) => f.subject.name)).toEqual(['Lost Home']);
    expect(only(res, 'terr.point_outside')[0].severity).toBe('error');
  });

  it('the territory edge inset is its own cause', () => {
    const model = base((m) => m.addPoint({ x: 1995, y: 0 }, 'Edge Home', 'Home'));
    expect(classifyUnwalkable(ctxOf(model), { x: 1995, y: 0 }).cause).toBe('territory_margin');
  });

  it('decorative kinds (default Tower) may stand inside walls and are never reported; any other kind is', () => {
    const model = base((m) => {
      m.addPoint({ x: 0, y: 0 }, 'Tower', 'Tower');
      m.addPoint({ x: 10, y: 10 }, 'Tower', 'Tower');
      m.addPoint({ x: 5000, y: 0 }, 'Far Tower', 'Tower');
    });
    const res = validate(model);
    expect(only(res, 'reach.point_unwalkable', 'reach.point_unreachable', 'name.duplicate_point')).toHaveLength(0);
    expect(only(res, 'terr.point_outside')[0].severity).toBe('info');
    const custom = validate(model, { decorativePointKinds: ['Banner'] });
    expect(only(custom, 'reach.point_unwalkable').length).toBeGreaterThan(0);
    expect(only(custom, 'name.duplicate_point')).toHaveLength(1);
  });

  it('Spawn on a wall is reach.spawn_unwalkable (error) with the nearest walkable point', () => {
    const model = buildModel((m) => {
      m.addRect(rect(0, 0, 200, 200));
      m.addPoint({ x: -100, y: 0 }, 'Spawn', 'Spawn'); // on the wall edge, 10 inside the padding
    });
    const res = validate(model);
    const [f] = only(res, 'reach.spawn_unwalkable');
    expect(f.severity).toBe('error');
    expect(f.data.cause).toBe('in_obstacle');
    expect(f.suggest.nearestWalkable.x).toBeCloseTo(-110, 0);
  });
});

describe('sealed gaps: an authored gap narrower than twice the padding looks open but is a wall', () => {
  const gapMap = (gap) =>
    buildModel((m) => {
      m.addRect(rect(0, -100, 400, 200)); // y -200..0
      m.addRect(rect(0, 100 + gap, 400, 200)); // y gap..gap+200 (relative to 0)
      m.addPoint({ x: 800, y: 0 }, 'Spawn', 'Spawn');
    });

  it('flags a 15 wide gap between two walls, with its width and the shapes around it', () => {
    const gaps = findSealedGaps(ctxOf(gapMap(15)));
    expect(gaps).toHaveLength(1);
    expect(gaps[0].gap).toBeCloseTo(15, 0);
    expect(gaps[0].obstacles).toHaveLength(2);
    expect(Math.abs(gaps[0].y - 7.5)).toBeLessThan(10);
  });

  it('H4 B5: the shapes named for a gap are the ones that form it, not the first shapes of the merged chain they belong to', () => {
    // four far-away blocks come first in the array, a 4000 long spine chains them to the walls: ONE merged polygon over the whole map
    const model = buildModel((m) => {
      for (const [i, x] of [-1800, -1200, 1200, 1800].entries()) m.addRect({ ...rect(x, 40, 80, 80), name: `Far ${i}` });
      m.addRect({ ...rect(0, 40, 4000, 40), name: 'Spine' });
      m.addRect({ ...rect(0, 0, 400, 100), name: 'Cliff' }); // y -50..50
      m.addRect({ ...rect(0, -50 - 15 - 15, 400, 30), name: 'Fresh wall' }); // a gap of 15 above the cliff
      m.addPoint({ x: 800, y: 800 }, 'Spawn', 'Spawn');
    });
    const gaps = findSealedGaps(ctxOf(model));
    const g = gaps.find((x) => x.obstacles.some((n) => n.includes('Fresh wall')));
    expect(g, JSON.stringify(gaps)).toBeDefined();
    expect(g.obstacles).toContain('rect "Cliff"');
    expect(g.obstacles).toContain('rect "Fresh wall"');
    expect(g.obstacles.join(' ')).not.toMatch(/Far \d/);
  });

  it('ignores a 25 wide gap (it is open, if narrow) and walls that touch', () => {
    expect(findSealedGaps(ctxOf(gapMap(25)))).toEqual([]);
    expect(findSealedGaps(ctxOf(gapMap(0)))).toEqual([]);
  });

  it('is a warning that --strict turns into an error', () => {
    const plain = validate(gapMap(15));
    expect(only(plain, 'obst.sealed_gap')[0].severity).toBe('warn');
    const strict = validate(gapMap(15), { strict: true });
    expect(only(strict, 'obst.sealed_gap')[0]).toMatchObject({ severity: 'error', strict: true });
    expect(strict.report.ok).toBe(false);
    expect(plain.report.ok).toBe(true);
  });
});

describe('MapContext.isWalkable: one implementation, two named semantics', () => {
  const ctx = () => ctxOf(buildModel((m) => m.addPoint({ x: 100, y: 200 }, 'Spawn', 'Spawn')), T400());

  it('exact: the closed navmesh region (the boundary counts); tolerance: also within the slack of its edge', () => {
    const c = ctx(); // walkable 10..390
    expect(c.isWalkable({ x: 200, y: 200 })).toBe(true);
    expect(c.isWalkable({ x: 10, y: 200 })).toBe(true); // on the boundary
    expect(c.isWalkable({ x: 9.5, y: 200 })).toBe(false); // half a unit outside: exact says no ...
    expect(c.isWalkable({ x: 9.5, y: 200 }, { tolerance: 1 })).toBe(true); // ... the validator's slack says yes
    expect(c.isWalkable({ x: 5, y: 200 }, { tolerance: 1 })).toBe(false);
    expect(c.reach.walkableAt({ x: 9.5, y: 200 })).toBe(true); // reach.walkableAt IS the tolerance semantics
    expect(c.reach.walkableAt({ x: 5, y: 200 })).toBe(false);
  });

  it('nothing is walkable when the map does not compile', () => {
    const c = ctxOf(buildModel(() => {}), Territory.fromSpec('rect:15x15'));
    expect(c.walkable).toEqual([]);
    expect(c.isWalkable({ x: 0, y: 0 })).toBe(false);
    expect(c.isWalkable({ x: 0, y: 0 }, { tolerance: 5 })).toBe(false);
  });
});

describe('reach.thin_pocket: dead-end strips and wedges thinner than the minimum corridor (pilot F7)', () => {
  const T1600 = () => territoryOf('rect:1600x1600');
  /**
   * A dead-end alcove open to the WEST: interior y 0..gap (authored), x -100..len, closed at the east end, inside a 1600x1600 territory.
   * Walls are 20 thick, so the navmesh strip is gap - 20 wide.
   */
  const alcove = (gap, len, { sealed = false, west = -100 } = {}) =>
    buildModel((m) => {
      m.addPolygon([{ x: west, y: -20 }, { x: len + 20, y: -20 }, { x: len + 20, y: 0 }, { x: west, y: 0 }]); // top wall
      m.addPolygon([{ x: west, y: gap }, { x: len + 20, y: gap }, { x: len + 20, y: gap + 20 }, { x: west, y: gap + 20 }]); // bottom wall
      m.addPolygon([{ x: len, y: 0 }, { x: len + 20, y: 0 }, { x: len + 20, y: gap }, { x: len, y: gap }]); // end wall
      if (sealed) m.addPolygon([{ x: west - 20, y: -20 }, { x: west, y: -20 }, { x: west, y: gap + 20 }, { x: west - 20, y: gap + 20 }]); // west wall: a closed box
      m.addPoint({ x: -500, y: 0 }, 'Spawn', 'Spawn');
    });
  const pockets = (model, minCorridor = 75, territory = T1600()) => findThinPockets(ctxOf(model, territory), { minCorridor }).pockets;

  it('a cliff that leaves a tapering wedge against the territory edge is a dead-end pocket with coordinates (warn, not promoted by --strict)', () => {
    const model = buildModel((m) => {
      // top edge of the territory is y = -800; the cliff runs from 200 below it at x = -600 to the corner (800, -800)
      m.addPolygon([{ x: -600, y: -500 }, { x: -600, y: -600 }, { x: 800, y: -800 }, { x: 800, y: -500 }]);
      m.addPoint({ x: 0, y: 400 }, 'Spawn', 'Spawn');
    });
    const found = pockets(model);
    expect(found).toHaveLength(1);
    const p = found[0];
    expect(p.length).toBeGreaterThan(300); // thinner than 75 from x ~ 275 on, nothing left at x ~ 660
    expect(p.x).toBeGreaterThan(250);
    expect(p.y).toBeLessThan(-740);
    expect(p.tip.x).toBeGreaterThan(600); // the sharp end is at the corner
    expect(p.tip.y).toBeLessThan(-770);
    const res = validate(model, { strict: true }, T1600());
    const f = only(res, 'reach.thin_pocket');
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('warn'); // thin pockets are advice: strict does not promote them
    expect(f[0].strict).toBeUndefined();
    expect(f[0].location.x).toBe(p.x);
    expect(f[0].location.y).toBe(p.y);
    expect(f[0].data.tip).toEqual(p.tip);
    expect(res.report.ok).toBe(true);
  });

  it('an alcove just under the minimum corridor is a pocket, one at the minimum is not (74 flagged / 75 passes at the default)', () => {
    expect(pockets(alcove(74, 400))).toHaveLength(1);
    expect(pockets(alcove(75, 400))).toEqual([]);
    expect(pockets(alcove(90, 400))).toEqual([]);
  });

  it('honours --min-corridor: the 70 wide alcove passes at a minimum of 60', () => {
    expect(pockets(alcove(70, 400), 75)).toHaveLength(1);
    expect(pockets(alcove(70, 400), 60)).toEqual([]);
  });

  it('a short thin alcove (shorter than the minimum corridor) is only a corner, not a pocket; the room corners of the territory never are', () => {
    expect(pockets(alcove(50, 40, { west: -20 }))).toEqual([]); // 60 long
    expect(pockets(alcove(50, 40, { west: -60 }))).toHaveLength(1); // 100 long
    expect(pockets(buildModel((m) => m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn')))).toEqual([]);
  });

  it('a pocket Spawn cannot reach is not reported here (reach.island tells about the sealed ground)', () => {
    const model = alcove(60, 400, { sealed: true });
    expect(ctxOf(model, T1600()).reach.comps.length).toBeGreaterThan(1);
    expect(pockets(model)).toEqual([]);
  });

  it('a neck between two rooms is a narrow passage, not a pocket', () => {
    const model = doorMap(40);
    const res = validate(model, {}, T400());
    expect(only(res, 'reach.narrow_passage')).toHaveLength(1);
    expect(only(res, 'reach.thin_pocket')).toEqual([]);
  });

  it('the pocket check is part of the full level only, and the report keeps its ordering', () => {
    const model = alcove(60, 400);
    expect(only(validate(model, { level: 'cheap' }, T1600()), 'reach.thin_pocket')).toEqual([]);
    const full = only(validate(model, {}, T1600()), 'reach.thin_pocket');
    expect(full).toHaveLength(1);
    expect(full[0].data).toMatchObject({ minCorridor: 75 });
    expect(full[0].message).toMatch(/^[\x20-\x7e]+$/);
  });
});
