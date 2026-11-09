// Seeded, position-based gradient noise. OWNER: G1.
//
// Every function is a PURE function of (seed, coordinates): no stream state, so the value at a point never depends on what was generated
// before. That is what makes a domain warp continuous across shapes (two shapes with the same seed deform consistently), a density
// field independent of the order of ops, and a re-roll of one op move only that op. No Math.random, no Date.
//
//   makeNoise(seed) -> { n1(x), n2(x, y), fbm1(octaves, x), fbm2(octaves, x, y) }
//     seed     a number (taken as uint32) or a string (hashed with kernel/rng seedFromString)
//     n1/n2    smooth gradient noise, about [-1, 1] (clamped), mean ~0; features are about 1 unit wide: divide world coordinates by the
//              wavelength you want ("n2(x / 600, y / 600)" has blobs about 600 units across)
//     fbm1/2   `octaves` layers (each twice the frequency and half the amplitude), normalised back to about [-1, 1]
//   hash01(seed, x, y) -> [0, 1)   a deterministic hash of an integer lattice point (for per-cell randomness)

import { seedFromString } from '../kernel/rng.js';

/** 0 below a, 1 above b, the smooth S curve t * t * (3 - 2t) in between (no kink where a ramp starts or ends). */
export const smoothstep = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * @param {number} seed uint32
 * @param {number} x integer
 * @param {number} y integer
 * @returns {number} [0, 1)
 */
export function hash01(seed, x, y) {
  let h = (seed ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;
/** Per-octave offset so the layers of an fbm do not line up on the lattice. */
const OCTAVE_SHIFT = 17.31;

/**
 * @param {number|string} seed
 * @returns {{ n1: (x: number) => number, n2: (x: number, y: number) => number, fbm1: (octaves: number, x: number) => number, fbm2: (octaves: number, x: number, y: number) => number }}
 */
export function makeNoise(seed) {
  const s = typeof seed === 'string' ? seedFromString(seed) : seed >>> 0;
  const grad = (ix, iy, dx, dy) => {
    const a = hash01(s, ix, iy) * 2 * Math.PI;
    return Math.cos(a) * dx + Math.sin(a) * dy;
  };
  const n2 = (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const u = fade(fx);
    const v = fade(fy);
    const v00 = grad(ix, iy, fx, fy);
    const v10 = grad(ix + 1, iy, fx - 1, fy);
    const v01 = grad(ix, iy + 1, fx, fy - 1);
    const v11 = grad(ix + 1, iy + 1, fx - 1, fy - 1);
    return Math.max(-1, Math.min(1, lerp(lerp(v00, v10, u), lerp(v01, v11, u), v) * 1.41));
  };
  // a line through the 2D field (y fixed in the middle of a lattice row), so n1 is exactly as smooth as n2
  const n1 = (x) => n2(x, 0.5);
  const fbm1 = (octaves, x) => {
    let amp = 1;
    let total = 0;
    let sum = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * n1(x * f + o * OCTAVE_SHIFT);
      total += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / total;
  };
  const fbm2 = (octaves, x, y) => {
    let amp = 1;
    let total = 0;
    let sum = 0;
    let f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * n2(x * f + o * OCTAVE_SHIFT, y * f + o * OCTAVE_SHIFT);
      total += amp;
      amp *= 0.5;
      f *= 2;
    }
    return sum / total;
  };
  return { n1, n2, fbm1, fbm2 };
}
