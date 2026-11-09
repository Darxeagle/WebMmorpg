import { describe, it, expect } from 'vitest';
import { createFocus } from '../../src/gui/core/focus.js';

function fakeDoc() {
    const l = [];
    return {
        listeners: l,
        addEventListener(t, fn, c) { l.push({ t, fn, c }); },
        removeEventListener(t, fn) { const i = l.findIndex((x) => x.fn === fn); if (i >= 0) l.splice(i, 1); },
        key(key, extra = {}) {
            const e = { key, code: key, stopped: false, prevented: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; }, ...extra };
            for (const x of l) if (x.t === 'keydown') x.fn(e);
            return e;
        },
    };
}

const field = (handles = true) => ({
    keys: [], focus: 0, blur: 0, destroyed: false,
    onFocus() { this.focus++; }, onBlur() { this.blur++; },
    onKey(e) { this.keys.push(e.key + (e.shift ? '+shift' : '')); return handles; },
});

describe('Focus', () => {
    it('set / clear call onFocus / onBlur and isTyping follows', () => {
        const doc = fakeDoc();
        const f = createFocus({ doc });
        const a = field();
        const b = field();
        const seen = [];
        f.on('change', (w) => seen.push(w));
        expect(f.isTyping()).toBe(false);
        f.set(a);
        expect(f.isTyping()).toBe(true);
        f.set(b);
        expect(a.blur).toBe(1);
        expect(b.focus).toBe(1);
        f.clear();
        expect(b.blur).toBe(1);
        expect(f.isTyping()).toBe(false);
        expect(seen).toEqual([a, b, null]);
    });

    it('feeds physical keys to the holder and swallows handled ones', () => {
        const doc = fakeDoc();
        const f = createFocus({ doc });
        const a = field();
        f.set(a);
        const e = doc.key('w', { shiftKey: true });
        expect(a.keys).toEqual(['w+shift']);
        expect(e.prevented).toBe(true);
        expect(e.stopped).toBe(true);
    });

    it('does nothing without a holder, leaves unhandled keys alone', () => {
        const doc = fakeDoc();
        const f = createFocus({ doc });
        expect(doc.key('w').prevented).toBe(false);
        f.set(field(false));
        const e = doc.key('F5');
        expect(e.prevented).toBe(false);
        expect(f.isTyping()).toBe(true);
    });

    it('Escape that the holder does not handle ends the typing and stops there', () => {
        const doc = fakeDoc();
        const f = createFocus({ doc });
        const a = field(false);
        f.set(a);
        const e = doc.key('Escape');
        expect(f.isTyping()).toBe(false);
        expect(a.blur).toBe(1);
        expect(e.stopped).toBe(true);
    });

    it('drops a destroyed holder and detaches on dispose', () => {
        const doc = fakeDoc();
        const f = createFocus({ doc });
        const a = field();
        f.set(a);
        a.destroyed = true;
        doc.key('x');
        expect(f.isTyping()).toBe(false);
        f.dispose();
        expect(doc.listeners).toHaveLength(0);
    });
});
