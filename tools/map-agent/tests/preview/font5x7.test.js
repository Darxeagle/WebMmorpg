import { describe, it, expect } from 'vitest';
import { GLYPHS, FIRST_CHAR, LAST_CHAR, ADVANCE, glyphFor, textWidth, textHeight, drawableChars, clipText, forEachTextPixel } from '../../lib/render/font5x7.js';

describe('font5x7', () => {
  it('has a glyph for every printable ASCII character (0x20..0x7E), 5 columns of 7 bits each', () => {
    expect(GLYPHS).toHaveLength(LAST_CHAR - FIRST_CHAR + 1);
    expect(GLYPHS).toHaveLength(95);
    for (let code = FIRST_CHAR; code <= LAST_CHAR; code++) {
      const g = glyphFor(String.fromCharCode(code));
      expect(g, `0x${code.toString(16)}`).toHaveLength(5);
      for (const col of g) {
        expect(Number.isInteger(col)).toBe(true);
        expect(col).toBeGreaterThanOrEqual(0);
        expect(col).toBeLessThanOrEqual(0x7f);
      }
      if (code !== 0x20) expect(g.some((c) => c !== 0), `0x${code.toString(16)} is blank`).toBe(true);
    }
    expect(glyphFor(' ').every((c) => c === 0)).toBe(true);
  });

  it('every non-space glyph is distinct from all others', () => {
    const seen = new Map();
    for (let code = FIRST_CHAR + 1; code <= LAST_CHAR; code++) {
      const key = glyphFor(String.fromCharCode(code)).join(',');
      expect(seen.get(key), `${String.fromCharCode(code)} duplicates ${seen.get(key)}`).toBeUndefined();
      seen.set(key, String.fromCharCode(code));
    }
  });

  it('digits and a few letters have the classic shapes (spot check of the table)', () => {
    expect(glyphFor('0')).toEqual([0x3e, 0x51, 0x49, 0x45, 0x3e]);
    expect(glyphFor('A')).toEqual([0x7e, 0x11, 0x11, 0x11, 0x7e]);
    expect(glyphFor('-')).toEqual([0x08, 0x08, 0x08, 0x08, 0x08]);
    expect(glyphFor('.')).toEqual([0x00, 0x60, 0x60, 0x00, 0x00]);
  });

  it('non-ASCII characters and controls are drawn as ? (tab/newline as a space); code points count once', () => {
    expect(drawableChars('aéЖ\u{1F600}b')).toEqual(['a', '?', '?', '?', 'b']);
    expect(drawableChars('a\tb\nc')).toEqual(['a', ' ', 'b', ' ', 'c']);
    expect(drawableChars('Café').join('')).toBe('Caf?');
    expect(glyphFor('Ж')).toEqual(glyphFor('?'));
    expect(glyphFor('')).toEqual(glyphFor('?'));
    expect(glyphFor('\u0007')).toEqual(glyphFor('?'));
    expect(drawableChars(undefined)).toEqual([]);
    expect(drawableChars(null)).toEqual([]);
  });

  it('text width is (6 * chars - 1) * scale, 0 for the empty string; height is 7 * scale', () => {
    expect(ADVANCE).toBe(6);
    expect(textWidth('')).toBe(0);
    expect(textWidth('A')).toBe(5);
    expect(textWidth('ABC')).toBe(17);
    expect(textWidth('ABC', 2)).toBe(34);
    expect(textWidth('ЖЖ')).toBe(11);
    expect(textHeight()).toBe(7);
    expect(textHeight(3)).toBe(21);
  });

  it('clipText shortens with ".." and leaves short text alone', () => {
    expect(clipText('Spawn', 10)).toBe('Spawn');
    expect(clipText('Outskirts Quartermaster Home', 12)).toBe('Outskirts ..');
    expect(clipText('abcdef', 2)).toBe('ab');
    expect(clipText('abcdef', 0)).toBe('');
    expect(clipText('Café Bar', 5)).toBe('Caf..');
  });

  it('forEachTextPixel plots inside the text box only, at integer scales', () => {
    for (const scale of [1, 2, 3]) {
      const pts = [];
      forEachTextPixel('Hi!', 10, 20, scale, (x, y) => pts.push([x, y]));
      expect(pts.length).toBeGreaterThan(0);
      const w = textWidth('Hi!', scale);
      const h = textHeight(scale);
      for (const [x, y] of pts) {
        expect(x).toBeGreaterThanOrEqual(10);
        expect(x).toBeLessThan(10 + w);
        expect(y).toBeGreaterThanOrEqual(20);
        expect(y).toBeLessThan(20 + h);
      }
    }
    const one = [];
    forEachTextPixel('I', 0, 0, 1, (x, y) => one.push(`${x},${y}`));
    const two = [];
    forEachTextPixel('I', 0, 0, 2, (x, y) => two.push(`${x},${y}`));
    expect(two.length).toBe(one.length * 4);
  });
});
