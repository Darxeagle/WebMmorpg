// Ground materials are gone: a ground zone is a polygon and a colour. An op that is GIVEN a `material` fails with a clear message, the colour is
// required wherever it was required without a material, and a stale `material` of an old source is dropped when the source is read.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck, emptyModel, reload } from './helpers.js';
import { MATERIALS_GONE } from '../../lib/cli/schema.js';

const GONE = 'materials are gone: use `color` (see `query palette`)';
const SHAPE = { type: 'rect', cx: 0, cy: 0, w: 200, h: 200 };
const messages = (check) => check.errors.map((e) => `${e.path}: ${e.message}`);

describe('the message', () => {
  it('names the replacement', () => {
    expect(MATERIALS_GONE).toBe(GONE);
  });
});

describe('an op that is given a `material` param fails with the message', () => {
  const cases = {
    'colorZone.add': { op: 'colorZone.add', shape: SHAPE, color: '#6f8a51', material: 'meadow' },
    'road.add': { op: 'road.add', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', material: 'dirt_road' },
    'road.route': { op: 'road.route', from: [-100, 0], to: [100, 0], width: 10, color: '#c19667', material: 'dirt_road' },
    'paint.patches': { op: 'paint.patches', area: SHAPE, palette: ['#6f8a51', '#648645'], material: 'meadow' },
    'paint.rings': { op: 'paint.rings', area: SHAPE, palette: ['#4a3f35', '#2d2723'], depth: 50, material: 'cobble' },
  };
  for (const [name, op] of Object.entries(cases)) {
    it(name, () => {
      const check = staticCheck([op]);
      expect(check.ok).toBe(false);
      expect(messages(check)).toEqual([`ops[0].material: unknown property: ${GONE}`]);
    });
  }

  it('the colorZone templates of scatter', () => {
    const template = { kind: 'colorZone', shape: { type: 'blob', rx: 30, ry: 20 }, color: '#6f8a51', material: 'meadow' };
    const check = staticCheck([{ op: 'scatter', area: SHAPE, count: 3, template }]);
    expect(check.ok).toBe(false);
    expect(messages(check).join('\n')).toContain(GONE);
    const several = staticCheck([{ op: 'scatter', area: SHAPE, count: 3, templates: [template] }]);
    expect(messages(several).join('\n')).toContain(GONE);
  });

  it('the batch hint says it too', () => {
    const check = staticCheck([cases['colorZone.add']]);
    expect(check.errors[0].message).toContain(GONE);
  });
});

describe('shape.set and extra never put a material on a ground zone', () => {
  const base = () => engine([
    { op: 'colorZone.add', as: 'zone', shape: SHAPE, color: '#6f8a51' },
    { op: 'road.add', as: 'road', path: [[0, 300], [200, 300]], width: 10, color: '#c19667' },
    { op: 'rect.add', as: 'wall', cx: 0, cy: -500, w: 40, h: 40 },
  ]).model;

  it('shape.set fields.material on a colour zone or a road fails', () => {
    for (const target of ['@zone', '@road']) {
      const res = failure([{ op: 'shape.set', target, fields: { material: 'cobble' } }], { model: base() });
      expect(res.message).toContain(GONE);
    }
  });

  it('shape.set color works and leaves no material behind', () => {
    const out = engine([{ op: 'shape.set', target: { kind: ['colorZone', 'road'] }, fields: { color: '#112233' } }], { model: base() });
    expect(out.model.colorZones.map((z) => z.color)).toEqual(['#112233', '#112233']);
    expect(JSON.stringify(out.model.colorZones)).not.toContain('material');
  });

  it('extra.material on a colour zone or road fails; on an obstacle it is plain inert data', () => {
    expect(failure([{ op: 'colorZone.add', as: 'z', shape: SHAPE, color: '#6f8a51', extra: { material: 'meadow' } }]).message).toContain(GONE);
    expect(failure([{ op: 'road.add', as: 'r', path: [[0, 0], [100, 0]], width: 10, color: '#c19667', extra: { material: 'dirt' } }]).message).toContain(GONE);
    const out = engine([{ op: 'rect.add', as: 'w', cx: 0, cy: 0, w: 20, h: 20, extra: { material: 'oak' } }]);
    expect(out.model.obstacleRects[0].material).toBe('oak');
  });
});

describe('the colour is required wherever it was required without a material', () => {
  it('colorZone.add, road.add, road.route and paint.patches', () => {
    expect(messages(staticCheck([{ op: 'colorZone.add', shape: SHAPE }]))).toEqual(['ops[0].color: required']);
    expect(messages(staticCheck([{ op: 'road.add', path: [[0, 0], [100, 0]], width: 10 }]))).toEqual(['ops[0].color: required']);
    expect(messages(staticCheck([{ op: 'road.route', from: [-100, 0], to: [100, 0], width: 10 }]))).toEqual(['ops[0].color: required']);
    expect(messages(staticCheck([{ op: 'paint.patches', area: SHAPE }]))).toEqual(['ops[0].palette: required']);
  });
});

describe('a stale material of an old source is dropped when the source is read', () => {
  it('reload() (the apply command reads the source like this) drops it on colour zones and roads, not on obstacles', () => {
    const model = emptyModel();
    const zone = model.addColorZone([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], '#6f8a51');
    zone.material = 'meadow';
    const road = model.addRoad([{ x: 0, y: 0 }, { x: 50, y: 0 }], 10, '#c19667');
    road.material = 'dirt_road';
    const rect = model.addRect({ centerX: 0, centerY: 0, width: 10, height: 10, rotationDeg: 0 });
    rect.material = 'oak';
    const back = reload(model);
    expect(back.colorZones.map((z) => 'material' in z)).toEqual([false, false]);
    expect(back.obstacleRects[0].material).toBe('oak');
  });
});
