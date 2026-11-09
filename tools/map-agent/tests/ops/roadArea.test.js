// road.area: an area of road material from any polygon. The stack is the polygon and two insets of it, with the colour / feather / edge of the road stack, so the client
// merges it with the roads of that stack into one watercolour region.

import { describe, it, expect } from 'vitest';
import { engine, failure, staticCheck } from './helpers.js';

const BLOB = [[-320, -180], [60, -260], [340, -120], [300, 160], [-40, 280], [-300, 120]];
const area = (extra = {}) => ({ op: 'road.area', as: 'plaza', name: 'Place', shape: { type: 'points', points: BLOB }, ...extra });
const tuple = (z) => [z.color, z.feather, z.edge, z.height, z.order].join('|');

describe('road.area', () => {
  it('paints shoulder, body and core of an irregular polygon, each inside the one below', () => {
    const out = engine([area()]);
    const zones = out.model.colorZones;
    expect(zones.map((z) => z.name)).toEqual(['Place', 'Place body', 'Place core']);
    expect(zones.map((z) => z.color)).toEqual(['#848a5a', '#9a976c', '#b9a880']);
    const size = (z) => {
      const xs = z.points.map((q) => q.x ?? q[0]);
      return Math.max(...xs) - Math.min(...xs);
    };
    expect(size(zones[1])).toBeLessThan(size(zones[0]));
    expect(size(zones[2])).toBeLessThan(size(zones[1]));
  });

  it('has the same colour / feather / edge as the road stack, so the client merges them with the roads', () => {
    const out = engine([
      area(),
      { op: 'road.add', as: 'r', path: [[-900, 0], [-320, 0]], width: 190, color: '#848a5a', feather: 56, edge: 1.0 },
    ]);
    const shoulders = out.model.colorZones.filter((z) => z.color === '#848a5a');
    expect(shoulders).toHaveLength(2);
    expect(tuple(shoulders[0])).toBe(tuple(shoulders[1]));
  });

  it('is a feature tree: the body and the core are child features of the area', () => {
    const out = engine([area()]);
    const tree = out.model.groups.map((g) => [g.genTag, g.genParent ?? null, g.memberIds.length]);
    expect(tree).toEqual([['plaza', null, 1], ['plaza~body', 'plaza', 1], ['plaza~core', 'plaza', 1]]);
  });

  it('width scales the insets', () => {
    const wide = engine([area({ width: 400 })]).model.colorZones;
    const narrow = engine([area({ width: 60 })]).model.colorZones;
    const w = (z) => Math.max(...z.points.map((q) => q.x ?? q[0])) - Math.min(...z.points.map((q) => q.x ?? q[0]));
    expect(w(wide[2])).toBeLessThan(w(narrow[2]));
  });

  it('layers replace the default stack', () => {
    const out = engine([area({ layers: [{ color: '#968a5c', feather: 28 }, { color: '#b9a880', inset: 40 }] })]);
    expect(out.model.colorZones.map((z) => z.color)).toEqual(['#968a5c', '#b9a880']);
    expect(out.model.colorZones[0].feather).toBe(28);
  });

  it('a thin outline drops the inner layers and says so; an empty one fails', () => {
    const thin = { type: 'points', points: [[0, 0], [300, 0], [300, 60], [0, 60]] };
    const out = engine([{ op: 'road.area', as: 'strip', shape: thin }]);
    expect(out.model.colorZones.map((z) => z.name)).toEqual(['Road area', 'Road area body']);
    const tiny = { type: 'points', points: [[0, 0], [300, 0], [300, 30], [0, 30]] };
    expect(engine([{ op: 'road.area', as: 'strip', shape: tiny }]).model.colorZones.map((z) => z.name)).toEqual(['Road area']);
    const nothing = failure([{ op: 'road.area', as: 'strip', shape: { type: 'points', points: [[0, 0], [300, 0], [300, 1], [0, 1]] }, layers: [{ color: '#848a5a', inset: 400 }] }]);
    expect(nothing.code).toBe('OPS-008');
  });

  it('refuses a bad layer', () => {
    const errs = staticCheck([area({ layers: [{ color: 'red' }] })]).errors.map((e) => e.path);
    expect(errs).toContain('ops[0].layers[0].color');
    const unknown = staticCheck([area({ layers: [{ color: '#848a5a', insett: 3 }] })]).errors.map((e) => e.path);
    expect(unknown).toContain('ops[0].layers[0].insett');
  });
});
