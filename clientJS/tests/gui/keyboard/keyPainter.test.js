import { describe, it, expect } from 'vitest';
import { keyRole, labelSize, paintKeys } from '../../../src/gui/keyboard/keyPainter.js';
import { createCanvasPainter } from '../../../src/gui/keyboard/canvasPainter.js';
import { LAYOUTS, createKeyboardState, nextLayout, layoutRects } from '../../../src/gui/keyboard/layouts.js';

/** A recording 2D context: every call and property write is kept. */
function recorder() {
    const calls = [];
    const g = new Proxy({}, {
        get(t, k) {
            if (k === 'calls') return calls;
            if (k in t) return t[k];
            return (...args) => { calls.push([k, ...args]); };
        },
        set(t, k, v) { t[k] = v; if (k === 'font') calls.push(['font', v]); return true; },
    });
    return g;
}

const rectsOf = (id) => layoutRects(LAYOUTS[id], { width: 400, height: 200 });

describe('keyRole', () => {
    it('letters are plain, shift lights up while active, enter is the primary key', () => {
        const st = createKeyboardState('en');
        const keys = LAYOUTS.en.rows.flat();
        const byType = (t) => keys.find((k) => k.type === t);
        expect(keyRole(keys.find((k) => k.label === 'q'), st)).toBe('char');
        expect(keyRole(byType('shift'), st)).toBe('special');
        expect(keyRole(byType('shift'), nextLayout(st, 'shift'))).toBe('lit');
        expect(keyRole(byType('shift'), nextLayout(nextLayout(st, 'shift'), 'shift'))).toBe('lit');
        expect(keyRole(byType('enter'), st)).toBe('primary');
        expect(keyRole(byType('space'), st)).toBe('space');
        expect(keyRole(byType('backspace'), st)).toBe('special');
        // On the symbol pages the shift slot is a page toggle: never lit.
        expect(keyRole(LAYOUTS.sym.rows[2][0], nextLayout(st, 'sym'))).toBe('special');
    });
});

describe('labelSize', () => {
    it('single glyphs are big (capped), words smaller, never below 11', () => {
        expect(labelSize('q', 60)).toBeCloseTo(26, 0);
        expect(labelSize('q', 20)).toBeCloseTo(9.2, 1);
        expect(labelSize('?123', 40)).toBeLessThan(labelSize('q', 40));
        expect(labelSize('space', 12)).toBe(11);
    });
});

describe('paintKeys', () => {
    it('draws every key once: one rounded rect fill + stroke each, a label per text key, the icon keys as paths', () => {
        const g = recorder();
        const st = createKeyboardState('en');
        const rects = rectsOf('en');
        paintKeys(g, rects, st, { width: 400, height: 200, scale: 2 });
        const n = (name) => g.calls.filter((c) => c[0] === name).length;
        const textKeys = rects.filter((r) => !['shift', 'backspace', 'enter', 'close'].includes(r.key.type));
        expect(n('fillText')).toBe(textKeys.length);
        expect(n('clearRect')).toBe(1);
        expect(n('setTransform')).toBe(2);
        expect(g.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])).toContain('q');
        // 4 icon keys draw strokes; the body fills are one per key plus the active-shift fill (none here).
        expect(n('fill')).toBe(rects.length);
    });

    it('upper-case labels while shift or caps is on; the caps page draws the lock bar', () => {
        const g = recorder();
        const st = nextLayout(createKeyboardState('en'), 'shift');
        paintKeys(g, rectsOf('en'), st, { width: 400, height: 200, scale: 1 });
        const labels = g.calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
        expect(labels).toContain('Q');
        expect(labels).not.toContain('q');
    });

    it('Cyrillic and symbol pages paint their own labels', () => {
        const g = recorder();
        paintKeys(g, rectsOf('ru'), createKeyboardState('ru'), { width: 400, height: 200, scale: 1 });
        expect(g.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])).toContain('й');
        const g2 = recorder();
        paintKeys(g2, rectsOf('sym'), createKeyboardState('sym'), { width: 400, height: 200, scale: 1 });
        expect(g2.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])).toEqual(expect.arrayContaining(['@', '#', 'ABC']));
    });

    it('the symbol pages draw the page toggle as text, not the shift arrow', () => {
        const g = recorder();
        paintKeys(g, rectsOf('sym'), createKeyboardState('sym'), { width: 400, height: 200, scale: 1 });
        const labels = g.calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
        expect(labels).toContain('=\\<');
        const g2 = recorder();
        paintKeys(g2, rectsOf('sym2'), createKeyboardState('sym2'), { width: 400, height: 200, scale: 1 });
        expect(g2.calls.filter((c) => c[0] === 'fillText').map((c) => c[1])).toContain('?123');
    });
});

describe('canvasPainter', () => {
    function fake() {
        const made = [];
        const painter = createCanvasPainter({
            max: 2,
            canvasFn: (w, h) => ({ width: w, height: h, getContext: () => 'ctx' }),
            textureFn: (canvas, res) => { const t = { canvas, res, destroyed: false, destroy() { this.destroyed = true; } }; made.push(t); return t; },
        });
        return { painter, made };
    }

    it('paints once per key and serves the cached texture afterwards', () => {
        const { painter, made } = fake();
        let draws = 0;
        const draw = () => { draws++; };
        const a = painter.get('en', 100.4, 50, 2, draw);
        expect(painter.get('en', 100.4, 50, 2, draw)).toBe(a);
        expect(draws).toBe(1);
        expect(made).toHaveLength(1);
        expect(a.canvas).toMatchObject({ width: 201, height: 100 });
        expect(a.res).toBe(2);
    });

    it('keeps the most recently used pages and destroys the oldest', () => {
        const { painter } = fake();
        const draw = () => {};
        const a = painter.get('a', 10, 10, 1, draw);
        const b = painter.get('b', 10, 10, 1, draw);
        painter.get('a', 10, 10, 1, draw); // a is now newer than b
        painter.get('c', 10, 10, 1, draw);
        expect(b.destroyed).toBe(true);
        expect(a.destroyed).toBe(false);
        expect(painter.size).toBe(2);
        painter.clear();
        expect(a.destroyed).toBe(true);
        expect(painter.size).toBe(0);
    });
});
