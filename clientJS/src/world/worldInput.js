// Pointer, wheel and keyboard on the game world. Port of clientGodot/src/world/world_input.gd.
//
// Two layers:
//   WorldInputCore    pure: fed plain event records ({pointerId, pointerType, button, x, y, ctrlKey, shiftKey}, x/y in CSS px relative to the
//                     canvas host), decides what a gesture means and calls the controllers. Unit-tested with fake events.
//   bindWorldInput    the DOM half: listeners on the canvas host (the gui pointer router listens first in the capture phase, so a press the in-canvas
//                     HUD took never gets here), WASD / arrows polled each frame and merged with the HUD stick (MoveInput) into `controllers.stick.setInput`.
//
// Semantics: mouse left = select (or confirm an armed ground skill), right = act / walk / cancel the aim, middle = reset zoom, wheel = zoom
// 1.12 per notch about the screen centre. A finger: a tap fires on RELEASE at the lift point (a finger that drifts is still a tap); the
// second finger starts a pinch (PinchTracker) and cancels the first one's pending tap; a third finger and the one left over are ignored
// until they lift. The aim reticle of an armed ground skill follows the pointer / finger.
import { PinchTracker } from '../logic/pinchTracker.js';
import { MoveInput } from '../logic/moveInput.js';

export const WHEEL_NOTCH_PX = 100;
const MAX_WHEEL_STEPS = 3;

/** Wheel event -> zoom notches (positive = closer): a mouse notch (~100 px) is one step, a smooth trackpad scrolls fractions. */
export function wheelSteps(deltaY, deltaMode = 0) {
    const raw = deltaMode === 0 ? deltaY / WHEEL_NOTCH_PX : deltaMode === 1 ? deltaY / 3 : deltaY;
    const steps = -raw;
    return Math.max(-MAX_WHEEL_STEPS, Math.min(MAX_WHEEL_STEPS, steps));
}

export class WorldInputCore {
    /**
     * @param {object} o
     * @param {() => any} o.controllers  returns the controllers (or null/undefined: clicks then do nothing)
     * @param {{isJoystick: Function}|null} [o.controls]  state.controls (the scheme decides what a tap means)
     * @param {{zoom: number, setUserZoom: Function, zoomBySteps: Function, resetZoom: Function}} o.camera
     * @param {(x: number, y: number) => {hit: ({kind: string, id: number}|null), ground: {x: number, y: number}}} o.pick
     * @param {(x: number, y: number) => {x: number, y: number}} o.groundAt
     * @param {() => void} [o.releaseFocus]  hands the keyboard back from a text box (clicking the world does that)
     */
    constructor({ controllers, controls = null, camera, pick, groundAt, releaseFocus = () => {} }) {
        this.getControllers = controllers;
        this.controls = controls;
        this.camera = camera;
        this.pick = pick;
        this.groundAt = groundAt;
        this.releaseFocus = releaseFocus;
        this.pinch = new PinchTracker();
        this._tapId = -1;
        this._pinchStartZoom = 1;
        this._pos = { x: 0, y: 0 };
    }

    _isJoystick() {
        return !!(this.controls && this.controls.isJoystick());
    }

    // The aim reticle follows the pointer (a no-op unless a ground skill is armed).
    _aimAt(x, y) {
        const c = this.getControllers();
        if (c && c.hotbar && c.hotbar.isAiming()) c.hotbar.updateAim(this.groundAt(x, y));
    }

    pointerDown(e) {
        if (e.pointerType === 'mouse') {
            if (e.button === 1) { this.camera.resetZoom(); return true; }
            if (e.button !== 0 && e.button !== 2) return false;
            this.releaseFocus();
            const { hit, ground } = this.pick(e.x, e.y);
            const c = this.getControllers();
            if (c && c.click) c.click.handleClickOn(e.button === 0 ? 'left' : 'right', hit, ground, !!(e.ctrlKey || e.shiftKey));
            return true;
        }
        const p = this._pos;
        p.x = e.x;
        p.y = e.y;
        if (this.pinch.press(e.pointerId, p)) {
            this._tapId = -1; // the first finger's tap is off
            this._pinchStartZoom = this.camera.zoom;
        }
        if (this.pinch.isIgnored(e.pointerId)) return true;
        this._tapId = e.pointerId;
        this._aimAt(e.x, e.y);
        return true;
    }

    pointerMove(e) {
        if (e.pointerType === 'mouse') {
            this._aimAt(e.x, e.y);
            return;
        }
        const p = this._pos;
        p.x = e.x;
        p.y = e.y;
        if (this.pinch.drag(e.pointerId, p) && this.pinch.isPinching()) {
            this.camera.setUserZoom(this._pinchStartZoom * this.pinch.scale());
        }
        if (this.pinch.isIgnored(e.pointerId)) return;
        if (e.pointerId === this._tapId) this._aimAt(e.x, e.y); // the finger stays a tap wherever it goes, and fires where it lifts
    }

    pointerUp(e) {
        if (e.pointerType === 'mouse') return;
        if (this.pinch.release(e.pointerId)) {
            if (e.pointerId === this._tapId) this._tapId = -1;
            return;
        }
        if (e.pointerId !== this._tapId) return;
        this._tapId = -1;
        this.releaseFocus();
        const { hit, ground } = this.pick(e.x, e.y);
        const c = this.getControllers();
        if (!c || !c.click) return;
        if (this._isJoystick() && c.click.handleTapOn) c.click.handleTapOn(hit, ground, false);
        else c.click.handleClickOn('left', hit, ground, false);
    }

    pointerCancel(e) {
        if (e.pointerType === 'mouse') return;
        this.pinch.release(e.pointerId);
        if (e.pointerId === this._tapId) this._tapId = -1;
    }

    wheel(deltaY, deltaMode = 0) {
        const steps = wheelSteps(deltaY, deltaMode);
        if (steps !== 0) this.camera.zoomBySteps(steps);
    }

    /** Hotbar keys, Q (quick use), Escape (cancel the aim) and Home (reset zoom). `e` = {code, ctrlKey, shiftKey, repeat}. True when handled. */
    keyDown(e) {
        if (e.code === 'Home') { this.camera.resetZoom(); return true; }
        const c = this.getControllers();
        // Q: use the first usable bag stack (a potion) or flash "nothing to use". Not on key repeat, like the hotbar keys.
        if (e.code === 'KeyQ' && c && c.itemUse) {
            if (!e.repeat) c.itemUse.useFirstUsable();
            return true;
        }
        if (!c || !c.hotbar) return false;
        if (e.code === 'Escape') {
            if (c.hotbar.isAiming()) { c.hotbar.cancelAim(); return true; }
            return false;
        }
        if (e.repeat) return false;
        const id = c.hotbar.templateForKey(e.code);
        if (id !== 0) { c.hotbar.press(id, !!(e.ctrlKey || e.shiftKey)); return true; }
        return false;
    }

    /** The page is hidden / lost focus: forget every finger. */
    reset() {
        this.pinch.reset();
        this._tapId = -1;
    }
}

// WASD and arrows, by physical key: [negative axis, positive axis].
const KEYS_X = [['KeyA', 'ArrowLeft'], ['KeyD', 'ArrowRight']];
const KEYS_Y = [['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']];

/** True while a text field has the focus (keys then belong to it). */
export function isTyping(doc = globalThis.document) {
    const el = doc && doc.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
}

/**
 * Wires the DOM to a WorldInputCore. Returns `{core, moveInput, poll, reset, dispose}`; call `poll()` once per frame.
 * @param {object} o
 * @param {HTMLElement} o.host
 * @param {WorldInputCore} o.core
 * @param {() => any} o.controllers
 * @param {{controls: {isJoystick: Function}}} o.state
 * @param {{on: Function}|null} [o.stick] the HUD stick: emits 'change' {active, dx, dy}
 * @param {() => boolean} [o.typing] true while a gui text field holds the keyboard (gui/core/focus.js `isTyping`); the DOM test (an <input> focused) stays
 *        for the pages that still have one (demos)
 * @param {() => boolean} [o.blocked] true while a window is open: the keyboard then walks nobody (like typing); keys held at that
 *        moment are forgotten, so the character stops instead of walking on under the window
 * @param {Window} [o.win]
 */
export function bindWorldInput({ host, core, controllers, state, stick = null, blocked = () => false, typing = () => false, win = globalThis.window }) {
    const doc = win.document;
    const moveInput = new MoveInput();
    const down = new Set();
    const offs = [];
    const listen = (target, type, fn, opts) => {
        target.addEventListener(type, fn, opts);
        offs.push(() => target.removeEventListener(type, fn, opts));
    };

    offs.push(moveInput.on('changed', (v) => {
        const c = controllers();
        if (c && c.stick) c.stick.setInput({ active: v.x !== 0 || v.y !== 0, dx: v.x, dy: v.y });
    }));
    if (stick) {
        offs.push(stick.on('change', (s) => {
            if (!s || !s.active) moveInput.setPad({ x: 0, y: 0 });
            else moveInput.setPad({ x: s.dx, y: s.dy });
        }));
    }

    const rect = () => host.getBoundingClientRect();
    const rec = (e) => {
        const r = rect();
        return { pointerId: e.pointerId, pointerType: e.pointerType, button: e.button, x: e.clientX - r.left, y: e.clientY - r.top, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey };
    };
    const onWorld = (e) => e.target === host || (e.target && e.target.tagName === 'CANVAS');

    host.style.touchAction = 'none';
    listen(host, 'pointerdown', (e) => {
        if (!onWorld(e)) return;
        if (e.pointerType !== 'mouse') { try { host.setPointerCapture(e.pointerId); } catch { /* the pointer is gone */ } }
        if (core.pointerDown(rec(e))) e.preventDefault();
    });
    listen(host, 'pointermove', (e) => { core.pointerMove(rec(e)); });
    listen(host, 'pointerup', (e) => { core.pointerUp(rec(e)); });
    listen(host, 'pointercancel', (e) => { core.pointerCancel(rec(e)); });
    listen(host, 'contextmenu', (e) => { e.preventDefault(); });
    listen(host, 'wheel', (e) => {
        if (!onWorld(e)) return;
        e.preventDefault();
        core.wheel(e.deltaY, e.deltaMode);
    }, { passive: false });

    listen(win, 'keydown', (e) => {
        if (typing() || isTyping(doc)) return;
        if (!blocked() && (e.code.startsWith('Key') || e.code.startsWith('Arrow'))) down.add(e.code);
        if (core.keyDown(e)) e.preventDefault();
    });
    listen(win, 'keyup', (e) => { down.delete(e.code); });

    const reset = () => {
        down.clear();
        core.reset();
        moveInput.setPad({ x: 0, y: 0 });
        moveInput.setKeys(0, 0);
        const c = controllers();
        if (c && c.reset) c.reset();
    };
    listen(win, 'blur', reset);
    listen(doc, 'visibilitychange', () => { if (doc.hidden) reset(); });

    const anyDown = (codes) => codes.some((k) => down.has(k));
    return {
        core,
        moveInput,
        /** Once per frame: WASD / arrows into the merged move vector (only in the joystick scheme, never while typing or under a window). */
        poll() {
            let x = 0;
            let y = 0;
            if (blocked()) down.clear();
            if (state.controls.isJoystick() && !typing() && !isTyping(doc) && !blocked()) {
                x = MoveInput.keysAxis(anyDown(KEYS_X[0]), anyDown(KEYS_X[1]));
                y = MoveInput.keysAxis(anyDown(KEYS_Y[0]), anyDown(KEYS_Y[1]));
            }
            moveInput.setKeys(x, y);
        },
        reset,
        dispose() {
            for (const off of offs) off();
            offs.length = 0;
            down.clear();
        },
    };
}
