import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TextField } from '../../../src/gui/keyboard/textField.js';
import { createKeyboard, ensureKeyboard } from '../../../src/gui/keyboard/keyboard.js';
import { REPEAT_DELAY_MS, REPEAT_INTERVAL_MS } from '../../../src/gui/keyboard/editing.js';
import { makeGuiEnv, keyCentre } from './env.js';

let env;
let gui;
let kb;
let field;

function open(kind = 'chat', o = {}) {
    field = new TextField({ kind, w: 300, ...o });
    gui.layers.hud.add(field);
    gui.layout();
    field.focus();
    gui.layout();
    kb = gui.keyboard;
    return field;
}

/** Taps a key (down + up) by label / type; returns the pointer id used. */
function tap(match, id = 1) {
    const c = keyCentre(kb, match);
    env.pointer.down(id, c.x, c.y);
    env.pointer.up(id, c.x, c.y);
}

beforeEach(() => {
    env = makeGuiEnv({ w: 800, h: 700 });
    gui = env.gui;
    kb = createKeyboard(gui, { animate: false, painter: null });
});
afterEach(() => env.dispose());

describe('open / close', () => {
    it('opens for a tapped field, docks at the bottom of the safe rect and reports its height', () => {
        const heights = [];
        gui.events.on('keyboard', (h) => heights.push(h));
        open();
        expect(kb.isOpen).toBe(true);
        expect(kb.visible).toBe(true);
        expect(kb.height).toBe(kb.metrics.height);
        expect(kb.y + kb.h).toBe(700);
        expect(kb.coverTop).toBe(700 - kb.h);
        expect(heights).toEqual([kb.h]);
        field.blur();
        gui.layout();
        expect(kb.isOpen).toBe(false);
        expect(kb.visible).toBe(false);
        expect(kb.height).toBe(0);
        expect(heights).toEqual([kb.h, 0]);
    });

    it('docks above the bottom inset of the safe area', () => {
        env.dispose();
        env = makeGuiEnv({ w: 800, h: 700, safe: { l: 0, t: 0, r: 0, b: 30 } });
        gui = env.gui;
        kb = createKeyboard(gui, { animate: false, painter: null });
        open();
        expect(kb.y + kb.h).toBe(670);
    });

    it('the close key blurs the field and closes', () => {
        open();
        tap('close');
        expect(kb.isOpen).toBe(false);
        expect(field.isFocused).toBe(false);
    });

    it('moving the focus to another field keeps it open and edits the new one', () => {
        const a = open('email');
        const b = new TextField({ kind: 'name', w: 200 });
        gui.layers.hud.add(b);
        const heights = [];
        gui.events.on('keyboard', (h) => heights.push(h));
        b.focus();
        expect(kb.isOpen).toBe(true);
        expect(kb.field).toBe(b);
        expect(a.isFocused).toBe(false);
        tap('q');
        expect(b.getText()).toBe('q');
        expect(a.getText()).toBe('');
        expect(heights).toHaveLength(1); // a hop re-announces the field, the height stays
    });

    it('a field focused for the physical keyboard (osk: false) opens nothing', () => {
        const f = new TextField({ kind: 'chat', w: 200 });
        gui.layers.hud.add(f);
        f.focus({ osk: false });
        expect(f.isFocused).toBe(true);
        expect(kb.isOpen).toBe(false);
        f.focus({ osk: true }); // a later tap on the focused field brings the keyboard
        expect(kb.isOpen).toBe(true);
    });

    it('ensureKeyboard creates the keyboard once', () => {
        env.dispose();
        env = makeGuiEnv();
        gui = env.gui;
        const a = ensureKeyboard(gui);
        expect(ensureKeyboard(gui)).toBe(a);
        expect(gui.keyboard).toBe(a);
        expect(gui.layers.overlay.children[0]).toBe(a);
    });

    it('slides: with animation the node starts below the dock and arrives, then hides after closing', () => {
        env.dispose();
        env = makeGuiEnv({ w: 800, h: 700 });
        gui = env.gui;
        kb = createKeyboard(gui, { painter: null });
        open();
        expect(kb.y).toBeGreaterThan(700 - kb.h); // not there yet
        gui.tick(75);
        expect(kb.y).toBeGreaterThan(700 - kb.h);
        expect(kb.y).toBeLessThan(700);
        gui.tick(200);
        expect(kb.y).toBe(700 - kb.h);
        field.blur();
        gui.tick(75);
        expect(kb.visible).toBe(true);
        gui.tick(200);
        expect(kb.visible).toBe(false);
    });
});

describe('typing', () => {
    it('a key fires on pointer DOWN (before the finger lifts)', () => {
        open();
        const c = keyCentre(kb, 'h');
        env.pointer.down(1, c.x, c.y);
        expect(field.getText()).toBe('h');
        env.pointer.up(1, c.x, c.y);
        expect(field.getText()).toBe('h');
    });

    it('types letters, space and digits; taking the pointer keeps the world from seeing it', () => {
        open();
        const c = keyCentre(kb, 'a');
        const e = env.pointer.down(1, c.x, c.y);
        expect(e.stopped).toBe(true);
        env.pointer.up(1, c.x, c.y);
        tap('b');
        tap('space');
        tap('7');
        expect(field.getText()).toBe('ab 7');
    });

    it('a press in the gap between keys goes to the nearest key (slop), far from every key it is swallowed', () => {
        open();
        const a = keyCentre(kb, 'a');
        const s = keyCentre(kb, 's');
        const mid = (a.x + s.x) / 2;
        env.pointer.down(1, mid, a.y);
        env.pointer.up(1, mid, a.y);
        expect(field.getText()).toHaveLength(1);
        // The preview row swallows presses without typing.
        const g = kb.globalPos({ x: 0, y: 0 });
        const e = env.pointer.down(2, g.x + kb.w / 2, g.y + 4);
        expect(e.stopped).toBe(true);
        expect(field.getText()).toHaveLength(1);
        env.pointer.up(2, g.x + kb.w / 2, g.y + 4);
    });

    it('a pointer outside the keyboard goes on to the world', () => {
        open();
        const e = env.pointer.down(1, 400, 100);
        expect(e.stopped).toBe(false);
        env.pointer.up(1, 400, 100);
    });

    it('respects the field limits and filter', () => {
        open('name');
        for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q']) tap(k);
        expect(field.getText()).toHaveLength(16);
        tap('backspace');
        tap('backspace');
        expect(field.getText()).toHaveLength(14);
    });

    it('two thumbs at once: both keys type and release independently', () => {
        open();
        const a = keyCentre(kb, 'a');
        const l = keyCentre(kb, 'l');
        env.pointer.down(1, a.x, a.y);
        env.pointer.down(2, l.x, l.y);
        expect(field.getText()).toBe('al');
        expect(kb._held.size).toBe(2);
        env.pointer.up(1, a.x, a.y);
        expect(kb._held.size).toBe(1);
        env.pointer.down(3, a.x, a.y);
        expect(field.getText()).toBe('ala');
        env.pointer.up(2, l.x, l.y);
        env.pointer.up(3, a.x, a.y);
        expect(kb._held.size).toBe(0);
    });

    it('a pressed key is highlighted while the finger is down only', () => {
        open();
        const c = keyCentre(kb, 'a');
        const visibleHl = () => kb.children.filter((w) => w.name === 'Panel' && w.node.visible && w !== kb.header).length;
        env.pointer.down(1, c.x, c.y);
        expect(visibleHl()).toBe(1);
        env.pointer.up(1, c.x, c.y);
        expect(visibleHl()).toBe(0);
    });
});

describe('layout transitions', () => {
    it('shift is one-shot, a second tap is caps lock, a third turns it off', () => {
        open();
        tap('shift');
        expect(kb.state.shift).toBe(true);
        tap('q');
        expect(field.getText()).toBe('Q');
        expect(kb.state.shift).toBe(false);
        tap('shift');
        tap('shift');
        expect(kb.state.caps).toBe(true);
        tap('w');
        tap('e');
        expect(field.getText()).toBe('QWE');
        tap('shift');
        expect(kb.state.caps).toBe(false);
        tap('r');
        expect(field.getText()).toBe('QWEr');
    });

    it('lang switches to the Cyrillic page and back', () => {
        open();
        tap('lang');
        expect(kb.state.layout).toBe('ru');
        tap('й');
        tap('ц');
        expect(field.getText()).toBe('йц');
        tap('lang');
        expect(kb.state.layout).toBe('en');
    });

    it('?123 opens the symbol pages, the shift slot flips between them, ABC returns', () => {
        open();
        tap('sym');
        expect(kb.state.layout).toBe('sym');
        tap('@');
        tap('shift');
        expect(kb.state.layout).toBe('sym2');
        tap('lang'); // ABC
        expect(kb.state.layout).toBe('en');
        expect(field.getText()).toBe('@');
    });

    it('the chat field remembers the letter page the player chose; a password always opens on EN', () => {
        open('chat');
        tap('lang');
        tap('close');
        field.focus();
        expect(kb.state.layout).toBe('ru');
        field.blur();
        const pw = new TextField({ kind: 'password', w: 200 });
        gui.layers.hud.add(pw);
        pw.focus();
        expect(kb.state.layout).toBe('en');
    });

    it('a field kind decides the first page (the Russian chat opens on RU)', () => {
        open('chat', { locale: 'ru' });
        expect(kb.state.layout).toBe('ru');
    });
});

describe('long press alternates (Russian e -> yo, soft sign -> hard sign)', () => {
    const ru = () => { open('chat', { locale: 'ru' }); };

    it('a tap types the letter on release, not on press', () => {
        ru();
        const c = keyCentre(kb, 'е');
        env.pointer.down(1, c.x, c.y);
        expect(field.getText()).toBe('');
        env.pointer.up(1, c.x, c.y);
        expect(field.getText()).toBe('е');
    });

    it('holding types the alternate once, and the release adds nothing', () => {
        ru();
        const c = keyCentre(kb, 'ь');
        env.pointer.down(1, c.x, c.y);
        gui.tick(REPEAT_DELAY_MS - 1);
        expect(field.getText()).toBe('');
        gui.tick(1);
        expect(field.getText()).toBe('ъ');
        gui.tick(2000);
        env.pointer.up(1, c.x, c.y);
        expect(field.getText()).toBe('ъ');
    });

    it('is upper case under shift, and a cancelled press types nothing', () => {
        ru();
        tap('shift');
        const c = keyCentre(kb, 'е');
        env.pointer.down(1, c.x, c.y);
        gui.tick(REPEAT_DELAY_MS);
        env.pointer.up(1, c.x, c.y);
        expect(field.getText()).toBe('Ё');
        env.pointer.down(2, c.x, c.y);
        kb.onPointerCancel({ id: 2 });
        expect(field.getText()).toBe('Ё');
    });
});

describe('backspace', () => {
    it('deletes once on press, repeats after the delay at the interval, stops on release', () => {
        open();
        field.setText('abcdefghijkl');
        const c = keyCentre(kb, 'backspace');
        env.pointer.down(1, c.x, c.y);
        expect(field.getText()).toBe('abcdefghijk');
        gui.tick(REPEAT_DELAY_MS - 1);
        expect(field.getText()).toBe('abcdefghijk');
        gui.tick(1);
        expect(field.getText()).toBe('abcdefghij');
        gui.tick(REPEAT_INTERVAL_MS * 3);
        expect(field.getText()).toBe('abcdefg');
        env.pointer.up(1, c.x, c.y);
        gui.tick(1000);
        expect(field.getText()).toBe('abcdefg');
    });

    it('a repeat is cancelled when the keyboard closes under the finger', () => {
        open();
        field.setText('abcdefghijkl');
        const c = keyCentre(kb, 'backspace');
        env.pointer.down(1, c.x, c.y);
        kb.close();
        gui.tick(2000);
        expect(field.getText()).toBe('abcdefghijk');
    });

    it('stops at an empty field without error', () => {
        open();
        const c = keyCentre(kb, 'backspace');
        env.pointer.down(1, c.x, c.y);
        gui.tick(2000);
        expect(field.getText()).toBe('');
        env.pointer.up(1, c.x, c.y);
    });
});

describe('enter and preview', () => {
    it('enter submits the field and lets go of the focus', () => {
        const sent = [];
        open('chat', { onSubmit: (t) => sent.push(t) });
        tap('h');
        tap('i');
        tap('enter');
        expect(sent).toEqual(['hi']);
        expect(kb.isOpen).toBe(false);
        expect(field.isFocused).toBe(false);
    });

    it('the preview row follows the edited text (bullets for a password with the newest character visible for a moment)', () => {
        open('password');
        tap('a');
        tap('b');
        expect(kb.preview.label.text).toBe('•b');
        env.advance(800);
        gui.tick(16);
        expect(kb.preview.label.text).toBe('••');
    });

    it('the preview shows the field placeholder while empty', () => {
        open('email', { placeholder: 'Email' });
        expect(kb.preview.hint.visible).toBe(true);
        tap('a');
        expect(kb.preview.hint.visible).toBe(false);
    });
});

describe('lifecycle', () => {
    it('destroying the gui root removes the listeners and clears gui.keyboard', () => {
        open();
        const k = kb;
        gui.root.destroy();
        expect(gui.keyboard).toBe(null);
        expect(k.destroyed).toBe(true);
        expect(k._offs).toHaveLength(0);
    });

    it('a gui resize re-computes the size and keeps the keyboard docked', () => {
        open();
        const before = kb.h;
        gui.resize(800, 360); // short window: the keys shrink
        expect(kb.h).toBeLessThan(before);
        expect(kb.y + kb.h).toBe(360);
    });

    it('rescale drops the painted pages', () => {
        const painter = { cleared: 0, get: vi.fn(() => undefined), clear() { this.cleared++; } };
        kb.painter = painter;
        kb.onRescale();
        expect(painter.cleared).toBe(1);
        expect(kb.metrics).toBe(null);
    });
});
