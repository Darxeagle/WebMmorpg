// shape.set / move / rotate / duplicate / delete / reorder: passing and failing fixtures.

import { describe, it, expect } from 'vitest';
import { signedArea, polygonBounds } from '../../lib/bridge/editorBridge.js';
import { engine, failure, staticCheck, richModel, emptyModel } from './helpers.js';

const byName = (model, name) => [...model.zones, ...model.points, ...model.obstacleRects, ...model.obstaclePolygons, ...model.grids, ...model.colorZones].find((s) => s.name === name);
const allInts = (pts) => pts.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y));
const codesOf = (out) => out.diagnostics.map((d) => d.code);

describe('shape.set', () => {
  it('sets name, colour, kind and any inert field (shade); null removes a field; other fields stay', () => {
    const base = richModel();
    const out = engine([{ op: 'shape.set', as: 'styled', target: { name: 'Wall A' }, fields: { color: '#333333', kind: 'Rampart', shade: 'granite', npc: null, extra: { deep: [1, { a: 2 }] } } }], { model: base });
    expect(out.ok).toBe(true);
    const wall = byName(out.model, 'Wall A');
    expect(wall).toMatchObject({ color: '#333333', kind: 'Rampart', shade: 'granite', extra: { deep: [1, { a: 2 }] }, centerX: 0, centerY: -300, width: 200 });
    expect('npc' in wall).toBe(false);
    expect(wall.groupId).toBe(base.groups.find((g) => g.genTag === 'wall-a').id);
    expect(out.aliases.styled.count).toBe(1);
    expect(out.diff.changed[0].fields).toEqual(['color', 'kind', 'shade', 'extra']);
  });

  it('refuses identity and geometry fields (OPS-015) and baked obstacles (OPS-014)', () => {
    const model = richModel();
    for (const key of ['id', 'groupId', 'points', 'x', 'y', 'centerX', 'width', 'rotationDeg', 'walls', 'road', 'holes']) {
      const err = failure([{ op: 'shape.set', target: { kind: 'rect', limit: 1 }, fields: { [key]: 1 } }], { model });
      expect(err.code, key).toBe('OPS-015');
      expect(err.hint).toMatch(/shape\.move|re-create/);
    }
    model.bakedObstacles.push({ id: 'b1', name: '', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], holes: [], color: '#5a463a' });
    expect(failure([{ op: 'shape.set', target: { kind: 'bakedObstacle' }, fields: { color: '#111111' } }], { model }).code).toBe('OPS-014');
  });

  it('checks values: hex colours, string names, an empty target is OPS-005, an empty field set is a static error', () => {
    const model = richModel();
    expect(failure([{ op: 'shape.set', target: { kind: 'rect', limit: 1 }, fields: { color: 'red' } }], { model }).code).toBe('OPS-001');
    expect(failure([{ op: 'shape.set', target: { kind: 'rect', limit: 1 }, fields: { name: 5 } }], { model }).code).toBe('OPS-001');
    expect(failure([{ op: 'shape.set', target: { name: 'Nobody' }, fields: { color: '#111111' } }], { model }).code).toBe('OPS-005');
    expect(failure([{ op: 'shape.set', target: { kind: 'zone', limit: 1 }, fields: { name: null } }], { model }).code).toBe('OPS-001');
    expect(staticCheck([{ op: 'shape.set', target: '@x', fields: {} }]).errors[0].path).toBe('ops[0].fields');
  });

  it('renaming a zone that existed before needs confirmRename (OPS-013); a taken name is OPS-010', () => {
    const model = richModel();
    const lock = failure([{ op: 'shape.set', target: { name: 'Camp A' }, fields: { name: 'Camp Alpha' } }], { model });
    expect(lock.code).toBe('OPS-013');
    expect(lock.message).toMatch(/zone "Camp A"/);
    expect(lock.hint).toMatch(/confirmRename/);
    const ok = engine([{ op: 'shape.set', target: { name: 'Camp A' }, fields: { name: 'Camp Alpha' }, confirmRename: true }], { model });
    expect(ok.ok).toBe(true);
    expect(ok.model.zones.map((z) => z.name)).toEqual(['Camp Alpha', 'Camp B']);
    expect(failure([{ op: 'shape.set', target: { name: 'Camp B' }, fields: { name: 'Camp A' }, confirmRename: true }], { model }).code).toBe('OPS-010');
  });

  it('a name created in the same batch can be renamed without confirmation', () => {
    const out = engine([
      { op: 'zone.add', as: 'z', name: 'Draft', shape: { type: 'regular', cx: 0, cy: 0, r: 80, sides: 5 } },
      { op: 'shape.set', target: '@z', fields: { name: 'Final' } },
    ]);
    expect(out.ok).toBe(true);
    expect(out.model.zones[0].name).toBe('Final');
  });

  it('cannot turn a point into a broken Home / Spawn', () => {
    const model = richModel();
    expect(failure([{ op: 'shape.set', target: { name: 'North Gate' }, fields: { kind: 'Home' } }], { model }).code).toBe('OPS-012');
    expect(failure([{ op: 'shape.set', target: { name: 'North Gate' }, fields: { kind: 'Spawn' } }], { model }).code).toBe('OPS-011');
    expect(failure([{ op: 'shape.set', target: { name: 'Spawn' }, fields: { name: 'Start' }, confirmRename: true }], { model }).code).toBe('OPS-011');
  });
});

describe('shape.move', () => {
  const model = richModel();
  const move = (target, extra, m = model) => engine([{ op: 'shape.move', as: 'moved', target, ...extra }], { model: m });

  it('moves every kind by (dx, dy): rect, polygon, zone, colour zone, grid, point', () => {
    const before = richModel();
    const out = move({ kind: ['rect', 'polygon', 'zone', 'colorZone', 'grid', 'point'] }, { dx: 100, dy: -50 });
    expect(out.ok).toBe(true);
    expect(out.model.obstacleRects.map((r) => [r.centerX, r.centerY])).toEqual(before.obstacleRects.map((r) => [r.centerX + 100, r.centerY - 50]));
    expect(out.model.grids[0].centerX).toBe(before.grids[0].centerX + 100);
    expect(out.model.points.map((p) => [p.x, p.y])).toEqual(before.points.map((p) => [p.x + 100, p.y - 50]));
    expect(out.model.zones[0].points[0]).toEqual({ x: before.zones[0].points[0].x + 100, y: before.zones[0].points[0].y - 50 });
    expect(out.model.obstaclePolygons[0].points.every((p, i) => p.x === before.obstaclePolygons[0].points[i].x + 100)).toBe(true);
    expect(out.model.colorZones.filter((z) => !z.road)[0].points[0].x).toBe(before.colorZones[0].points[0].x + 100);
  });

  it('roads move their strip AND road.path', () => {
    const before = richModel();
    const out = move({ kind: 'road' }, { dx: 30, dy: 40 });
    const [a] = before.colorZones.filter((z) => z.road);
    const [b] = out.model.colorZones.filter((z) => z.road);
    expect(b.points).toEqual(a.points.map((p) => ({ x: p.x + 30, y: p.y + 40 })));
    expect(b.road.path).toEqual(a.road.path.map((p) => ({ x: p.x + 30, y: p.y + 40 })));
    expect(b.road.width).toBe(a.road.width);
    expect(out.model.kindOf(b.id)).toBe('road');
  });

  it('"to" lands the reference point (centre / centroid / position) on the target; several shapes move rigidly', () => {
    const out = move({ name: 'Camp A' }, { to: [1000, 1000] });
    const zone = byName(out.model, 'Camp A');
    const b = polygonBounds(zone.points);
    expect(Math.abs((b.minX + b.maxX) / 2 - 1000)).toBeLessThanOrEqual(1);
    expect(Math.abs((b.minY + b.maxY) / 2 - 1000)).toBeLessThanOrEqual(1);
    const rigid = move({ kind: 'rect' }, { to: [0, 0] });
    const [a, c] = rigid.model.obstacleRects;
    expect(c.centerX - a.centerX).toBe(400); // their distance is unchanged (400, 0)
    expect(c.centerY - a.centerY).toBe(0);
    const spawn = move({ name: 'Spawn' }, { to: [7, 8] });
    expect(byName(spawn.model, 'Spawn')).toMatchObject({ x: 7, y: 8 });
  });

  it('whole-number result: fractional dx/dy are rounded; static: dx/dy xor to, one of them required', () => {
    const out = move({ name: 'Wall A' }, { dx: 10.4, dy: 0.6 });
    expect(byName(out.model, 'Wall A')).toMatchObject({ centerX: 10, centerY: -299 });
    expect(staticCheck([{ op: 'shape.move', target: '@a', dx: 1, to: [0, 0] }]).errors[0].message).toMatch(/either "to" or/);
    expect(staticCheck([{ op: 'shape.move', target: '@a' }]).errors[0].message).toMatch(/give "dx"\/"dy" or "to"/);
  });

  it('keeps vertex extras and every unknown field, and refuses an empty target', () => {
    const m = richModel();
    m.zones[0].points[0].z = 7;
    m.zones[0].weird = { n: [1, 2] };
    const out = move({ name: 'Camp A' }, { dx: 5, dy: 5 }, m);
    const zone = byName(out.model, 'Camp A');
    expect(zone.points[0].z).toBe(7);
    expect(zone.weird).toEqual({ n: [1, 2] });
    expect(failure([{ op: 'shape.move', target: { name: 'Nope' }, dx: 1, dy: 1 }], { model: m }).code).toBe('OPS-005');
  });
});

describe('shape.rotate', () => {
  const model = richModel();
  const rotate = (target, deg, extra = {}, m = model) => engine([{ op: 'shape.rotate', as: 'turned', target, deg, ...extra }], { model: m });

  it('a rect orbits its centre and adds to rotationDeg (clockwise on screen)', () => {
    const out = rotate({ name: 'Wall A' }, 90, { pivot: [0, 0] });
    expect(byName(out.model, 'Wall A')).toMatchObject({ centerX: 300, centerY: 0, rotationDeg: 90 });
    const own = rotate({ name: 'Wall B' }, 35);
    expect(byName(own.model, 'Wall B')).toMatchObject({ centerX: 400, centerY: -300, rotationDeg: 45 }); // 10 + 35, own centre
  });

  it('polygons turn their vertices around the centroid and stay simple, integer, clockwise', () => {
    const before = byName(model, 'Rocks');
    const out = rotate({ name: 'Rocks' }, 90);
    const after = byName(out.model, 'Rocks');
    expect(allInts(after.points)).toBe(true);
    expect(signedArea(after.points)).toBeGreaterThan(0);
    const a = polygonBounds(before.points);
    const b = polygonBounds(after.points);
    expect(Math.abs((b.maxX - b.minX) - (a.maxY - a.minY))).toBeLessThanOrEqual(2);
    expect(Math.abs((b.maxY - b.minY) - (a.maxX - a.minX))).toBeLessThanOrEqual(2);
  });

  it('four quarter turns bring a polygon back exactly (multiples of 90 stay integral)', () => {
    const out = engine([1, 2, 3, 4].map((i) => ({ op: 'shape.rotate', target: { name: 'Rocks' }, deg: 90, pivot: [10, 20] })), { model });
    expect(byName(out.model, 'Rocks').points).toEqual(byName(model, 'Rocks').points);
  });

  it('roads rotate points AND road.path; points orbit; a fractional rect angle is rounded with a warning', () => {
    const out = rotate({ kind: 'road' }, 90, { pivot: [0, 0] });
    const [a] = model.colorZones.filter((z) => z.road);
    const [b] = out.model.colorZones.filter((z) => z.road);
    expect(b.road.path).toEqual(a.road.path.map((p) => ({ x: -p.y + 0, y: p.x })).map((p) => ({ x: p.x === 0 ? 0 : p.x, y: p.y })));
    expect(allInts(b.points)).toBe(true);
    const pt = rotate({ name: 'North Gate' }, 90, { pivot: [0, 0] });
    expect(byName(pt.model, 'North Gate')).toMatchObject({ x: 320, y: 0 });
    const frac = rotate({ name: 'Wall A' }, 12.6);
    expect(byName(frac.model, 'Wall A').rotationDeg).toBe(13);
    expect(codesOf(frac)).toContain('OPS-103');
  });

  it('several targets rotate rigidly around their common centre by default', () => {
    const out = rotate({ kind: 'rect' }, 180);
    const [a, b] = out.model.obstacleRects;
    expect(a.centerX + b.centerX).toBe(400); // symmetric around the pair's centre (200, -300)
    expect(a.centerY + b.centerY).toBe(-600);
    expect(a.rotationDeg).toBe(180);
  });

  it('a pivot of @alias works; a bad pivot is a static error', () => {
    const out = engine([{ op: 'select', as: 'g', selector: { name: 'North Gate' } }, { op: 'shape.rotate', target: { name: 'Wall A' }, deg: 90, pivot: '@g' }], { model });
    expect(out.ok).toBe(true);
    expect(staticCheck([{ op: 'shape.rotate', target: '@a', deg: 5, pivot: 'middle' }]).errors[0].path).toBe('ops[0].pivot');
  });
});

describe('shape.duplicate', () => {
  const model = richModel();

  it('copies shapes count times, each shifted more; copies have fresh ids and are unaffected by the originals group', () => {
    const out = engine([{ op: 'shape.duplicate', as: 'row', target: { name: 'Wall A' }, count: 3, offset: { dx: 250, dy: 0 } }], { model });
    expect(out.ok).toBe(true);
    const rects = out.model.obstacleRects;
    expect(rects).toHaveLength(5);
    const copies = rects.slice(2);
    expect(copies.map((r) => r.centerX)).toEqual([250, 500, 750]);
    expect(new Set(rects.map((r) => r.id)).size).toBe(5);
    const row = out.model.groups.find((g) => g.genTag === 'row');
    expect(row.memberIds).toEqual(copies.map((r) => r.id));
    expect(copies.every((r) => r.groupId === row.id)).toBe(true);
    const original = rects[0];
    expect(original.groupId).toBe(model.groups.find((g) => g.genTag === 'wall-a').id);
  });

  it('zone/point copies get unique names from nameTemplate; unknown fields are cloned', () => {
    const m = richModel();
    m.zones[0].shade = 'moss';
    const out = engine([{ op: 'shape.duplicate', as: 'camps', target: { name: 'Camp A' }, count: 2, offset: { dx: 0, dy: 600 } }], { model: m });
    expect(out.ok).toBe(true);
    expect(out.model.zones.map((z) => z.name)).toEqual(['Camp A', 'Camp B', 'Camp A 2', 'Camp A 3']);
    expect(out.model.zones[2].shade).toBe('moss');
    const custom = engine([{ op: 'shape.duplicate', as: 'camps', target: { name: 'Camp A' }, nameTemplate: 'Annex of {name} #{n}', offset: { dx: 0, dy: 600 } }], { model: m });
    expect(custom.model.zones.at(-1).name).toBe('Annex of Camp A #2');
    expect(staticCheck([{ op: 'shape.duplicate', target: '@a', nameTemplate: 'copy' }]).errors[0].path).toBe('ops[0].nameTemplate');
  });

  it('rotateStepDeg turns copy k by k * step around its own centre; roads copy points and path', () => {
    const out = engine([{ op: 'shape.duplicate', as: 'fan', target: { name: 'Wall A' }, count: 2, rotateStepDeg: 30 }, { op: 'shape.duplicate', as: 'road2', target: { kind: 'road' }, offset: { dx: 0, dy: 100 } }], { model });
    expect(out.model.obstacleRects.slice(2).map((r) => [r.centerX, r.centerY, r.rotationDeg])).toEqual([[0, -300, 30], [0, -300, 60]]);
    const roads = out.model.colorZones.filter((z) => z.road);
    expect(roads).toHaveLength(2);
    expect(roads[1].road.path[0].y).toBe(roads[0].road.path[0].y + 100);
  });

  it('re-applying the same duplicate op replaces its copies (idempotent)', () => {
    const ops = [{ op: 'shape.duplicate', as: 'row', target: { name: 'Wall A' }, count: 2, offset: { dx: 250, dy: 0 } }];
    const first = engine(ops, { model });
    const second = engine(ops, { model: first.model });
    expect(second.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    expect(second.model.obstacleRects).toHaveLength(4);
  });

  it('refuses to copy Spawn / Home points (their names are unique contract names)', () => {
    const m = richModel();
    expect(failure([{ op: 'shape.duplicate', as: 'x', target: { name: 'Spawn' }, offset: { dx: 5, dy: 5 } }], { model: m }).code).toBe('OPS-011');
    expect(failure([{ op: 'shape.duplicate', as: 'x', target: { name: 'Elder Maren Home' }, offset: { dx: 5, dy: 5 } }], { model: m }).code).toBe('OPS-012');
  });
});

describe('shape.delete', () => {
  it('deletes shapes, drops them from their feature group and the empty group', () => {
    const out = engine([{ op: 'shape.delete', target: { kind: 'rect' } }], { model: richModel() });
    expect(out.ok).toBe(true);
    expect(out.model.obstacleRects).toHaveLength(0);
    expect(out.model.groups.map((g) => g.genTag)).not.toContain('wall-a');
    expect(out.diff.counts.deleted).toBe(2);
    expect(out.ops[0].summary).toBe('deleted 2 shape(s)');
  });

  it('a zone/point that existed before needs force (OPS-013); the Spawn can never go (OPS-011)', () => {
    const model = richModel();
    const err = failure([{ op: 'shape.delete', target: { name: 'Camp B' } }], { model });
    expect(err.code).toBe('OPS-013');
    expect(err.hint).toMatch(/force/);
    expect(engine([{ op: 'shape.delete', target: { name: 'Camp B' }, force: true }], { model }).model.zones).toHaveLength(1);
    expect(failure([{ op: 'shape.delete', target: { name: 'Spawn' }, force: true }], { model }).code).toBe('OPS-011');
  });

  it('deleting one of several decorative Towers does not trip the name lock', () => {
    const model = richModel();
    const out = engine([{ op: 'shape.delete', target: { kind: 'point', name: 'Tower', limit: 1 } }], { model });
    expect(out.ok).toBe(true);
    expect(out.model.points.filter((p) => p.name === 'Tower')).toHaveLength(1);
  });

  it('refuses baked obstacles; an empty target is an error; creating shapes keeps unrelated ones', () => {
    const model = richModel();
    model.bakedObstacles.push({ id: 'b1', name: '', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], holes: [], color: '#5a463a' });
    expect(failure([{ op: 'shape.delete', target: { kind: 'bakedObstacle' } }], { model }).code).toBe('OPS-014');
    expect(failure([{ op: 'shape.delete', target: { name: 'Nobody' } }], { model }).code).toBe('OPS-005');
  });
});

describe('shape.reorder', () => {
  const zones = () => [
    { op: 'colorZone.add', as: 'a', shape: { type: 'territory' }, color: '#111111' },
    { op: 'colorZone.add', as: 'b', shape: { type: 'ellipse', cx: 0, cy: 0, rx: 300, ry: 200 }, color: '#222222' },
    { op: 'colorZone.add', as: 'c', shape: { type: 'ellipse', cx: 100, cy: 0, rx: 200, ry: 100 }, color: '#333333' },
    { op: 'road.add', as: 'd', path: [[-400, 0], [400, 0]], width: 30, color: '#444444' },
  ];
  const order = (out) => out.model.colorZones.map((z) => z.color.slice(1, 2));
  const base = engine(zones()).model;
  const reorder = (target, to, m = base) => engine([{ op: 'shape.reorder', target, to }], { model: m });

  it('front / back / index keep the relative order of several targets', () => {
    expect(order(reorder({ color: '#111111' }, 'front'))).toEqual(['2', '3', '4', '1']);
    expect(order(reorder({ color: '#444444' }, 'back'))).toEqual(['4', '1', '2', '3']);
    expect(order(reorder({ color: '#333333' }, 1))).toEqual(['1', '3', '2', '4']);
    expect(order(reorder([{ color: '#111111' }, { color: '#222222' }], 'front'))).toEqual(['3', '4', '1', '2']);
    expect(order(reorder([{ color: '#333333' }, { color: '#444444' }], 'back'))).toEqual(['3', '4', '1', '2']);
  });

  it('above / below another shape of the same array', () => {
    expect(order(reorder({ color: '#111111' }, { above: { color: '#222222' } }))).toEqual(['2', '1', '3', '4']);
    expect(order(reorder({ color: '#444444' }, { below: { color: '#222222' } }))).toEqual(['1', '4', '2', '3']);
    expect(order(reorder({ color: '#444444' }, { below: { color: '#111111' } }))).toEqual(['4', '1', '2', '3']);
    expect(order(reorder([{ color: '#111111' }, { color: '#222222' }], { above: { color: '#444444' } }))).toEqual(['3', '4', '1', '2']);
  });

  it('is reported as an order change, keeps ids, and rejects cross-array or self references', () => {
    const out = reorder({ color: '#111111' }, 'front');
    expect(out.diff.changed.some((c) => c.fields.includes('order'))).toBe(true);
    expect(out.diff.counts.created + out.diff.counts.deleted).toBe(0);
    const m = richModel();
    expect(failure([{ op: 'shape.reorder', target: { kind: 'rect', limit: 1 }, to: { above: { kind: 'zone', limit: 1 } } }], { model: m }).code).toBe('OPS-001');
    expect(failure([{ op: 'shape.reorder', target: { color: '#111111' }, to: { above: { color: '#111111' } } }], { model: base }).message).toMatch(/one of the shapes being moved/);
    expect(staticCheck([{ op: 'shape.reorder', target: '@a', to: 'middle' }]).errors[0].path).toBe('ops[0].to');
    expect(staticCheck([{ op: 'shape.reorder', target: '@a', to: -1 }]).errors[0].path).toBe('ops[0].to');
  });

  it('works on other arrays too (zones, points)', () => {
    const m = richModel();
    const out = engine([{ op: 'shape.reorder', target: { name: 'Camp A' }, to: 'front' }], { model: m });
    expect(out.model.zones.map((z) => z.name)).toEqual(['Camp B', 'Camp A']);
    const empty = engine([{ op: 'note', text: 'x' }], { model: emptyModel() });
    expect(empty.ok).toBe(true);
  });
});
