// shapes/common.js: tube beads and chunks, edge windows, the organic noise seeds (the rounding-safe finish and roughenRegions: tests/geom.finish.test.js).

import { describe, it, expect } from 'vitest';
import { organicNoises, tubeAlong, tubeRegions, windowWeight, checkWindow, endProfile } from '../../../lib/ops/shapes/common.js';
import { makeNoise } from '../../../lib/geom/noise.js';
import { area, totalArea, toRegion, regularPolygon } from '../../../lib/geom/poly.js';
import { makeCtx, emptyModel } from '../helpers.js';

const rectRegion = (cx, cy, w, h) => toRegion([{ x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 }]);

describe('tubes', () => {
  const line = [{ x: 0, y: 0 }, { x: 1000, y: 0 }];

  it('tubeAlong: constant width without waver/taper, pointed ends with taper 1, no ends on a closed ring', () => {
    const flat = tubeAlong(line, { width: 100, taper: 0, waver: 0, waverScale: 200, noise: makeNoise(1) });
    for (const b of flat) expect(b.r).toBeCloseTo(50, 9);
    const pointed = tubeAlong(line, { width: 100, taper: 1, waver: 0, waverScale: 200, noise: makeNoise(1) });
    expect(pointed[0].r).toBeCloseTo(0, 6);
    expect(pointed.at(-1).r).toBeCloseTo(0, 6);
    expect(pointed[Math.floor(pointed.length / 2)].r).toBeCloseTo(50, 6);
    const ring = tubeAlong(regularPolygon({ cx: 0, cy: 0, r: 300, sides: 20 }), { width: 100, taper: 1, waver: 0, waverScale: 200, noise: makeNoise(1), closed: true });
    for (const b of ring) expect(b.r).toBeCloseTo(50, 9);
    const wavy = tubeAlong(line, { width: 100, taper: 0, waver: 0.5, waverScale: 200, noise: makeNoise(1) });
    expect(Math.max(...wavy.map((b) => b.r))).toBeGreaterThan(55);
    expect(Math.min(...wavy.map((b) => b.r))).toBeLessThan(45);
    expect(Math.min(...wavy.map((b) => b.r))).toBeGreaterThanOrEqual(50 * 0.25);
  });

  it('tubeRegions chunks a long tube by maxSpan: several finished pieces, each within the vertex limit, overlapping their neighbours', () => {
    const long = [{ x: 0, y: 0 }, { x: 4000, y: 0 }];
    const beads = tubeAlong(long, { width: 140, taper: 0.3, waver: 0.2, waverScale: 300, noise: makeNoise(3) });
    const pieces = tubeRegions(beads, { maxSpan: 1100, rough: 8, roughScale: 60, noise: makeNoise(4) });
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    for (const ex of pieces) expect(ex.points.length).toBeLessThanOrEqual(240);
    const total = totalArea(pieces);
    expect(total).toBeGreaterThan(4000 * 140 * 0.6);
    // neighbouring pieces overlap, so no gap opens between them: sum of areas > area of the union
    const xs = pieces.map((ex) => [Math.min(...ex.points.map((p) => p.x)), Math.max(...ex.points.map((p) => p.x))]).sort((a, b) => a[0] - b[0]);
    for (let i = 0; i + 1 < xs.length; i++) expect(xs[i + 1][0]).toBeLessThan(xs[i][1]);
    expect(tubeRegions(beads.slice(0, 5), { maxSpan: 1100 }).length).toBeLessThanOrEqual(1);
  });

  it('profile helpers', () => {
    expect(endProfile(0.5, 0.8)).toBe(1);
    expect(endProfile(0, 1)).toBe(0);
    expect(endProfile(0, 0)).toBe(1);
    expect(endProfile(0.15, 0.5)).toBeGreaterThan(0.5);
  });
});

describe('windowWeight', () => {
  const ctx = makeCtx(emptyModel());
  const w = (windows, centre = { x: 0, y: 0 }) => windowWeight(ctx, windows, 'window', centre);
  const at = (deg, r = 100) => ({ x: Math.cos((deg * Math.PI) / 180) * r, y: Math.sin((deg * Math.PI) / 180) * r });

  it('no windows means the whole edge', () => {
    expect(w(undefined)(at(10))).toBe(1);
    expect(w([])(at(200))).toBe(1);
  });

  it('an angular window: 1 inside, 0 outside, a smooth ramp of `feather` degrees at both ends; angles run clockwise on screen', () => {
    const f = w({ from: 0, to: 90, feather: 20 });
    expect(f(at(45))).toBe(1);
    expect(f(at(10))).toBeGreaterThan(0.2);
    expect(f(at(10))).toBeLessThan(0.8);
    expect(f(at(0.5))).toBeLessThan(0.05);
    expect(f(at(91))).toBe(0);
    expect(f(at(200))).toBe(0);
    expect(f(at(-30))).toBe(0);
    // 90 is south (y down): a window 0..90 contains (100, 100) and not (100, -100)
    expect(f({ x: 100, y: 100 })).toBe(1);
    expect(f({ x: 100, y: -100 })).toBe(0);
  });

  it('wraps over 360, unions with arrays, `around` moves the viewpoint', () => {
    const f = w({ from: 340, to: 20, feather: 0 });
    expect(f(at(0))).toBe(1);
    expect(f(at(350))).toBe(1);
    expect(f(at(15))).toBe(1);
    expect(f(at(180))).toBe(0);
    const two = w([{ from: 0, to: 30, feather: 0 }, { from: 180, to: 210, feather: 0 }]);
    expect(two(at(10))).toBe(1);
    expect(two(at(190))).toBe(1);
    expect(two(at(100))).toBe(0);
    const moved = w({ from: 0, to: 90, feather: 0, around: [1000, 0] });
    expect(moved({ x: 1100, y: 100 })).toBe(1);
    expect(moved({ x: 900, y: 100 })).toBe(0);
    expect(w({ from: 0, to: 90, feather: 0 }, { x: 1000, y: 0 })({ x: 1100, y: 100 })).toBe(1); // the fallback centre
  });

  it('a near-a-point window falls off smoothly towards its radius', () => {
    const f = w({ at: [500, 0], radius: 400, feather: 200 });
    expect(f({ x: 500, y: 0 })).toBe(1);
    expect(f({ x: 500 + 200, y: 0 })).toBe(1);
    expect(f({ x: 500 + 300, y: 0 })).toBeGreaterThan(0.1);
    expect(f({ x: 500 + 300, y: 0 })).toBeLessThan(0.9);
    expect(f({ x: 500 + 450, y: 0 })).toBe(0);
    const defaultFeather = w({ at: [0, 0], radius: 400 });
    expect(defaultFeather({ x: 150, y: 0 })).toBe(1);
    expect(defaultFeather({ x: 300, y: 0 })).toBeLessThan(1);
  });

  it('checkWindow explains what is wrong', () => {
    const msgs = (win) => {
      const errors = [];
      checkWindow(win, 'w', errors);
      return errors.map((e) => `${e.path}: ${e.message}`).join(' | ');
    };
    expect(msgs({ from: 0, to: 90 })).toBe('');
    expect(msgs({ at: [0, 0], radius: 100, feather: 10 })).toBe('');
    expect(msgs({ from: 0 })).toMatch(/needs numeric/);
    expect(msgs({ at: [0, 0] })).toMatch(/radius/);
    expect(msgs({ from: 0, to: 10, at: [0, 0], radius: 5 })).toMatch(/not both/);
    expect(msgs({ from: 0, to: 10, size: 3 })).toMatch(/w.size/);
    expect(msgs({ from: 0, to: 10, feather: -1 })).toMatch(/feather/);
    expect(msgs([1])).toMatch(/object/);
    expect(msgs({ at: 'nope', radius: 5 })).toMatch(/w.at/);
  });
});

describe('organicNoises', () => {
  const noiseAt = (n) => n.wave.n2(1.3, 2.7);
  it('a shape seed pins the fields (batch and op seeds do not matter), otherwise the op seed key and the place in the op decide', () => {
    const a = organicNoises(makeCtx(emptyModel(), { seedKey: 'A' }), { seed: 5 }, 'shape');
    const b = organicNoises(makeCtx(emptyModel(), { seedKey: 'B' }), { seed: 5 }, 'shape.of');
    expect(noiseAt(a)).toBe(noiseAt(b));
    expect(a.key).toBe('organic:5');
    const c = organicNoises(makeCtx(emptyModel(), { seedKey: 'A' }), {}, 'shape');
    const d = organicNoises(makeCtx(emptyModel(), { seedKey: 'B' }), {}, 'shape');
    const e = organicNoises(makeCtx(emptyModel(), { seedKey: 'A' }), {}, 'shape.of');
    expect(noiseAt(c)).not.toBe(noiseAt(d));
    expect(noiseAt(c)).not.toBe(noiseAt(e));
    expect(noiseAt(c)).toBe(noiseAt(organicNoises(makeCtx(emptyModel(), { seedKey: 'A' }), {}, 'shape')));
    expect(c.wave.n2(0.5, 0.5)).not.toBe(c.rough.n2(0.5, 0.5)); // two independent fields
    expect(organicNoises(makeCtx(emptyModel()), { seed: 5 }, 'shape', 'ragged').key).toBe('ragged:5');
  });
});
