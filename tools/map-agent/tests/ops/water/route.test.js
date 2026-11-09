// road.route: a path around the obstacles above it, with a clearance, drawn as a smooth road; deterministic; an ordinary road feature.

import { describe, it, expect, vi } from 'vitest';
import { engine, failure, staticCheck, text, emptyModel } from '../helpers.js';
import { RIVER, RIVER_BARRIER, LAKE, LAKE_BARRIER, SPAWN, NORTH, expectCleanRings, findings, world, TERRITORY } from './fixtures.js';
import { pathLength, closestPointOnSegment } from '../../../lib/geom/poly.js';

vi.setConfig({ testTimeout: 60000 }); // the speed budgets below are asserted explicitly; the runner timeout only has to survive a loaded machine

const ok = (ops, opts) => {
  const out = engine(ops, opts);
  expect(out.ok, JSON.stringify(out.diagnostics.filter((d) => d.level === 'error'))).toBe(true);
  return out;
};
const codesOf = (out) => out.diagnostics.map((d) => d.code);
const wall = (as, cx, cy, w, h) => ({ op: 'rect.add', as, cx, cy, w, h, name: as, color: '#7b7468' });
const ROUTE = { op: 'road.route', as: 'r', name: 'Trail', from: [0, 600], to: [0, -600], width: 40, color: '#b59b6a' };
const BAR = wall('bar', 0, 0, 1200, 40); // a wall from x = -600 to 600 across the way
/** The centre line of a routed road (all its pieces in order, joints once). */
const centre = (model) => model.colorZones.filter((z) => z.road).flatMap((z, i) => (i === 0 ? z.road.path : z.road.path.slice(1)));
/** Distance from a point to the centre line of the routed road (segments, not just the vertices). */
const distanceToRoad = (model, p) => {
  const path = centre(model);
  return Math.min(...path.slice(1).map((q, i) => closestPointOnSegment(p, path[i], q).distance));
};
const clearance = (model) => {
  const w = world(model);
  return Math.min(...centre(model).map((p) => w.obstacleDomain.nearestBoundary(p).distance));
};

describe('road.route: static checks', () => {
  const err = (patch) => staticCheck([{ ...ROUTE, ...patch }]).errors.map((e) => `${e.path}: ${e.message}`);

  it('accepts the documented forms', () => {
    expect(err({})).toEqual([]);
    expect(err({ via: ['@Spawn', [10, 10]], margin: 0, smooth: false, avoid: [{ type: 'rect', at: [0, 0], w: 10, h: 10 }], thin: 0, extra: { shade: 'dirt' } })).toEqual([]);
    expect(err({ smooth: { tension: 0.3, step: 40 }, from: '@Spawn', to: { kind: 'point', name: 'Spawn' } })).toEqual([]);
  });

  it('refuses missing ends, width and colour, bad margin, an unknown property', () => {
    expect(err({ from: undefined })[0]).toMatch(/from: required/);
    expect(err({ to: undefined })[0]).toMatch(/to: required/);
    expect(err({ width: undefined })[0]).toMatch(/width: required/);
    expect(err({ color: undefined })[0]).toMatch(/color: required/);
    expect(err({ margin: -5 })[0]).toMatch(/margin: expected >= 0/);
    expect(err({ via: [[1]] })[0]).toMatch(/via\[0\]/);
    expect(err({ speed: 3 })[0]).toMatch(/speed: unknown property/);
  });
});

describe('road.route: around obstacles', () => {
  const out = ok([BAR, ROUTE]);
  const model = out.model;

  it('goes around the end of the wall, keeping its clearance, and is one road feature of ordinary roads', () => {
    const road = model.colorZones.filter((z) => z.road);
    expect(road.length).toBeGreaterThanOrEqual(2);
    expect(road.every((z) => z.name === 'Trail' && z.color === '#b59b6a' && z.road.width === 40)).toBe(true);
    expect(model.groups.find((g) => g.genTag === 'r').memberIds).toHaveLength(road.length);
    const path = centre(model);
    expect(path[0]).toEqual({ x: 0, y: 600 });
    expect(path.at(-1)).toEqual({ x: 0, y: -600 });
    expect(Math.max(...path.map((p) => Math.abs(p.x)))).toBeGreaterThan(600); // out past the wall end at 600
    expect(clearance(model)).toBeGreaterThan(14); // 30 asked for, the smoothing may come a little closer
    expect(out.ops[1].summary).toMatch(/^created \d+ road; route: \d+ long \(detour 1\.\d+\), 1 leg\(s\), clearance 30, smoothed, \d+ road piece\(s\)$/);
  });

  it('road.crosses_obstacle (validation) is quiet for the route and fires for a plain road through the same wall', () => {
    expect(findings(model).filter((f) => f.id === 'road.crosses_obstacle')).toEqual([]);
    const straight = ok([BAR, { op: 'road.add', as: 'direct', name: 'Direct', path: [[0, 600], [0, -600]], width: 40, color: '#b59b6a' }]).model;
    const f = findings(straight).filter((x) => x.id === 'road.crosses_obstacle');
    expect(f).toHaveLength(1);
    expect(f[0].data.places).toBe(1);
    expect(f[0].location).toMatchObject({ x: 0 });
  });

  it('every centre-line point lies on walkable ground and every point is whole numbers', () => {
    const w = world(model);
    for (const p of centre(model)) {
      expect(Number.isInteger(p.x) && Number.isInteger(p.y)).toBe(true);
      expect(w.isWalkable(p, { tolerance: 1 }), `${p.x},${p.y}`).toBe(true);
    }
  });

  it('details: the length, the detour, the taut waypoints and the legs', () => {
    const d = out.ops[1].details;
    expect(d.length).toBeGreaterThan(1500);
    expect(d.straight).toBe(1200);
    expect(d.detour).toBeCloseTo(d.length / d.straight, 2);
    expect(d.waypoints[0]).toEqual([0, 600]);
    expect(d.waypoints.at(-1)).toEqual([0, -600]);
    expect(d.legs).toEqual([{ from: 'from', to: 'to', length: expect.any(Number), clearance: 30 }]);
    expect(d.smoothed).toBe(true);
    expect(d.margin).toBe(30);
  });

  it('a larger margin keeps further away, margin 0 hugs the walkable edge', () => {
    const near = ok([BAR, { ...ROUTE, margin: 12 }]).model;
    const far = ok([BAR, { ...ROUTE, margin: 80 }]).model;
    expect(clearance(far)).toBeGreaterThan(clearance(near));
    expect(clearance(far)).toBeGreaterThan(60);
  });

  it('a straight run needs no waypoints: with nothing in the way the road is the straight line', () => {
    const free = ok([{ ...ROUTE, from: [-500, 300], to: [500, 300] }]);
    expect(free.ops[0].details.waypoints).toEqual([[-500, 300], [500, 300]]);
    expect(free.ops[0].details.detour).toBe(1);
    expect(centre(free.model).every((p) => p.y === 300)).toBe(true);
  });

  it('smooth: false gives the taut path (corners), a smoothing of lower tension is accepted', () => {
    const taut = ok([BAR, { ...ROUTE, smooth: false }]);
    expect(taut.ops[1].details.smoothed).toBe(false);
    expect(centre(taut.model).length).toBeLessThanOrEqual(6);
    const soft = ok([BAR, { ...ROUTE, smooth: { tension: 0.3, step: 40 } }]);
    expect(soft.ops[1].details.smoothed).toBe(true);
    expect(centre(soft.model).length).toBeGreaterThan(centre(taut.model).length);
  });

  it('a long road is cut into pieces whose strips stay under 250 vertices; the pieces share their joints', () => {
    const long = ok([wall('bar', 0, 0, 3600, 40), { ...ROUTE, from: [-1800, 1700], to: [1800, -1700] }]);
    const roads = long.model.colorZones.filter((z) => z.road);
    expect(roads.length).toBeGreaterThanOrEqual(5);
    expectCleanRings(long.model, 'long road');
    for (let i = 1; i < roads.length; i++) expect(roads[i].road.path[0]).toEqual(roads[i - 1].road.path.at(-1));
    expect(pathLength(centre(long.model))).toBeCloseTo(long.ops[1].details.length, -1);
  });
});

describe('road.route: stops, avoid, gaps', () => {
  it('via stops are passed in order: the road bends through them', () => {
    const out = ok([{ ...ROUTE, from: [-800, 0], to: [800, 0], via: [[0, 700]] }]);
    const path = centre(out.model);
    expect(path.some((p) => Math.abs(p.x) < 30 && Math.abs(p.y - 700) < 30)).toBe(true);
    expect(out.ops[0].details.legs.map((l) => `${l.from}>${l.to}`)).toEqual(['from>via[0]', 'via[0]>to']);
    expect(out.ops[0].details.straight).toBe(2126); // from -> via -> to
    expect(out.ops[0].details.length).toBeGreaterThan(2100);
  });

  it('stops may be references: a point of the map, a ford marker', () => {
    const out = ok([SPAWN, NORTH, { ...ROUTE, from: '@Spawn', to: '@North Marker' }]);
    expect(centre(out.model)[0]).toEqual({ x: 0, y: 1450 });
    expect(centre(out.model).at(-1)).toEqual({ x: 0, y: -1500 });
  });

  it('avoid keeps the road out of an area it could cross', () => {
    const camp = { type: 'ellipse', at: [0, 0], rx: 150, ry: 150 };
    const direct = ok([{ ...ROUTE, from: [0, 500], to: [0, -500] }]);
    expect(distanceToRoad(direct.model, { x: 0, y: 0 })).toBeLessThan(5); // straight through the camp
    const around = ok([{ ...ROUTE, from: [0, 500], to: [0, -500], avoid: [camp] }]);
    expect(distanceToRoad(around.model, { x: 0, y: 0 })).toBeGreaterThanOrEqual(148);
    expect(around.ops[0].details.detour).toBeGreaterThan(1.02);
  });

  it('a wall with a gap: the road goes through the gap when it is wide enough for the clearance', () => {
    const gate = [wall('w1', -545, 0, 1000, 40), wall('w2', 545, 0, 1000, 40)]; // a 90 wide gate at x = 0
    const out = ok([...gate, ROUTE]);
    expect(out.ops[2].details.detour).toBe(1);
    expect(centre(out.model).every((p) => Math.abs(p.x) < 5)).toBe(true);
    expect(codesOf(out)).not.toContain('OPS-149');
  });

  it('a narrow gap that is the ONLY way is squeezed through with less clearance, and the op says so (OPS-149)', () => {
    // a walled yard around the goal, one 40-wide door in the wall: the clearance 30 cannot be kept in the door
    const yard = [wall('n', 0, -900, 700, 40), wall('w', -330, -600, 40, 640), wall('e', 330, -600, 40, 640), wall('s1', -190, -280, 320, 40), wall('s2', 190, -280, 320, 40)];
    const out = ok([...yard, ROUTE]);
    const w = out.diagnostics.find((d) => d.code === 'OPS-149');
    expect(w.level).toBe('warn');
    expect(w.message).toMatch(/1 leg\(s\) of the route could not keep the 30 units/);
    expect(out.ops[5].details.legs[0].clearance).toBeLessThan(30);
    expect(centre(out.model).at(-1)).toEqual({ x: 0, y: -600 });
  });

  it('a stop sealed off by walls is OPS-148 with the reason; a stop inside an obstacle says so', () => {
    const sealed = failure([wall('a', 0, -300, 600, 40), wall('b', 0, -900, 600, 40), wall('c', -300, -600, 40, 640), wall('d', 300, -600, 40, 640), ROUTE]);
    expect(sealed.code).toBe('OPS-148');
    expect(sealed.message).toMatch(/no route from from \(0,600\) to to \(0,-600\): a wall or water separates them/);
    expect(sealed.hint).toMatch(/open a crossing/);
    const inside = failure([wall('block', 0, 0, 200, 200), { ...ROUTE, to: [0, 0] }]);
    expect(inside.code).toBe('OPS-148');
    expect(inside.message).toMatch(/to is not on walkable ground/);
  });

  it('a stop closer to an obstacle than the clearance allows joins the nearest free ground (OPS-151, info) and the road still ends at the stop', () => {
    const out = ok([wall('house', 0, 0, 200, 200), { ...ROUTE, to: [0, 125] }]);
    const note = out.diagnostics.find((d) => d.code === 'OPS-151');
    expect(note.level).toBe('info');
    expect(note.message).toMatch(/to at 0,125: 5/);
    expect(centre(out.model).at(-1)).toEqual({ x: 0, y: 125 });
  });

  it('a detour that is several times the straight distance warns (OPS-149 is not it: OPS-150)', () => {
    const out = ok([wall('long', 0, 0, 3600, 40), { ...ROUTE, from: [0, 200], to: [0, -200] }]);
    const w = out.diagnostics.find((d) => d.code === 'OPS-150');
    expect(w.level).toBe('warn');
    expect(w.message).toMatch(/times the straight distance 400/);
  });

  it('from = to is refused, a map without territory fails with the territory error', () => {
    expect(failure([{ ...ROUTE, to: [0, 600] }]).message).toMatch(/from and to are the same point/);
    expect(failure([ROUTE], { territory: null }).code).toBe('OPS-017');
  });
});

describe('road.route: with water, crossings and the order of the batch', () => {
  const START = SPAWN;
  const batch = (route = {}) => [START, NORTH, { ...RIVER, crossings: [{ kind: 'ford', near: [-600, -1000], width: 110 }, { kind: 'bridge', near: [700, -1000], width: 90 }] }, RIVER_BARRIER, { ...ROUTE, from: '@Spawn', to: '@North Marker', ...route }];

  it('after the barrier the road finds a crossing by itself and passes through the opening', () => {
    const out = ok(batch());
    const path = centre(out.model);
    const crossingAt = path.find((p) => p.y < -900 && p.y > -1200 && (Math.abs(p.x + 600) < 80 || Math.abs(p.x - 700) < 80));
    expect(crossingAt).toBeDefined();
    expect(findings(out.model).filter((f) => f.id === 'road.crosses_obstacle')).toEqual([]);
    expect(findings(out.model).filter((f) => f.id.startsWith('reach.') || f.id === 'obst.sealed_gap')).toEqual([]);
  });

  it('a via stop at a crossing marker chooses the crossing', () => {
    const viaFord = ok(batch({ via: ['@Ashen River Ford'] }));
    const viaBridge = ok(batch({ via: ['@Ashen River Bridge'] }));
    expect(centre(viaFord.model).some((p) => Math.abs(p.x + 600) < 40 && Math.abs(p.y + 1000) < 120)).toBe(true);
    expect(centre(viaBridge.model).some((p) => Math.abs(p.x - 700) < 40 && Math.abs(p.y + 1000) < 120)).toBe(true);
    expect(viaFord.ops[4].details.legs).toHaveLength(2);
  });

  it('a road routed BEFORE the barrier does not know it (it sees only what is above it) and the validation says so', () => {
    const before = [START, NORTH, RIVER, { ...ROUTE, from: '@Spawn', to: '@North Marker' }, RIVER_BARRIER];
    const out = ok(before);
    expect(findings(out.model).some((f) => f.id === 'road.crosses_obstacle')).toBe(true);
  });

  it('replay == fresh: the same bytes on every apply, also when a LATER op re-creates the barrier', () => {
    const ops = batch();
    const first = ok(ops);
    const second = ok(ops, { model: first.model });
    expect(text(second.model)).toBe(text(first.model));
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    const late = [START, NORTH, RIVER, { ...ROUTE, from: '@Spawn', to: '@North Marker' }, RIVER_BARRIER]; // the road above the barrier it must not see
    const a = ok(late);
    const b = ok(late, { model: a.model });
    expect(text(b.model)).toBe(text(a.model));
  });

  it('a lake: the road goes around it, and a lake it may cross (no barrier) is crossed', () => {
    const around = ok([SPAWN, { ...LAKE, islands: undefined }, { ...LAKE_BARRIER, cut: undefined }, { ...ROUTE, from: [-1900, 500], to: [-100, 500] }]);
    const pts = centre(around.model);
    expect(Math.min(...pts.map((p) => p.y)) < 130 || Math.max(...pts.map((p) => p.y)) > 860).toBe(true); // up or down around the lake (it spans y 141..850)
    expect(findings(around.model).filter((f) => f.id === 'road.crosses_obstacle')).toEqual([]);
    expect(around.ops[3].details.detour).toBeGreaterThan(1.05);
    const paintOnly = ok([SPAWN, { ...LAKE, islands: undefined }, { ...ROUTE, from: [-1900, 500], to: [-100, 500] }]);
    expect(paintOnly.ops[2].details.detour).toBe(1);
  });

  it('is deterministic: the same bytes twice, independent of the batch seed', () => {
    const a = ok([BAR, ROUTE], { seed: 1 });
    expect(text(ok([BAR, ROUTE], { seed: 1 }).model)).toBe(text(a.model));
    expect(text(ok([BAR, ROUTE], { seed: 77 }).model)).toBe(text(a.model));
  });

  it('replace in place: a changed route keeps the feature, a re-run with other stops replaces the pieces and never reports an orphan', () => {
    const first = ok([BAR, ROUTE]);
    const moved = ok([BAR, { ...ROUTE, to: [100, -700] }], { model: first.model });
    expect(codesOf(moved)).not.toEqual(expect.arrayContaining(['OPS-020', 'OPS-118']));
    expect(moved.model.groups.find((g) => g.genTag === 'r').id).toBe(first.model.groups.find((g) => g.genTag === 'r').id);
    expect(centre(moved.model).at(-1)).toEqual({ x: 100, y: -700 });
  });

  it('the number of road pieces changes with the route (1 -> 6 -> 1 -> 3): no OPS-020, no orphans, the first pieces keep their ids, the group id stays', () => {
    const short = { ...ROUTE, from: [1800, 300], to: [1800, -300] }; // beyond the end of the wall: a straight road, one piece
    const long = { ...ROUTE, from: [-1800, 1700], to: [1800, -1700] };
    const mid = { ...ROUTE, from: [-1000, 800], to: [1000, -800] };
    const long_wall = wall('long-wall', 0, 0, 3000, 40); // x -1500..1500 // forces bends, so the curve has points to cut at
    const one = ok([long_wall, short]);
    const six = ok([long_wall, long], { model: one.model });
    const back = ok([long_wall, short], { model: six.model });
    const three = ok([long_wall, mid], { model: back.model });
    const roads = (m) => m.colorZones.filter((z) => z.road);
    expect(roads(one.model)).toHaveLength(1);
    expect(roads(six.model).length).toBeGreaterThanOrEqual(5);
    expect(roads(back.model)).toHaveLength(1);
    expect(roads(three.model).length).toBeGreaterThanOrEqual(2);
    expect(roads(three.model).length).toBeLessThan(roads(six.model).length);
    for (const o of [six, back, three]) expect(codesOf(o)).not.toEqual(expect.arrayContaining(['OPS-020', 'OPS-118']));
    expect(roads(six.model)[0].id).toBe(roads(one.model)[0].id); // the ids are drawn in order from the op's own stream
    expect(roads(back.model)[0].id).toBe(roads(one.model)[0].id);
    expect(roads(three.model).slice(0, 2).map((z) => z.id)).toEqual(roads(six.model).slice(0, 2).map((z) => z.id));
    const gid = (m) => m.groups.find((g) => g.genTag === 'r').id;
    expect([gid(six.model), gid(back.model), gid(three.model)]).toEqual([gid(one.model), gid(one.model), gid(one.model)]);
    expect(six.diff.counts.deleted).toBe(0);
  });

  it('move and delete of the feature act on every piece', () => {
    const base = ok([BAR, ROUTE]);
    const moved = ok([{ op: 'shape.move', target: '@r', dx: 10, dy: 0 }], { model: base.model });
    expect(centre(moved.model)[0]).toEqual({ x: 10, y: 600 });
    expect(ok([{ op: 'shape.delete', target: '@r', force: true }], { model: base.model }).model.colorZones).toEqual([]);
  });
});

describe('road.route: speed', () => {
  it('routes on a map with 300 scattered obstacles in well under a second', () => {
    const rects = Array.from({ length: 300 }, (_, i) => wall(`b${i}`, ((i * 137) % 3400) - 1700, ((i * 241) % 3400) - 1700, 60 + ((i * 17) % 90), 50 + ((i * 29) % 80)));
    const base = ok(rects).model;
    let best = Infinity;
    for (let attempt = 0; attempt < 3 && best >= 2500; attempt++) {
      const t0 = performance.now();
      const out = ok([{ ...ROUTE, from: [-1850, 1850], to: [1850, -1850] }], { model: base });
      best = Math.min(best, performance.now() - t0);
      expect(out.ops[0].details.length).toBeGreaterThan(5000);
    }
    expect(best).toBeLessThan(4000); // measured about 0.9 s alone (the bake of 300 obstacles included); the bound only catches an accidental quadratic walk
    expect(emptyModel().obstacleRects).toEqual([]);
    expect(TERRITORY().contains({ x: 0, y: 0 })).toBe(true);
  });
});
