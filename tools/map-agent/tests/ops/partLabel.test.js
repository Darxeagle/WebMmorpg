// ops/feature.js partLabel: ONE way to make a part label from a name (houses, camps, crossings), and PART_LABEL, the alphabet it must satisfy.

import { describe, it, expect } from 'vitest';
import { partLabel, PART_LABEL } from '../../lib/ops/feature.js';

describe('partLabel', () => {
  it('lower case, letters and digits, any other run is one dash, never starting or ending with a dash', () => {
    expect(partLabel('Ashen Bridge')).toBe('ashen-bridge');
    expect(partLabel('  Ashen   --  Bridge!! ')).toBe('ashen-bridge');
    expect(partLabel('Camp 7')).toBe('camp-7');
  });

  it('apostrophes vanish instead of splitting the word: the same name gives the same label in a settlement, a camp and a crossing', () => {
    expect(partLabel("Elder Maren's House")).toBe('elder-marens-house');
    expect(partLabel('St. Mary’s Ford!')).toBe('st-marys-ford');
  });

  it('accents are dropped, other scripts leave nothing: the fallback answers', () => {
    expect(partLabel('Café Menage')).toBe('cafe-menage');
    expect(partLabel('Брод')).toBe('');
    expect(partLabel('Брод', { fallback: 'camp' })).toBe('camp');
    expect(partLabel('', { fallback: 'b3' })).toBe('b3');
  });

  it('at most max characters (default 32), and the cut never leaves a trailing dash', () => {
    expect(partLabel('x'.repeat(40))).toBe('x'.repeat(32));
    expect(partLabel('x'.repeat(40), { max: 24 })).toBe('x'.repeat(24));
    expect(partLabel('ab-'.repeat(20)).length).toBeLessThanOrEqual(32);
    expect(partLabel('ab-'.repeat(20)).endsWith('-')).toBe(false);
  });

  it('with used the label is unique (-2, -3 ...) and recorded; the number always fits in max', () => {
    const used = new Set();
    expect(partLabel('Smithy', { used })).toBe('smithy');
    expect(partLabel('Smithy', { used })).toBe('smithy-2');
    expect(partLabel('smithy', { used })).toBe('smithy-3');
    expect([...used]).toEqual(['smithy', 'smithy-2', 'smithy-3']);
    const long = 'y'.repeat(30);
    expect(partLabel(long, { used })).toBe('y'.repeat(30));
    const second = partLabel(long, { used });
    expect(second).toBe(`${'y'.repeat(28)}-2`);
    expect(second.length).toBeLessThanOrEqual(32);
    const house = new Set();
    partLabel('x'.repeat(30), { max: 24, used: house });
    expect(partLabel('x'.repeat(30), { max: 24, used: house })).toBe(`${'x'.repeat(20)}-2`);
  });

  it('every label it makes (non-empty) satisfies PART_LABEL, which is what ctx.part accepts', () => {
    for (const name of ["Elder Maren's House", 'Kuznya #2', 'x'.repeat(100), '9 lives', 'A_B-c']) {
      const label = partLabel(name);
      expect(label, name).toMatch(PART_LABEL);
    }
    expect(PART_LABEL.test('')).toBe(false);
    expect(PART_LABEL.test('-a')).toBe(false);
    expect(PART_LABEL.test('a'.repeat(33))).toBe(false);
  });
});
