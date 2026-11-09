import { describe, it, expect } from 'vitest';
import { editDistance, closestName } from '../lib/kernel/suggest.js';

describe('suggest: did you mean', () => {
  it('editDistance is the Levenshtein distance', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('same', 'same')).toBe(0);
    expect(editDistance('colour', 'color')).toBe(1);
  });

  it('closestName: a case-insensitive match always wins, a near miss within the limit is offered, a far one is not', () => {
    const names = ['Spawn', 'Camp A', 'Camp B', 'north-gate'];
    expect(closestName('spawn', names)).toBe('Spawn');
    expect(closestName('Spwan', names)).toBe('Spawn'); // distance 2, 5 characters
    expect(closestName('Camp C', names)).toBe('Camp A'); // the first of equally close names
    expect(closestName('north-gat', names)).toBe('north-gate');
    expect(closestName('Zzzzzz', names)).toBeNull();
    expect(closestName('Spawn', names)).toBeNull(); // an exact hit is no suggestion
    expect(closestName('abc', ['xyz'])).toBeNull();
    expect(closestName('ab', ['ac'])).toBe('ac'); // short names allow one edit
    expect(closestName('ab', ['cd'])).toBeNull();
  });

  it('closestName takes any iterable, ignores non-strings, and honours maxDistance', () => {
    expect(closestName('rect.ad', new Set(['rect.add', 7, null]))).toBe('rect.add');
    expect(closestName('wall.add', ['rect.add'], { maxDistance: 3 })).toBeNull();
    expect(closestName('wall.add', ['rect.add'], { maxDistance: 4 })).toBe('rect.add');
  });
});
