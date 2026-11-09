// The optional watercolour-edge tuning of a ground zone: `feather` (px, 0..255) and `edge` (0..1.2). The ops that take a colour take them too (colorZone.add,
// road.add, road.route, paint.patches and its accents, paint.rings, the colorZone templates of scatter, shape.set / extra); left out, no key is written; a value
// out of range is the ordinary parameter error. (The validator side is the cz.edge_range row of tests/validation/checks.test.js.)

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck } from './helpers.js';
import { compileClientMap } from '../../lib/bridge/editorBridge.js';

const SHAPE = { type: 'rect', cx: 0, cy: 0, w: 400, h: 400 };
const messages = (check) => check.errors.map((e) => `${e.path}: ${e.message}`);
const tuning = (zones) => zones.map((z) => [z.feather, z.edge]);

describe('colorZone.add, road.add, road.route', () => {
  it('write feather and edge on the zone, and only the ones given', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#6f8a51', feather: 96, edge: 0.38 },
      { op: 'colorZone.add', as: 'b', shape: { ...SHAPE, cx: 900 }, color: '#6f8a51', feather: 0 },
      { op: 'colorZone.add', as: 'c', shape: { ...SHAPE, cx: 1800 }, color: '#6f8a51', edge: 1.2 },
      { op: 'colorZone.add', as: 'd', shape: { ...SHAPE, cx: -900 }, color: '#6f8a51' },
    ]);
    expect(tuning(out.model.colorZones)).toEqual([[96, 0.38], [0, undefined], [undefined, 1.2], [undefined, undefined]]);
    expect(out.model.colorZones.map((z) => 'feather' in z || 'edge' in z)).toEqual([true, true, true, false]);
  });

  it('road.add: the road itself carries them', () => {
    const out = engine([{ op: 'road.add', as: 'r', path: [[0, 0], [300, 0]], width: 20, color: '#c19667', feather: 56, edge: 1 }]);
    expect(out.model.colorZones).toHaveLength(1);
    expect(out.model.colorZones[0]).toMatchObject({ feather: 56, edge: 1, color: '#c19667' });
    expect(out.model.colorZones[0].road).toBeDefined();
  });

  it('road.route: every piece of a long routed road carries them', () => {
    const out = engine([{ op: 'road.route', as: 'r', from: [-1800, 0], to: [1800, 0], width: 20, color: '#c19667', feather: 40, edge: 0.9 }]);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
    for (const z of out.model.colorZones) expect([z.feather, z.edge]).toEqual([40, 0.9]);
  });

  it('compile: the compiled ground entries carry them after color', () => {
    const out = engine([
      { op: 'colorZone.add', as: 'a', shape: SHAPE, color: '#6f8a51', feather: 96, edge: 0.38 },
      { op: 'road.add', as: 'r', path: [[0, 600], [300, 600]], width: 20, color: '#c19667', feather: 56, zoneOrder: 0 },       // (a road is order 1 by default: 0 keeps this test about feather and edge)
      { op: 'colorZone.add', as: 'c', shape: { ...SHAPE, cx: 1800 }, color: '#6f8a51' },
    ]);
    expect(compileClientMap(out.model, []).ground.map((g) => Object.keys(g))).toEqual([['points', 'color', 'feather', 'edge'], ['points', 'color', 'feather'], ['points', 'color']]);
  });
});

describe('a value out of range is a parameter error with the allowed range', () => {
  const road = (extra) => ({ op: 'road.add', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', ...extra });
  const zone = (extra) => ({ op: 'colorZone.add', shape: SHAPE, color: '#6f8a51', ...extra });

  it('colorZone.add / road.add / road.route / paint.patches / paint.rings', () => {
    const first = (ops) => messages(staticCheck(ops))[0];
    expect(first([zone({ feather: 256 })])).toMatch(/^ops\[0\]\.feather: .*255.*256/);
    expect(first([zone({ feather: -1 })])).toMatch(/^ops\[0\]\.feather: .*0.*-1/);
    expect(first([zone({ edge: 1.3 })])).toMatch(/^ops\[0\]\.edge: .*1\.2.*1\.3/);
    expect(first([zone({ edge: '1' })])).toMatch(/^ops\[0\]\.edge: /);
    expect(first([road({ feather: 300 })])).toMatch(/^ops\[0\]\.feather: .*255.*300/);
    expect(first([{ op: 'road.route', from: [-100, 0], to: [100, 0], width: 10, color: '#c19667', edge: 2 }])).toMatch(/^ops\[0\]\.edge: .*1\.2.*2/);
    expect(first([{ op: 'paint.patches', area: SHAPE, palette: ['#6f8a51', '#648645'], feather: 999 }])).toMatch(/^ops\[0\]\.feather: .*255.*999/);
    expect(first([{ op: 'paint.patches', area: SHAPE, palette: ['#6f8a51', '#648645'], accents: { count: 3, edge: 5 } }])).toMatch(/^ops\[0\]\.accents\.edge: .*1\.2.*5/);
    expect(first([{ op: 'paint.rings', area: SHAPE, palette: ['#4a3f35', '#2d2723'], depth: 50, edge: -2 }])).toMatch(/^ops\[0\]\.edge: .*0.*-2/);
    expect(staticCheck([zone({ feather: 255, edge: 1.2 }), zone({ feather: 0, edge: 0 })]).ok).toBe(true);
  });

  it('the colorZone template of scatter; and a feather on any other template kind', () => {
    const template = { kind: 'colorZone', shape: { type: 'blob', rx: 30, ry: 20 }, color: '#6f8a51' };
    expect(messages(staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template: { ...template, feather: 300 } }])).join('\n')).toMatch(/feather: .*255.*300/);
    const rock = { kind: 'polygon', shape: { type: 'blob', rx: 30, ry: 20 }, color: '#6f8a51', feather: 20 };
    expect(messages(staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template: rock }])).join('\n')).toContain('feather belongs to a colorZone template');
  });

  it('extra: a feather / edge in extra is checked like the param; on an obstacle it is plain inert data', () => {
    expect(failure([{ op: 'colorZone.add', shape: SHAPE, color: '#6f8a51', extra: { feather: 300 } }]).message).toContain('feather: expected a number from 0 to 255 (px), got 300');
    expect(failure([{ op: 'road.add', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', extra: { edge: 'strong' } }]).message).toContain('edge: expected a number from 0 to 1.2, got "strong"');
    expect(tuning(engine([{ op: 'colorZone.add', as: 'z', shape: SHAPE, color: '#6f8a51', extra: { feather: 12, edge: 0.5 } }]).model.colorZones)).toEqual([[12, 0.5]]);
    const rect = engine([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 20, h: 20, extra: { feather: 999 } }]);
    expect(rect.model.obstacleRects[0].feather).toBe(999);
  });
});

describe('paint ops', () => {
  const AREA = { type: 'rect', cx: 0, cy: 0, w: 1600, h: 1200 };

  it('paint.patches: every patch zone carries them, the accents carry their own', () => {
    const out = engine([{ op: 'paint.patches', as: 'meadow', area: AREA, palette: ['#6f8a51', '#648645', '#7a9558'], cell: [200, 300], feather: 96, edge: 0.38, accents: { count: 6, feather: 20, edge: 0.1 } }]);
    const kinds = new Set(out.model.colorZones.map((z) => `${z.feather}/${z.edge}`));
    expect([...kinds].sort()).toEqual(['20/0.1', '96/0.38']);
  });

  it('paint.patches without them writes no key; accents without their own get none', () => {
    const out = engine([{ op: 'paint.patches', as: 'meadow', area: AREA, palette: ['#6f8a51', '#648645'], cell: [200, 300], feather: 50, accents: { count: 4 } }]);
    const kinds = new Set(out.model.colorZones.map((z) => `${z.feather}/${z.edge}`));
    expect([...kinds].sort()).toEqual(['50/undefined', 'undefined/undefined']);
    const plain = engine([{ op: 'paint.patches', as: 'meadow', area: AREA, palette: ['#6f8a51', '#648645'], cell: [200, 300] }]);
    expect(plain.model.colorZones.some((z) => 'feather' in z || 'edge' in z)).toBe(false);
  });

  it('paint.rings: every band carries them', () => {
    const out = engine([{ op: 'paint.rings', as: 'scorch', area: { type: 'ellipse', cx: 0, cy: 0, rx: 600, ry: 500 }, palette: ['#4a3f35', '#2d2723'], depth: 200, feather: 30, edge: 0.7 }]);
    expect(out.model.colorZones.length).toBeGreaterThan(3);
    for (const z of out.model.colorZones) expect([z.feather, z.edge]).toEqual([30, 0.7]);
  });
});

describe('scatter colorZone templates', () => {
  const blob = (extra) => ({ kind: 'colorZone', shape: { type: 'blob', rx: 60, ry: 40 }, color: '#6f8a51', ...extra });
  const AREA = { type: 'rect', cx: 0, cy: 0, w: 2000, h: 2000 };

  it('every instance carries the template feather and edge', () => {
    const out = engine([{ op: 'scatter', as: 'blobs', area: AREA, count: 5, template: blob({ feather: 70, edge: 0.45 }) }]);
    expect(out.model.colorZones.length).toBeGreaterThan(0);
    for (const z of out.model.colorZones) expect([z.feather, z.edge]).toEqual([70, 0.45]);
  });

  it('templates[] items can differ', () => {
    const out = engine([{ op: 'scatter', as: 'blobs', area: AREA, count: 12, templates: [blob({ feather: 10 }), blob({ feather: 200 })] }]);
    expect(new Set(out.model.colorZones.map((z) => z.feather))).toEqual(new Set([10, 200]));
  });
});

describe('shape.set', () => {
  const base = () =>
    engine([
      { op: 'colorZone.add', as: 'zone', shape: SHAPE, color: '#6f8a51' },
      { op: 'road.add', as: 'road', path: [[0, 600], [300, 600]], width: 10, color: '#c19667' },
      { op: 'rect.add', as: 'wall', cx: 0, cy: -900, w: 40, h: 40 },
    ]).model;

  it('sets, changes and removes (null) feather and edge on colour zones and roads', () => {
    const set = engine([{ op: 'shape.set', target: { kind: ['colorZone', 'road'] }, fields: { feather: 40, edge: 0.9 } }], { model: base() });
    expect(tuning(set.model.colorZones)).toEqual([[40, 0.9], [40, 0.9]]);
    const part = engine([{ op: 'shape.set', target: { kind: 'colorZone' }, fields: { edge: 0 } }], { model: set.model });
    expect(tuning(part.model.colorZones)).toEqual([[40, 0], [40, 0.9]]);
    const gone = engine([{ op: 'shape.set', target: { kind: ['colorZone', 'road'] }, fields: { feather: null, edge: null } }], { model: set.model });
    expect(gone.model.colorZones.map((z) => 'feather' in z || 'edge' in z)).toEqual([false, false]);
  });

  it('a bad value is refused with the range; so is a target that is no ground zone', () => {
    const zone = { kind: 'colorZone' };
    expect(messages(staticCheck([{ op: 'shape.set', target: zone, fields: { feather: 256 } }]))).toEqual(['ops[0].fields.feather: expected a number from 0 to 255 (px), got 256 (or null: removes it)']);
    expect(messages(staticCheck([{ op: 'shape.set', target: zone, fields: { edge: '1' } }]))[0]).toContain('fields.edge: expected a number from 0 to 1.2');
    const res = failure([{ op: 'shape.set', target: { kind: 'rect' }, fields: { feather: 10 } }], { model: base() });
    expect(res.message).toContain('tune the watercolour edge and the relief of ground colour zones and roads, not of a rect');
  });
});
