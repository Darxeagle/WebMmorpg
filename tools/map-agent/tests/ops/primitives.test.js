// One passing and the relevant failing fixtures for every creating / setting op of round 1.

import { describe, it, expect } from 'vitest';
import { signedArea, polygonBounds } from '../../lib/bridge/editorBridge.js';
import { area, isSimplePolygon, totalArea } from '../../lib/geom/poly.js';
import { engine, failure, staticCheck, emptyModel } from './helpers.js';

const square = (cx, cy, s) => [[cx - s / 2, cy - s / 2], [cx + s / 2, cy - s / 2], [cx + s / 2, cy + s / 2], [cx - s / 2, cy + s / 2]];
const allInts = (pts) => pts.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y));
const codesOf = (out) => out.diagnostics.map((d) => d.code);

describe('rect.add', () => {
  it('creates a rect with whole-number fields, extras and optional labels', () => {
    const out = engine([{ op: 'rect.add', as: 'w', cx: 10.4, cy: -20.6, w: 100.4, h: 20, rot: 33, name: 'Wall', color: '#7b7468', kind: 'Wall', npc: 'Guard', extra: { shade: 'stone', tags: ['a', 'b'] } }]);
    expect(out.ok).toBe(true);
    expect(out.model.obstacleRects[0]).toMatchObject({ name: 'Wall', centerX: 10, centerY: -21, width: 100, height: 20, rotationDeg: 33, color: '#7b7468', kind: 'Wall', npc: 'Guard', shade: 'stone', tags: ['a', 'b'] });
    expect(out.model.obstacleRects[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('a fractional rot is rounded and reported (OPS-103); at accepts a point or @alias', () => {
    const out = engine([
      { op: 'spawn.set', as: 'sp', at: [200, 300] },
      { op: 'rect.add', as: 'w', at: '@sp', w: 40, h: 40, rot: 33.6 },
    ]);
    expect(out.ok).toBe(true);
    expect(out.model.obstacleRects[0]).toMatchObject({ centerX: 200, centerY: 300, rotationDeg: 34 });
    const d = out.diagnostics.find((x) => x.code === 'OPS-103');
    expect(d.level).toBe('warn');
    expect(d.message).toMatch(/^ops\[1\] rect\.add: /);
  });

  it('static errors: size, centre forms, unknown field, wrong colour, protected extra', () => {
    expect(staticCheck([{ op: 'rect.add', cx: 0, cy: 0, w: 0, h: 5 }]).errors[0]).toEqual({ path: 'ops[0].w', message: 'expected >= 1, got 0' });
    expect(staticCheck([{ op: 'rect.add', w: 5, h: 5 }]).errors[0].message).toMatch(/centre is missing/);
    expect(staticCheck([{ op: 'rect.add', at: [0, 0], cx: 0, cy: 0, w: 5, h: 5 }]).errors[0].message).toMatch(/either "at" or/);
    expect(staticCheck([{ op: 'rect.add', cx: 0, cy: 0, w: 5, h: 5, bogus: 1 }]).errors[0]).toEqual({ path: 'ops[0].bogus', message: 'unknown property' });
    expect(staticCheck([{ op: 'rect.add', cx: 0, cy: 0, w: 5, h: 5, color: 'red' }]).errors[0].path).toBe('ops[0].color');
    expect(staticCheck([{ op: 'rect.add', cx: 'a', cy: 0, w: 5, h: 5 }]).errors[0]).toEqual({ path: 'ops[0].cx', message: 'expected number, got "a"' });
    expect(failure([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 5, h: 5, extra: { centerX: 9 } }]).code).toBe('OPS-015');
    expect(failure([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 5, h: 5, extra: { id: 'mine' } }]).code).toBe('OPS-015');
  });
});

describe('polygon.add', () => {
  it('creates a clockwise integer polygon from points / blob / rect shapes', () => {
    const out = engine([
      { op: 'polygon.add', as: 'a', shape: square(0, 0, 100), color: '#555555', kind: 'Cliff', name: 'Block', extra: { shade: 'rock' } },
      { op: 'polygon.add', as: 'b', shape: { type: 'blob', cx: 500, cy: 0, rx: 120, ry: 80, seed: 4 } },
    ]);
    expect(out.ok).toBe(true);
    const [a, b] = out.model.obstaclePolygons;
    expect(a).toMatchObject({ name: 'Block', color: '#555555', kind: 'Cliff', shade: 'rock' });
    expect(a.points).toEqual([{ x: -50, y: -50 }, { x: 50, y: -50 }, { x: 50, y: 50 }, { x: -50, y: 50 }]);
    expect(allInts(b.points)).toBe(true);
    expect(signedArea(b.points)).toBeGreaterThan(0);
    expect(isSimplePolygon(b.points)).toBe(true);
  });

  it('a shape with holes is split into hole-free pieces (info OPS-105) or refused with holes:"error" (OPS-007)', () => {
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 400, h: 400 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 200, h: 200 }] };
    const out = engine([{ op: 'polygon.add', as: 'wall-ring', shape: ring, color: '#777777' }]);
    expect(out.ok).toBe(true);
    expect(out.model.obstaclePolygons.length).toBeGreaterThanOrEqual(2);
    expect(codesOf(out)).toContain('OPS-105');
    // together the pieces cover the ring
    const covered = totalArea(out.model.obstaclePolygons.map((p) => ({ points: p.points, holes: [] })));
    expect(covered).toBeGreaterThanOrEqual(120000 - 1);
    const err = failure([{ op: 'polygon.add', as: 'x', shape: ring, holes: 'error' }]);
    expect(err.code).toBe('OPS-007');
    expect(err.message).toMatch(/^ops\[0\] polygon\.add: shape: the shape has 1 hole/);
  });

  it('refuses a self-intersecting polygon (OPS-009) and an empty boolean (OPS-008); static errors name the field', () => {
    expect(failure([{ op: 'polygon.add', as: 'x', shape: [[0, 0], [100, 100], [100, 0], [0, 100]] }]).code).toBe('OPS-009');
    expect(failure([{ op: 'polygon.add', as: 'x', shape: { type: 'boolean', op: 'intersect', a: [{ type: 'rect', cx: 0, cy: 0, w: 10, h: 10 }], b: [{ type: 'rect', cx: 900, cy: 900, w: 10, h: 10 }] } }]).code).toBe('OPS-008');
    expect(staticCheck([{ op: 'polygon.add', as: 'x' }]).errors[0]).toEqual({ path: 'ops[0].shape', message: 'required' });
    expect(staticCheck([{ op: 'polygon.add', as: 'x', shape: { type: 'rect', cx: 0, cy: 0, w: 5, h: 'z' } }]).errors[0]).toEqual({ path: 'ops[0].shape.h', message: 'expected number, got "z"' });
    expect(staticCheck([{ op: 'polygon.add', as: 'x', shape: square(0, 0, 10), holes: 'maybe' }]).errors[0].path).toBe('ops[0].holes');
  });

  it('warns about shapes with more than 250 vertices (OPS-106)', () => {
    const out = engine([{ op: 'polygon.add', as: 'dense', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 400, ry: 300, n: 256 } }]);
    expect(out.ok).toBe(true);
    const d = out.diagnostics.find((x) => x.code === 'OPS-106');
    expect(d.message).toMatch(/most: 256/);
  });
});

describe('zone.add', () => {
  it('creates one zone with name, default kind MobSpawn, colour and extras', () => {
    const out = engine([{ op: 'zone.add', as: 'camp', name: 'Camp A', shape: { type: 'regular', cx: 0, cy: 0, r: 150, sides: 6 }, color: '#aa3333', extra: { shade: 'dirt' } }]);
    expect(out.ok).toBe(true);
    expect(out.model.zones).toHaveLength(1);
    expect(out.model.zones[0]).toMatchObject({ name: 'Camp A', kind: 'MobSpawn', color: '#aa3333', shade: 'dirt' });
    expect(out.model.zones[0].points).toHaveLength(6);
  });

  it('refuses duplicate names (OPS-010), holes (OPS-007) and several pieces (OPS-018)', () => {
    const ops = [
      { op: 'zone.add', as: 'a', name: 'Camp A', shape: { type: 'regular', cx: 0, cy: 0, r: 100, sides: 5 } },
      { op: 'zone.add', as: 'b', name: 'Camp A', shape: { type: 'regular', cx: 500, cy: 0, r: 100, sides: 5 } },
    ];
    const dup = failure(ops);
    expect(dup.code).toBe('OPS-010');
    expect(dup.message).toMatch(/^ops\[1\] zone\.add: a zone named "Camp A" already exists/);
    expect(dup.hint).toMatch(/unique/);
    const ring = { type: 'boolean', op: 'difference', a: [{ type: 'rect', cx: 0, cy: 0, w: 400, h: 400 }], b: [{ type: 'rect', cx: 0, cy: 0, w: 100, h: 100 }] };
    expect(failure([{ op: 'zone.add', as: 'r', name: 'Ring', shape: ring }]).code).toBe('OPS-007');
    const two = { type: 'boolean', op: 'union', a: [{ type: 'rect', cx: 0, cy: 0, w: 50, h: 50 }, { type: 'rect', cx: 500, cy: 0, w: 50, h: 50 }] };
    expect(failure([{ op: 'zone.add', as: 't', name: 'Two', shape: two }]).code).toBe('OPS-018');
  });

  it('static errors: name is required and non-empty', () => {
    expect(staticCheck([{ op: 'zone.add', as: 'a', shape: square(0, 0, 50) }]).errors[0]).toEqual({ path: 'ops[0].name', message: 'required' });
    expect(staticCheck([{ op: 'zone.add', as: 'a', name: '', shape: square(0, 0, 50) }]).errors[0].path).toBe('ops[0].name');
  });

  it('a zone and a point sharing a name only warn (OPS-111)', () => {
    const out = engine([
      { op: 'point.add', as: 'p', name: 'Old Mill', kind: 'Landmark', at: [0, 0] },
      { op: 'zone.add', as: 'z', name: 'Old Mill', shape: { type: 'regular', cx: 300, cy: 0, r: 80, sides: 5 } },
    ]);
    expect(out.ok).toBe(true);
    expect(codesOf(out)).toContain('OPS-111');
  });
});

describe('point.add / spawn.set / home.set', () => {
  it('point.add creates a named point (position rounded, extras kept)', () => {
    const out = engine([{ op: 'point.add', as: 'g', name: 'North Gate', kind: 'Gate', at: [10.6, -3.2], extra: { facing: 'N' } }]);
    expect(out.model.points[0]).toMatchObject({ name: 'North Gate', kind: 'Gate', x: 11, y: -3, facing: 'N' });
  });

  it('decorative kinds (Tower) may repeat a name, others may not (OPS-010)', () => {
    const towers = [
      { op: 'point.add', as: 't1', name: 'Tower', kind: 'Tower', at: [0, 0] },
      { op: 'point.add', as: 't2', name: 'Tower', kind: 'Tower', at: [50, 0] },
    ];
    expect(engine(towers).model.points).toHaveLength(2);
    const dup = failure([
      { op: 'point.add', as: 'a', name: 'Well', kind: 'Landmark', at: [0, 0] },
      { op: 'point.add', as: 'b', name: 'Well', kind: 'Landmark', at: [50, 0] },
    ]);
    expect(dup.code).toBe('OPS-010');
  });

  it('point.add refuses Spawn and Home points with a pointer to the right op', () => {
    const spawn = failure([{ op: 'point.add', as: 's', name: 'Spawn', kind: 'Spawn', at: [0, 0] }]);
    expect(spawn.code).toBe('OPS-011');
    expect(spawn.hint).toMatch(/spawn\.set/);
    const home = failure([{ op: 'point.add', as: 'h', name: 'Bob Home', kind: 'Home', at: [0, 0] }]);
    expect(home.code).toBe('OPS-012');
    expect(home.hint).toMatch(/home\.set/);
  });

  it('spawn.set creates the single Spawn and moves it afterwards (same id, idempotent)', () => {
    const first = engine([{ op: 'spawn.set', at: [100, 200] }]);
    expect(first.model.points).toHaveLength(1);
    expect(first.model.points[0]).toMatchObject({ name: 'Spawn', kind: 'Spawn', x: 100, y: 200 });
    const id = first.model.points[0].id;
    const moved = engine([{ op: 'spawn.set', at: [-300, 40] }], { model: first.model });
    expect(moved.model.points).toHaveLength(1);
    expect(moved.model.points[0]).toMatchObject({ id, x: -300, y: 40 });
    const same = engine([{ op: 'spawn.set', at: [-300, 40] }], { model: moved.model });
    expect(same.diff.counts.changed).toBe(0);
  });

  it('spawn.set refuses a broken map (two spawn points / a misnamed one) with a hint', () => {
    const m = emptyModel();
    m.addPoint({ x: 0, y: 0 }, 'Spawn', 'Spawn');
    m.addPoint({ x: 5, y: 5 }, 'Spawn', 'Spawn');
    expect(failure([{ op: 'spawn.set', at: [1, 1] }], { model: m }).code).toBe('OPS-011');
    const m2 = emptyModel();
    m2.addPoint({ x: 0, y: 0 }, 'Start', 'Spawn');
    const err = failure([{ op: 'spawn.set', at: [1, 1] }], { model: m2 });
    expect(err.code).toBe('OPS-011');
    expect(err.hint).toMatch(/shape\.set/);
  });

  it('home.set builds "<npc> Home" verbatim, kind Home, and moves an existing one', () => {
    const out = engine([{ op: 'home.set', npc: 'Elder  Maren', at: [10, 20] }]);
    expect(out.model.points[0]).toMatchObject({ name: 'Elder  Maren Home', kind: 'Home', x: 10, y: 20 }); // inner double space kept
    const moved = engine([{ op: 'home.set', npc: 'Elder  Maren', at: [30, 40] }], { model: out.model });
    expect(moved.model.points).toHaveLength(1);
    expect(moved.model.points[0]).toMatchObject({ id: out.model.points[0].id, x: 30, y: 40 });
  });

  it('home.set refuses surrounding whitespace (OPS-012) and a clashing point of another kind (OPS-010)', () => {
    expect(failure([{ op: 'home.set', npc: ' Maren', at: [0, 0] }]).code).toBe('OPS-012');
    expect(failure([{ op: 'home.set', npc: 'Maren ', at: [0, 0] }]).code).toBe('OPS-012');
    const m = emptyModel();
    m.addPoint({ x: 0, y: 0 }, 'Maren Home', 'Landmark');
    expect(failure([{ op: 'home.set', npc: 'Maren', at: [1, 1] }], { model: m }).code).toBe('OPS-010');
    expect(staticCheck([{ op: 'home.set', at: [0, 0] }]).errors[0]).toEqual({ path: 'ops[0].npc', message: 'required' });
  });
});

describe('colorZone.add', () => {
  it('paints the whole territory with {type:"territory"} and keeps painter order = creation order', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45' },
      { op: 'colorZone.add', as: 'patch', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 200 }, color: '#88aa55', name: 'Meadow', extra: { shade: 'grass' } },
    ]);
    expect(out.ok).toBe(true);
    const [wash, patch] = out.model.colorZones;
    expect(polygonBounds(wash.points)).toEqual({ minX: -2000, minY: -2000, maxX: 2000, maxY: 2000 });
    expect(patch).toMatchObject({ name: 'Meadow', color: '#88aa55', shade: 'grass' });
    expect(wash.road).toBeUndefined();
  });

  it('splits holes into pieces; colour is required', () => {
    const out = engine([{ op: 'colorZone.add', as: 'ring', shape: { type: 'strip', path: [[-300, -300], [300, -300], [300, 300], [-300, 300]], width: 60, closed: true, join: 'miter' }, color: '#554433' }]);
    expect(out.ok).toBe(true);
    expect(out.model.colorZones.length).toBeGreaterThanOrEqual(2);
    expect(staticCheck([{ op: 'colorZone.add', as: 'x', shape: { type: 'territory' } }]).errors[0]).toEqual({ path: 'ops[0].color', message: 'required' });
  });
});

describe('road.add', () => {
  const road = (extra = {}) => ({ op: 'road.add', as: 'r', path: [[0, 0], [400, 120], [900, 40]], width: 20, color: '#b59b6a', ...extra });

  it('creates a road colour zone: road.path/width stored, thin integer strip, default name "Road"', () => {
    const out = engine([road()]);
    expect(out.ok).toBe(true);
    const r = out.model.colorZones[0];
    expect(r.name).toBe('Road');
    expect(r.road).toEqual({ path: [{ x: 0, y: 0 }, { x: 400, y: 120 }, { x: 900, y: 40 }], width: 20 });
    expect(r.points.length).toBeLessThan(80); // the core default strip of this road has ~160 vertices
    expect(allInts(r.points)).toBe(true);
    expect(isSimplePolygon(r.points)).toBe(true);
    expect(area(r.points)).toBeGreaterThan(900 * 20 * 0.95);
    expect(out.model.kindOf(r.id)).toBe('road');
  });

  it('thin 0 keeps a dense outline; smooth adds control samples to road.path; name and extras are kept', () => {
    const dense = engine([road({ thin: 0 })]).model.colorZones[0];
    const thin = engine([road()]).model.colorZones[0];
    expect(dense.points.length).toBeGreaterThan(thin.points.length);
    const smooth = engine([road({ smooth: true, name: 'Old road', extra: { shade: 'dirt' } })]).model.colorZones[0];
    expect(smooth.road.path.length).toBeGreaterThan(10);
    expect(smooth.road.path[0]).toEqual({ x: 0, y: 0 });
    expect(smooth.road.path.at(-1)).toEqual({ x: 900, y: 40 });
    expect(smooth).toMatchObject({ name: 'Old road', shade: 'dirt' });
    expect(allInts(smooth.road.path)).toBe(true);
  });

  it('static and run-time errors', () => {
    expect(staticCheck([road({ path: [[0, 0]] })]).errors[0].message).toMatch(/at least 2/);
    expect(staticCheck([{ op: 'road.add', as: 'r', path: [[0, 0], [5, 5]], width: 10 }]).errors[0]).toEqual({ path: 'ops[0].color', message: 'required' });
    expect(staticCheck([road({ smooth: { step: 1 } })]).errors[0].path).toBe('ops[0].smooth.step');
    const err = failure([road({ path: [[0.2, 0.3], [0.4, 0.1]] })]);
    expect(err.code).toBe('OPS-001');
    expect(err.message).toMatch(/at least 2 distinct points/);
  });
});

describe('grid.add', () => {
  it('creates a grid with wall cells, snapped size (info OPS-113) and whole-degree rotation', () => {
    const out = engine([{ op: 'grid.add', as: 'hut', cx: 400, cy: 400, w: 110, h: 75, cellSize: 25, rot: 90, walls: [[0, 0], [2, 3]], name: 'Hut', color: '#7a5230' }]);
    expect(out.ok).toBe(true);
    const g = out.model.grids[0];
    expect(g).toMatchObject({ name: 'Hut', centerX: 400, centerY: 400, width: 100, height: 75, cellSize: 25, rotationDeg: 90, color: '#7a5230' });
    expect(g.walls).toHaveLength(12);
    expect(g.walls.filter(Boolean)).toHaveLength(2);
    expect(g.walls[0]).toBe(true);
    expect(g.walls[2 * 4 + 3]).toBe(true);
    expect(codesOf(out)).toContain('OPS-113');
  });

  it('a wall cell outside the grid is an error (OPS-001) naming the grid size', () => {
    const err = failure([{ op: 'grid.add', as: 'hut', cx: 0, cy: 0, w: 100, h: 75, walls: [[5, 0]] }]);
    expect(err.code).toBe('OPS-001');
    expect(err.message).toMatch(/outside the 3 x 4 grid/);
    expect(staticCheck([{ op: 'grid.add', as: 'g', cx: 0, cy: 0, w: 100, h: 75, walls: [[1]] }]).errors[0].path).toBe('ops[0].walls[0]');
  });
});

describe('select / note', () => {
  it('select names a set (no change); an empty match warns; "as" is mandatory', () => {
    const out = engine([
      { op: 'zone.add', as: 'a', name: 'A', shape: { type: 'regular', cx: 0, cy: 0, r: 50, sides: 5 } },
      { op: 'select', as: 'zs', selector: { kind: 'zone' } },
      { op: 'select', as: 'none', selector: { kind: 'point' } },
    ]);
    expect(out.ok).toBe(true);
    expect(out.aliases.zs.count).toBe(1);
    expect(codesOf(out)).toContain('OPS-107');
    expect(out.ops[1].summary).toBe('selected 1 shape(s)');
    expect(out.diff.counts.created).toBe(1);
    expect(staticCheck([{ op: 'select', selector: { kind: 'zone' } }]).errors[0]).toMatchObject({ path: 'ops[0].as' });
  });

  it('note changes nothing and is returned', () => {
    const out = engine([{ op: 'note', text: 'remember the bridge' }]);
    expect(out.ok).toBe(true);
    expect(out.notes).toEqual([{ index: 0, text: 'remember the bridge' }]);
    expect(out.diff.counts.created + out.diff.counts.changed + out.diff.counts.deleted).toBe(0);
  });
});

describe('batch-level static checks', () => {
  it('duplicate "as" in one batch is OPS-003 naming both ops', () => {
    const res = staticCheck([
      { op: 'rect.add', as: 'x', cx: 0, cy: 0, w: 5, h: 5 },
      { op: 'rect.add', as: 'x', cx: 9, cy: 0, w: 5, h: 5 },
    ]);
    expect(res.ok).toBe(false);
    expect(res.diagnostics[0]).toMatchObject({ code: 'OPS-003', where: { kind: 'op', index: 1, name: 'rect.add' } });
    expect(res.diagnostics[0].message).toMatch(/already used by ops\[0\]/);
  });

  it('unknown op names are listed; invalid "as"; invalid header', () => {
    expect(staticCheck([{ op: 'bogus.add' }]).errors[0].message).toMatch(/unknown op "bogus.add" \(known: rect\.add/);
    expect(staticCheck([{ op: 'rect.add', as: 'has space', cx: 0, cy: 0, w: 5, h: 5 }]).errors[0].path).toBe('ops[0].as');
    expect(staticCheck([{ op: 'note', text: 'x' }], { territory: 'maybe' }).errors[0]).toMatchObject({ path: 'territory' });
    expect(staticCheck([{ op: 'note', text: 'x' }], { seed: 1.5 }).errors[0]).toMatchObject({ path: 'seed' });
  });
});

describe('extra fields never override explicit parameters', () => {
  it('name, kind and colour given as parameters win over the same keys in extra (and extra keeps its other keys)', () => {
    const out = engine([
      { op: 'point.add', as: 'p', name: 'Real Name', kind: 'Marker', at: [0, 0], extra: { name: 'Hacked', kind: 'Hacked', shade: 'm' } },
      { op: 'zone.add', as: 'z', name: 'Zone Name', kind: 'Camp', color: '#112233', shape: { type: 'regular', cx: 500, cy: 0, r: 80, sides: 5 }, extra: { name: 'Hacked', kind: 'Hacked', color: '#ffffff', shade: 'm' } },
      { op: 'colorZone.add', as: 'c', color: '#445566', shape: { type: 'rect', cx: -500, cy: 0, w: 100, h: 100 }, extra: { color: '#ffffff', shade: 'm' } },
      { op: 'road.add', as: 'r', path: [[0, 500], [300, 500]], width: 20, color: '#778899', extra: { color: '#ffffff', shade: 'm' } },
      { op: 'grid.add', as: 'g', cx: 0, cy: -500, w: 50, h: 50, color: '#aabbcc', extra: { color: '#ffffff', shade: 'm' } },
    ]);
    expect(out.ok).toBe(true);
    expect(out.model.points[0]).toMatchObject({ name: 'Real Name', kind: 'Marker', shade: 'm' });
    expect(out.model.zones[0]).toMatchObject({ name: 'Zone Name', kind: 'Camp', color: '#112233', shade: 'm' });
    expect(out.model.colorZones.map((z) => z.color)).toEqual(['#445566', '#778899']);
    expect(out.model.colorZones.every((z) => z.shade === 'm')).toBe(true);
    expect(out.model.grids[0]).toMatchObject({ color: '#aabbcc', shade: 'm' });
  });
});

describe('numeric ranges and empty references', () => {
  it('coordinates and lengths beyond the sane range are rejected before anything runs', () => {
    expect(staticCheck([{ op: 'rect.add', cx: 1e9, cy: 0, w: 5, h: 5 }]).errors[0]).toEqual({ path: 'ops[0].cx', message: 'expected <= 200000, got 1000000000' });
    expect(staticCheck([{ op: 'rect.add', cx: 0, cy: 0, w: 1e7, h: 5 }]).errors[0].path).toBe('ops[0].w');
    expect(staticCheck([{ op: 'polygon.add', as: 'p', shape: { type: 'regular', cx: 0, cy: 0, r: 1e9, sides: 5 } }]).errors[0].path).toBe('ops[0].shape.r');
    expect(staticCheck([{ op: 'spawn.set', at: [0, 5e6] }]).errors[0].message).toMatch(/coordinate out of range/);
    expect(staticCheck([{ op: 'road.add', as: 'r', path: [[0, 0], [1e7, 0]], width: 10, color: '#111111' }]).errors[0].path).toBe('ops[0].path[1]');
  });

  it('a reference to an alias that names no shape is OPS-005, not a silent empty result', () => {
    const err = failure([{ op: 'select', as: 'none', selector: { kind: 'zone' } }, { op: 'polygon.add', as: 'p', shape: '@none' }]);
    expect(err.code).toBe('OPS-005');
    expect(err.message).toMatch(/^ops\[1\] polygon\.add: shape: the reference matches no shape/);
  });
});
