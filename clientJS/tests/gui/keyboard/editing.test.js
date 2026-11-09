import { describe, it, expect, vi } from 'vitest';
import {
    createEditor, repeatSchedule, BULLET, REPEAT_DELAY_MS, REPEAT_INTERVAL_MS,
} from '../../../src/gui/keyboard/editing.js';

const SMILE = '\u{1F600}';

describe('insert / delete / caret', () => {
    it('inserts at the caret and moves it', () => {
        const e = createEditor();
        e.insert('ac');
        e.moveCaret(-1);
        e.insert('b');
        expect(e.getText()).toBe('abc');
        expect(e.caret).toBe(2);
    });

    it('starts with the caret at the end of the initial text', () => {
        const e = createEditor({ text: 'hello' });
        expect(e.getText()).toBe('hello');
        expect(e.caret).toBe(5);
    });

    it('backspace and deleteForward report whether they did anything', () => {
        const e = createEditor({ text: 'abc' });
        expect(e.backspace()).toBe(true);
        expect(e.getText()).toBe('ab');
        expect(e.deleteForward()).toBe(false);
        e.moveCaret('home');
        expect(e.backspace()).toBe(false);
        expect(e.deleteForward()).toBe(true);
        expect(e.getText()).toBe('b');
    });

    it('moveCaret supports deltas, home, end and clamps', () => {
        const e = createEditor({ text: 'abcd' });
        expect(e.moveCaret(-2)).toBe(true);
        expect(e.caret).toBe(2);
        e.moveCaret(100);
        expect(e.caret).toBe(4);
        expect(e.moveCaret(1)).toBe(false);
        e.moveCaret(-100);
        expect(e.caret).toBe(0);
        e.moveCaret('end');
        expect(e.caret).toBe(4);
        e.moveCaret('home');
        expect(e.caret).toBe(0);
    });

    it('setText replaces the text and puts the caret at the end', () => {
        const e = createEditor({ text: 'abc' });
        e.moveCaret('home');
        e.setText('xyz');
        expect(e.getText()).toBe('xyz');
        expect(e.caret).toBe(3);
    });

    it('submit returns the text', () => {
        const e = createEditor({ text: 'go' });
        expect(e.submit()).toEqual({ text: 'go' });
    });
});

describe('limits and filters', () => {
    it('enforces maxLength on insert, paste and setText', () => {
        const e = createEditor({ maxLength: 5 });
        expect(e.insert('abc')).toBe(3);
        expect(e.insert('defgh')).toBe(2);
        expect(e.getText()).toBe('abcde');
        expect(e.insert('z')).toBe(0);
        e.setText('1234567890');
        expect(e.getText()).toBe('12345');
        expect(createEditor({ text: 'abcdefgh', maxLength: 3 }).getText()).toBe('abc');
    });

    it('filters a paste character by character, keeping the allowed ones', () => {
        const e = createEditor({ filter: /^[A-Za-z0-9_]$/ });
        expect(e.insert('Hi there! x_1')).toBe(10);
        expect(e.getText()).toBe('Hitherex_1');
    });

    it('applies the filter to initial text and setText too', () => {
        expect(createEditor({ text: 'a-b-c', filter: /^[a-z]$/ }).getText()).toBe('abc');
        const e = createEditor({ filter: /^[0-9]$/ });
        e.setText('1a2b3');
        expect(e.getText()).toBe('123');
    });

    it('filtered characters do not use up the length budget', () => {
        const e = createEditor({ maxLength: 3, filter: /^[a-z]$/ });
        e.insert('1a2b3c4d');
        expect(e.getText()).toBe('abc');
    });

    it('accepts a function filter and survives a global regex', () => {
        const f = createEditor({ filter: (c) => c !== 'x' });
        f.insert('axbxc');
        expect(f.getText()).toBe('abc');
        const g = createEditor({ filter: /[a-c]/g });
        g.insert('abcabc');
        expect(g.getText()).toBe('abcabc');
    });

    it('drops newlines unless multiline', () => {
        const single = createEditor();
        single.insert('a\nb\r\nc');
        expect(single.getText()).toBe('abc');
        const multi = createEditor({ multiline: true });
        multi.insert('a\nb');
        expect(multi.getText()).toBe('a\nb');
        multi.insert('\r\n');
        expect(multi.getText()).toBe('a\nb\n\n');
    });
});

describe('surrogate pairs', () => {
    it('counts an emoji as one character for maxLength', () => {
        const e = createEditor({ maxLength: 3 });
        e.insert(`${SMILE}${SMILE}${SMILE}${SMILE}`);
        expect(e.length).toBe(3);
        expect(e.getText()).toBe(SMILE.repeat(3));
    });

    it('never splits a pair with the caret, backspace or delete', () => {
        const e = createEditor({ text: `a${SMILE}b` });
        e.moveCaret(-1);
        expect(e.caret).toBe(2);
        expect(e.caretIndex).toBe(3);
        e.backspace();
        expect(e.getText()).toBe('ab');
        e.setText(`${SMILE}x`);
        e.moveCaret('home');
        e.deleteForward();
        expect(e.getText()).toBe('x');
        e.setText(`${SMILE}`);
        e.backspace();
        expect(e.getText()).toBe('');
    });

    it('inserts in the middle of text containing emoji', () => {
        const e = createEditor({ text: `${SMILE}${SMILE}` });
        e.moveCaret(-1);
        e.insert('-');
        expect(e.getText()).toBe(`${SMILE}-${SMILE}`);
    });

    it('filter sees whole code points, not halves', () => {
        const seen = [];
        const e = createEditor({ filter: (c) => { seen.push(c); return true; } });
        e.insert(`${SMILE}a`);
        expect(seen).toEqual([SMILE, 'a']);
    });
});

describe('masking', () => {
    it('shows bullets, one per character (emoji too), and keeps the real text', () => {
        const e = createEditor({ masked: true });
        e.insert(`pw${SMILE}`);
        expect(e.getText()).toBe(`pw${SMILE}`);
        expect(e.getDisplay()).toBe(BULLET.repeat(3));
        expect(e.displayCaretIndex()).toBe(3);
    });

    it('reveals the last typed character for revealMs, then masks it', () => {
        const e = createEditor({ masked: true });
        e.insert('a', 1000);
        e.insert('b', 2000);
        expect(e.getDisplay({ nowMs: 2000, revealMs: 800 })).toBe(`${BULLET}b`);
        expect(e.getDisplay({ nowMs: 2799, revealMs: 800 })).toBe(`${BULLET}b`);
        expect(e.getDisplay({ nowMs: 2800, revealMs: 800 })).toBe(BULLET.repeat(2));
        expect(e.revealUntil(800)).toBe(2800);
        expect(e.getDisplay({ nowMs: 2000, revealMs: 0 })).toBe(BULLET.repeat(2));
    });

    it('reveals mid-text inserts at the right place and a revealed emoji widens the caret offset', () => {
        const e = createEditor({ masked: true, text: 'ab' });
        e.moveCaret(-1);
        e.insert(SMILE, 100);
        expect(e.getDisplay({ nowMs: 150, revealMs: 500 })).toBe(`${BULLET}${SMILE}${BULLET}`);
        expect(e.displayCaretIndex({ nowMs: 150, revealMs: 500 })).toBe(3);
    });

    it('any other edit hides the reveal; pastes and unstamped inserts are never revealed', () => {
        const e = createEditor({ masked: true });
        e.insert('a', 10);
        e.moveCaret(-1);
        expect(e.getDisplay({ nowMs: 11, revealMs: 500 })).toBe(BULLET);
        expect(e.revealUntil(500)).toBe(null);
        e.insert('xyz', 20);
        expect(e.getDisplay({ nowMs: 21, revealMs: 500 })).toBe(BULLET.repeat(4));
        e.insert('q');
        expect(e.getDisplay({ nowMs: 21, revealMs: 500 })).toBe(BULLET.repeat(5));
        e.insert('r', 30);
        e.backspace();
        expect(e.getDisplay({ nowMs: 31, revealMs: 500 })).toBe(BULLET.repeat(5));
    });

    it('unmasked fields display the text as is', () => {
        const e = createEditor({ text: 'abc' });
        expect(e.getDisplay({ nowMs: 0, revealMs: 500 })).toBe('abc');
        expect(e.revealUntil(500)).toBe(null);
    });
});

describe('onChange', () => {
    it('fires on text and caret changes, not on no-ops, and can unsubscribe', () => {
        const e = createEditor({ maxLength: 2 });
        const fn = vi.fn();
        const off = e.onChange(fn);
        e.insert('a');
        expect(fn).toHaveBeenLastCalledWith('a', e);
        e.insert('b');
        e.insert('c'); // rejected: full
        e.backspace();
        e.moveCaret(-1);
        e.moveCaret(-1); // no-op: already at 0
        e.deleteForward();
        e.deleteForward(); // no-op
        expect(fn).toHaveBeenCalledTimes(5);
        off();
        e.insert('z');
        expect(fn).toHaveBeenCalledTimes(5);
    });

    it('setText fires only when the text really changes', () => {
        const e = createEditor({ text: 'ab' });
        const fn = vi.fn();
        e.onChange(fn);
        e.setText('ab');
        expect(fn).not.toHaveBeenCalled();
        e.setText('abc');
        expect(fn).toHaveBeenCalledTimes(1);
    });

    it('supports several listeners', () => {
        const e = createEditor();
        const a = vi.fn();
        const b = vi.fn();
        e.onChange(a);
        e.onChange(b);
        e.insert('x');
        expect(a).toHaveBeenCalledTimes(1);
        expect(b).toHaveBeenCalledTimes(1);
    });
});

describe('repeatSchedule', () => {
    it('does not fire before the initial delay', () => {
        expect(repeatSchedule(1000, 1000).fire).toBe(false);
        expect(repeatSchedule(1000, 1000 + REPEAT_DELAY_MS - 1).fire).toBe(false);
        expect(repeatSchedule(1000, 1000 + REPEAT_DELAY_MS - 1).nextAtMs).toBe(1450);
    });

    it('fires the first repeat at 450 ms', () => {
        const r = repeatSchedule(1000, 1450);
        expect(r).toMatchObject({ total: 1, count: 1, fire: true, nextAtMs: 1510 });
    });

    it('then every 60 ms', () => {
        expect(repeatSchedule(0, 509).total).toBe(1);
        expect(repeatSchedule(0, 510).total).toBe(2);
        expect(repeatSchedule(0, 450 + 60 * 10).total).toBe(11);
    });

    it('subtracts what the caller already fired, and catches up after a stall', () => {
        expect(repeatSchedule(0, 520, 1)).toMatchObject({ count: 1, fire: true });
        expect(repeatSchedule(0, 520, 2)).toMatchObject({ count: 0, fire: false, nextAtMs: 570 });
        expect(repeatSchedule(0, 450 + 60 * 4, 1).count).toBe(4);
    });

    it('uses the documented constants', () => {
        expect(REPEAT_DELAY_MS).toBe(450);
        expect(REPEAT_INTERVAL_MS).toBe(60);
    });
});
