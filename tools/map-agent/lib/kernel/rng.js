// Seeded, deterministic randomness. Everything in the toolkit that needs "random" numbers (blob
// territories, scatter, deterministic ids) goes through here so the same seed always reproduces the same
// output on every machine.

/**
 * mulberry32: a tiny 32-bit seeded PRNG. Returns a function producing floats in [0, 1).
 * This is a copy of the 8-line algorithm the editor uses privately in src/locations/voronoi.js (that
 * file is deliberately not imported: it is part of the out-of-scope Voronoi world code).
 * @param {number} seed any integer (taken as uint32)
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * FNV-1a 32-bit hash of a string, as a uint32 usable as a mulberry32 seed.
 * @param {string} str
 * @returns {number}
 */
export function seedFromString(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * @typedef {object} Rng
 * @property {() => number} next float in [0, 1)
 * @property {(min: number, max: number) => number} int integer in [min, max] (both inclusive)
 * @property {(min: number, max: number) => number} range float in [min, max)
 * @property {(p?: number) => boolean} chance true with probability p (default 0.5)
 * @property {<T>(arr: T[]) => T} pick one element (arr must be non-empty)
 * @property {<T>(arr: T[]) => T[]} shuffle returns a new shuffled copy (Fisher-Yates)
 */

/**
 * Convenience wrapper over mulberry32. `seed` may be a number or a string (hashed with seedFromString).
 * @param {number|string} seed
 * @returns {Rng}
 */
export function createRng(seed) {
  const next = mulberry32(typeof seed === 'string' ? seedFromString(seed) : seed);
  return {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    range: (min, max) => min + next() * (max - min),
    chance: (p = 0.5) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    shuffle: (arr) => {
      const out = [...arr];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
}
