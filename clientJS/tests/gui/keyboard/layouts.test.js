import { describe, it, expect } from 'vitest';
import {
    LAYOUTS, KEY_TYPES, ROW_TOTAL, MIN_KEY_HEIGHT, getLayout, isLetterLayout, createKeyboardState, nextLayout,
    keyOutput, keyLabel, isUpper, layoutRects, preferredHeight, hitKey, fieldDefaults, FIELD_KINDS,
} from '../../../src/gui/keyboard/layouts.js';

const ids = Object.keys(LAYOUTS);
const allKeys = (layout) => layout.rows.flat();
const charKeys = (layout) => allKeys(layout).filter((k) => k.type === 'char');
const states = (layoutId) => [
    { layout: layoutId, letters: 'en', shift: false, caps: false },
    { layout: layoutId, letters: 'en', shift: true, caps: false },
    { layout: layoutId, letters: 'en', shift: false, caps: true },
];

describe('layout data', () => {
    it('has en, ru, sym and sym2', () => {
        expect(ids.sort()).toEqual(['en', 'ru', 'sym', 'sym2']);
        expect(() => getLayout('nope')).toThrow();
        expect(isLetterLayout('en')).toBe(true);
        expect(isLetterLayout('sym')).toBe(false);
    });

    it.each(ids)('%s: every row sums to the common total', (id) => {
        const layout = LAYOUTS[id];
        for (const row of layout.rows) {
            expect(row.reduce((s, k) => s + k.weight, 0)).toBeCloseTo(ROW_TOTAL, 9);
            for (const k of row) expect(k.weight).toBeGreaterThan(0);
        }
    });

    it.each(ids)('%s: keys have valid types and unique ids', (id) => {
        const keys = allKeys(LAYOUTS[id]);
        for (const k of keys) {
            expect(KEY_TYPES).toContain(k.type);
            expect(typeof k.label).toBe('string');
        }
        expect(new Set(keys.map((k) => k.id)).size).toBe(keys.length);
    });

    it.each(ids)('%s: always has backspace, space, enter, close and one way out', (id) => {
        const types = allKeys(LAYOUTS[id]).map((k) => k.type);
        for (const t of ['backspace', 'space', 'enter', 'close', 'shift', 'lang']) expect(types).toContain(t);
    });

    it('en and ru open with a digits row and have the letter rows', () => {
        for (const id of ['en', 'ru']) {
            const [digits] = LAYOUTS[id].rows;
            expect(digits.map((k) => k.label).join('')).toBe('1234567890');
        }
        expect(LAYOUTS.en.rows[1].map((k) => k.label).join('')).toBe('qwertyuiop');
        expect(LAYOUTS.ru.rows[1].map((k) => k.label).join('')).toBe('йцукенгшщзх');
    });

    it('ru has yo and the hard sign on long presses of the e and the soft sign, in both cases', () => {
        const alts = charKeys(LAYOUTS.ru).filter((k) => k.alt);
        expect(alts.map((k) => [k.label, k.alt.label, k.alt.shiftLabel])).toEqual([['е', 'ё', 'Ё'], ['ь', 'ъ', 'Ъ']]);
    });

    it('ru is 11 + 11 + 9 letters and every letter key is the same width, the bottom row included (it used to be squeezed by wide shift / backspace)', () => {
        const rows = LAYOUTS.ru.rows.slice(1, 4).map((row) => row.filter((k) => k.type === 'char'));
        expect(rows.map((r) => r.length)).toEqual([11, 11, 9]);
        for (const w of rows.flat().map((k) => k.weight)) expect(w).toBeCloseTo(ROW_TOTAL / 11, 9);
    });

    it('sym pages together cover the required symbols and digits', () => {
        const have = new Set([...charKeys(LAYOUTS.sym), ...charKeys(LAYOUTS.sym2)].map((k) => k.label));
        for (const c of Array.from('0123456789@._-+!?,:;()/#%&*="\'~<>\\|$^[]{}')) expect(have.has(c), c).toBe(true);
    });
});

describe('keyOutput / keyLabel', () => {
    it.each(ids)('%s: every char key maps to exactly one non-empty code point in every shift state', (id) => {
        for (const state of states(id)) {
            const outs = [];
            for (const k of charKeys(LAYOUTS[id])) {
                const out = keyOutput(k, state);
                expect(Array.from(out).length, `${k.id}`).toBe(1);
                expect(out.trim()).not.toBe('');
                outs.push(out);
            }
            expect(new Set(outs).size, `${id} duplicates`).toBe(outs.length);
        }
    });

    it('applies shift and caps to letters only', () => {
        const q = LAYOUTS.en.rows[1][0];
        const one = LAYOUTS.en.rows[0][0];
        expect(keyOutput(q, { layout: 'en', shift: false, caps: false })).toBe('q');
        expect(keyOutput(q, { layout: 'en', shift: true, caps: false })).toBe('Q');
        expect(keyOutput(q, { layout: 'en', shift: false, caps: true })).toBe('Q');
        expect(keyOutput(one, { layout: 'en', shift: true, caps: false })).toBe('1');
        expect(keyLabel(q, { shift: true })).toBe('Q');
        expect(isUpper({ shift: false, caps: false })).toBe(false);
    });

    it('upper-cases ru letters including yo', () => {
        const yo = charKeys(LAYOUTS.ru).find((k) => k.label === 'е').alt;
        expect(keyOutput(yo, { shift: false })).toBe('ё');
        expect(keyOutput(yo, { shift: true })).toBe('Ё');
    });

    it('non-char keys type nothing, except space', () => {
        const state = createKeyboardState('en');
        for (const k of allKeys(LAYOUTS.en)) {
            if (k.type === 'char') continue;
            expect(keyOutput(k, state)).toBe(k.type === 'space' ? ' ' : '');
        }
    });
});

describe('nextLayout', () => {
    it('starts on the requested layout; symbol pages remember the letters', () => {
        expect(createKeyboardState('ru')).toEqual({ layout: 'ru', letters: 'ru', shift: false, caps: false });
        expect(createKeyboardState('sym').letters).toBe('en');
        expect(createKeyboardState('sym', 'ru').letters).toBe('ru');
        expect(() => createKeyboardState('x')).toThrow();
    });

    it('shift is one-shot: consumed by a char, kept by backspace', () => {
        let s = nextLayout(createKeyboardState('en'), 'shift');
        expect(s.shift).toBe(true);
        expect(nextLayout(s, 'backspace')).toBe(s);
        s = nextLayout(s, 'char');
        expect(s.shift).toBe(false);
        expect(s.caps).toBe(false);
    });

    it('double tap on shift turns caps lock on, a third tap turns it off; chars do not clear caps', () => {
        let s = createKeyboardState('en');
        s = nextLayout(s, 'shift');
        s = nextLayout(s, 'shift');
        expect(s).toMatchObject({ shift: false, caps: true });
        s = nextLayout(s, 'char');
        s = nextLayout(s, 'space');
        expect(s.caps).toBe(true);
        s = nextLayout(s, 'shift');
        expect(s).toMatchObject({ shift: false, caps: false });
    });

    it('lang toggles en <-> ru and resets shift/caps', () => {
        let s = nextLayout(createKeyboardState('en'), 'shift');
        s = nextLayout(s, 'lang');
        expect(s).toMatchObject({ layout: 'ru', letters: 'ru', shift: false, caps: false });
        s = nextLayout(s, 'lang');
        expect(s.layout).toBe('en');
    });

    it('sym opens the symbol page, shift flips pages, lang/sym go back to the same letters', () => {
        let s = nextLayout(createKeyboardState('ru'), 'sym');
        expect(s).toMatchObject({ layout: 'sym', letters: 'ru' });
        s = nextLayout(s, 'shift');
        expect(s.layout).toBe('sym2');
        s = nextLayout(s, 'shift');
        expect(s.layout).toBe('sym');
        expect(nextLayout(s, 'lang').layout).toBe('ru');
        expect(nextLayout(s, 'sym').layout).toBe('ru');
        expect(nextLayout(nextLayout(s, 'shift'), 'lang').layout).toBe('ru');
    });

    it('does not mutate the previous state and ignores unknown types', () => {
        const s = createKeyboardState('en');
        const frozen = Object.freeze({ ...s });
        expect(nextLayout(frozen, 'shift')).not.toBe(frozen);
        expect(nextLayout(frozen, 'enter')).toBe(frozen);
        expect(nextLayout(frozen, 'close')).toBe(frozen);
        expect(nextLayout(frozen, 'bogus')).toBe(frozen);
    });
});

describe('layoutRects', () => {
    const opts = { width: 360, height: 5 * 40 + 4 * 4 + 8, gap: 4, padding: 4 };

    it.each(ids)('%s: one rect per key, rows fill the width, no overlaps', (id) => {
        const layout = LAYOUTS[id];
        const rects = layoutRects(layout, opts);
        expect(rects.length).toBe(allKeys(layout).length);
        for (let r = 0; r < layout.rows.length; r++) {
            const row = rects.filter((q) => q.row === r);
            expect(row[0].x).toBeCloseTo(opts.padding, 9);
            const last = row[row.length - 1];
            expect(last.x + last.w).toBeCloseTo(opts.width - opts.padding, 6);
            for (let i = 1; i < row.length; i++) expect(row[i].x - (row[i - 1].x + row[i - 1].w)).toBeCloseTo(opts.gap, 9);
        }
        const bottom = rects[rects.length - 1];
        expect(bottom.y + bottom.h).toBeCloseTo(opts.height - opts.padding, 6);
    });

    it('key widths follow the weights', () => {
        const rects = layoutRects(LAYOUTS.en, opts);
        const space = rects.find((q) => q.key.type === 'space');
        const q = rects.find((r) => r.key.label === 'q');
        expect(space.w).toBeGreaterThan(q.w * 3);
    });

    it('preferredHeight gives keys of at least the minimum height', () => {
        const h = preferredHeight(LAYOUTS.en);
        const rects = layoutRects(LAYOUTS.en, { width: 360, height: h, gap: 4, padding: 4 });
        for (const r of rects) expect(r.h).toBeGreaterThanOrEqual(MIN_KEY_HEIGHT - 1e-9);
        expect(rects[0].h).toBeCloseTo(MIN_KEY_HEIGHT, 9);
        expect(preferredHeight(LAYOUTS.en, { gap: 0, padding: 0, minKeyHeight: 50 })).toBe(250);
    });
});

describe('hitKey', () => {
    const rects = layoutRects(LAYOUTS.en, { width: 360, height: 228, gap: 4, padding: 4 });
    const q = rects.find((r) => r.key.label === 'q');
    const w = rects.find((r) => r.key.label === 'w');

    it('hits the key containing the point, including its edges', () => {
        expect(hitKey(rects, q.x + q.w / 2, q.y + q.h / 2)).toBe(q);
        expect(hitKey(rects, q.x, q.y)).toBe(q);
        expect(hitKey(rects, q.x + q.w, q.y + q.h)).toBe(q);
    });

    it('snaps a point in the horizontal gap to the nearer key', () => {
        const gapX = q.x + q.w + 1; // 1px past q, 3px before w
        expect(hitKey(rects, gapX, q.y + 5)).toBe(q);
        expect(hitKey(rects, w.x - 1, q.y + 5)).toBe(w);
    });

    it('snaps a point in the vertical gap and in the padding', () => {
        const below = hitKey(rects, q.x + 5, q.y + q.h + 1);
        expect(below.key.label).toBe('q');
        expect(hitKey(rects, 1, q.y + 5)).toBe(q); // padding, left of the first key
    });

    it('misses when farther than the slop, honouring a custom slop', () => {
        expect(hitKey(rects, -50, -50)).toBe(null);
        expect(hitKey(rects, 180, 1000)).toBe(null);
        const midGapY = q.y + q.h + 2; // 2 px from the row above and from the row below
        expect(hitKey(rects, q.x + 5, midGapY, 1)).toBe(null);
        expect(hitKey(rects, q.x + 5, midGapY, 2.5)).not.toBe(null);
        expect(hitKey([], 1, 1)).toBe(null);
    });
});

describe('fieldDefaults', () => {
    it('knows every kind and rejects unknown ones', () => {
        for (const kind of FIELD_KINDS) expect(fieldDefaults(kind).maxLength).toBeGreaterThan(0);
        expect(() => fieldDefaults('bogus')).toThrow();
    });

    it('name allows only [A-Za-z0-9_] up to 16', () => {
        const d = fieldDefaults('name');
        expect(d.maxLength).toBe(16);
        expect(d.layout).toBe('en');
        for (const c of ['a', 'Z', '0', '_']) expect(d.filter.test(c)).toBe(true);
        for (const c of ['-', ' ', 'ж', '@', '\u{1F600}']) expect(d.filter.test(c)).toBe(false);
    });

    it('chat is 200 chars, no control characters, opens in the locale layout', () => {
        const d = fieldDefaults('chat');
        expect(d.maxLength).toBe(200);
        expect(d.filter.test('ж')).toBe(true);
        expect(d.filter.test('\u{1F600}')).toBe(true);
        expect(d.filter.test('\n')).toBe(false);
        expect(d.filter.test('\u0007')).toBe(false);
        expect(d.layout).toBe('en');
        expect(fieldDefaults('chat', { locale: 'ru' }).layout).toBe('ru');
        expect(fieldDefaults('search', { locale: 'ru' }).layout).toBe('ru');
    });

    it('email allows address characters only', () => {
        const d = fieldDefaults('email');
        for (const c of Array.from('aZ09@.-_+')) expect(d.filter.test(c), c).toBe(true);
        for (const c of [' ', 'ж', ',', '(', '"']) expect(d.filter.test(c), c).toBe(false);
        expect(d.masked).toBe(false);
    });

    it('password is masked and accepts any printable character', () => {
        const d = fieldDefaults('password');
        expect(d.masked).toBe(true);
        for (const c of Array.from('aZ9!@#$%^&*()ж ')) expect(d.filter.test(c), c).toBe(true);
        expect(d.filter.test('\t')).toBe(false);
        expect(d.maxLength).toBeGreaterThanOrEqual(64);
    });

    it('only chat/search/etc are single-line and none is masked except password', () => {
        for (const kind of FIELD_KINDS) {
            const d = fieldDefaults(kind);
            expect(d.multiline).toBe(false);
            expect(d.masked).toBe(kind === 'password');
            expect(['en', 'ru']).toContain(d.layout);
        }
    });
});
