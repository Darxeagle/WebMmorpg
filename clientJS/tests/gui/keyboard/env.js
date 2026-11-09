// A fuller fake gui for the input widgets: the helpers.js environment plus a root with layers, the real focus holder (fed by a fake document), the real
// pointer router on a fake host, a gui event emitter and a layout runner. Text is measured as 6 UI px per character.
import { Emitter } from '../../../src/core/emitter.js';
import { Widget } from '../../../src/gui/core/widget.js';
import { createFocus } from '../../../src/gui/core/focus.js';
import { createPointers } from '../../../src/gui/core/pointers.js';
import { ctx } from '../../../src/gui/core/context.js';
import { setMeasureOverride } from '../../../src/gui/keyboard/textMeasure.js';
import { makeEnv, makeHost } from '../helpers.js';

/** A fake document: capture / bubble are not distinguished, listeners run in registration order. */
export function makeDoc() {
    const listeners = {};
    return {
        hidden: false,
        listeners,
        addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
        removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter((f) => f !== fn); },
        /** Fires a keydown; returns the event (stopped / prevented flags tell what the gui did with it). */
        key(key, props = {}) {
            const e = { type: 'keydown', key, code: props.code || '', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, repeat: false, target: null, stopped: false, prevented: false,
                ...props, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; } };
            for (const fn of (listeners.keydown || []).slice()) { if (e.stopped) break; fn(e); }
            return e;
        },
    };
}

export function makeGuiEnv({ w = 800, h = 700, uiScale = 1, safe = { l: 0, t: 0, r: 0, b: 0 } } = {}) {
    const origNow = ctx.now;
    const env = makeEnv({ w, h, uiScale });
    const gui = env.gui;
    gui.size.safe = safe;
    const doc = makeDoc();
    const host = makeHost({ left: 0, top: 0, width: w * uiScale, height: h * uiScale });
    gui.events = new Emitter();
    gui.focus = createFocus({ doc });
    gui.modal = { isOpen: false };
    const root = new Widget({ name: 'root', w, h });
    root._setAttached(true);
    const layer = (name) => { const l = new Widget({ name }).setAnchor('fill'); root.add(l); return l; };
    gui.root = root;
    gui.layers = { hud: layer('hud'), windows: layer('windows'), modal: layer('modal'), overlay: layer('overlay') };
    gui.pointers = createPointers({ host, root: () => root, scale: () => uiScale, win: null, doc: null });
    gui.layout = () => root.layoutTree();
    gui.resize = (nw, nh) => { gui.size.uiW = nw; gui.size.uiH = nh; root.place(0, 0, nw, nh); gui.layout(); gui.events.emit('resize', gui.size); gui.layout(); };
    gui.keyboard = null;
    let t = 1000;
    ctx.now = () => t;
    setMeasureOverride((text) => Array.from(text).length * 6);
    const pointer = {
        host,
        /** Pointer events at root UI px (x, y). */
        down(id, x, y, extra = {}) { return host.fire('pointerdown', { pointerId: id, clientX: x * uiScale, clientY: y * uiScale, ...extra }); },
        move(id, x, y) { return host.fire('pointermove', { pointerId: id, clientX: x * uiScale, clientY: y * uiScale }); },
        up(id, x, y) { return host.fire('pointerup', { pointerId: id, clientX: x * uiScale, clientY: y * uiScale, buttons: 0 }); },
    };
    gui.layout();
    return {
        ...env,
        gui, doc, host, root, pointer,
        advance(ms) { t += ms; },
        dispose() { gui.focus.dispose(); gui.pointers.dispose(); setMeasureOverride(null); ctx.now = origNow; env.dispose(); },
    };
}

/** Centre of a key (by its label or type) of the open keyboard, in root UI px. */
export function keyCentre(kb, match) {
    const rects = kb._keyRects();
    const r = rects.find((k) => (typeof match === 'string' ? k.key.label === match || k.key.shiftLabel === match || k.key.type === match : match(k)));
    if (!r) throw new Error(`no key ${String(match)}`);
    const g = kb.globalPos({ x: 0, y: 0 });
    return { x: g.x + r.x + r.w / 2, y: g.y + kb.metrics.headerH + r.y + r.h / 2 };
}
