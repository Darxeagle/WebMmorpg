// shape.duplicate naming (bug B3), the creation-time `order` param (friction P-F5) and the shape.array op.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, richModel, text } from './helpers.js';

const stone = { op: 'rect.add', as: 'stone', name: 'Stone', cx: 0, cy: 0, w: 30, h: 50, rot: 0, color: '#8a8a80', extra: { shade: 'granite' } };
const pos = (r) => [r.centerX, r.centerY];
const mod360 = (d) => ((d % 360) + 360) % 360;
const members = (out, tag) => {
  const g = out.model.groups.find((x) => x.genTag === tag);
  return g.memberIds.map((id) => out.model.findById(id));
};

describe('shape.duplicate honours nameTemplate for every named shape (bug B3)', () => {
  it('obstacle rects: Crate -> Crate 2, Crate 3 (the pilot repro)', () => {
    const out = engine([
      { op: 'rect.add', as: 'crate', name: 'Crate', cx: 0, cy: 0, w: 20, h: 20 },
      { op: 'shape.duplicate', as: 'crates', target: '@crate', count: 2, offset: { dx: 60, dy: 0 }, nameTemplate: '{name} {n}' },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.obstacleRects.map((r) => r.name)).toEqual(['Crate', 'Crate 2', 'Crate 3']);
  });

  it('the default template is "{name} {n}"; polygons, grids and colour zones are named too; unnamed shapes stay unnamed', () => {
    const out = engine([
      { op: 'polygon.add', as: 'cliff', name: 'Cliff', shape: { type: 'rect', cx: 0, cy: 0, w: 80, h: 40 } },
      { op: 'colorZone.add', as: 'patch', name: 'Moss', shape: { type: 'ellipse', cx: 0, cy: 800, rx: 50, ry: 40 }, color: '#445533' },
      { op: 'rect.add', as: 'plain', cx: 0, cy: -500, w: 10, h: 10 },
      { op: 'shape.duplicate', as: 'copies', target: ['@cliff', '@patch', '@plain'], offset: { dx: 200, dy: 0 } },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    expect(out.model.obstaclePolygons.map((p) => p.name)).toEqual(['Cliff', 'Cliff 2']);
    expect(out.model.colorZones.map((z) => z.name)).toEqual(['Moss', 'Moss 2']);
    expect(out.model.obstacleRects.map((r) => r.name ?? '')).toEqual(['', '']);
  });

  it('a custom template, and a name already taken by another shape of the kind is skipped (Crate 2 exists -> Crate 3)', () => {
    const out = engine([
      { op: 'rect.add', as: 'a', name: 'Crate', cx: 0, cy: 0, w: 20, h: 20 },
      { op: 'rect.add', as: 'b', name: 'Crate 2', cx: 500, cy: 0, w: 20, h: 20 },
      { op: 'shape.duplicate', as: 'copy', target: '@a', count: 1, offset: { dx: 0, dy: 90 }, nameTemplate: '{name} {n}' },
      { op: 'shape.duplicate', as: 'copy2', target: '@a', count: 1, offset: { dx: 0, dy: 180 }, nameTemplate: '{name}-x{n}' },
    ]);
    expect(out.model.obstacleRects.map((r) => r.name)).toEqual(['Crate', 'Crate 2', 'Crate 3', 'Crate-x2']);
  });

  it('zones and points are named as before and stay unique; the re-run of the batch gives the same names', () => {
    const ops = [
      { op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'regular', cx: 0, cy: 0, r: 60, sides: 6 } },
      { op: 'shape.duplicate', as: 'camps', target: '@camp', count: 2, offset: { dx: 300, dy: 0 } },
    ];
    const first = engine(ops);
    expect(first.model.zones.map((z) => z.name)).toEqual(['Camp', 'Camp 2', 'Camp 3']);
    const again = engine(ops, { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
  });
});

describe('order: painter order at creation, on every creating op', () => {
  const wash = { op: 'colorZone.add', as: 'wash', shape: { type: 'territory' }, color: '#6f8a45', name: 'Wash' };
  const patch = (as, color, extra = {}) => ({ op: 'colorZone.add', as, shape: { type: 'ellipse', cx: 0, cy: 0, rx: 100, ry: 100 }, color, name: as, ...extra });
  const order = (out) => out.model.colorZones.map((z) => z.name);

  it('"back" and "front" place the new shapes at the ends of their array', () => {
    const out = engine([wash, patch('a', '#111111'), patch('b', '#222222', { order: 'back' }), patch('c', '#333333', { order: 'front' })]);
    expect(order(out)).toEqual(['b', 'Wash', 'a', 'c']);
  });

  it('{"above": "@tag"} and {"below": "@tag"} put it next to a feature, so no trailing shape.reorder is needed', () => {
    const out = engine([wash, patch('a', '#111111'), patch('z', '#999999'), patch('m', '#444444', { order: { above: '@wash' } }), patch('n', '#555555', { order: { below: '@z' } })]);
    expect(order(out)).toEqual(['Wash', 'm', 'a', 'n', 'z']);
  });

  it('an integer index places it at that slot', () => {
    const out = engine([wash, patch('a', '#111111'), patch('b', '#222222', { order: 1 })]);
    expect(order(out)).toEqual(['Wash', 'b', 'a']);
  });

  it('works for other arrays and for shapes that make several pieces', () => {
    const out = engine([
      { op: 'rect.add', as: 'r1', cx: 0, cy: 0, w: 10, h: 10 },
      { op: 'rect.add', as: 'r2', cx: 100, cy: 0, w: 10, h: 10, order: 'back' },
      { op: 'polygon.add', as: 'two', shape: { type: 'boolean', op: 'union', a: [{ type: 'rect', cx: -500, cy: 0, w: 50, h: 50 }, { type: 'rect', cx: 500, cy: 0, w: 50, h: 50 }] } },
    ]);
    expect(out.model.obstacleRects.map((r) => r.centerX)).toEqual([100, 0]);
    const cut = engine([patch('a', '#111111'), patch('b', '#222222'), { op: 'colorZone.add', as: 'pair', shape: { type: 'boolean', op: 'union', a: [{ type: 'rect', cx: -500, cy: 0, w: 50, h: 50 }, { type: 'rect', cx: 500, cy: 0, w: 50, h: 50 }] }, color: '#777777', name: 'pair', order: 'back' }]);
    expect(order(cut)).toEqual(['pair', 'pair', 'a', 'b']);
  });

  it('shape.duplicate and shape.array take it as well', () => {
    const out = engine([wash, patch('a', '#111111'), { op: 'shape.duplicate', as: 'dup', target: '@a', offset: { dx: 300, dy: 0 }, order: 'back' }]);
    expect(order(out)).toEqual(['a 2', 'Wash', 'a']);
  });

  it('on a re-run the order is applied again (a replaced feature keeps its slot only when no order is given)', () => {
    const ops = [wash, patch('a', '#111111'), patch('b', '#222222', { order: { above: '@wash' } })];
    const first = engine(ops);
    const second = engine(ops, { model: first.model });
    expect(order(second)).toEqual(['Wash', 'b', 'a']);
    expect(text(second.model)).toBe(text(first.model));
    const noOrder = engine([wash, patch('a', '#111111'), patch('b', '#cccccc')], { model: first.model });
    expect(order(noOrder)).toEqual(['Wash', 'b', 'a']); // slot preserved
  });

  it('mistakes are caught with a path: a bad value, an unknown anchor, an anchor in another array, the shape itself as anchor', () => {
    expect(staticCheck([patch('a', '#111111', { order: 'middle' })]).errors[0]).toMatchObject({ path: 'ops[0].order' });
    expect(staticCheck([patch('a', '#111111', { order: 'middle' })]).errors[0].message).toMatch(/^expected "front", "back", an integer index/);
    expect(staticCheck([patch('a', '#111111', { order: { above: '@x', below: '@y' } })]).errors[0].path).toBe('ops[0].order');
    expect(staticCheck([patch('a', '#111111', { order: { above: { colour: 'x' } } })]).errors[0].path).toBe('ops[0].order.above.colour');
    expect(failure([patch('a', '#111111', { order: { above: '@nope' } })])).toMatchObject({ code: 'OPS-002' });
    expect(failure([{ op: 'rect.add', as: 'r', cx: 0, cy: 0, w: 5, h: 5 }, patch('a', '#111111', { order: { above: '@r' } })]).message).toMatch(/^ops\[1\] colorZone\.add: order: above\/below only works between shapes of the same array/);
    expect(failure([patch('a', '#111111', { order: { above: '@a' } })]).message).toMatch(/the reference shape is one of the shapes being moved/);
  });

  it('shape.reorder still works with the same values and messages', () => {
    const out = engine([wash, patch('a', '#111111'), { op: 'shape.reorder', target: { name: 'Wash' }, to: 'front' }]);
    expect(order(out)).toEqual(['a', 'Wash']);
    expect(staticCheck([{ op: 'shape.reorder', target: '@a', to: 'sideways' }]).errors[0]).toMatchObject({ path: 'ops[0].to' });
  });
});

describe('shape.array: orbit (around + radius)', () => {
  it('count copies on a circle around the point: copy k at startDeg + k * 360 / count, the template stays', () => {
    const out = engine([stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [600, 300], radius: 90, count: 5 }]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const ring = members(out, 'ring');
    expect(ring).toHaveLength(5);
    expect(ring.map(pos)).toEqual([[690, 300], [628, 386], [527, 353], [527, 247], [628, 214]]);
    expect(pos(members(out, 'stone')[0])).toEqual([0, 0]); // the template did not move
    expect(ring.map((r) => r.rotationDeg)).toEqual([0, 0, 0, 0, 0]); // no rotateWithArray: every copy keeps the direction
  });

  it('startDeg turns the whole ring: 0 deg = +x (east), 90 = +y (south), so startDeg 90 puts the first copy south of the centre', () => {
    const out = engine([stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [0, 0], radius: 100, count: 4, startDeg: 90 }]);
    expect(members(out, 'ring').map(pos)).toEqual([[0, 100], [-100, 0], [0, -100], [100, 0]]);
  });

  it('rotateWithArray turns copy k by k * 360 / count around its own position', () => {
    const out = engine([stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [600, 300], radius: 90, count: 5, rotateWithArray: true }]);
    expect(members(out, 'ring').map((r) => mod360(r.rotationDeg))).toEqual([0, 72, 144, 216, 288]);
    expect(members(out, 'ring').map(pos)).toEqual([[690, 300], [628, 386], [527, 353], [527, 247], [628, 214]]); // positions do not depend on it
    const odd = engine([stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [0, 0], radius: 100, count: 7, rotateWithArray: true }]);
    expect(odd.diagnostics.find((d) => d.code === 'OPS-103')).toBeDefined(); // 51.43 degrees: rounded and reported
  });

  it('H4 F10: the w side of every copy points along its radius exactly when the template rot equals startDeg (along the circle at startDeg + 90); another rot rotates the whole ring pattern', () => {
    const ring = (templateRot, startDeg) => {
      const out = engine([{ ...stone, rot: templateRot }, { op: 'shape.array', as: 'ring', target: '@stone', around: [0, 0], radius: 100, count: 4, startDeg, rotateWithArray: true }]);
      return members(out, 'ring').map((r) => ({ at: Math.atan2(r.centerY, r.centerX), rot: (r.rotationDeg * Math.PI) / 180 }));
    };
    // the direction of the w side minus the direction of the radius through the copy, per copy, in degrees (mod 180: a side has no sense)
    const offsets = (copies) => copies.map(({ at, rot }) => Math.round((((((rot - at) * 180) / Math.PI) % 180) + 180) % 180) % 180);
    expect(offsets(ring(30, 30))).toEqual([0, 0, 0, 0]); // template rot = startDeg: radial
    expect(offsets(ring(120, 30))).toEqual([90, 90, 90, 90]); // startDeg + 90: along the circle
    expect(offsets(ring(0, 30))).toEqual([150, 150, 150, 150]); // any other rot: a constant offset (the trap: rot 0 with startDeg 30 is not radial)
  });

  it('named copies: nameTemplate with n from 1; zones/points stay unique; unknown fields of the template survive', () => {
    const out = engine([stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [600, 300], radius: 90, count: 3, nameTemplate: '{name} #{n}' }]);
    expect(members(out, 'ring').map((r) => r.name)).toEqual(['Stone #1', 'Stone #2', 'Stone #3']);
    expect(members(out, 'ring').every((r) => r.shade === 'granite' && r.color === '#8a8a80' && r.kind === undefined)).toBe(true);
    const zones = engine([{ op: 'zone.add', as: 'camp', name: 'Camp', shape: { type: 'regular', cx: 0, cy: 0, r: 40, sides: 5 } }, { op: 'shape.array', as: 'camps', target: '@camp', around: [0, 0], radius: 900, count: 3 }]);
    expect(zones.ok, JSON.stringify(zones.diagnostics)).toBe(true);
    expect(zones.model.zones.map((z) => z.name)).toEqual(['Camp', 'Camp 1', 'Camp 2', 'Camp 3']);
  });

  it('works for polygons (the outline moves rigidly), points, and a template of several shapes (kept together)', () => {
    const out = engine([
      { op: 'polygon.add', as: 'tent', shape: { type: 'rect', cx: 0, cy: 0, w: 40, h: 20 }, color: '#443322' },
      { op: 'point.add', as: 'pin', name: 'Pin', kind: 'Marker', at: [0, 0] },
      { op: 'select', as: 'set', selector: { tag: 'tent' } },
      { op: 'shape.array', as: 'pair', target: ['@tent', '@pin'], around: [1000, 1000], radius: 200, count: 2 },
    ]);
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const pair = members(out, 'pair');
    expect(pair).toHaveLength(4); // 2 copies x 2 shapes
    const poly = pair.filter((s) => s.points);
    const point = pair.filter((s) => s.x !== undefined && !s.points);
    expect(poly).toHaveLength(2);
    expect(point.map((p) => [p.x, p.y])).toEqual([[1200, 1000], [800, 1000]]);
    const bx = (p) => (Math.min(...p.points.map((v) => v.x)) + Math.max(...p.points.map((v) => v.x))) / 2;
    expect([bx(poly[0]), bx(poly[1])]).toEqual([1200, 800]); // the tent sits on the pin: layout kept
  });

  it('the copies are one feature: a re-run replaces them in place with the same ids, byte-identical', () => {
    const ops = [stone, { op: 'shape.array', as: 'ring', target: '@stone', around: [600, 300], radius: 90, count: 5, rotateWithArray: true }];
    const first = engine(ops);
    const again = engine(ops, { model: first.model });
    expect(text(again.model)).toBe(text(first.model));
    expect(again.diff.counts).toMatchObject({ created: 0, changed: 0, deleted: 0 });
    const fewer = engine([stone, { ...ops[1], count: 3 }], { model: first.model });
    expect(fewer.model.obstacleRects).toHaveLength(4); // the template + 3 copies: the replaced feature shrank
    const other = engine(ops);
    expect(text(other.model)).toBe(text(first.model)); // deterministic
  });

  it('centre and template may be references (@Spawn, an alias, a selector)', () => {
    const out = engine([{ op: 'shape.array', as: 'ring', target: { kind: 'rect', limit: 1 }, around: '@Spawn', radius: 150, count: 4 }], { model: richModel() });
    expect(out.ok, JSON.stringify(out.diagnostics)).toBe(true);
    const byXY = (a, b) => a[0] - b[0] || a[1] - b[1];
    expect(members(out, 'ring').map(pos).sort(byXY)).toEqual([[-150, 1200], [0, 1050], [0, 1350], [150, 1200]]);
  });
});

describe('shape.array: line (step)', () => {
  it('copy k (1..count) is moved by k * step, like shape.duplicate; n counts from 2', () => {
    const out = engine([stone, { op: 'shape.array', as: 'row', target: '@stone', count: 3, step: { dx: 60, dy: 10 } }]);
    expect(members(out, 'row').map(pos)).toEqual([[60, 10], [120, 20], [180, 30]]);
    expect(members(out, 'row').map((r) => r.name)).toEqual(['Stone 2', 'Stone 3', 'Stone 4']);
  });
});

describe('shape.array: input checks', () => {
  const op = (extra) => ({ op: 'shape.array', as: 'a', target: { kind: 'rect' }, count: 3, ...extra });

  it('needs exactly one layout: around + radius, or step', () => {
    expect(staticCheck([op({})]).errors[0].message).toMatch(/give "around" \+ "radius" \(orbit\) or "step" \(line\)/);
    expect(staticCheck([op({ around: [0, 0], radius: 50, step: { dx: 5 } })]).errors[0].message).toMatch(/not both/);
    expect(staticCheck([op({ around: [0, 0] })]).errors[0].message).toMatch(/needs both "around" and "radius"/);
    expect(staticCheck([op({ radius: 50 })]).errors[0].message).toMatch(/needs both/);
    expect(staticCheck([op({ step: { dx: 0, dy: 0 } })]).errors[0]).toMatchObject({ path: 'ops[0].step' });
    expect(staticCheck([op({ step: { dx: 5 }, startDeg: 10 })]).errors[0].message).toMatch(/belong to an orbit/);
    expect(staticCheck([op({ around: [0, 0], radius: 50, nameTemplate: 'x' })]).errors[0].path).toBe('ops[0].nameTemplate');
  });

  it('count and radius are validated; the target must exist; baked obstacles are refused', () => {
    expect(staticCheck([op({ around: [0, 0], radius: 50, count: 0 })]).errors[0].path).toBe('ops[0].count');
    expect(staticCheck([op({ around: [0, 0], radius: 0 })]).errors[0].path).toBe('ops[0].radius');
    expect(failure([op({ target: { name: 'Nobody' }, around: [0, 0], radius: 50 })])).toMatchObject({ code: 'OPS-005' });
    const withBaked = richModel();
    withBaked.bakedObstacles.push({ id: 'baked-1', name: '', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }], holes: [], color: '#5a463a' });
    expect(failure([op({ target: { kind: 'bakedObstacle' }, around: [0, 0], radius: 50 })], { model: withBaked })).toMatchObject({ code: 'OPS-014' });
  });

  it('is listed in the catalogue as a creating op with the order param', async () => {
    const { listOps } = await import('../../lib/ops/library.js');
    const [entry] = listOps({ name: 'shape.array' });
    expect(entry).toMatchObject({ kind: 'create', tagged: true });
    expect(entry.params.map((p) => p.name)).toEqual(expect.arrayContaining(['target', 'count', 'around', 'radius', 'startDeg', 'rotateWithArray', 'step', 'nameTemplate', 'order']));
    expect(entry.params.find((p) => p.name === 'count').required).toBe(true);
  });
});
