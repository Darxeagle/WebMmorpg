import { describe, it, expect } from 'vitest';
import { visibleWindow, indexAtX } from '../../../src/gui/keyboard/textView.js';

const m = (s) => Array.from(s).length * 10; // 10 px per code point
const chars = (s) => Array.from(s);

describe('visibleWindow', () => {
    it('shows everything that fits, caret after the last character', () => {
        const w = visibleWindow(chars('hello'), 5, 100, m);
        expect(w).toMatchObject({ start: 0, end: 5, text: 'hello', caretX: 50 });
    });

    it('an empty text has the caret at 0', () => {
        expect(visibleWindow([], 0, 100, m)).toMatchObject({ start: 0, end: 0, text: '', caretX: 0 });
    });

    it('scrolls so the caret at the end stays inside the box', () => {
        const w = visibleWindow(chars('abcdefghijkl'), 12, 50, m);
        expect(w.text).toBe('hijkl');
        expect(w.start).toBe(7);
        expect(w.caretX).toBe(50);
    });

    it('keeps the previous start while the caret stays inside (no jumping when typing in the middle)', () => {
        const first = visibleWindow(chars('abcdefghijkl'), 12, 50, m);
        const moved = visibleWindow(chars('abcdefghijkl'), 9, 50, m, first.start);
        expect(moved.start).toBe(7);
        expect(moved.text).toBe('hijkl');
        expect(moved.caretX).toBe(20);
    });

    it('moving the caret left of the window scrolls back', () => {
        const w = visibleWindow(chars('abcdefghijkl'), 3, 50, m, 7);
        expect(w.start).toBe(3);
        expect(w.text).toBe('defgh');
        expect(w.caretX).toBe(0);
    });

    it('after deleting, a window that is no longer needed is pulled back to fill the box', () => {
        const w = visibleWindow(chars('abcdefgh'), 8, 100, m, 5);
        expect(w.start).toBe(0);
        expect(w.text).toBe('abcdefgh');
    });

    it('counts emoji as one character and never splits a pair', () => {
        const w = visibleWindow(chars('a😀b😀c'), 5, 30, m);
        expect(Array.from(w.text)).toHaveLength(3);
        expect(/[\ud800-\udbff](?![\udc00-\udfff])/.test(w.text)).toBe(false);
    });

    it('a zero-width box draws nothing', () => {
        expect(visibleWindow(chars('abc'), 3, 0, m).text).toBe('');
    });
});

describe('indexAtX', () => {
    it('picks the nearest gap between characters', () => {
        const c = chars('hello');
        expect(indexAtX(c, 0, 0, m)).toBe(0);
        expect(indexAtX(c, 0, 14, m)).toBe(1);
        expect(indexAtX(c, 0, 16, m)).toBe(2);
        expect(indexAtX(c, 0, 500, m)).toBe(5);
    });

    it('honours the start of a scrolled window', () => {
        const c = chars('abcdefghij');
        expect(indexAtX(c, 5, 0, m)).toBe(5);
        expect(indexAtX(c, 5, 20, m)).toBe(7);
    });
});
