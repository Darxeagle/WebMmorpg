import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { TextField, printableKey } from '../../../src/gui/keyboard/textField.js';
import { panelStyles } from '../../../src/gui/core/theme.js';
import { createKeyboard } from '../../../src/gui/keyboard/keyboard.js';
import { BLINK_MS, REVEAL_MS } from '../../../src/gui/keyboard/textLine.js';
import { makeGuiEnv } from './env.js';

let env;
let gui;
let kb;

function make(o = {}) {
    const f = new TextField({ kind: 'chat', w: 200, ...o });
    gui.layers.hud.add(f);
    gui.layout();
    return f;
}

beforeEach(() => {
    env = makeGuiEnv();
    gui = env.gui;
    kb = createKeyboard(gui, { animate: false, painter: null });
});
afterEach(() => {
    vi.unstubAllGlobals();
    env.dispose();
});

describe('TextField basics', () => {
    it('is as tall as the 40 CSS px tap target by default and keeps the editor as the source of truth', () => {
        const f = make();
        expect(f.h).toBe(40); // the touch target, UI px
        f.setText('hello');
        expect(f.getText()).toBe('hello');
        expect(f.editor.getText()).toBe('hello');
        expect(f.line.label.text).toBe('hello');
    });

    it('shows the placeholder only while empty', () => {
        const f = make({ placeholder: 'Press Enter to chat' });
        expect(f.line.hint.visible).toBe(true);
        f.setText('x');
        expect(f.line.hint.visible).toBe(false);
        f.setText('');
        expect(f.line.hint.visible).toBe(true);
        f.setPlaceholder('Other');
        expect(f.line.hint.text).toBe('Other');
    });

    it('onChange reports text changes, not caret moves', () => {
        const seen = [];
        const f = make({ onChange: (t) => seen.push(t) });
        f.editor.insert('ab');
        f.editor.moveCaret(-1);
        f.editor.insert('X');
        expect(seen).toEqual(['ab', 'aXb']);
    });

    it('applies the kind defaults: limits, filter, masking', () => {
        const name = make({ kind: 'name' });
        name.setText('abc def!gh');
        expect(name.getText()).toBe('abcdefgh');
        const pw = make({ kind: 'password' });
        pw.setText('secret');
        expect(pw.editor.getDisplay()).toBe('•'.repeat(6));
        const chat = make({ kind: 'chat', maxLength: 5 });
        chat.setText('123456789');
        expect(chat.getText()).toBe('12345');
    });

    it('draws a long text scrolled to the caret (no overflow of the box)', () => {
        const f = make({ w: 120 });
        f.setText('x'.repeat(60));
        expect(f.line.label.w).toBeLessThanOrEqual(f.line.w);
        f.editor.moveCaret('home');
        expect(f.line.label.text.startsWith('x')).toBe(true);
    });
});

describe('focus and the on-screen keyboard', () => {
    it('a tap focuses the field and opens the keyboard with the layout of its kind', () => {
        const f = make({ kind: 'email', x: 50, y: 100 });
        gui.layout();
        const e = env.pointer.down(1, 100, 120);
        env.pointer.up(1, 100, 120);
        expect(e.stopped).toBe(true);
        expect(f.isFocused).toBe(true);
        expect(gui.focus.isTyping()).toBe(true);
        expect(kb.isOpen).toBe(true);
        expect(kb.field).toBe(f);
        expect(kb.state.layout).toBe('en');
    });

    it('a drag that starts on the field does not focus it', () => {
        const f = make({ x: 50, y: 100 });
        gui.layout();
        env.pointer.down(1, 100, 120);
        env.pointer.move(1, 100, 190);
        env.pointer.up(1, 100, 190);
        expect(f.isFocused).toBe(false);
        expect(kb.isOpen).toBe(false);
    });

    it('the focused field gets the focus look, the caret blinks, blur stops all that', () => {
        const f = make();
        f.focus({ osk: false });
        expect(f.panel.style).toBe(panelStyles.fieldFocus);
        expect(f.line.caret.node.visible).toBe(true);
        gui.tick(BLINK_MS);
        expect(f.line.caret.node.visible).toBe(false);
        gui.tick(BLINK_MS);
        expect(f.line.caret.node.visible).toBe(true);
        f.blur();
        expect(f.line.caret.node.visible).toBe(false);
        expect(f.panel.style).toBe(panelStyles.field);
        expect(gui.focus.isTyping()).toBe(false);
    });

    it('typing restarts the blink so the caret is solid while the player types', () => {
        const f = make();
        f.focus({ osk: false });
        gui.tick(BLINK_MS);
        expect(f.line.caret.node.visible).toBe(false);
        f.editor.insert('a');
        expect(f.line.caret.node.visible).toBe(true);
    });

    it('a second tap inside the text of the focused field places the caret there', () => {
        const f = make({ x: 0, y: 100, w: 300 });
        f.setText('hello'); // 6 px per character, text starts at x = 8
        gui.layout();
        f.focus({ osk: false });
        env.pointer.down(1, 8 + 12 + 1, 120);
        env.pointer.up(1, 8 + 12 + 1, 120);
        expect(f.editor.caret).toBe(2);
    });

    it('destroying a focused field releases the focus and closes the keyboard', () => {
        const f = make();
        f.focus();
        expect(kb.isOpen).toBe(true);
        f.destroy();
        expect(gui.focus.isTyping()).toBe(false);
        expect(kb.isOpen).toBe(false);
    });

    it('Enter hops to `next` (keeping the keyboard) and submits through onSubmit', () => {
        const sent = [];
        const pw = make({ kind: 'password', y: 60 });
        const mail = make({ kind: 'email', next: pw, onSubmit: (t) => sent.push(t) });
        mail.focus();
        env.doc.key('a');
        env.doc.key('@');
        const e = env.doc.key('Enter');
        expect(sent).toEqual(['a@']);
        expect(e.prevented).toBe(true);
        expect(pw.isFocused).toBe(true);
        expect(kb.isOpen).toBe(true);
        expect(kb.field).toBe(pw);
        expect(kb.state.layout).toBe('en');
    });

    it('onSubmit returning false keeps the focus', () => {
        const f = make({ onSubmit: () => false });
        f.focus({ osk: false });
        env.doc.key('Enter');
        expect(f.isFocused).toBe(true);
    });
});

describe('physical keyboard', () => {
    it('types printable keys including Cyrillic and emoji; the world never sees them', () => {
        const f = make();
        f.focus({ osk: false });
        const e = env.doc.key('ж');
        env.doc.key('a');
        env.doc.key('w');
        env.doc.key('\u{1F600}');
        expect(f.getText()).toBe('жaw\u{1F600}');
        expect(e.prevented).toBe(true);
        expect(e.stopped).toBe(true);
    });

    it('edits with Backspace, Delete and the arrow / Home / End keys', () => {
        const f = make();
        f.focus({ osk: false });
        f.setText('abcd');
        env.doc.key('Backspace');
        expect(f.getText()).toBe('abc');
        env.doc.key('Home');
        env.doc.key('Delete');
        expect(f.getText()).toBe('bc');
        env.doc.key('ArrowRight');
        env.doc.key('X');
        expect(f.getText()).toBe('bXc');
        env.doc.key('ArrowLeft');
        env.doc.key('ArrowLeft');
        env.doc.key('Y');
        expect(f.getText()).toBe('YbXc');
        env.doc.key('End');
        env.doc.key('Z');
        expect(f.getText()).toBe('YbXcZ');
    });

    it('Enter submits and releases the focus; Escape releases it without submitting', () => {
        const sent = [];
        const f = make({ onSubmit: (t) => sent.push(t) });
        f.focus({ osk: false });
        env.doc.key('h');
        env.doc.key('Enter');
        expect(sent).toEqual(['h']);
        expect(f.isFocused).toBe(false);
        f.focus({ osk: false });
        env.doc.key('Escape');
        expect(f.isFocused).toBe(false);
        expect(sent).toEqual(['h']);
    });

    it('Escape also takes the on-screen keyboard away', () => {
        const f = make();
        f.focus();
        expect(kb.isOpen).toBe(true);
        env.doc.key('Escape');
        expect(kb.isOpen).toBe(false);
    });

    it('keeps its filter and limit for physical keys too', () => {
        const f = make({ kind: 'name' });
        f.focus({ osk: false });
        env.doc.key('ж');
        env.doc.key('a');
        env.doc.key(' ');
        expect(f.getText()).toBe('a');
    });

    it('lets shortcuts and modifier keys pass', () => {
        const f = make();
        f.focus({ osk: false });
        expect(env.doc.key('c', { ctrlKey: true }).prevented).toBe(false);
        expect(env.doc.key('Shift').prevented).toBe(false);
        expect(env.doc.key('F5').prevented).toBe(false);
        expect(f.getText()).toBe('');
        expect(printableKey({ key: 'a', ctrl: true, alt: false })).toBe(false);
        expect(printableKey({ key: '@', ctrl: true, alt: true })).toBe(true); // AltGr
        expect(printableKey({ key: 'Enter' })).toBe(false);
    });

    it('Ctrl+V pastes the clipboard text (one line) when the browser allows it', async () => {
        vi.stubGlobal('navigator', { clipboard: { readText: () => Promise.resolve('pasted\ntext') } });
        const f = make();
        f.focus({ osk: false });
        const e = env.doc.key('v', { ctrlKey: true });
        expect(e.prevented).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(f.getText()).toBe('pasted text');
    });

    it('Ctrl+V without a clipboard API or with a denied one does nothing and does not throw', async () => {
        vi.stubGlobal('navigator', {});
        const f = make();
        f.focus({ osk: false });
        env.doc.key('v', { ctrlKey: true });
        vi.stubGlobal('navigator', { clipboard: { readText: () => Promise.reject(new Error('denied')) } });
        env.doc.key('v', { ctrlKey: true });
        await Promise.resolve();
        await Promise.resolve();
        expect(f.getText()).toBe('');
    });

    it('Tab moves to the next field when there is one', () => {
        const b = make({ y: 50 });
        const a = make({ next: b });
        a.focus({ osk: false });
        expect(env.doc.key('Tab').prevented).toBe(true);
        expect(b.isFocused).toBe(true);
        expect(env.doc.key('Tab').prevented).toBe(false);
    });
});

describe('masked fields', () => {
    it('reveal the newest character for a moment, then bullets', () => {
        const f = make({ kind: 'password' });
        f.focus({ osk: false });
        env.doc.key('a');
        env.doc.key('b');
        expect(f.line.label.text).toBe('•b');
        env.advance(REVEAL_MS + 1);
        gui.tick(16);
        expect(f.line.label.text).toBe('••');
        expect(f.getText()).toBe('ab');
    });
});
