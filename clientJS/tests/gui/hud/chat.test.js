import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Emitter } from '../../../src/core/emitter.js';
import { Widget } from '../../../src/gui/core/widget.js';
import { ChatModel } from '../../../src/model/chatModel.js';
import { Chat, ChatLine, chatMode, enterShouldFocusChat, indentFor, MAX_LINES, LOG_HEIGHT, STICK_RESERVE } from '../../../src/gui/hud/chat.js';
import { createKeyboard } from '../../../src/gui/keyboard/keyboard.js';
import { makeGuiEnv, keyCentre } from '../keyboard/env.js';
import { useLanguage } from '../../helpers/locale.js';

let env;
let gui;
let state;
let sent;
let joystick;
let chat;

class Controls extends Emitter {
    isJoystick() { return joystick; }
}

function build(o = {}) {
    chat = new Chat({ state, commands: { sendChatMessage: (t) => sent.push(t) }, doc: env.doc, ...o });
    gui.layers.hud.add(chat);
    gui.layout();
    return chat;
}

beforeEach(() => {
    env = makeGuiEnv({ w: 800, h: 700 });
    gui = env.gui;
    joystick = false;
    sent = [];
    vi.stubGlobal('navigator', { language: 'en-US' });
    state = { chat: new ChatModel(), controls: new Controls() };
});
afterEach(() => {
    vi.unstubAllGlobals();
    env.dispose();
});

describe('chatMode (the DOM short / tight rules)', () => {
    it('hides on short windows, and on tight ones only while the stick is shown', () => {
        expect(chatMode(500, false)).toBe('hidden');
        expect(chatMode(519, true)).toBe('hidden');
        expect(chatMode(520, false)).toBe('full');
        expect(chatMode(600, false)).toBe('full');
        expect(chatMode(600, true)).toBe('hidden');
        expect(chatMode(659, true)).toBe('hidden');
        expect(chatMode(660, true)).toBe('full');
        expect(chatMode(900, true)).toBe('full');
    });

    it('a physical Enter does not steal the focus from a DOM field', () => {
        expect(enterShouldFocusChat({ tagName: 'input' })).toBe(false);
        expect(enterShouldFocusChat({ tagName: 'DIV', isContentEditable: true })).toBe(false);
        expect(enterShouldFocusChat({ tagName: 'DIV' })).toBe(true);
        expect(enterShouldFocusChat(null)).toBe(true);
    });

    it('indentFor covers the name with at least one space', () => {
        expect(indentFor(0, 6)).toBe(1);
        expect(indentFor(30, 6)).toBe(5);
        expect(indentFor(31, 6)).toBe(6);
    });
});

describe('message log', () => {
    it('shows the history already in the model and new messages as they arrive', () => {
        state.chat.addMessage({ senderId: 1, senderName: 'Ann', text: 'hello' });
        build();
        expect(chat.log.content.children).toHaveLength(1);
        state.chat.addMessage({ senderId: 2, senderName: 'Bob', text: 'hi Ann' });
        expect(chat.log.content.children).toHaveLength(2);
        const line = chat.log.content.children[1];
        expect(line.senderLabel.text).toBe('Bob:');
        expect(line.text).toBe('hi Ann');
    });

    it('colours like the DOM: the sender bold gold, the text plain', () => {
        build();
        state.chat.addMessage({ senderName: 'Ann', text: 'x' });
        const line = chat.log.content.children[0];
        expect(line.senderLabel.style.bold).toBe(true);
        expect(line.senderLabel.style.color).toBe(0xd4b96a);
        expect(line.bodyLabel.style.bold).toBe(false);
    });

    it('keeps the last MAX_LINES messages and releases the text of the dropped ones', () => {
        build();
        for (let i = 0; i < MAX_LINES + 30; i++) state.chat.addMessage({ senderName: 'A', text: `m${i}` });
        const kids = chat.log.content.children;
        expect(kids).toHaveLength(MAX_LINES);
        expect(kids[0].text).toBe('m30');
        expect(kids[MAX_LINES - 1].text).toBe(`m${MAX_LINES + 29}`);
        const alive = [...env.cache.values()].filter((r) => r.refs > 0);
        expect(alive.length).toBeLessThanOrEqual(MAX_LINES * 2 + 8);
    });

    it('only the newest MAX_LINES of a long history are built', () => {
        for (let i = 0; i < 150; i++) state.chat.addMessage({ senderName: 'A', text: `m${i}` });
        build();
        expect(chat.log.content.children).toHaveLength(MAX_LINES);
        expect(chat.log.content.children[0].text).toBe('m50');
    });

    it('cleared empties the log', () => {
        build();
        state.chat.addMessage({ senderName: 'A', text: 'x' });
        state.chat.clear();
        expect(chat.log.content.children).toHaveLength(0);
    });

    it('wraps the text at the row width and indents its first line past the name (no-break spaces)', () => {
        build();
        state.chat.addMessage({ senderName: 'Ann', text: 'word '.repeat(60) });
        const line = chat.log.content.children[0];
        expect(line.bodyLabel.maxW).toBe(chat.lineWidth);
        expect(line.bodyLabel.maxLines).toBe(0);
        const lead = /^ +/.exec(line.bodyLabel.text)[0].length;
        expect(lead * 6).toBeGreaterThanOrEqual(line.senderLabel.w); // fake metrics: 6 px per character
        expect(lead * 6).toBeLessThan(line.senderLabel.w + 12);
        expect(line.bodyLabel.w).toBeLessThanOrEqual(chat.lineWidth);
    });

    it('a very long name is cut with an ellipsis at half the row', () => {
        build();
        state.chat.addMessage({ senderName: 'N'.repeat(80), text: 'x' });
        const line = chat.log.content.children[0];
        expect(line.senderLabel.maxW).toBeLessThanOrEqual(chat.lineWidth / 2);
        expect(line.senderLabel.maxLines).toBe(1);
    });

    it('the keyboard opens on the page of the interface language: Cyrillic for Russian, Latin otherwise (the browser language no longer decides)', () => {
        useLanguage('ru');
        build();
        expect(chat.input.defaults.layout).toBe('ru');
        useLanguage('en');
        vi.stubGlobal('navigator', { language: 'ru-RU' });
        build();
        expect(chat.input.defaults.layout).toBe('en');
    });

    it('scrolls to the newest message when you are at the bottom, stays put when you read up', () => {
        build();
        for (let i = 0; i < 30; i++) state.chat.addMessage({ senderName: 'A', text: `line ${i}` });
        gui.layout();
        gui.tick(16);
        expect(chat.log.maxOffset).toBeGreaterThan(0);
        expect(chat.log.offset).toBe(chat.log.maxOffset);
        chat.log.scrollTo(0);
        state.chat.addMessage({ senderName: 'A', text: 'new' });
        gui.layout();
        gui.tick(16);
        expect(chat.log.offset).toBe(0);
        chat.log.scrollTo(chat.log.maxOffset);
        state.chat.addMessage({ senderName: 'A', text: 'newer' });
        gui.layout();
        gui.tick(16);
        expect(chat.log.offset).toBe(chat.log.maxOffset);
    });

    it('a width change re-wraps the rows', () => {
        build();
        state.chat.addMessage({ senderName: 'A', text: 'word '.repeat(30) });
        const line = chat.log.content.children[0];
        const h0 = line.h;
        gui.resize(300, 700); // narrower than the 320 default
        expect(chat.w).toBeLessThan(320);
        expect(line.w).toBe(chat.lineWidth);
        expect(line.h).toBeGreaterThanOrEqual(h0);
    });
});

describe('sending', () => {
    it('submit sends the trimmed text through commands.sendChatMessage, clears the field and lets go of the focus', () => {
        build();
        chat.input.focus({ osk: false });
        for (const ch of '  hello world ') env.doc.key(ch);
        env.doc.key('Enter');
        expect(sent).toEqual(['hello world']);
        expect(chat.input.getText()).toBe('');
        expect(chat.input.isFocused).toBe(false);
    });

    it('an empty message sends nothing but still lets go', () => {
        build();
        chat.input.focus({ osk: false });
        env.doc.key(' ');
        env.doc.key('Enter');
        expect(sent).toEqual([]);
        expect(chat.input.isFocused).toBe(false);
    });

    it('limits the text to 200 characters', () => {
        build();
        chat.input.focus({ osk: false });
        chat.input.setText('x'.repeat(300));
        expect(chat.input.getText()).toHaveLength(200);
    });

    it('works through the on-screen keyboard too', () => {
        const kb = createKeyboard(gui, { animate: false, painter: null });
        build();
        // The input's tap target: the bottom row of the chat.
        const g = chat.input.globalPos({ x: 0, y: 0 });
        env.pointer.down(1, g.x + 50, g.y + 20);
        env.pointer.up(1, g.x + 50, g.y + 20);
        expect(kb.field).toBe(chat.input);
        for (const k of ['h', 'i']) {
            const c = keyCentre(kb, k);
            env.pointer.down(2, c.x, c.y);
            env.pointer.up(2, c.x, c.y);
        }
        const e = keyCentre(kb, 'enter');
        env.pointer.down(2, e.x, e.y);
        env.pointer.up(2, e.x, e.y);
        expect(sent).toEqual(['hi']);
        expect(kb.isOpen).toBe(false);
    });
});

describe('physical Enter', () => {
    it('focuses the input without the on-screen keyboard', () => {
        const kb = createKeyboard(gui, { animate: false, painter: null });
        build();
        const e = env.doc.key('Enter');
        expect(e.prevented).toBe(true);
        expect(chat.input.isFocused).toBe(true);
        expect(kb.isOpen).toBe(false);
    });

    it('does nothing while another field has the keyboard, while a DOM input is the target, when inactive, or when the chat is hidden', () => {
        build({ isActive: () => active });
        let active = false;
        expect(env.doc.key('Enter').prevented).toBe(false);
        active = true;
        expect(env.doc.key('Enter', { target: { tagName: 'INPUT' } }).prevented).toBe(false);
        gui.modal.isOpen = true;
        expect(env.doc.key('Enter').prevented).toBe(false);
        gui.modal.isOpen = false;
        gui.resize(800, 400); // short
        expect(chat.mode).toBe('hidden');
        expect(env.doc.key('Enter').prevented).toBe(false);
        expect(chat.input.isFocused).toBe(false);
    });

    it('ignores key repeat', () => {
        build();
        expect(env.doc.key('Enter', { repeat: true }).prevented).toBe(false);
    });
});

describe('short / tight screens', () => {
    it('is hidden when the window is short and comes back when it grows', () => {
        build();
        expect(chat.mode).toBe('full');
        expect(chat.visible).toBe(true);
        gui.resize(800, 500);
        expect(chat.mode).toBe('hidden');
        expect(chat.visible).toBe(false);
        gui.resize(800, 700);
        expect(chat.mode).toBe('full');
        expect(chat.visible).toBe(true);
    });

    it('is hidden next to the stick on a tight screen and follows scheme changes', () => {
        build();
        gui.resize(800, 600);
        expect(chat.mode).toBe('full');
        joystick = true;
        state.controls.emit('scheme_changed', 'joystick');
        expect(chat.mode).toBe('hidden');
        joystick = false;
        state.controls.emit('scheme_changed', 'mouse');
        expect(chat.mode).toBe('full');
    });

    it('hiding drops the focus', () => {
        build();
        chat.input.focus({ osk: false });
        gui.resize(800, 400);
        expect(chat.input.isFocused).toBe(false);
    });
});

describe('placement and the keyboard', () => {
    const bottom = () => chat.y + chat.h;

    it('sits in the bottom-left of the safe rect; the stick reserves 200 px below while shown', () => {
        build();
        expect(chat.x).toBe(12);
        expect(bottom()).toBe(700 - 12);
        expect(chat.h).toBe(LOG_HEIGHT + 4 + chat.input.h);
        joystick = true;
        state.controls.emit('scheme_changed', 'joystick');
        gui.layout();
        expect(bottom()).toBe(700 - 12 - STICK_RESERVE);
        chat.setReserveBelow(250);
        gui.layout();
        expect(bottom()).toBe(700 - 12 - 250);
    });

    it('lifts above the keyboard while it edits the chat input and drops back afterwards', () => {
        const kb = createKeyboard(gui, { animate: false, painter: null });
        build();
        chat.input.focus();
        gui.layout();
        expect(kb.isOpen).toBe(true);
        expect(bottom()).toBe(700 - kb.h - 4);
        expect(chat.input.y + chat.y + chat.input.h).toBeLessThanOrEqual(kb.y);
        chat.input.blur();
        gui.layout();
        expect(bottom()).toBe(700 - 12);
    });

    it('does not lift for a keyboard that edits some other field', () => {
        const kb = createKeyboard(gui, { animate: false, painter: null });
        build();
        gui.events.emit('keyboard', 200, { field: {} });
        gui.layout();
        expect(bottom()).toBe(700 - 12);
        expect(kb.isOpen).toBe(false);
    });

    it('keeps inside the safe area', () => {
        env.dispose();
        env = makeGuiEnv({ w: 800, h: 700, safe: { l: 20, t: 0, r: 0, b: 30 } });
        gui = env.gui;
        state = { chat: new ChatModel(), controls: new Controls() };
        build();
        expect(chat.x).toBe(20 + 12);
        expect(bottom()).toBe(700 - 30 - 12);
    });
});

describe('lifecycle', () => {
    it('destroying the chat removes its listeners', () => {
        build();
        const offs = chat._offs.length;
        expect(offs).toBeGreaterThan(0);
        chat.destroy();
        expect(chat._offs).toHaveLength(0);
        state.chat.addMessage({ senderName: 'A', text: 'x' }); // nobody listens
        expect(env.doc.key('Enter').prevented).toBe(false);
    });

    it('ChatLine re-wraps on rescale', () => {
        const line = new ChatLine('Ann', 'hello there', 200);
        const spy = vi.spyOn(line, 'setWidth');
        line.onRescale();
        expect(spy).toHaveBeenCalledWith(200);
    });
});

describe('slotted chat (the HUD places it)', () => {
    it('sits at the top-left of its slot, no stick reserve and no keyboard lift of its own', () => {
        joystick = true;
        const slot = new Widget({ name: 'slot', w: 320, h: 154 });
        gui.layers.hud.add(slot);
        slot.place(30, 300, 320, 154);
        const c = new Chat({ state, commands: { sendChatMessage: (t) => sent.push(t) }, doc: env.doc, slotted: true });
        slot.add(c);
        gui.layout();
        expect(c.x).toBe(0);
        expect(c.y).toBe(0);
        createKeyboard(gui);
        c.input.focus();
        gui.layout();
        expect(c.y).toBe(0); // the HUD lays the bar out by rects (and above the keyboard); the chat itself stays put inside the slot
    });

    it('is never hidden by a short window, even with the stick (the HUD gives it a corner column)', () => {
        joystick = true;
        const slot = new Widget({ name: 'slot', w: 320, h: 154 });
        gui.layers.hud.add(slot);
        const c = new Chat({ state, commands: { sendChatMessage: (t) => sent.push(t) }, doc: env.doc, slotted: true });
        slot.add(c);
        gui.resize(800, 400); // short
        expect(c.mode).toBe('full');
        expect(c.visible).toBe(true);
    });
});
