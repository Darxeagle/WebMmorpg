import { describe, it, expect } from 'vitest';
import { makeAnchor, resolveAnchor, flowLayout, safeRect, clampInto } from '../../src/gui/core/layout.js';
import { wrapText, ellipsize } from '../../src/render/textWrap.js';

const box = (w, h) => ({ w, h, x: -1, y: -1 });
const out = { x: 0, y: 0, w: 0, h: 0 };

describe('anchors', () => {
    const ref = { x: 0, y: 0, w: 200, h: 100 };
    it('resolves corners with inward offsets', () => {
        expect(resolveAnchor(makeAnchor('top-left', { dx: 8, dy: 4 }), 20, 10, ref, out)).toMatchObject({ x: 8, y: 4, w: 20, h: 10 });
        expect(resolveAnchor(makeAnchor('bottom-right', { dx: 8, dy: 4 }), 20, 10, ref, out)).toMatchObject({ x: 172, y: 86 });
        expect(resolveAnchor(makeAnchor('center'), 20, 10, ref, out)).toMatchObject({ x: 90, y: 45 });
        expect(resolveAnchor(makeAnchor('top'), 20, 10, ref, out)).toMatchObject({ x: 90, y: 0 });
    });
    it('stretches with margins', () => {
        const a = makeAnchor({ h: 'stretch', v: 'bottom', ml: 10, mr: 20, dy: 5 });
        expect(resolveAnchor(a, 1, 30, ref, out)).toMatchObject({ x: 10, w: 170, y: 65, h: 30 });
        expect(resolveAnchor(makeAnchor('fill'), 0, 0, ref, out)).toMatchObject({ x: 0, y: 0, w: 200, h: 100 });
    });
    it('rejects unknown shorthands and keeps the safe-rect flag', () => {
        expect(() => makeAnchor('nowhere')).toThrow();
        expect(makeAnchor('top', { to: 'safe' }).to).toBe('safe');
        expect(makeAnchor({ h: 'right', v: 'top', to: 'safe', dx: 3 }).dx).toBe(3);
    });
    it('safeRect subtracts the insets', () => {
        expect(safeRect({ uiW: 100, uiH: 50, safe: { l: 5, t: 10, r: 15, b: 0 } }, out)).toMatchObject({ x: 5, y: 10, w: 80, h: 40 });
    });
});

describe('flowLayout', () => {
    it('row with gap, padding and centre align', () => {
        const items = [box(10, 20), box(30, 10)];
        const r = { w: 0, h: 0 };
        flowLayout(items, { dir: 'row', gap: 4, padding: 2, align: 'center' }, r);
        expect(items[0]).toMatchObject({ x: 2, y: 2 });
        expect(items[1]).toMatchObject({ x: 16, y: 7 });
        expect(r).toEqual({ w: 2 + 10 + 4 + 30 + 2, h: 24 });
    });
    it('column with stretch', () => {
        const items = [box(10, 5), box(40, 5)];
        const r = { w: 0, h: 0 };
        flowLayout(items, { dir: 'column', gap: 2, align: 'stretch' }, r);
        expect(items[0]).toMatchObject({ x: 0, y: 0, w: 40 });
        expect(items[1]).toMatchObject({ x: 0, y: 7, w: 40 });
        expect(r).toEqual({ w: 40, h: 12 });
    });
    it('wraps a row at the limit and centres each line (hotbar)', () => {
        const items = [box(44, 44), box(44, 44), box(44, 44), box(44, 44), box(44, 44)];
        const r = { w: 0, h: 0 };
        flowLayout(items, { dir: 'row', gap: 2, wrap: true, limit: 140, justify: 'center', mainSize: 140 }, r);
        // 3 per line (44*3+4 = 136), second line 2 items
        expect(items.map((i) => i.y)).toEqual([0, 0, 0, 46, 46]);
        expect(items[0].x).toBe(2);
        expect(items[3].x).toBe((140 - 90) / 2);
        expect(r.h).toBe(90);
    });
    it('space-between and end justify use the main size', () => {
        const items = [box(10, 10), box(10, 10), box(10, 10)];
        flowLayout(items, { dir: 'row', justify: 'space-between', mainSize: 100 }, { w: 0, h: 0 });
        expect(items.map((i) => i.x)).toEqual([0, 45, 90]);
        flowLayout(items, { dir: 'row', justify: 'end', mainSize: 100 }, { w: 0, h: 0 });
        expect(items[0].x).toBe(70);
    });
    it('uses a given cross size for align end', () => {
        const items = [box(10, 10)];
        flowLayout(items, { dir: 'row', align: 'end', crossSize: 30 }, { w: 0, h: 0 });
        expect(items[0].y).toBe(20);
    });
    it('empty flow is just the padding', () => {
        const r = { w: 0, h: 0 };
        flowLayout([], { dir: 'row', padding: { l: 3, r: 4, t: 1, b: 2 } }, r);
        expect(r).toEqual({ w: 7, h: 3 });
    });
    it('clampInto keeps a rect inside bounds', () => {
        expect(clampInto(190, -5, 20, 10, { x: 0, y: 0, w: 200, h: 100 }, out)).toMatchObject({ x: 180, y: 0 });
    });
});

describe('wrapText', () => {
    const m = (s) => s.length;
    it('wraps at spaces', () => {
        expect(wrapText('aaa bbb ccc', 7, 0, m)).toEqual(['aaa bbb', 'ccc']);
    });
    it('splits a word wider than the line', () => {
        expect(wrapText('abcdefghij', 4, 0, m)).toEqual(['abcd', 'efgh', 'ij']);
    });
    it('caps the lines with an ellipsis', () => {
        const lines = wrapText('one two three four five', 9, 2, m);
        expect(lines).toHaveLength(2);
        expect(lines[1].endsWith('…')).toBe(true);
        expect(lines[1].length).toBeLessThanOrEqual(9);
    });
    it('single line is ellipsized, explicit newlines kept', () => {
        expect(ellipsize('hello world', 8, m).length).toBeLessThanOrEqual(8);
        expect(wrapText('a\nb', 0, 0, m)).toEqual(['a', 'b']);
        expect(wrapText('', 10, 1, m)).toEqual(['']);
    });
    it('never breaks a surrogate pair', () => {
        const lines = wrapText('\u{1F600}\u{1F600}\u{1F600}', 2, 0, (s) => Array.from(s).length);
        expect(lines).toEqual(['\u{1F600}\u{1F600}', '\u{1F600}']);
    });
});
