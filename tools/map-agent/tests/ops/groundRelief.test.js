// The optional relief of a ground zone: `height` (cm, -2000..2000, default 0) and `order` (integer -1000..1000, default 0, the paint-order tie-breaker of zones of one height).
// The ops that take a colour take them as the params `height` and `zoneOrder` (the op param `order` is the painter-list slot, a different thing); the stored fields are `height`
// and `order`; shape.set / extra use the data names. Left out, no key is written; out of range is the ordinary parameter error; the compile writes the keys only when non-zero.
// (The validator side is the cz.edge_range row of tests/validation/checks.test.js, the paint-order sort is tests/preview/fidelity.test.js and tests/bridge.contract.test.js.)

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck } from './helpers.js';
import { compileClientMap } from '../../lib/bridge/editorBridge.js';
import { touchedEntries } from '../../lib/ops/util.js';

const SHAPE = { type: 'rect', cx: 0, cy: 0, w: 400, h: 400 };
const messages = (check) => check.errors.map((e) => `${e.path}: ${e.message}`);
const relief = (zones) => zones.map((z) => [z.height, z.order]);

describe('colorZone.add, road.add, road.route', () => {
  it('store height and zoneOrder as the zone fields height and order, and only the ones given', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#8c8f93', height: 600, zoneOrder: 3 },
      { op: 'colorZone.add', as: 'b', shape: { ...SHAPE, cx: 900 }, color: '#8c8f93', height: -200 },
      { op: 'colorZone.add', as: 'c', shape: { ...SHAPE, cx: 1800 }, color: '#8c8f93', zoneOrder: -5 },
      { op: 'colorZone.add', as: 'd', shape: { ...SHAPE, cx: -900 }, color: '#8c8f93' },
    ]);
    expect(relief(out.model.colorZones)).toEqual([[600, 3], [-200, undefined], [undefined, -5], [undefined, undefined]]);
    expect(out.model.colorZones.map((z) => 'height' in z || 'order' in z || 'zoneOrder' in z)).toEqual([true, true, true, false]);
    expect(out.model.colorZones.some((z) => 'zoneOrder' in z)).toBe(false); // the param name never reaches the data
  });

  it('the painter-slot param order and the zone order do not mix: both can be given', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#111111' },
      { op: 'colorZone.add', as: 'b', shape: SHAPE, color: '#222222', zoneOrder: 7, order: { below: '@a' } },
    ]);
    expect(out.model.colorZones.map((z) => z.color)).toEqual(['#222222', '#111111']); // the slot moved it below
    expect(out.model.colorZones.map((z) => z.order)).toEqual([7, undefined]);
  });

  it('road.add: the road itself carries them; road.route: every piece does', () => {
    const road = engine([{ op: 'road.add', as: 'r', path: [[0, 0], [300, 0]], width: 20, color: '#c19667', height: 100, zoneOrder: 2 }]);
    expect(road.model.colorZones[0]).toMatchObject({ height: 100, order: 2 });
    expect(road.model.colorZones[0].road).toBeDefined();
    const route = engine([{ op: 'road.route', as: 'r', from: [-1800, 0], to: [1800, 0], width: 20, color: '#c19667', height: 150, zoneOrder: -1 }]);
    expect(route.model.colorZones.length).toBeGreaterThan(0);
    for (const z of route.model.colorZones) expect([z.height, z.order]).toEqual([150, -1]);
  });

  it('compile: height / order are written after color, feather and edge, and only when non-zero; an unchanged map compiles byte-identically', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#8c8f93', feather: 24, edge: 0.7, height: 600, zoneOrder: 2 },
      { op: 'road.add', as: 'r', path: [[0, 600], [300, 600]], width: 20, color: '#c19667', height: -200, zoneOrder: 0 },       // (a road is order 1 by default)
      { op: 'colorZone.add', as: 'c', shape: { ...SHAPE, cx: 1800 }, color: '#6f8a51', zoneOrder: 4 },
      { op: 'colorZone.add', as: 'd', shape: { ...SHAPE, cx: -1800 }, color: '#6f8a51', height: 0, zoneOrder: 0 },
      { op: 'colorZone.add', as: 'e', shape: { ...SHAPE, cx: -900 }, color: '#6f8a51' },
    ]);
    const ground = compileClientMap(out.model, []).ground;
    expect(ground.map((g) => Object.keys(g))).toEqual([
      ['points', 'color', 'feather', 'edge', 'height', 'order'],
      ['points', 'color', 'height'],
      ['points', 'color', 'order'],
      ['points', 'color'], // explicit zeros are not written
      ['points', 'color'],
    ]);
    expect(ground.slice(0, 3).map((g) => [g.height, g.order])).toEqual([[600, 2], [-200, undefined], [undefined, 4]]);
    // the compile does not reorder: the list keeps the order it was authored in
    expect(ground.map((g) => g.color)).toEqual(['#8c8f93', '#c19667', '#6f8a51', '#6f8a51', '#6f8a51']);
    // a map without relief, and the same map with explicit zero relief, compile to the same bytes
    const plain = engine([{ op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#6f8a51', feather: 96 }, { op: 'road.add', as: 'r', path: [[0, 600], [300, 600]], width: 20, color: '#c19667', zoneOrder: 0 }]).model;
    const zeroed = engine([{ op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#6f8a51', feather: 96, height: 0, zoneOrder: 0 }, { op: 'road.add', as: 'r', path: [[0, 600], [300, 600]], width: 20, color: '#c19667', height: 0, zoneOrder: 0 }]).model;
    expect(JSON.stringify(compileClientMap(zeroed, []))).toBe(JSON.stringify(compileClientMap(plain, [])));
  });
});

describe('a value out of range is a parameter error with the allowed range', () => {
  const road = (extra) => ({ op: 'road.add', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', ...extra });
  const zone = (extra) => ({ op: 'colorZone.add', shape: SHAPE, color: '#6f8a51', ...extra });
  const first = (ops) => messages(staticCheck(ops))[0];

  it('colorZone.add / road.add / road.route / paint.patches / paint.rings', () => {
    expect(first([zone({ height: 2001 })])).toMatch(/^ops\[0\]\.height: .*2000.*2001/);
    expect(first([zone({ height: -2001 })])).toMatch(/^ops\[0\]\.height: .*-2000.*-2001/);
    expect(first([zone({ height: '5' })])).toMatch(/^ops\[0\]\.height: /);
    expect(first([zone({ zoneOrder: 1001 })])).toMatch(/^ops\[0\]\.zoneOrder: .*1000.*1001/);
    expect(first([zone({ zoneOrder: 1.5 })])).toMatch(/^ops\[0\]\.zoneOrder: .*integer.*1\.5/);
    expect(first([road({ height: 5000 })])).toMatch(/^ops\[0\]\.height: .*2000.*5000/);
    expect(first([{ op: 'road.route', from: [-100, 0], to: [100, 0], width: 10, color: '#c19667', zoneOrder: -2000 }])).toMatch(/^ops\[0\]\.zoneOrder: .*-1000.*-2000/);
    expect(first([{ op: 'paint.patches', area: SHAPE, palette: ['#6f8a51', '#648645'], height: 9999 }])).toMatch(/^ops\[0\]\.height: .*2000.*9999/);
    expect(first([{ op: 'paint.patches', area: SHAPE, palette: ['#6f8a51', '#648645'], accents: { count: 3, zoneOrder: 5000 } }])).toMatch(/^ops\[0\]\.accents\.zoneOrder: .*1000.*5000/);
    expect(first([{ op: 'paint.rings', area: SHAPE, palette: ['#4a3f35', '#2d2723'], depth: 50, height: -3000 }])).toMatch(/^ops\[0\]\.height: .*-2000.*-3000/);
    expect(staticCheck([zone({ height: 2000, zoneOrder: 1000 }), zone({ height: -2000, zoneOrder: -1000 }), zone({ height: 0, zoneOrder: 0 })]).ok).toBe(true);
  });

  it('the colorZone template of scatter; and a height / zoneOrder on any other template kind', () => {
    const template = { kind: 'colorZone', shape: { type: 'blob', rx: 30, ry: 20 }, color: '#6f8a51' };
    expect(messages(staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template: { ...template, height: 3000 } }])).join('\n')).toMatch(/height: .*2000.*3000/);
    const rock = { kind: 'polygon', shape: { type: 'blob', rx: 30, ry: 20 }, color: '#6f8a51', height: 20 };
    expect(messages(staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template: rock }])).join('\n')).toContain('height belongs to a colorZone template');
    const rock2 = { ...rock, height: undefined, zoneOrder: 2 };
    expect(messages(staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template: rock2 }])).join('\n')).toContain('zoneOrder belongs to a colorZone template');
  });

  it('extra: a height / order in extra of a ground zone is checked like the param; on a rect `height` stays protected geometry', () => {
    expect(failure([{ op: 'colorZone.add', shape: SHAPE, color: '#6f8a51', extra: { height: 2500 } }]).message).toContain('height: expected a number from -2000 to 2000 (cm), got 2500');
    expect(failure([{ op: 'road.add', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', extra: { order: 1.5 } }]).message).toContain('order: expected an integer from -1000 to 1000, got 1.5');
    expect(relief(engine([{ op: 'colorZone.add', as: 'z', shape: SHAPE, color: '#6f8a51', extra: { height: 300, order: 2 } }]).model.colorZones)).toEqual([[300, 2]]);
    expect(failure([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 20, h: 20, extra: { height: 30 } }]).message).toContain('"height" is identity/geometry');
    const rect = engine([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 20, h: 20, extra: { order: 999999 } }]);
    expect(rect.model.obstacleRects[0].order).toBe(999999); // plain inert data on an obstacle
  });
});

describe('paint ops', () => {
  const AREA = { type: 'rect', cx: 0, cy: 0, w: 1600, h: 1200 };

  it('paint.patches: every patch zone carries them, the accents carry their own', () => {
    const out = engine([{ op: 'paint.patches', as: 'rocks', area: AREA, palette: ['#8c8f93', '#7d8084', '#999ca0'], cell: [200, 300], height: 400, zoneOrder: 1, accents: { count: 6, height: 500, zoneOrder: 2 } }]);
    const kinds = new Set(out.model.colorZones.map((z) => `${z.height}/${z.order}`));
    expect([...kinds].sort()).toEqual(['400/1', '500/2']);
  });

  it('paint.patches without them writes no key; accents without their own get none', () => {
    const out = engine([{ op: 'paint.patches', as: 'rocks', area: AREA, palette: ['#8c8f93', '#7d8084'], cell: [200, 300], height: 400, accents: { count: 4 } }]);
    const kinds = new Set(out.model.colorZones.map((z) => `${z.height}/${z.order}`));
    expect([...kinds].sort()).toEqual(['400/undefined', 'undefined/undefined']);
    const plain = engine([{ op: 'paint.patches', as: 'rocks', area: AREA, palette: ['#8c8f93', '#7d8084'], cell: [200, 300] }]);
    expect(plain.model.colorZones.some((z) => 'height' in z || 'order' in z)).toBe(false);
  });

  it('paint.rings: every band carries them', () => {
    const out = engine([{ op: 'paint.rings', as: 'hill', area: { type: 'ellipse', cx: 0, cy: 0, rx: 600, ry: 500 }, palette: ['#4a3f35', '#2d2723'], depth: 200, height: 250, zoneOrder: 3 }]);
    expect(out.model.colorZones.length).toBeGreaterThan(3);
    for (const z of out.model.colorZones) expect([z.height, z.order]).toEqual([250, 3]);
  });
});

describe('scatter colorZone templates', () => {
  const blob = (extra) => ({ kind: 'colorZone', shape: { type: 'blob', rx: 60, ry: 40 }, color: '#8c8f93', ...extra });
  const AREA = { type: 'rect', cx: 0, cy: 0, w: 2000, h: 2000 };

  it('every instance carries the template height and zoneOrder', () => {
    const out = engine([{ op: 'scatter', as: 'blobs', area: AREA, count: 5, template: blob({ height: 300, zoneOrder: 2 }) }]);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
    for (const z of out.model.colorZones) expect([z.height, z.order]).toEqual([300, 2]);
  });

  it('templates[] items can differ', () => {
    const out = engine([{ op: 'scatter', as: 'blobs', area: AREA, count: 12, templates: [blob({ height: 100 }), blob({ height: 800 })] }]);
    expect(new Set(out.model.colorZones.map((z) => z.height))).toEqual(new Set([100, 800]));
  });
});

describe('shape.set', () => {
  const base = () =>
    engine([
      { op: 'colorZone.add', as: 'zone', shape: SHAPE, color: '#6f8a51' },
      { op: 'road.add', as: 'road', path: [[0, 600], [300, 600]], width: 10, color: '#c19667' },
      { op: 'rect.add', as: 'wall', cx: 0, cy: -900, w: 40, h: 40 },
    ]).model;

  it('sets, changes and removes (null) height and order on colour zones and roads', () => {
    const set = engine([{ op: 'shape.set', target: { kind: ['colorZone', 'road'] }, fields: { height: 400, order: 2 } }], { model: base() });
    expect(relief(set.model.colorZones)).toEqual([[400, 2], [400, 2]]);
    const part = engine([{ op: 'shape.set', target: { kind: 'colorZone' }, fields: { height: -150 } }], { model: set.model });
    expect(relief(part.model.colorZones)).toEqual([[-150, 2], [400, 2]]);
    const gone = engine([{ op: 'shape.set', target: { kind: ['colorZone', 'road'] }, fields: { height: null, order: null } }], { model: set.model });
    expect(gone.model.colorZones.map((z) => 'height' in z || 'order' in z)).toEqual([false, false]);
    // the rect keeps its own size
    expect(set.model.obstacleRects[0].height).toBe(40);
  });

  it('a bad value is refused with the range; so is a target that is no ground zone; `height` stays protected on a rect', () => {
    const zone = { kind: 'colorZone' };
    expect(messages(staticCheck([{ op: 'shape.set', target: zone, fields: { height: 2001 } }]))).toEqual(['ops[0].fields.height: expected a number from -2000 to 2000 (cm), got 2001 (or null: removes it)']);
    expect(messages(staticCheck([{ op: 'shape.set', target: zone, fields: { order: 0.5 } }]))[0]).toContain('fields.order: expected an integer from -1000 to 1000');
    const wrongKind = failure([{ op: 'shape.set', target: { kind: 'rect' }, fields: { order: 3 } }], { model: base() });
    expect(wrongKind.message).toContain('tune the watercolour edge and the relief of ground colour zones and roads, not of a rect');
    const protectedHeight = failure([{ op: 'shape.set', target: { kind: 'rect' }, fields: { height: 300 } }], { model: base() });
    expect(protectedHeight.message).toContain('"height" is identity/geometry');
    const mixed = failure([{ op: 'shape.set', target: { kind: ['colorZone', 'rect'] }, fields: { height: 300 } }], { model: base() });
    expect(mixed.message).toContain('"height" is identity/geometry'); // one rect in the selection keeps the field protected
  });

  it('a change of the relief of a ground zone is not a geometry change; a change of the height of a rect is', () => {
    const entry = (kind, fields) => ({ changed: [{ kind, id: 'x', name: '', fields }], created: [] });
    expect(touchedEntries(entry('colorZone', ['height', 'order']))).toEqual([]);
    expect(touchedEntries(entry('road', ['height']))).toEqual([]);
    expect(touchedEntries(entry('rect', ['height']))).toHaveLength(1);
    expect(touchedEntries(entry('colorZone', ['points', 'height']))).toHaveLength(1);
  });
});
