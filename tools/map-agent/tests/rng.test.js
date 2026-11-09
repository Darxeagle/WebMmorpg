import { describe, it, expect } from 'vitest';
import { mulberry32, seedFromString, createRng } from '../lib/kernel/rng.js';

describe('rng', () => {
  it('mulberry32 is deterministic and matches the known first outputs', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const seq = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(seq);
    expect(seq.every((v) => v >= 0 && v < 1)).toBe(true);
    // pin the algorithm (the editor's voronoi.js copy): a change here would silently change every blob
    expect(mulberry32(1)()).toBeCloseTo(0.6270739405881613, 12);
  });

  it('different seeds give different sequences', () => {
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it('seedFromString is stable, uint32 and sensitive to the input', () => {
    expect(seedFromString('abc')).toBe(seedFromString('abc'));
    expect(seedFromString('abc')).not.toBe(seedFromString('abd'));
    const s = seedFromString('hello world');
    expect(Number.isInteger(s) && s >= 0 && s <= 0xffffffff).toBe(true);
    expect(seedFromString('')).toBe(0x811c9dc5);
  });

  it('createRng helpers are deterministic for a seed (number or string)', () => {
    const run = (seed) => {
      const r = createRng(seed);
      return [r.next(), r.int(1, 6), r.range(10, 20), r.chance(0.5), r.pick(['a', 'b', 'c']), r.shuffle([1, 2, 3, 4, 5])];
    };
    expect(run(7)).toEqual(run(7));
    expect(run('seven')).toEqual(run('seven'));
    expect(run(7)).not.toEqual(run(8));
  });

  it('int() covers its inclusive range and shuffle is a permutation', () => {
    const r = createRng(3);
    const seen = new Set(Array.from({ length: 400 }, () => r.int(1, 4)));
    expect([...seen].sort()).toEqual([1, 2, 3, 4]);
    const input = [1, 2, 3, 4, 5, 6];
    const shuffled = r.shuffle(input);
    expect([...shuffled].sort()).toEqual(input);
    expect(input).toEqual([1, 2, 3, 4, 5, 6]); // input untouched
  });
});
