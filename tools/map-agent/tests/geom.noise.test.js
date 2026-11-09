// geom/noise.js: seeded, position-based gradient noise (pure functions of seed and position).

import { describe, it, expect } from 'vitest';
import { makeNoise, hash01, smoothstep } from '../lib/geom/noise.js';

describe('makeNoise', () => {
  it('is a pure function of (seed, position): same values in any call order, for a number or a string seed', () => {
    const a = makeNoise(7);
    const b = makeNoise(7);
    const first = [a.n2(0.3, 0.7), a.fbm2(3, 12.5, -4.2), a.n1(5.5), a.fbm1(2, -3.3)];
    // evaluate other points in between: no hidden stream state
    for (let i = 0; i < 50; i++) b.n2(i * 1.1, i * 0.7);
    expect([b.n2(0.3, 0.7), b.fbm2(3, 12.5, -4.2), b.n1(5.5), b.fbm1(2, -3.3)]).toEqual(first);
    expect(makeNoise('organic:7').n2(1.5, 2.5)).toBe(makeNoise('organic:7').n2(1.5, 2.5));
    expect(makeNoise('organic:7').n2(1.5, 2.5)).not.toBe(makeNoise('organic:8').n2(1.5, 2.5));
  });

  it('different seeds give different fields', () => {
    const a = makeNoise(1);
    const b = makeNoise(2);
    let same = 0;
    for (let i = 0; i < 200; i++) if (Math.abs(a.n2(i * 0.37 + 0.1, i * 0.21 + 0.3) - b.n2(i * 0.37 + 0.1, i * 0.21 + 0.3)) < 1e-9) same++;
    expect(same).toBeLessThan(5);
  });

  it('stays within [-1, 1], is centred near 0 and actually varies', () => {
    const n = makeNoise('range');
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    const N = 20000;
    for (let i = 0; i < N; i++) {
      const v = n.n2((i % 141) * 0.43 + 0.17, Math.floor(i / 141) * 0.43 + 0.29);
      min = Math.min(min, v);
      max = Math.max(max, v);
      sum += v;
    }
    expect(min).toBeGreaterThanOrEqual(-1);
    expect(max).toBeLessThanOrEqual(1);
    expect(min).toBeLessThan(-0.5);
    expect(max).toBeGreaterThan(0.5);
    expect(Math.abs(sum / N)).toBeLessThan(0.05);
    for (let o = 1; o <= 5; o++) {
      for (let i = 0; i < 200; i++) {
        const v = n.fbm2(o, i * 0.77, i * 0.31);
        expect(Math.abs(v)).toBeLessThanOrEqual(1);
        expect(Math.abs(n.fbm1(o, i * 0.77))).toBeLessThanOrEqual(1);
      }
    }
  });

  it('is continuous: a tiny step moves the value by a tiny amount (also across lattice lines and negative coordinates)', () => {
    const n = makeNoise(99);
    for (let i = 0; i < 2000; i++) {
      const x = (i - 1000) * 0.0377;
      const y = (i % 91) * 0.113 - 5;
      const d = 1e-4;
      expect(Math.abs(n.n2(x + d, y) - n.n2(x, y))).toBeLessThan(0.01);
      expect(Math.abs(n.n2(x, y + d) - n.n2(x, y))).toBeLessThan(0.01);
      expect(Math.abs(n.fbm1(3, x + d) - n.fbm1(3, x))).toBeLessThan(0.01);
    }
  });

  it('has features about one unit wide: values at 0.2 apart are alike, values 3 units apart are unrelated', () => {
    const n = makeNoise('scale');
    let near = 0;
    let far = 0;
    const N = 2000;
    for (let i = 0; i < N; i++) {
      const x = i * 0.9137 + 0.3;
      const y = i * 0.4411 + 0.6;
      near += Math.abs(n.n2(x, y) - n.n2(x + 0.2, y));
      far += Math.abs(n.n2(x, y) - n.n2(x + 3.1, y + 2.7));
    }
    expect(near / N).toBeLessThan(0.2);
    expect(far / N).toBeGreaterThan(0.3);
  });

  it('octaves add detail without leaving the range: more octaves = a rougher curve', () => {
    const n = makeNoise('oct');
    const roughness = (o) => {
      let s = 0;
      for (let i = 0; i < 1000; i++) s += Math.abs(n.fbm1(o, i * 0.05 + 0.2) - n.fbm1(o, (i + 1) * 0.05 + 0.2));
      return s;
    };
    expect(roughness(4)).toBeGreaterThan(roughness(1));
  });
});

describe('hash01', () => {
  it('is deterministic, in [0, 1) and well spread', () => {
    expect(hash01(5, 3, -9)).toBe(hash01(5, 3, -9));
    expect(hash01(5, 3, -9)).not.toBe(hash01(5, 3, -8));
    expect(hash01(5, 3, -9)).not.toBe(hash01(6, 3, -9));
    let min = 1;
    let max = 0;
    for (let i = 0; i < 5000; i++) {
      const v = hash01(1, i, i * 7 - 300);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      min = Math.min(min, v);
      max = Math.max(max, v);
    }
    expect(min).toBeLessThan(0.02);
    expect(max).toBeGreaterThan(0.98);
  });
});

describe('smoothstep', () => {
  it('0 below the ramp, 1 above it, the S curve in between (0.5 in the middle, symmetric, monotone)', () => {
    expect(smoothstep(0, 10, -3)).toBe(0);
    expect(smoothstep(0, 10, 15)).toBe(1);
    expect(smoothstep(0, 10, 5)).toBe(0.5);
    expect(smoothstep(0, 10, 2) + smoothstep(0, 10, 8)).toBeCloseTo(1, 12);
    let last = -1;
    for (let x = 0; x <= 10; x += 0.5) {
      expect(smoothstep(0, 10, x)).toBeGreaterThanOrEqual(last);
      last = smoothstep(0, 10, x);
    }
    expect(smoothstep(0, 1, 0.25)).toBeCloseTo(0.15625, 12); // t * t * (3 - 2t)
  });
});
