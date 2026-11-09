import { describe, it, expect } from 'vitest';
import { Emitter } from '../../src/core/emitter.js';
import { WorldInputCore, bindWorldInput } from '../../src/world/worldInput.js';

// A minimal DOM: EventTargets for the host / window / document, plain objects for the rest.
function dom() {
    const doc = Object.assign(new EventTarget(), { hidden: false, activeElement: null });
    const win = Object.assign(new EventTarget(), { document: doc });
    const host = Object.assign(new EventTarget(), {
        style: {},
        getBoundingClientRect: () => ({ left: 10, top: 20 }),
        setPointerCapture() {},
    });
    return { doc, win, host };
}

function fire(target, type, props = {}) {
    const e = Object.assign(new Event(type, { cancelable: true }), props);
    target.dispatchEvent(e);
    return e;
}

function setup({ joystick = true } = {}) {
    const d = dom();
    const sent = [];
    const calls = [];
    const controllers = {
        stick: { setInput: (v) => sent.push(v) },
        click: { handleClickOn: (...a) => calls.push(['click', ...a]), handleTapOn: (...a) => calls.push(['tap', ...a]) },
        hotbar: { isAiming: () => false, templateForKey: () => 0 },
        reset: () => calls.push(['reset']),
    };
    const state = { controls: { isJoystick: () => joystick } };
    const camera = { zoom: 1, setUserZoom() {}, zoomBySteps: (s) => calls.push(['steps', s]), resetZoom() {} };
    const core = new WorldInputCore({
        controllers: () => controllers, controls: state.controls, camera,
        pick: (x, y) => ({ hit: null, ground: { x, y } }), groundAt: (x, y) => ({ x, y }),
    });
    const stick = new Emitter();
    const input = bindWorldInput({ host: d.host, core, controllers: () => controllers, state, stick, win: d.win });
    return { d, sent, calls, input, stick, state };
}

describe('bindWorldInput', () => {
    it('WASD and arrows steer through the stick controller, diagonals normalised, only in the joystick scheme', () => {
        const t = setup();
        fire(t.d.win, 'keydown', { code: 'KeyD' });
        t.input.poll();
        expect(t.sent.at(-1)).toEqual({ active: true, dx: 1, dy: 0 });
        fire(t.d.win, 'keydown', { code: 'ArrowUp' });
        t.input.poll();
        expect(t.sent.at(-1).dx).toBeCloseTo(Math.SQRT1_2);
        expect(t.sent.at(-1).dy).toBeCloseTo(-Math.SQRT1_2);
        fire(t.d.win, 'keyup', { code: 'KeyD' });
        fire(t.d.win, 'keyup', { code: 'ArrowUp' });
        t.input.poll();
        expect(t.sent.at(-1)).toEqual({ active: false, dx: 0, dy: 0 });
        const mouse = setup({ joystick: false });
        fire(mouse.d.win, 'keydown', { code: 'KeyD' });
        mouse.input.poll();
        expect(mouse.sent).toEqual([]);
    });

    it('the HUD stick wins over a held key, and letting go gives the keys back', () => {
        const t = setup();
        fire(t.d.win, 'keydown', { code: 'KeyD' });
        t.input.poll();
        t.stick.emit('change', { active: true, dx: 0, dy: 1 });
        expect(t.sent.at(-1)).toEqual({ active: true, dx: 0, dy: 1 });
        t.stick.emit('change', { active: false, dx: 0, dy: 0 });
        expect(t.sent.at(-1)).toEqual({ active: true, dx: 1, dy: 0 });
    });

    it('ignores the keys while a text field has the focus', () => {
        const t = setup();
        t.d.doc.activeElement = { tagName: 'INPUT' };
        fire(t.d.win, 'keydown', { code: 'KeyD' });
        t.input.poll();
        expect(t.sent).toEqual([]);
    });

    it('ignores the keys, hotbar included, while a gui text field has the focus (typing())', () => {
        const d = dom();
        const sent = [];
        const pressed = [];
        let typing = false;
        const controllers = { stick: { setInput: (v) => sent.push(v) }, hotbar: { isAiming: () => false, templateForKey: (c) => (c === 'Digit1' ? 7 : 0), press: (id) => pressed.push(id) } };
        const state = { controls: { isJoystick: () => true } };
        const camera = { zoom: 1, setUserZoom() {}, zoomBySteps() {}, resetZoom() {} };
        const core = new WorldInputCore({ controllers: () => controllers, controls: state.controls, camera, pick: () => ({ hit: null, ground: { x: 0, y: 0 } }), groundAt: (x, y) => ({ x, y }) });
        const input = bindWorldInput({ host: d.host, core, controllers: () => controllers, state, typing: () => typing, win: d.win });
        typing = true;
        fire(d.win, 'keydown', { code: 'KeyD' });
        fire(d.win, 'keydown', { code: 'Digit1' });
        input.poll();
        expect(sent).toEqual([]);
        expect(pressed).toEqual([]);
        typing = false;
        fire(d.win, 'keydown', { code: 'Digit1' });
        expect(pressed).toEqual([7]);
    });

    it('an open window drops the held keys and ignores new ones until it closes', () => {
        const d = dom();
        const sent = [];
        let open = false;
        const controllers = { stick: { setInput: (v) => sent.push(v) }, hotbar: { isAiming: () => false, templateForKey: () => 0 } };
        const state = { controls: { isJoystick: () => true } };
        const camera = { zoom: 1, setUserZoom() {}, zoomBySteps() {}, resetZoom() {} };
        const core = new WorldInputCore({ controllers: () => controllers, controls: state.controls, camera, pick: () => ({ hit: null, ground: { x: 0, y: 0 } }), groundAt: (x, y) => ({ x, y }) });
        const input = bindWorldInput({ host: d.host, core, controllers: () => controllers, state, blocked: () => open, win: d.win });
        fire(d.win, 'keydown', { code: 'KeyD' });
        input.poll();
        expect(sent.at(-1)).toEqual({ active: true, dx: 1, dy: 0 });
        open = true; // an Inventory opens while D is still held
        input.poll();
        expect(sent.at(-1).active).toBe(false);
        fire(d.win, 'keydown', { code: 'KeyA' }); // a key pressed under the window does not walk either
        input.poll();
        expect(sent.at(-1).active).toBe(false);
        open = false;
        input.poll();
        expect(sent.at(-1).active).toBe(false); // the old D is forgotten, the A pressed under the window never counted
        fire(d.win, 'keydown', { code: 'KeyD' });
        input.poll();
        expect(sent.at(-1)).toEqual({ active: true, dx: 1, dy: 0 });
    });

    it('blur and a hidden page let go of everything and reset the controllers', () => {
        const t = setup();
        fire(t.d.win, 'keydown', { code: 'KeyD' });
        t.input.poll();
        fire(t.d.win, 'blur');
        expect(t.sent.at(-1).active).toBe(false);
        expect(t.calls.filter((c) => c[0] === 'reset')).toHaveLength(1);
        t.input.poll();
        expect(t.sent.at(-1).active).toBe(false); // the key is forgotten
        t.d.doc.hidden = true;
        fire(t.d.doc, 'visibilitychange');
        expect(t.calls.filter((c) => c[0] === 'reset')).toHaveLength(2);
    });

    it('pointer events on the host reach the core in host-relative coordinates; the HUD (another target) is ignored', () => {
        const t = setup();
        fire(t.d.host, 'pointerdown', { pointerType: 'mouse', button: 0, clientX: 110, clientY: 220, pointerId: 1 });
        expect(t.calls.at(-1)).toEqual(['click', 'left', null, { x: 100, y: 200 }, false]);
        const before = t.calls.length;
        const hud = fire(t.d.host, 'pointerdown', { pointerType: 'mouse', button: 0, clientX: 5, clientY: 5, pointerId: 1 });
        void hud;
        // dispatchEvent sets target = host for our fake; an element that is not the host or a canvas is a HUD child:
        const child = Object.assign(new Event('pointerdown', { cancelable: true }), { pointerType: 'mouse', button: 0, clientX: 1, clientY: 1, pointerId: 1 });
        Object.defineProperty(child, 'target', { value: { tagName: 'DIV' } });
        t.d.host.dispatchEvent(child);
        expect(t.calls.length).toBe(before + 1); // only the host-target press counted
    });

    it('contextmenu is suppressed, the wheel zooms and is not left to scroll the page', () => {
        const t = setup();
        expect(fire(t.d.host, 'contextmenu').defaultPrevented).toBe(true);
        const w = fire(t.d.host, 'wheel', { deltaY: -100, deltaMode: 0 });
        expect(w.defaultPrevented).toBe(true);
        expect(t.calls.at(-1)).toEqual(['steps', 1]);
    });

    it('dispose removes the listeners', () => {
        const t = setup();
        t.input.dispose();
        fire(t.d.win, 'keydown', { code: 'KeyD' });
        t.input.poll();
        expect(t.sent).toEqual([]);
        fire(t.d.host, 'pointerdown', { pointerType: 'mouse', button: 0, clientX: 1, clientY: 1, pointerId: 1 });
        expect(t.calls).toEqual([]);
    });
});
