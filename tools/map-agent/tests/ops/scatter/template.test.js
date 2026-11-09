// placement/template.js: ranges, the origin rule, weighted picks, palettes and names, and the static check of a template.

import { describe, it, expect } from 'vitest';
import { concretise, representative, atOrigin, pickTemplate, preparePalette, pickColor, isRange, checkTemplate, classOf, TEMPLATE_KINDS } from '../../../lib/ops/placement/template.js';
import { createRng } from '../../../lib/kernel/rng.js';
import { deltaE, parseColor, rgbToOklab } from '../../../lib/kernel/color.js';
import '../../../lib/ops/library.js';

const errorsOf = (t) => {
  const errors = [];
  checkTemplate(t, 'template', errors);
  return errors.map((e) => `${e.path}: ${e.message}`);
};

describe('ranges', () => {
  it('isRange is exactly two finite numbers', () => {
    expect(isRange([1, 2])).toBe(true);
    expect(isRange([1])).toBe(false);
    expect(isRange([1, 2, 3])).toBe(false);
    expect(isRange(['a', 2])).toBe(false);
    expect(isRange(5)).toBe(false);
    expect(isRange([[0, 0], [1, 1]])).toBe(false);
  });

  it('concretise draws every [min, max] in range, turns "any" into an angle in [0, 180), and ryK into ry', () => {
    const rng = createRng('ranges');
    const shape = { type: 'blob', rx: [26, 52], ryK: [0.6, 0.9], rot: 'any', roughness: 0.35, octaves: 3, n: 20 };
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      const s = concretise(shape, rng);
      expect(s.rx).toBeGreaterThanOrEqual(26);
      expect(s.rx).toBeLessThan(52);
      expect(s.ry / s.rx).toBeGreaterThanOrEqual(0.6 - 1e-9);
      expect(s.ry / s.rx).toBeLessThanOrEqual(0.9 + 1e-9);
      expect(s.ryK).toBeUndefined();
      expect(s.rot).toBeGreaterThanOrEqual(0);
      expect(s.rot).toBeLessThan(180);
      expect(s.roughness).toBe(0.35);
      expect(s.octaves).toBe(3);
      expect(Number.isInteger(s.seed)).toBe(true); // a blob gets its own seed per instance
      seen.add(s.seed);
    }
    expect(seen.size).toBeGreaterThan(150);
  });

  it('is deterministic for the same stream, and does not touch the template', () => {
    const shape = { type: 'blob', rx: [10, 20], ry: [5, 9], rot: [0, 90] };
    const frozen = JSON.stringify(shape);
    const a = concretise(shape, createRng('x'));
    const b = concretise(shape, createRng('x'));
    expect(a).toEqual(b);
    expect(JSON.stringify(shape)).toBe(frozen);
  });

  it('an array that IS the value of a property is not a range (massif satSize / satReach, points, path, at)', () => {
    const rng = createRng('arrays');
    const s = concretise({ type: 'massif', rx: [70, 110], ry: [50, 80], satSize: [0.4, 0.6], satReach: [0.5, 0.8], satellites: 3 }, rng);
    expect(s.satSize).toEqual([0.4, 0.6]);
    expect(s.satReach).toEqual([0.5, 0.8]);
    expect(s.rx).toBeGreaterThanOrEqual(70);
    expect(Number.isInteger(s.seed)).toBe(true);
    const p = concretise({ type: 'points', points: [[0, 0], [10, 0], [5, 8]] }, rng);
    expect(p.points).toEqual([[0, 0], [10, 0], [5, 8]]);
    expect(p.seed).toBeUndefined(); // no seed on a type that has none
    expect(concretise({ type: 'ellipse', at: [3, 4], rx: 5, ry: 6 }, rng).at).toEqual([3, 4]);
  });

  it('recurses into of / a / b and gives every seeded shape its own seed (ragged of a blob: two seeds)', () => {
    const rng = createRng('nested');
    const s = concretise({ type: 'ragged', of: { type: 'blob', rx: [20, 40], ry: 20 }, amp: [4, 8], scale: 30 }, rng);
    expect(s.amp).toBeGreaterThanOrEqual(4);
    expect(s.of.rx).toBeGreaterThanOrEqual(20);
    expect(Number.isInteger(s.seed)).toBe(true);
    expect(Number.isInteger(s.of.seed)).toBe(true);
    const u = concretise({ type: 'boolean', op: 'union', a: [{ type: 'ellipse', rx: [10, 20], ry: 10 }], b: [{ type: 'rect', w: [5, 9], h: 4 }] }, rng);
    expect(u.a[0].rx).toBeGreaterThanOrEqual(10);
    expect(u.b[0].w).toBeGreaterThanOrEqual(5);
    expect(concretise('@ref', rng)).toBe('@ref');
  });

  it('a seed the template gives is kept (one fixed outline for every instance)', () => {
    expect(concretise({ type: 'blob', rx: [10, 20], ry: 8, seed: 5 }, createRng('s')).seed).toBe(5);
  });

  it('representative replaces ranges by their middle, "any" by 0, and keeps a stand-in seed', () => {
    expect(representative({ type: 'blob', rx: [20, 40], ryK: [0.5, 1], rot: 'any' })).toEqual({ type: 'blob', rx: 30, ry: 22.5, rot: 0, seed: 1 });
  });

  it('atOrigin gives centred shapes without a centre the centre 0,0, also nested; explicit centres stay', () => {
    expect(atOrigin({ type: 'ellipse', rx: 5, ry: 4 })).toMatchObject({ cx: 0, cy: 0 });
    expect(atOrigin({ type: 'ellipse', at: [3, 3], rx: 5, ry: 4 }).cx).toBeUndefined();
    expect(atOrigin({ type: 'ellipse', cx: 9, cy: 9, rx: 5, ry: 4 })).toMatchObject({ cx: 9, cy: 9 });
    const nested = atOrigin({ type: 'ragged', of: { type: 'boolean', op: 'union', a: [{ type: 'ellipse', rx: 5, ry: 4 }, { type: 'rect', cx: 10, cy: 0, w: 4, h: 4 }], b: [{ type: 'blob', r: 5 }] }, amp: 2 });
    expect(nested.of.a[0]).toMatchObject({ cx: 0, cy: 0 });
    expect(nested.of.a[1]).toMatchObject({ cx: 10, cy: 0 });
    expect(nested.of.b[0]).toMatchObject({ cx: 0, cy: 0 });
    expect(atOrigin({ type: 'points', points: [[0, 0], [5, 0], [0, 5]] })).toEqual({ type: 'points', points: [[0, 0], [5, 0], [0, 5]] });
    expect(atOrigin('@x')).toBe('@x');
  });
});

describe('picks', () => {
  it('pickTemplate follows the weights', () => {
    const t = [{ weight: 9, id: 'a' }, { weight: 1, id: 'b' }];
    const rng = createRng('weights');
    let a = 0;
    for (let i = 0; i < 4000; i++) if (pickTemplate(t, rng).id === 'a') a++;
    expect(a / 4000).toBeGreaterThan(0.86);
    expect(a / 4000).toBeLessThan(0.94);
    expect(pickTemplate([{ weight: 1, id: 'only' }], rng).id).toBe('only');
  });

  it('preparePalette passes strings, lists and mixes through; { base, variants, spread } becomes close shades of one colour', () => {
    expect(preparePalette(undefined)).toBeUndefined();
    expect(preparePalette('#112233')).toBe('#112233');
    const list = ['#111111', '#222222'];
    expect(preparePalette(list)).toBe(list);
    const mix = { from: '#000000', to: '#ffffff' };
    expect(preparePalette(mix)).toBe(mix);
    const shades = preparePalette({ base: '#6a6054', variants: 3, spread: 3 });
    expect(shades).toHaveLength(3);
    expect(new Set(shades).size).toBe(3);
    expect(shades[1]).toBe('#6a6054');
    for (let i = 1; i < 3; i++) {
      const d = deltaE(parseColor(shades[i - 1]), parseColor(shades[i]));
      expect(d).toBeGreaterThan(2);
      expect(d).toBeLessThan(4); // "close greys": a visible but small step
    }
    const lightness = shades.map((c) => rgbToOklab(parseColor(c))[0]);
    expect(lightness[0]).toBeLessThan(lightness[1]);
    expect(lightness[1]).toBeLessThan(lightness[2]);
    expect(preparePalette({ base: '#6a6054' })).toHaveLength(3);
  });

  it('preparePalette keeps the base colour exactly in the middle of an odd count (whatever the colour)', () => {
    const rng = createRng('exact-centre');
    const extremes = ['#000000', '#010101', '#ffffff', '#fefefe']; // the lightness clamp of shiftLightness would move these
    for (let i = 0; i < 300 + extremes.length; i++) {
      const base = extremes[i] ?? `#${[0, 0, 0].map(() => rng.int(0, 255).toString(16).padStart(2, '0')).join('')}`;
      expect(preparePalette({ base, variants: 3, spread: 3 })[1]).toBe(base);
      expect(preparePalette({ base, variants: 5 })[2]).toBe(base);
    }
  });

  it('pickColor: a string as is; a list random / cycle / noise; a mix in between', () => {
    const rng = createRng('color');
    expect(pickColor(undefined, undefined, 0, rng, 0)).toBeUndefined();
    expect(pickColor('#abcdef', undefined, 0, rng, 0)).toBe('#abcdef');
    const list = ['#111111', '#222222', '#333333'];
    expect(pickColor(list, 'cycle', 4, rng, 0)).toBe('#222222');
    expect(pickColor(list, 'noise', 0, rng, -1)).toBe('#111111');
    expect(pickColor(list, 'noise', 0, rng, 0)).toBe('#222222');
    expect(pickColor(list, 'noise', 0, rng, 1)).toBe('#333333');
    const seen = new Set();
    for (let i = 0; i < 60; i++) seen.add(pickColor(list, 'random', i, rng, 0));
    expect(seen.size).toBe(3);
    const mix = { from: '#000000', to: '#ffffff' };
    expect(pickColor(mix, 'noise', 0, rng, -1)).toBe('#000000');
    expect(pickColor(mix, 'noise', 0, rng, 1)).toBe('#ffffff');
    expect(pickColor(mix, 'noise', 0, rng, 0)).toBe('#808080');
    const r = pickColor(mix, 'random', 0, rng, 0);
    expect(r).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('checkTemplate', () => {
  const blob = { kind: 'polygon', shape: { type: 'blob', rx: [10, 20], ryK: [0.5, 0.9], rot: 'any' }, color: '#6a6054' };

  it('accepts every kind in its proper form', () => {
    expect(errorsOf(blob)).toEqual([]);
    expect(errorsOf({ kind: 'colorZone', shape: { type: 'ellipse', rx: [30, 60], ry: 20 }, color: ['#111111', '#222222'], colorBy: 'noise' })).toEqual([]);
    expect(errorsOf({ kind: 'rect', w: [10, 30], h: 4, rot: 'any', color: '#555555', obstacleKind: 'Crate' })).toEqual([]);
    expect(errorsOf({ kind: 'point', pointKind: 'Marker' })).toEqual([]);
    expect(errorsOf({ kind: 'zone', shape: { type: 'blob', rx: [60, 80], ry: 50 }, zoneKind: 'Meadow', color: '#445566' })).toEqual([]);
    expect(errorsOf({ ...blob, color: { base: '#6a6054', variants: 3, spread: 3 } })).toEqual([]);
    expect(errorsOf({ ...blob, color: { from: '#6a6054', to: '#756b5e' }, colorBy: 'noise' })).toEqual([]);
    expect(errorsOf({ ...blob, name: 'Rock {n}' })).toEqual([]);
    expect(TEMPLATE_KINDS).toEqual(['polygon', 'rect', 'colorZone', 'point', 'zone', 'decor']);
    expect(classOf('polygon')).toBe('obstacle');
    expect(classOf('rect')).toBe('obstacle');
    expect(classOf('zone')).toBe('zone');
  });

  it('the shape is checked as a real ShapeSpec (path-qualified), ranges and all', () => {
    expect(errorsOf({ kind: 'polygon', color: '#111111' }).join()).toMatch(/needs a "shape"/);
    expect(errorsOf({ kind: 'polygon', shape: { type: 'blob', rx: [10, 20] } }).join()).toMatch(/template\.shape/); // blob needs r or rx + ry
    expect(errorsOf({ kind: 'polygon', shape: { type: 'nope' } }).join()).toMatch(/unknown shape type/);
    expect(errorsOf({ kind: 'polygon', shape: { type: 'ellipse', rx: ['a', 20], ry: 5 } }).join()).toMatch(/template\.shape\.rx/);
  });

  it('rect needs w and h, checks ranges (min <= max, positive), and refuses a shape', () => {
    expect(errorsOf({ kind: 'rect', w: 10 }).join()).toMatch(/needs "w" and "h"/);
    expect(errorsOf({ kind: 'rect', w: [30, 10], h: 4 }).join()).toMatch(/min <= max/);
    expect(errorsOf({ kind: 'rect', w: 0, h: 4 }).join()).toMatch(/template\.w/);
    expect(errorsOf({ kind: 'rect', w: 5, h: 4, rot: 'sideways' }).join()).toMatch(/template\.rot/);
    expect(errorsOf({ kind: 'rect', w: 5, h: 4, shape: { type: 'blob', r: 3 } }).join()).toMatch(/no "shape"/);
  });

  it('point needs pointKind, has no geometry or colour; kind labels belong to their kind', () => {
    expect(errorsOf({ kind: 'point' }).join()).toMatch(/pointKind/);
    expect(errorsOf({ kind: 'point', pointKind: 'M', color: '#111111' }).join()).toMatch(/no colour/);
    expect(errorsOf({ kind: 'point', pointKind: 'M', w: 3 }).join()).toMatch(/no geometry/);
    expect(errorsOf({ ...blob, pointKind: 'M' }).join()).toMatch(/belongs to a point/);
    expect(errorsOf({ ...blob, zoneKind: 'M' }).join()).toMatch(/belongs to a zone/);
    expect(errorsOf({ kind: 'colorZone', shape: blob.shape, obstacleKind: 'Rock' }).join()).toMatch(/obstacleKind belongs/);
    expect(errorsOf({ kind: 'colorZone', shape: blob.shape, invisible: true }).join()).toMatch(/obstacle flag/);
    expect(errorsOf({ ...blob, w: 4 }).join()).toMatch(/belongs to a rect/);
  });

  it('colours: hex only, a mix needs both ends, a palette takes base / variants / spread, colorBy needs a list', () => {
    expect(errorsOf({ ...blob, color: 'red' }).join()).toMatch(/hex colour/);
    expect(errorsOf({ ...blob, color: [] }).join()).toMatch(/at least one/);
    expect(errorsOf({ ...blob, color: ['#111111', 'x'] }).join()).toMatch(/template\.color\[1\]/);
    expect(errorsOf({ ...blob, color: { from: '#111111' } }).join()).toMatch(/template\.color\.to/);
    expect(errorsOf({ ...blob, color: { base: '#111111', variants: 1 } }).join()).toMatch(/variants/);
    expect(errorsOf({ ...blob, color: { base: '#111111', spread: 0 } }).join()).toMatch(/spread/);
    expect(errorsOf({ ...blob, color: { base: '#111111', hue: 3 } }).join()).toMatch(/hue/);
    expect(errorsOf({ ...blob, color: 7 }).join()).toMatch(/a colour is/);
    expect(errorsOf({ ...blob, colorBy: 'noise' }).join()).toMatch(/list or a \{ from, to \} mix/);
    expect(errorsOf({ kind: 'polygon', shape: blob.shape, colorBy: 'noise' }).join()).toMatch(/needs a colour/);
  });

  it('a name pattern needs {n}', () => {
    expect(errorsOf({ ...blob, name: 'Rock' }).join()).toMatch(/\{n\}/);
  });
});
